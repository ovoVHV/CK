//! Source identity and lightweight preprocessor analysis for build planning.
//! Literal scanning is not a substitute for compiler discovery on ambiguous input.

use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub(super) fn normalize_code_for_cache(code: &str) -> String {
    // Keep cache matching stable across CRLF/LF differences from frontend/editor pipelines.
    code.replace("\r\n", "\n")
}

pub(super) fn normalize_header_lookup_key(value: &str) -> String {
    let normalized = value
        .trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_string();
    #[cfg(target_os = "windows")]
    {
        normalized.to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        normalized
    }
}

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

pub(super) fn canonicalize_code_for_cache(code: &str) -> String {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Class {
        Ident,
        Other,
    }

    let mut out = String::with_capacity(code.len());
    let chars: Vec<char> = code.chars().collect();
    let mut i = 0usize;
    let mut in_string: Option<char> = None;
    let mut escaped = false;
    let mut last_class: Option<Class> = None;
    let mut saw_separator = false;

    while i < chars.len() {
        let c = chars[i];

        if let Some(quote) = in_string {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == quote {
                in_string = None;
            }
            last_class = Some(Class::Other);
            i += 1;
            continue;
        }

        // Strip line comments.
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            saw_separator = true;
            continue;
        }

        // Strip block comments.
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() {
                if chars[i] == '*' && chars[i + 1] == '/' {
                    i += 2;
                    break;
                }
                i += 1;
            }
            saw_separator = true;
            continue;
        }

        if c == '"' || c == '\'' {
            if saw_separator && matches!(last_class, Some(Class::Ident)) {
                // String/char literal cannot be concatenated directly onto identifiers.
                out.push(' ');
            }
            out.push(c);
            in_string = Some(c);
            last_class = Some(Class::Other);
            saw_separator = false;
            i += 1;
            continue;
        }

        if c.is_whitespace() {
            saw_separator = true;
            i += 1;
            continue;
        }

        let class = if is_ident_char(c) {
            Class::Ident
        } else {
            Class::Other
        };
        if saw_separator && matches!(last_class, Some(Class::Ident)) && class == Class::Ident {
            out.push(' ');
        }
        out.push(c);
        last_class = Some(class);
        saw_separator = false;
        i += 1;
    }

    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct RelinkIncludeAnalysis {
    pub(super) headers: BTreeSet<String>,
    pub(super) preprocessor_fingerprint: String,
    /// CK may synthesize a dependency graph only when every include is an
    /// unconditional literal directive. Conditional and macro includes must be
    /// resolved by the platform's own preprocessor/library discovery.
    pub(super) synthesis_safe: bool,
}

fn preprocessor_directive_parts(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim_start();
    let rest = if let Some(rest) = trimmed.strip_prefix('#') {
        rest
    } else {
        // `%:` is the standard C/C++ digraph spelling of `#` and can begin a
        // preprocessing directive such as `%:include <WiFi.h>`.
        trimmed.strip_prefix("%:")?
    }
    .trim_start();
    let keyword_end = rest
        .find(|character: char| !(character.is_ascii_alphanumeric() || character == '_'))
        .unwrap_or(rest.len());
    if keyword_end == 0 {
        return None;
    }
    Some((&rest[..keyword_end], rest[keyword_end..].trim_start()))
}

// Macro includes and malformed literals require compiler discovery.
fn literal_header(rest: &str) -> Option<&str> {
    let (value, delimiter) = if let Some(value) = rest.strip_prefix('<') {
        (value, '>')
    } else {
        (rest.strip_prefix('"')?, '"')
    };
    let header = value[..value.find(delimiter)?].trim();
    (!header.is_empty()).then_some(header)
}

const CK_SOURCE_BEGIN_MARKER_PREFIX: &str = "/* @ck-source-begin:v1:";
const CK_SOURCE_END_MARKER_PREFIX: &str = "/* @ck-source-end:v1:";
const CK_LEGACY_BLOCK_MARKER_PREFIX: &str = "/* @ck:v1:";
const CK_MAPPING_MARKER_SUFFIX: &str = " */";

fn decode_strict_ck_mapping_hex(payload: &str) -> Option<String> {
    if payload.is_empty()
        || payload.len() % 2 != 0
        || !payload.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    String::from_utf8(hex::decode(payload).ok()?).ok()
}

