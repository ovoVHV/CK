import fs from 'node:fs';import path from 'node:path';
import {executable,responses,sha} from './plan.mjs';
import {decodeDependencies} from './depfile.mjs';
import {takeLibraryPchInputProofs} from './library-pch.mjs';

// Issued only by the live discovery caller after a successful compiler exit.
// JSON records and records from a previous request cannot acquire this grant.
const issued=new WeakMap();
const single=Object.freeze({ready:true});
const proof=file=>({file:path.resolve(file),sha256:sha(fs.readFileSync(file))});
function commandIdentity(argv,cwd,expanded){return sha(JSON.stringify([executable(argv[0]),path.resolve(cwd),expanded]));}
export function compileIdentity(argv,cwd){return commandIdentity(argv,cwd,responses(argv.slice(1),cwd).expanded);}

// Only headers under the installed platform, already covered by this
// request's full scan. Never share project, user library, response, object
// or depfile reads. A timestamp is a tripwire, not admission authority:
// hash on first use, seal all shared inputs after the compilers drain,
// then require the scheduler's own fresh content proof as usual.
export function discoveryHeaderBatch(c,props,rows){
 if(!rows||c.features?.batchInputProof===false||c.features?.coldScheduling===false)return null;
 const packages=path.resolve(c.sysroot,'packages')+path.sep;
 const roots=[props['build.core.path'],props['build.variant.path'],props['compiler.sdk.path']]
  .filter(Boolean).map(root=>path.resolve(root)+path.sep).filter(root=>root.startsWith(packages));
 if(!roots.length)return null;
 const known=new Map();
 for(const [file,type,,hash] of rows){
  if(type==='file'&&/\.(?:h|hpp|hh|hxx|inc|inl)$/i.test(file)&&roots.some(root=>file.startsWith(root)))known.set(file,hash);
 }
 const active=new Map(),stats={first:0,shared:0,rechecked:0,sealMs:0};
 const authority={ready:false};
 let closed=false;
 function check(file,hash){
  if(proof(file).sha256!==hash)throw Error('Installed header changed during discovery: '+file);
 }
 function read(file){
  const hash=known.get(file);
  if(!hash)return proof(file);
  const s=fs.lstatSync(file,{bigint:true}),prior=active.get(file);
  if(!s.isFile())throw Error('Expected installed header: '+file);
  if(!prior||s.dev!==prior.dev||s.ino!==prior.ino||s.size!==prior.size||
     s.mtimeNs!==prior.mtimeNs||s.ctimeNs!==prior.ctimeNs){
   check(file,hash);
   active.set(file,s);
   stats.first++;
  }else stats.shared++;
  return {file,sha256:hash};
 }
 return {
  stats,
  observe(args){
   if(closed)throw Error('Closed discovery input batch');
   return observe(args,read,authority);
  },
  seal(){
   if(closed)throw Error('Closed discovery input batch');
   closed=true;
   const at=performance.now();
   for(const file of active.keys()){check(file,known.get(file));stats.rechecked++;}
   active.clear();known.clear();authority.ready=true;stats.sealMs=performance.now()-at;
  }
 };
}
export function observeDiscoveryCompile(args){return observe(args,proof,single);}
function observe({argv,actualArgv=argv,pchGrant=null,cwd,source,output,depfile,identity},headerProof,authority){
 const at=performance.now();
 // Keep the exact response bytes used to expand this command. Do not
 // reuse this observation at admission, or across compiler invocations.
 const options=new Map();
 const nominal=responses(argv.slice(1),cwd,new Set(),file=>{
  if(!options.has(file))options.set(file,fs.readFileSync(file));
  return options.get(file).toString('utf8');
 });
 if(commandIdentity(argv,cwd,nominal.expanded)!==identity)return null;
 let pch=null;
 if(actualArgv!==argv&&compileIdentity(actualArgv,cwd)!==identity){
  pch=takeLibraryPchInputProofs(pchGrant,argv,actualArgv,cwd);
  if(!pch||pch.object.file!==path.resolve(output)||pch.metadata.file!==path.resolve(depfile))return null;
 }
 const bytes=fs.readFileSync(depfile);
 const metadata={file:path.resolve(depfile),sha256:sha(bytes)};
 if(pch&&metadata.sha256!==pch.metadata.sha256)throw Error('Request PCH dependency file changed');
 const positiveIncludes=decodeDependencies(bytes,{cwd,output}).map(f=>path.resolve(cwd,f));
 const original=path.resolve(source);
 const dependencies=[...new Set([original,...nominal.files,...positiveIncludes])];
 const inputs=dependencies.map(f=>{
  const file=path.resolve(f);
  if(options.has(file))return {file,sha256:sha(options.get(file))};
  const sha256=pch?.inputs.get(file);
  return sha256?{file,sha256}:file===original?proof(file):headerProof(file);
 });
 // For PCH batches keep the hash captured at individual compiler exit.
 // Admission below always re-reads the current object and dependency file.
 const record={identity,source:path.resolve(source),output:path.resolve(output),depfile:metadata.file,inputs,object:pch?.object??proof(output),metadata,positiveIncludes};
 record.observationMs=performance.now()-at;issued.set(record,authority);return record;
}
export function acceptsDiscoveryCompile(record,rule,inputProof=proof){
 if(!record||!issued.get(record)?.ready||rule.kind!=='compile'||rule.compilerCache)return false;
 try{return record.output===path.resolve(rule.output)&&record.depfile===path.resolve(rule.depfile)&&record.source===path.resolve(rule.inputs[0])&&
  record.identity===compileIdentity(rule.argv,rule.directory)&&[record.object,record.metadata].every(p=>proof(p.file).sha256===p.sha256)&&record.inputs.every(p=>inputProof(p.file)?.sha256===p.sha256);
 }catch{return false;}
}
