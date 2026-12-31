import fs from 'node:fs';
import path from 'node:path';
import {resolve} from '../resolver.mjs';
import {preprocessIdentity} from './preprocess-proof.mjs';
import {withBuildDiagnostics,observeCommandDiagnostics} from '../build-resource-evidence.mjs';
import {rejectReparse} from '../paths.mjs';

// Only look inside indexed, public headers of the first library. A header
// behind an inactive condition may waste a probe, never select a dependency.
function indirectHeaders(lib,entry){
 const names=new Set(lib.headers),pending=[entry],seen=new Set(),others=[];
 let budget=128*1024;
 while(pending.length&&seen.size<12&&others.length<32){
  const header=pending.shift();
  if(seen.has(header)||!names.has(header))continue;
  seen.add(header);
  const file=path.join(lib.source_dir,header);
  rejectReparse(file);
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size>Math.min(65536,budget))continue;
  budget-=stat.size;
  const body=fs.readFileSync(file,'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' ');
  for(const m of body.matchAll(/^\s*#\s*include\s*[<"]([\w.+-]+\.(?:h|hh|hpp))[>"]/gm)){
   if(names.has(m[1])){if(pending.length<16)pending.push(m[1]);}
   else if(others.length<32)others.push(m[1]);
  }
 }
 return others;
}

// Schedule likely *next* -I lists. Never change the actual resolver or its
// input queue. An indirect include may cause a different library to win first.
export function probePrefixes(index,headers,arch,local,initial,limit){
 const dirs=[...initial],prefixes=[];
 const candidates=headers.slice(0,32);
 for(const header of candidates){
  if(prefixes.length>=limit)break;
  if(!/^[\w.+-]+\.(h|hh|hpp)$/.test(header))continue;
  if([...local,...dirs].some(dir=>fs.existsSync(path.join(dir,header))))continue;
  let choice;
  try{choice=resolve(index,header,arch);}catch{break;}
  if(!choice.qualified)continue;
  const dir=choice.winner.source_dir;
  if(dirs.includes(dir))continue;
  dirs.push(dir);prefixes.push([...dirs]);
  if(prefixes.length===1&&limit>1){
   try{candidates.push(...indirectHeaders(choice.winner,header));}catch{ /* optional hint */ }
  }
 }
 return prefixes;
}

// All files and promises are private to this discovery call. Only the
// ordered consumer can promote a speculative process to a real probe.
export function parallelProbes({prefixes,makeCommand,source,cwd,scratch,pool,run}){
 const jobs=new Map(),stats={started:0,consumed:0,discarded:0};
 let dir,closed=false;
 const identity=argv=>preprocessIdentity(argv,cwd,fs.readFileSync(source));
 try{
  for(const dirs of prefixes){
   const argv=makeCommand(dirs),out=argv.indexOf('-o');
   if(out<0||out+1>=argv.length||!argv.includes('-H')||jobs.has(dirs.join('\0')))break;
   const key=identity(argv);
   if(!key)break;
   if(!dir){
    rejectReparse(scratch);
    dir=fs.mkdtempSync(path.join(scratch,'p'));
   }
   const file=path.join(dir,jobs.size+'.cpp'),actual=[...argv];
   actual[out+1]=file;
   const pending=pool.run(0,async()=>{
    stats.started++;
    try{
     const result=await withBuildDiagnostics(()=>run(actual,cwd));
     if(result.code!==0&&!/fatal error: [^\r\n]+: No such file or directory/.test(result.stderr))return null;
     if(identity(actual)!==key)return null;
     const bytes=result.code===0?fs.readFileSync(file):null;
     return {argv:actual,result,bytes};
    }finally{try{fs.unlinkSync(file);}catch{}}
   }).catch(()=>null);
   jobs.set(dirs.join('\0'),{key,argv,pending});
  }
 }catch{ /* A hint or scratch failure must leave ordinary discovery available. */ }
 return {
  stats,
  // A miss must be synchronous: even one microtask yield here can let a
  // queue of lower-priority library compiles occupy all available workers.
  take(dirs,argv){
   if(closed)return null;
   const job=jobs.get(dirs.join('\0'));
   if(!job||job.used||job.argv.length!==argv.length||job.argv.some((arg,i)=>arg!==argv[i]))return null;
   job.used=true;
   return job.pending.then(value=>{
    if(!value||closed)return null;
    try{if(identity(argv)!==job.key)return null;}catch{return null;}
    stats.consumed++;
    observeCommandDiagnostics(value.result);
    return value;
   });
  },
  async close(){
   if(closed)return;
   closed=true;
   await Promise.all([...jobs.values()].map(x=>x.pending));
   stats.discarded=stats.started-stats.consumed;
   jobs.clear();
   if(dir)try{fs.rmdirSync(dir);}catch{}
  }
 };
}