fn valid_ck_source_begin_payload(payload: &str) -> bool {
    let Some(decoded) = decode_strict_ck_mapping_hex(payload) else {
        return false;
    };
    let Ok(serde_json::Value::Object(value)) = serde_json::from_str(&decoded) else {
        return false;
    };
    const REQUIRED_KEYS: [&str; 5] = [
        "boundaryId",
        "blockId",
        "blockType",
        "section",
        "confidence",
    ];
    if value.len() != REQUIRED_KEYS.len()
        || !value
            .keys()
            .all(|key| REQUIRED_KEYS.contains(&key.as_str()))
    {
        return false;
    }
    let Some(boundary_id) = value.get("boundaryId").and_then(|entry| entry.as_str()) else {
        return false;
    };
    let Some(block_id) = value.get("blockId").and_then(|entry| entry.as_str()) else {
        return false;
    };
    let Some(block_type) = value.get("blockType").and_then(|entry| entry.as_str()) else {
        return false;
    };
    let Some(section) = value.get("section").and_then(|entry| entry.as_str()) else {
        return false;
    };
    let Some(confidence) = value.get("confidence").and_then(|entry| entry.as_str()) else {
        return false;
    };
    !boundary_id.is_empty()
        && boundary_id.trim() == boundary_id
        && !block_id.is_empty()
        && !block_type.is_empty()
        && matches!(
            section,
            "setup" | "loop" | "definition" | "expression" | "unknown"
        )
        && matches!(confidence, "exact" | "high" | "medium" | "low")
}

fn valid_ck_source_end_payload(payload: &str) -> bool {
    decode_strict_ck_mapping_hex(payload)
        .is_some_and(|boundary_id| !boundary_id.is_empty() && boundary_id.trim() == boundary_id)
}

fn valid_ck_legacy_block_payload(payload: &str) -> bool {
    decode_strict_ck_mapping_hex(payload).is_some_and(|block_id| !block_id.is_empty())
}

/// Return the byte length of one compiler-inert CK mapping marker.
///
/// These markers are generated by the frontend and live at the end of a source
/// line. Their payload is validated rather than matched by a broad comment
/// regex so user-authored block comments remain a reason to use Arduino's own
/// preprocessor discovery.
fn strict_ck_mapping_marker_len(candidate: &str) -> Option<usize> {
    let (prefix, validator): (&str, fn(&str) -> bool) =
        if candidate.starts_with(CK_SOURCE_BEGIN_MARKER_PREFIX) {
            (CK_SOURCE_BEGIN_MARKER_PREFIX, valid_ck_source_begin_payload)
        } else if candidate.starts_with(CK_SOURCE_END_MARKER_PREFIX) {
            (CK_SOURCE_END_MARKER_PREFIX, valid_ck_source_end_payload)
        } else if candidate.starts_with(CK_LEGACY_BLOCK_MARKER_PREFIX) {
            (CK_LEGACY_BLOCK_MARKER_PREFIX, valid_ck_legacy_block_payload)
        } else {
            return None;
        };
    let payload_and_suffix = &candidate[prefix.len()..];
    let suffix_offset = payload_and_suffix.find(CK_MAPPING_MARKER_SUFFIX)?;
    let payload = &payload_and_suffix[..suffix_offset];
    if !validator(payload) {
        return None;
    }
    Some(prefix.len() + suffix_offset + CK_MAPPING_MARKER_SUFFIX.len())
}

/// Remove only a suffix made entirely of valid CK mapping comments.
///
/// Requiring the complete line suffix prevents a marker-looking comment placed
/// between C/C++ tokens from being erased. Malformed, unversioned, embedded or
/// user-authored comments are preserved and therefore keep synthesis fail-closed.
fn strip_trusted_ck_mapping_markers_for_dependency_analysis(code: &str) -> String {
    let mut sanitized = String::with_capacity(code.len());
    for line in code.split_inclusive('\n') {
        let Some(marker_start) = line.find("/* @ck") else {
            sanitized.push_str(line);
            continue;
        };
        if marker_start == 0 || !line.as_bytes()[marker_start - 1].is_ascii_whitespace() {
            sanitized.push_str(line);
            continue;
        }

        let mut cursor = marker_start;
        let mut valid_suffix = true;
        loop {
            let Some(marker_len) = strict_ck_mapping_marker_len(&line[cursor..]) else {
                valid_suffix = false;
                break;
            };
            cursor += marker_len;
            while cursor < line.len() && matches!(line.as_bytes()[cursor], b' ' | b'\t') {
                cursor += 1;
            }
            if cursor == line.len()
                || line.as_bytes()[cursor..]
                    .iter()
                    .all(|byte| matches!(byte, b'\r' | b'\n'))
            {
                break;
            }
        }
        if !valid_suffix {
            sanitized.push_str(line);
            continue;
        }

        sanitized.push_str(&line[..marker_start]);
        if let Some(line_ending_start) = line.find('\r').or_else(|| line.find('\n')) {
            sanitized.push_str(&line[line_ending_start..]);
        }
    }
    sanitized
}

