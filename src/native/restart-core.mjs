import fs from 'node:fs';
import path from 'node:path';
import {beneath,checkedBuildPath,rejectReparse} from '../paths.mjs';
import {responses,sha} from './plan.mjs';
import {commandKey} from './rule-observation.mjs';
import {nativeDependencyTarget} from './object-cache.mjs';
import {encodeCore,readCore,readSharedCore} from './restart-core-store.mjs';
import {sharedScope,sharedRuleCheck} from './shared-core.mjs';

function check(value){if(!value)throw Error('Ineligible Core snapshot');}
function coreRules(plan){
 const members=plan.rules.find(r=>r.kind==='archive'&&r.name==='core-archive')?.inputs;
 check(members?.length&&new Set(members).size===members.length);
 const rules=new Map(plan.rules.filter(r=>r.kind==='compile').map(r=>[r.output,r]));
 return members.map(output=>{
  const r=rules.get(output);
  check(r&&r.inputs.length===1&&!r.compilerCache&&beneath(path.join(plan.build,'core'),output)
   &&output.endsWith('.o')&&r.depfile===output.slice(0,-2)+'.d');
  return r;
 });
}
// Only erase the new -o destination and the exact sketch search root. The
// sketch namespace is in the scope, and positive inputs must all be SDK files.
function recipe(c,r,files){
 const options=new Map();
 const {expanded}=responses(r.argv.slice(1),r.directory,new Set(),file=>{
  // Only within one synchronous capture or bind. Each rule still checks
  // its own key; restoration and scheduler admission read the files anew.
  let option=files.get(file);
  if(!option){
   const bytes=fs.readFileSync(file);
   const logical=file===path.join(c.workspace,'graph','core-file-options.rsp')?'core-options':
    file===path.join(c.workspace,'build','build_opt.h')?'build-options':file;
   option={text:bytes.toString('utf8'),identity:[logical,sha(bytes)]};
   files.set(file,option);
  }
  options.set(file,option.identity);
  return option.text;
 });
 const args=expanded.slice(),out=args.indexOf('-o');
 check(out>=0&&args.lastIndexOf('-o')===out&&path.resolve(r.directory,args[out+1])===r.output);
 args[out+1]={core:path.relative(c.workspace,r.output)};
 for(const [i,arg] of args.entries())if(arg==='-I'+c.sketchDir)args[i]={sketchSearch:true};
 const id=sha(JSON.stringify([r.directory,r.argv[0],r.inputs,args,[...options.values()],r.windowsVerbatimArguments??false]));
 return {id,options,expanded,key:commandKey(r,expanded)};
}
function capture(c,before,scope,shared,plan,scheduled){
 const eligible=shared&&sharedRuleCheck(c,before);
 const sdk=path.resolve(c.sysroot,'packages')+path.sep;
 const files=new Map(before.rows.map(([file],index)=>[file,index]));
 // GCC can lowercase a Windows dependency reached via ../ (for example
 // a board variant including the standard pin map). Only accept the exact
 // on-disk spelling from the verified tree, never a folded string match.
 function inputIndex(file){
  if(files.has(file)||process.platform!=='win32')return files.get(file);
  check(beneath(sdk,file));
  rejectReparse(file);
  const actual=fs.realpathSync.native(file);
  check(actual.toLowerCase()===file.toLowerCase()&&files.has(actual));
  const index=files.get(actual);
  files.set(file,index);
  return index;
 }
 const inspected=new Set(),responsesSeen=new Map();
 const objects=coreRules(plan).map(r=>{
  const record=scheduled.records.find(x=>x.output===r.output),bytes=scheduled.bytesFor(r.output);
  const rule=recipe(c,r,responsesSeen),{id,options,key}=rule;
  check(record.key===key&&bytes?.length&&record.proof.sha256===sha(bytes));
  if(shared&&!eligible(r,rule,bytes))shared=null;
  const deps=[];
  for(const p of record.inputs){
   if(options.has(p.file)){check(p.sha256===options.get(p.file)[1]);continue;}
   const index=inputIndex(p.file),row=before.rows[index];
   check(row?.[1]==='file'&&row[0].startsWith(sdk)&&row[3]===p.sha256);
   if(!inspected.has(index)){
    // SOURCE_DATE_EPOCH does not freeze file mtime-dependent macros.
    const input=fs.readFileSync(p.file);
    check(!input.includes('__TIMESTAMP__')&&sha(input)===p.sha256);
    inspected.add(index);
   }
   deps.push(index);
  }
  check(deps.includes(files.get(r.inputs[0])));
  return {id,deps,sha256:record.proof.sha256,data:bytes.toString('base64')};
 });
 return encodeCore({scope,shared,objects});
}
function bind(c,before,plan,objects,shared){
 const eligible=shared&&sharedRuleCheck(c,before);
 const rules=coreRules(plan),entries=new Map(),responsesSeen=new Map();
 check(objects.length===rules.length);
 const sdk=path.resolve(c.sysroot,'packages')+path.sep;
 for(const [i,r] of rules.entries()){
  const rule=recipe(c,r,responsesSeen),{id,options,key}=rule,row=objects[i];
  check(row.id===id);
  const bytes=Buffer.from(row.data,'base64');
  check(bytes.length&&sha(bytes)===row.sha256);
  if(shared)check(eligible(r,rule,bytes));
  const deps=row.deps.map(index=>{
   const [file,kind,,digest]=before.rows[index];
   check(Number.isSafeInteger(index)&&kind==='file'&&file.startsWith(sdk));
   return {file,digest};
  });
  check(deps.some(p=>p.file===r.inputs[0]));
  const depBytes=Buffer.from(nativeDependencyTarget(r.output)+': '+deps.map(p=>nativeDependencyTarget(p.file)).join(' ')+'\n');
  entries.set(r,{bytes,depBytes,key,deps,options});
 }
 // The scheduler drains this batch under one workspace lease.
 // Check each parent chain once, including nested Core folders. Exclusive
 // creation rejects *any* existing leaf, including a link or hard link.
 const prepared=new Set();
 async function restore(r,get){
  const entry=entries.get(r);
  if(!entry)return false;
  const {bytes,depBytes,key,deps,options}=entry;
  try{
   check(commandKey(r)===key&&deps.every(p=>get(p.file)?.sha256===p.digest));
   for(const [file,[,digest]] of options)check(get(file)?.sha256===digest);
   const parent=path.dirname(r.output);
   if(!prepared.has(parent)){
    checkedBuildPath(c,parent);
    fs.mkdirSync(parent,{recursive:true});
    prepared.add(parent);
   }
   for(const [file,content] of [[r.output,bytes],[r.depfile,depBytes]]){
    await fs.promises.writeFile(file,content,{flag:'wx'});
    check((await fs.promises.readFile(file)).equals(content));
   }
   return true;
  }catch{return false;}
 }
 return async(batch,get)=>{
  const restored=new Set(),todo=batch.filter(r=>entries.has(r));
  // Bound outstanding I/O and finish all writes before any GCC fallback.
  const width=Math.max(1,Math.min(c.jobs??4,8));
  for(let i=0;i<todo.length;i+=width){
   await Promise.all(todo.slice(i,i+width).map(async r=>{
    if(await restore(r,get))restored.add(r);
   }));
  }
  return restored;
 };
}

