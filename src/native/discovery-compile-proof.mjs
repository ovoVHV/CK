import fs from 'node:fs';import path from 'node:path';
import {executable,responses,sha} from './plan.mjs';
import {decodeDependencies} from './depfile.mjs';
import {takeLibraryPchInputProofs} from './library-pch.mjs';

// Issued only by the live discovery caller after a successful compiler exit.
// JSON records and records from a previous request cannot acquire this grant.
const issued=new WeakSet();
const proof=file=>({file:path.resolve(file),sha256:sha(fs.readFileSync(file))});
function commandIdentity(argv,cwd,expanded){return sha(JSON.stringify([executable(argv[0]),path.resolve(cwd),expanded]));}
export function compileIdentity(argv,cwd){return commandIdentity(argv,cwd,responses(argv.slice(1),cwd).expanded);}
export function observeDiscoveryCompile({argv,actualArgv=argv,pchGrant=null,cwd,source,output,depfile,identity}){
 const at=performance.now();
 // Keep the exact response bytes used to expand this command. Do not
 // reuse this observation at admission, or across compiler invocations.
 const options=new Map();
 const nominal=responses(argv.slice(1),cwd,new Set(),file=>{
  if(!options.has(file))options.set(file,fs.readFileSync(file));
  return options.get(file).toString('utf8');
 });
 if(commandIdentity(argv,cwd,nominal.expanded)!==identity)return null;
 let observedHeaders=null;
 if(actualArgv!==argv&&compileIdentity(actualArgv,cwd)!==identity){
  observedHeaders=takeLibraryPchInputProofs(pchGrant,argv,actualArgv,cwd);
  if(!observedHeaders)return null;
 }
 const bytes=fs.readFileSync(depfile);
 const positiveIncludes=decodeDependencies(bytes,{cwd,output}).map(f=>path.resolve(cwd,f));
 const dependencies=[...new Set([source,...nominal.files,...positiveIncludes])];
 const inputs=dependencies.map(f=>{
  const file=path.resolve(f);
  if(options.has(file))return {file,sha256:sha(options.get(file))};
  const sha256=observedHeaders?.get(file);
  return sha256?{file,sha256}:proof(file);
 });
 const metadata={file:path.resolve(depfile),sha256:sha(bytes)};
 const record={identity,source:path.resolve(source),output:path.resolve(output),depfile:metadata.file,inputs,object:proof(output),metadata,positiveIncludes};
 record.observationMs=performance.now()-at;issued.add(record);return record;
}
export function acceptsDiscoveryCompile(record,rule,inputProof=proof){
 if(!record||!issued.has(record)||rule.kind!=='compile'||rule.compilerCache)return false;
 try{return record.output===path.resolve(rule.output)&&record.depfile===path.resolve(rule.depfile)&&record.source===path.resolve(rule.inputs[0])&&
  record.identity===compileIdentity(rule.argv,rule.directory)&&[record.object,record.metadata].every(p=>proof(p.file).sha256===p.sha256)&&record.inputs.every(p=>inputProof(p.file)?.sha256===p.sha256);
 }catch{return false;}
}