pub(super) fn analyze_include_graph_for_relink(code: &str) -> RelinkIncludeAnalysis {
    let dependency_code = strip_trusted_ck_mapping_markers_for_dependency_analysis(code);
    let mut headers = BTreeSet::new();
    // CK's lightweight scanner deliberately does not try to implement the full
    // C++ lexer. Block comments and raw strings can contain lines that look like
    // directives, so their presence requires the platform preprocessor rather
    // than a synthetic dependency graph.
    let continued_line_comment = dependency_code
        .lines()
        .any(|line| line.contains("//") && line.trim_end().ends_with('\\'));
    let mut synthesis_safe = !dependency_code.contains("/*")
        && !dependency_code.contains("R\"")
        && !continued_line_comment;
    let mut preprocessor_hasher = Sha256::new();
    preprocessor_hasher.update(b"ck-preprocessor-dependency-v1\0");
    let mut continuing_directive = false;

    for line in dependency_code.lines() {
        let trimmed = line.trim();
        let is_digraph_directive = trimmed.starts_with("%:");
        let is_directive_line =
            continuing_directive || trimmed.starts_with('#') || is_digraph_directive;
        if is_directive_line {
            preprocessor_hasher.update((trimmed.len() as u64).to_le_bytes());
            preprocessor_hasher.update(trimmed.as_bytes());
            continuing_directive = trimmed.ends_with('\\');
            if continuing_directive {
                synthesis_safe = false;
            }
        }

        // Although the scanner records a literal `%:include` below, other
        // Fast Relink helpers intentionally operate on conventional `#`
        // directives.  Require Arduino CLI discovery for every digraph
        // directive so no synthetic graph can silently bypass it.
        if is_digraph_directive {
            synthesis_safe = false;
        }

        let Some((keyword, rest)) = preprocessor_directive_parts(trimmed) else {
            continue;
        };
        if matches!(
            keyword.to_ascii_lowercase().as_str(),
            "if" | "ifdef" | "ifndef" | "elif" | "else" | "endif" | "include_next"
        ) {
            // Without running the selected Core's preprocessor CK cannot prove
            // which conditional branch is active. Synthesizing every textual
            // include can silently link unused global constructors.
            synthesis_safe = false;
        }
        if !keyword.eq_ignore_ascii_case("include") {
            continue;
        }

        match literal_header(rest) {
            Some(header) => {
                headers.insert(normalize_header_lookup_key(header));
            }
            _ => synthesis_safe = false,
        }
    }

    RelinkIncludeAnalysis {
        headers,
        preprocessor_fingerprint: hex::encode(preprocessor_hasher.finalize()),
        synthesis_safe,
    }
}

/// Return literal include names in their first-seen source order.
///
/// `RelinkIncludeAnalysis` intentionally stores a set because most cache and
/// safety decisions are order independent. Arduino library discovery is not:
/// its resolved library list feeds `{object_files}`, and AVR LTO preserves that
/// order at link time. Keep this scanner deliberately aligned with
/// `analyze_include_graph_for_relink`; the graph-transition caller verifies the
/// resulting set against the already authenticated analysis before using the
/// order.
pub(super) fn literal_include_headers_in_source_order(code: &str) -> Vec<String> {
    let dependency_code = strip_trusted_ck_mapping_markers_for_dependency_analysis(code);
    let mut ordered = Vec::new();
    let mut seen = BTreeSet::new();
    for line in dependency_code.lines() {
        let Some((keyword, rest)) = preprocessor_directive_parts(line.trim()) else {
            continue;
        };
        if !keyword.eq_ignore_ascii_case("include") {
            continue;
        }
        let Some(header) = literal_header(rest) else {
            continue;
        };
        let key = normalize_header_lookup_key(header);
        if !key.is_empty() && seen.insert(key.clone()) {
            ordered.push(key);
        }
    }
    ordered
}

