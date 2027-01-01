import path from 'node:path';
import {beneath} from '../paths.mjs';
import {sha} from './plan.mjs';

// This is a second, narrower grant on a project-authenticated snapshot.
// Retain the full host signature, FQBN, libraries, environment and asset tree.
// ESP32 searches the sketch. Bind the exact sorted relative names to preserve
// negative lookups (__has_include) and shadowing. Actual dependencies on a
// sketch file are rejected by capture, regardless of its name or contents.
export function sharedScope(c,before,context,names){
 const avr=c.fqbn.startsWith('arduino:avr:');
 if(!avr&&(!c.fqbn.startsWith('esp32:esp32:')||typeof names!=='string'))return null;
 if(!before.roots?.length||!Number.isSafeInteger(c.sourceDateEpoch)||
    c.buildProperties?.length||c.collections?.length)return null;
 const scope=['shared-core-v1',context({...c,workspace:null,sketchDir:null}),
  c.sysroot,c.sourceDateEpoch,before.sha256];
 if(!avr&&names!=='[]')scope.push(names);
 return sha(JSON.stringify(scope));
}

export function sharedRuleCheck(c,before){
 const sdk=path.resolve(c.sysroot,'packages'),roots=before.roots.filter(root=>beneath(sdk,root));
 const covered=file=>typeof file==='string'&&path.isAbsolute(file)&&roots.some(root=>beneath(root,file,true));
 const files=new Map(before.rows.filter(row=>row[1]==='file').map(row=>[row[0],row[3]]));
 const coreOptions=sha('-DARDUINO_CORE_BUILD\n'),empty=sha('');
 const project=path.basename(c.workspace);
 const seen=new Set();
 return (r,{expanded,options},bytes)=>{
  if(r.directory!==c.sysroot||!covered(r.inputs[0])||!covered(r.argv[0])||!files.has(r.argv[0]))return false;
  if(bytes.includes(project)||bytes.includes(Buffer.from(project,'utf16le')))return false;
  for(const [file,[logical,digest]] of options){
   if(logical==='core-options'){if(digest!==coreOptions)return false;}
   else if(logical==='build-options'){if(digest!==empty)return false;}
   else if(!covered(file)||files.get(file)!==digest)return false;
  }
  // The output and the SDK source are the only path operands besides
  // include paths. Do not admit forced includes, plugins or driver escapes.
  const args=expanded.slice(0,-3);
  if(expanded.at(-3)!==r.inputs[0]||expanded.at(-2)!=='-o'||expanded.at(-1)!==r.output)return false;
  const key=JSON.stringify(args);
  if(seen.has(key))return true;
  let prefix;
  for(let i=0;i<args.length;i++){
   const a=args[i];
   if(a.startsWith('-I')){
    if(a==='-I'+c.sketchDir&&c.fqbn.startsWith('esp32:esp32:'))continue;
    if(!covered(a.slice(2)))return false;
   }else if(a==='-iprefix'){
    prefix=args[++i];if(!covered(prefix))return false;
   }else if(a==='-iwithprefixbefore'){
    const part=args[++i];
    if(!prefix||!part||path.isAbsolute(part)||!covered(path.resolve(prefix,part)))return false;
   }else if(a==='-x'){
    if(args[++i]!=='assembler-with-cpp')return false;
   }else if(!/^(?:-D[A-Za-z_]\w*(?:=.*)?|-c|-MMD|-w|-g(?:gdb|dwarf-4)?|-O[s0123g]|-std=[\w+]+|-W[\w=-]+|-m[\w=-]+|-f[\w-]+)$/.test(a)||a.includes(project))return false;
  }
  seen.add(key);
  return true;
 };
}
