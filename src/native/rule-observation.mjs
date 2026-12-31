import fs from 'node:fs';
import path from 'node:path';
import {sha} from '../resolver.mjs';
import {responses} from './plan.mjs';
import {decodeDependencies} from './depfile.mjs';

export function commandKey(r,expanded=responses(r.argv.slice(1),r.directory).expanded){
 return sha(JSON.stringify([r.kind,r.directory,r.argv,expanded,r.nativeElfImage??null,r.nativeMergeBin??null,r.windowsVerbatimArguments??false,r.sizePolicy??null]));
}

// Synchronous, after all producers have drained. No observations cross a batch
// admission check, a final asset scan or a request boundary. History stores the
// very bytes whose digest we recorded, including the parsed .d contents.
export function observeRules(plan,stats={reads:0,bytes:0}){
 const seen=new Map(),texts=new Map();
 const outputs=new Set(plan.rules.flatMap(r=>r.depfile?[r.output,r.depfile]:[r.output]));
 function read(file){
  const bytes=fs.readFileSync(file);
  stats.reads++;stats.bytes+=bytes.length;
  const entry={proof:{file,bytes:bytes.length,sha256:sha(bytes)}};
  if(outputs.has(file))entry.bytes=bytes;
  seen.set(file,entry);
  return bytes;
 }
 function snapshot(file){
  if(!seen.has(file))read(file);
  return seen.get(file);
 }
 function responseText(file){
  if(!texts.has(file)){
   const prior=seen.get(file);
   const bytes=prior?.bytes??read(file);
   if(prior&&prior.proof.sha256!==seen.get(file).proof.sha256)throw Error('Response file changed during observation: '+file);
   texts.set(file,bytes.toString('utf8'));
  }
  return texts.get(file);
 }
 return plan.rules.map(r=>{
  const response=responses(r.argv.slice(1),r.directory,new Set(),responseText);
  const dep=r.depfile?snapshot(r.depfile):null;
  const discovered=dep?decodeDependencies(dep.bytes,{cwd:r.directory,output:r.output}).map(f=>path.resolve(r.directory,f)):[];
  const inputs=[...new Set([...r.inputs,...response.files,...discovered])].map(f=>snapshot(f).proof);
  const output=snapshot(r.output);
  return {key:commandKey(r,response.expanded),inputs,proof:output.proof,dependencyMetadata:dep?.proof??null,
   bytes:output.bytes,depBytes:dep?.bytes??null};
 });
}