pub(super) fn extract_include_headers_for_relink(code: &str) -> BTreeSet<String> {
    analyze_include_graph_for_relink(code).headers
}

pub(super) fn extract_include_directives_for_warmup(code: &str) -> Vec<String> {
    let normalized = normalize_code_for_cache(code);
    let mut seen_headers = BTreeSet::new();
    let mut directives = Vec::new();

    for line in normalized.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("#include") {
            continue;
        }
        let rest = trimmed.trim_start_matches("#include").trim();
        if rest.starts_with('<') {
            if let Some(end) = rest.find('>') {
                let header = rest[1..end].trim();
                if !header.is_empty() {
                    let key = normalize_header_lookup_key(header);
                    if seen_headers.insert(key) {
                        directives.push(format!("#include <{}>", header));
                    }
                }
            }
            continue;
        }
        if let Some(stripped) = rest.strip_prefix('"')
            && let Some(end) = stripped.find('"')
        {
            let header = stripped[..end].trim();
            if !header.is_empty() {
                let key = normalize_header_lookup_key(header);
                if seen_headers.insert(key) {
                    directives.push(format!("#include \"{}\"", header));
                }
            }
        }
    }

    directives
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_include_graph_accepts_only_unconditional_literal_includes() {
        let safe = analyze_include_graph_for_relink(
            "#include <Arduino.h>\n# include \"drivers/local.hpp\"\nvoid setup() {}\n",
        );
        assert!(safe.synthesis_safe);
        assert_eq!(
            safe.headers.into_iter().collect::<Vec<_>>(),
            vec![
                normalize_header_lookup_key("Arduino.h"),
                normalize_header_lookup_key("drivers/local.hpp")
            ]
        );

        let conditional =
            analyze_include_graph_for_relink("#if defined(ESP32)\n#include <WiFi.h>\n#endif\n");
        assert!(!conditional.synthesis_safe);
        let macro_include =
            analyze_include_graph_for_relink("#define CK_NET <WiFi.h>\n#include CK_NET\n");
        assert!(!macro_include.synthesis_safe);
        let continued = analyze_include_graph_for_relink(
            "#define CK_FEATURE(x) \\\n+              x\n#include <Arduino.h>\n",
        );
        assert!(!continued.synthesis_safe);
        let commented = analyze_include_graph_for_relink(
            "/*\n#include <MustNotBeLinked.h>\n*/\n#include <Arduino.h>\n",
        );
        assert!(!commented.synthesis_safe);
        let raw_string = analyze_include_graph_for_relink(
            "const char *text = R\"tag(\n#include <MustNotBeLinked.h>\n)tag\";\n",
        );
        assert!(!raw_string.synthesis_safe);
        let continued_comment = analyze_include_graph_for_relink(
            "// this comment continues \\\n+#include <MustNotBeLinked.h>\n#include <Arduino.h>\n",
        );
        assert!(!continued_comment.synthesis_safe);
        let digraph_include = analyze_include_graph_for_relink("%:include <DigraphDependency.h>\n");
        assert!(!digraph_include.synthesis_safe);
        assert!(
            digraph_include
                .headers
                .contains(&normalize_header_lookup_key("DigraphDependency.h")),
            "the digraph include must be recorded even though synthesis fails closed"
        );
    }

    #[test]
    fn canonicalize_ignores_whitespace_and_comments() {
        let a = r#"
int x = 1; // c1
Serial.println(x);
"#;
        let b = r#"int   x=1;/* c2 */Serial.println( x );"#;
        assert_eq!(
            canonicalize_code_for_cache(a),
            canonicalize_code_for_cache(b)
        );
    }

    #[test]
    fn canonicalize_keeps_string_literal_semantics() {
        let a = r#"Serial.println("HELLO");"#;
        let b = r#"Serial.println("HELLO ");"#;
        assert_ne!(
            canonicalize_code_for_cache(a),
            canonicalize_code_for_cache(b)
        );
    }

    #[test]
    fn canonicalize_keeps_identifier_boundaries() {
        let a = "int a = 1; int b = 2;";
        let b = "inta=1;intb=2;";
        assert_ne!(
            canonicalize_code_for_cache(a),
            canonicalize_code_for_cache(b)
        );
    }
}