export function restartCore(c,before,context,names){
 if(!c.restartCoreRoot||!c.workspaceRoot||!c.workspace)return null;
 const project=path.relative(c.workspaceRoot,c.workspace);
 if(!/^[a-f0-9]{64}$/.test(project)||!c.buildSignature||
    c.forceOfficial||c.pchDiagnostics||Object.keys(c).some(k=>k.endsWith('Reference')&&c[k]===true))return null;
 const scope=sha(JSON.stringify(['core-v1',project,context({...c,workspace:project,sketchDir:null}),
  c.sysroot,c.sourceDateEpoch,names,before.sha256]));
 const stats={hit:false,objects:0,reason:c.forceClean?'forced-clean':'not-found'};
 const shared=sharedScope(c,before,context,names);
 let pack;
 const at=performance.now();
 if(!c.forceClean)try{
  const candidate=readCore(c.restartCoreRoot,project);
  if(candidate.scope===scope&&candidate.objects?.length)pack=candidate;
  else stats.reason='inputs-changed';
 }catch(e){
  if(e.code!=='ENOENT')stats.reason='invalid-snapshot';
  else if(shared)try{
   pack=readSharedCore(c.restartCoreRoot,project,shared);
   if(pack)stats.shared=true;
  }catch{/* Cache unavailable: run normal Core discovery. */}
 }
 stats.readMs=performance.now()-at;
 return {
  stats,defer:!!pack,
  bind(plan){
   if(!pack)return null;
   const started=performance.now();
   try{
    const restore=bind(c,before,plan,pack.objects,stats.shared);
    stats.restoreMs=0;
    return async(batch,get)=>{
     const t=performance.now();
     try{return await restore(batch,get);}
     finally{stats.restoreMs+=performance.now()-t;}
    };
   }
   catch{stats.reason='recipe-or-dependency-mismatch';return null;}
   finally{stats.bindMs=performance.now()-started;}
  },
  finish(plan,scheduled){
   const start=performance.now();
   stats.objects=scheduled.decisions.filter(d=>d.reason==='verified-restart-core').length;
   if(stats.objects){stats.hit=true;stats.reason='verified-restart-core';return;}
   if(pack&&stats.reason==='not-found')stats.reason='restore-rejected';
   try{
    const candidate=capture(c,before,scope,shared,plan,scheduled);
    c.onRestartCore(candidate);
    stats.staged=true;
   }catch{stats.staged=false;}
   stats.captureMs=performance.now()-start;
  }
 };
}
