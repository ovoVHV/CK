//! Local, read-only search for plain library keywords. The CLI still owns index
//! updates, qualified queries and installation.
use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use regex::Regex;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::SystemTime,
};

#[derive(Deserialize)]
struct Index {
    libraries: Vec<Release>,
}

#[derive(Deserialize, Serialize)]
struct Release {
    #[serde(skip_serializing)]
    name: String,
    version: String,
    #[serde(default)]
    author: String,
    #[serde(default)]
    sentence: String,
    #[serde(default)]
    paragraph: String,
    #[serde(default, rename(deserialize = "providesIncludes"), skip_serializing)]
    provides: Vec<String>,
}

struct Entry {
    latest: Release,
    versions: Vec<Version>,
    name_lower: String,
    text: String,
}
type Catalog = Vec<Entry>;

fn fold(value: &str) -> String {
    if value.is_ascii() {
        return value.to_ascii_lowercase();
    }
    static MARKS: OnceLock<Regex> = OnceLock::new();
    let lower = value.to_lowercase();
    let decomposed = DecomposingNormalizerBorrowed::new_nfd().normalize(&lower);
    let stripped = MARKS
        .get_or_init(|| Regex::new(r"\p{Mn}+").unwrap())
        .replace_all(&decomposed, "");
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(&stripped)
        .into_owned()
}

fn parse(bytes: &[u8]) -> Option<Catalog> {
    let index: Index = serde_json::from_slice(bytes).ok()?;
    let mut entries: HashMap<String, (Version, Release, Vec<Version>)> = HashMap::new();
    for release in index.libraries {
        let version = Version::parse(&release.version).ok()?;
        if let Some((latest, item, versions)) = entries.get_mut(&release.name) {
            if version.cmp_precedence(latest).is_gt() {
                *latest = version.clone();
                *item = release;
            }
            versions.push(version);
        } else {
            entries.insert(
                release.name.clone(),
                (version.clone(), release, vec![version]),
            );
        }
    }
    Some(
        entries
            .into_values()
            .map(|(_, latest, mut versions)| {
                versions.sort();
                versions.dedup();
                let text = fold(&format!(
                    "{} {} {} {} {}",
                    latest.name,
                    latest.paragraph,
                    latest.sentence,
                    latest.author,
                    latest.provides.join(" ")
                ));
                Entry {
                    name_lower: latest.name.to_ascii_lowercase(),
                    latest,
                    versions,
                    text,
                }
            })
            .collect(),
    )
}

#[derive(PartialEq, Eq)]
struct Stamp(PathBuf, SystemTime, u64);
fn stamp(path: &Path) -> Option<Stamp> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 256 * 1024 * 1024 {
        return None;
    }
    Some(Stamp(path.to_owned(), meta.modified().ok()?, meta.len()))
}
type Cache = Mutex<Option<(Stamp, Arc<Catalog>)>>;
fn cache() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}
pub(super) fn invalidate() {
    if let Ok(mut state) = cache().lock() {
        *state = None;
    }
}

fn index_path(yaml: &Path) -> Option<PathBuf> {
    let dir = match std::env::var_os("ARDUINO_DIRECTORIES_DATA") {
        Some(dir) => PathBuf::from(dir),
        None => {
            let config: serde_yaml::Value = serde_yaml::from_slice(&fs::read(yaml).ok()?).ok()?;
            PathBuf::from(config.get("directories")?.get("data")?.as_str()?)
        }
    };
    dir.is_absolute().then(|| dir.join("library_index.json"))
}

pub(super) fn search(yaml: &Path, query: &str, limit: usize) -> Option<String> {
    if query.trim().is_empty() || query.starts_with('-') || query.contains([':', '=', '"', '\\']) {
        return None;
    }
    let path = index_path(yaml)?;
    let catalog = {
        let mut guard = cache().lock().ok()?;
        let key = stamp(&path)?;
        if guard.as_ref().map(|(k, _)| k) != Some(&key) {
            let loaded = parse(&fs::read(&path).ok()?)?;
            if stamp(&path)? != key {
                return None;
            }
            *guard = Some((key, Arc::new(loaded)));
        }
        Arc::clone(&guard.as_ref()?.1)
    };
    let terms: Vec<_> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(fold)
        .collect();
    if terms.is_empty() {
        return None;
    }
    let lower = query.trim().to_ascii_lowercase();
    let words: Vec<_> = lower.split_whitespace().collect();
    let mut hits: Vec<_> = catalog
        .iter()
        .filter(|r| terms.iter().all(|t| r.text.contains(t)))
        .map(|r| {
            let name = &r.name_lower;
            let tier = if name == &lower {
                0
            } else if name.starts_with(&lower) {
                1
            } else if name.contains(&lower) {
                2
            } else if words.iter().all(|w| name.contains(w)) {
                3
            } else {
                4
            };
            ((tier, name.len(), name, &r.latest.name), r)
        })
        .collect();
    hits.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    let total = hits.len();
    let libraries: Vec<_> = hits
        .into_iter()
        .take(limit)
        .map(|(_, r)| {
            serde_json::json!({
                "name": r.latest.name, "latest": r.latest,
                "available_versions": r.versions.iter().map(ToString::to_string).collect::<Vec<_>>()
            })
        })
        .collect();
    Some(serde_json::json!({"libraries": libraries, "total": total}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_install_versions_and_refreshes_changed_index() {
        let dir = tempfile::tempdir().unwrap();
        let yaml = dir.path().join("arduino-cli.yaml");
        let data = dir.path().join("库 索引");
        fs::create_dir(&data).unwrap();
        fs::write(
            &yaml,
            serde_yaml::to_string(&serde_json::json!({"directories":{"data":data}})).unwrap(),
        )
        .unwrap();
        let file = data.join("library_index.json");
        fs::write(
            &file,
            r#"{"libraries":[
          {"name":"Café","version":"1.10.0","providesIncludes":["Light.h"],"sentence":"测光"},
          {"name":"Café","version":"1.2.0","sentence":"obsolete"},
          {"name":"Cafe Light","version":"1.0.0"}]}"#,
        )
        .unwrap();
        let run =
            |q| serde_json::from_str::<serde_json::Value>(&search(&yaml, q, 1).unwrap()).unwrap();
        let r = run("café");
        assert_eq!(r["total"], 2);
        assert_eq!(r["libraries"][0]["latest"]["version"], "1.10.0");
        assert_eq!(
            r["libraries"][0]["available_versions"],
            serde_json::json!(["1.2.0", "1.10.0"])
        );
        assert_eq!(run("测光 Light.h")["total"], 1);
        assert_eq!(run("obsolete")["total"], 0);
        assert!(search(&yaml, "author:Arduino", 5).is_none());
        fs::write(
            &file,
            r#"{"libraries":[{"name":"Replacement","version":"1.0.0"}]}"#,
        )
        .unwrap();
        assert_eq!(run("cafe")["total"], 0);
        fs::write(&file, b"{").unwrap();
        assert!(search(&yaml, "Replacement", 5).is_none());
    }
}
