import {reportActivity} from './build-activity.mjs';
import {checkedBuildPath} from './paths.mjs';
// Isolated T1 session scheduler. Disk metadata never creates authority.
import fs from 'node:fs';import path from 'node:path';
import {constants as zlib,zstdCompressSync,zstdDecompressSync} from 'node:zlib';
import {sha} from './resolver.mjs';import {asyncRun} from './discovery.mjs';
import {emitGraph,writeChanged} from './native/plan.mjs';
import {commandKey,observeRules} from './native/rule-observation.mjs';
export {commandKey};
import {acceptsDiscoveryCompile} from './native/discovery-compile-proof.mjs';
import {executeBatch,supportsDirectRule} from './direct-executor.mjs';
export const proof=f=>{const b=fs.readFileSync(f);return {file:f,bytes:b.length,sha256:sha(b)};};
function memoProof(){const memo=new Map();return f=>{if(!memo.has(f)){try{memo.set(f,proof(f));}catch{memo.set(f,null);}}return memo.get(f);};}
function remove(c,file){const base=path.resolve(c.workspace,'build'),f=path.resolve(file),rel=path.relative(base,f);if(!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('Outside F isolated build');checkedBuildPath(c,f);if(fs.existsSync(f))fs.unlinkSync(f);}
const stages=[['pch'],['compile'],['archive'],['link'],['image','metadata']];

// Only the standalone CSV conversion can run beside the linker. Unknown
// recipes keep the original barriers, as do all ELF consumers and merge.
export function independentPartitions(c,plan){
 if(plan.props?.['build.arch']?.toLowerCase()!=='esp32'||(c.jobs??8)<2||
    c.features?.coldScheduling===false||c.features?.directExecution===false||
    c.directExecutionReference||c.coldPipelineReference||c.nativeImageReference)return null;
 const links=plan.rules.filter(r=>r.kind==='link');
 const parts=plan.rules.filter(r=>r.name==='partitions');
 if(links.length!==1||parts.length!==1||!supportsDirectRule(links[0]))return null;
 const [part]=parts,argv=part.argv;
 if(part.kind!=='image'||!supportsDirectRule(part)||part.inputs.length!==1||
    argv.length!==4||path.basename(argv[0]).toLowerCase()!=='gen_esp32part.exe'||argv[1]!=='-q')return null;
 const csv=path.join(plan.build,'partitions.csv'),bin=path.join(plan.build,'sketch.ino.partitions.bin');
 if(path.resolve(part.directory,argv[2])!==csv||path.resolve(part.directory,part.inputs[0])!==csv||
    path.resolve(part.directory,argv[3])!==bin||part.output!==bin||
    plan.rules.some(r=>r.output===csv||(r!==part&&r.output===bin))||
    links[0].inputs.some(input=>path.resolve(links[0].directory,input)===bin))return null;
 return part;
}
const executeDecision={pch:'Compile',compile:'Compile',archive:'Rebuild',link:'Link',image:'Generate',metadata:'Generate'};
export function packHistory(row){
 if(row.bytes.length<262144)return row;
 const bytes=zstdCompressSync(row.bytes,{params:{[zlib.ZSTD_c_compressionLevel]:1}});
 return bytes.length<row.bytes.length*0.9?{...row,bytes,compressed:true}:row;
}
export function verifiedHistory(row){
 try{
  const bytes=row.compressed?zstdDecompressSync(row.bytes,{maxOutputLength:row.proof.bytes}):row.bytes;
  if(bytes.length!==row.proof.bytes||sha(bytes)!==row.proof.sha256||row.depBytes&&sha(row.depBytes)!==row.dependencyMetadata.sha256)return null;
  return {...row,bytes};
 }catch{return null;}
}
export class NativeScheduler {
 #history=new Map();#retained=new Map();#historyOrder=[];#historyBytes=0;#capacity;
 constructor({historyBytes=128*1024*1024}={}){this.#capacity=historyBytes;}
 reset(){this.#history.clear();this.#retained.clear();this.#historyOrder=[];this.#historyBytes=0;}
 async execute(c,plan,identity,{restore=true,hot=null,restoreCore=null,produced=new Map()}={}){
  const decisions=[],steps=[],timings=[],batchTimings=[],runs=[],pending=[];let invocations=0;
  const historyKey=key=>sha(JSON.stringify([identity.context,identity.assets,identity.namespace,key]));
  const retentionKey=key=>sha(JSON.stringify([identity.context,identity.fixedAssets,identity.namespace,key]));
  // Only the native Core archive and its exact members have a second
  // retention scope. Never apply it to history, sketch, libraries or link.
  const archive=plan.rules.find(r=>r.name==='core-archive'&&r.kind==='archive');
  const coreOutputs=new Set(archive?.inputs??[]);
  const coreScope=r=>identity.coreKey&&(r===archive||(r.kind==='compile'&&coreOutputs.has(r.output)))?identity.coreKey:null;
  // A stage is a topological batch. Completed outputs are fixed file inputs of
  // the next batch. Only content-qualified tasks may be omitted from Ninja.
  const partition=independentPartitions(c,plan);
  for(const stageKinds of stages){const remaining=plan.rules.filter(r=>stageKinds.includes(r===partition?'link':r.kind));
   while(remaining.length){const batch=remaining.filter(r=>!r.inputs.some(f=>remaining.some(other=>other!==r&&other.output===f)));if(!batch.length)throw Error('Task cycle');const get=memoProof(),dirty=[];
    const restored=restoreCore&&stageKinds[0]==='compile'?await restoreCore(batch,get):null;
    for(const r of batch){
     // Share fresh content observations only within this topological batch,
     // just as retained-object admission already does below. Output and .d
     // proofs remain individual; the request still rechecks all assets after
     // execution before committing any new authority.
     if(restored?.has(r)&&coreOutputs.has(r.output)){
      decisions.push({task:'compile',output:r.output,decision:'Restore',reason:'verified-restart-core',actualWrites:2,outputWritten:true,dependencyMetadataWritten:true});
      continue;
     }
     if(acceptsDiscoveryCompile(produced.get(r.output),r,c.features?.batchInputProof===false?undefined:get)){decisions.push({task:r.kind,output:r.output,decision:produced.get(r.output).producer==='sketch-pipeline'?'UsePipelinedObject':'UseDiscoveryObject',reason:'same-request-compiler-result-with-final-inputs',actualWrites:0});continue;}
     const key=commandKey(r),prior=this.#retained.get(r.output),current=get(r.output),matches=x=>x&&x.inputs.every(p=>get(p.file)?.sha256===p.sha256);
     const scopeMatch=prior&&(prior.retentionKey===retentionKey(key)||
       (identity.coreTransition&&prior.coreKey&&prior.coreKey===coreScope(r)));
     const validPrior=scopeMatch&&prior.key===key&&matches(prior),metadataOk=x=>!r.depfile||get(r.depfile)?.sha256===x.dependencyMetadata?.sha256;
     let reason=!current?'output-missing':!prior?'no-session-authority':!validPrior?'input-or-command-changed':prior.proof.sha256!==current.sha256?'output-content-changed':!metadataOk(prior)?'dependency-metadata-changed':null;
     if(!reason){decisions.push({task:r.kind,output:r.output,decision:'Reuse',reason:'session-observed-content',actualWrites:0});}
     else {let old=null;if(restore)for(const x of this.#history.get(historyKey(key))??[]){if(matches(x)&&(old=verifiedHistory(x)))break;}
      if(old){const wrote=writeChanged(r.output,old.bytes);const depWrote=r.depfile?writeChanged(r.depfile,old.depBytes):false;decisions.push({task:r.kind,output:r.output,decision:'Restore',reason,version:old.version,sha256:old.proof.sha256,actualWrites:Number(wrote)+Number(depWrote),outputWritten:wrote,dependencyMetadataWritten:depWrote});}
      else {remove(c,r.output);dirty.push(r);decisions.push({task:r.kind,output:r.output,decision:executeDecision[r.kind],reason});}
     }
    }
    if(dirty.length){
     const kinds=[...new Set(dirty.map(r=>r.kind))];
     const stage=kinds.includes('link')&&kinds.includes('image')?'链接固件与生成分区表':{pch:'预编译头',compile:'对象编译',archive:'静态归档',link:'链接固件',image:'生成镜像',metadata:'产物元数据'}[kinds[0]];reportActivity(c,`${stage}：开始 ${dirty.length} 项任务`);let completed=0;const taskDone=r=>reportActivity(c,`${stage}：完成 ${++completed}/${dirty.length} · ${path.basename(r.output)}`);

     const direct=c.features?.directExecution!==false&&!c.directExecutionReference&&['avr','esp32'].includes(plan.props['build.arch']?.toLowerCase())&&dirty.every(supportsDirectRule);
     if(direct){
      const accelerated=hot?.adapt?.(dirty);
      const result=await executeBatch(accelerated?.actual??dirty,c.jobs??8,{onComplete:taskDone});
      accelerated?.finish();
      runs.push({executor:'direct',code:0,elapsedMs:result.elapsedMs,tasks:result.results});batchTimings.push({kinds,tasks:dirty.length,executor:'direct',elapsedMs:result.elapsedMs});
      if(result.results.length!==dirty.length)throw Error('Scheduled/observed task count mismatch');
      for(const [i,r]of dirty.entries()){const {stdout,stderr,...timing}=result.results[i];timings.push(timing);steps.push({kind:r.kind.toUpperCase(),output:path.basename(r.output)});}
     }else{const stagePlan={...plan,rules:dirty,finalOutputs:dirty.map(r=>r.output)},ninja=emitGraph(stagePlan),start=Date.now();let pendingOutput='';const onStdout=text=>{pendingOutput+=text;let end;while((end=pendingOutput.indexOf('\n'))>=0){const line=pendingOutput.slice(0,end).trim();pendingOutput=pendingOutput.slice(end+1);if(/^\[\d+\/\d+\] /.test(line))reportActivity(c,`${stage}：${line}`);}if(pendingOutput.length>8192)pendingOutput=pendingOutput.slice(-8192);};const run=await asyncRun([c.ninja,'-C',plan.build,'-f',ninja,'-j',String(c.jobs??8),'-d','keepdepfile'],c.sysroot,{onStdout});invocations++;runs.push(run);batchTimings.push({kinds,tasks:dirty.length,executor:'ninja',elapsedMs:run.elapsedMs});if(run.code)throw Error(run.stderr+run.stdout);const actual=[...run.stdout.matchAll(/^\[\d+\/\d+\] (\S+) (.+)$/gm)].map(m=>({kind:m[1],output:m[2]}));if(actual.length!==dirty.length)throw Error('Scheduled/observed task count mismatch');steps.push(...actual);for(const r of dirty){const f=path.join(plan.graph,'timings',r.name+'.json');if(!fs.existsSync(f)||fs.statSync(f).mtimeMs<start-2)throw Error('Missing executor result');timings.push({rule:r.name,kind:r.kind,...JSON.parse(fs.readFileSync(f,'utf8'))});}}
    }
    for(const r of batch)remaining.splice(remaining.indexOf(r),1);
   }
  }
  // Prepare receipts only. The caller commits them after final source/asset
  // checks and artifact observation. Failed requests cannot publish authority.
  reportActivity(c,'收据验证：正在核对实际任务输出和依赖内容');
  const t=performance.now(),observation={optimize:false,singleRead:true,reads:0,bytes:0};
  const records=observeRules(plan,observation);
  for(const [i,r] of plan.rules.entries()){
   const record=records[i],{key,inputs,dependencyMetadata,proof}=record,history=historyKey(key);
   pending.push({...record,output:r.output,kind:r.kind,historyKey:history,retentionKey:retentionKey(key),
    coreKey:coreScope(r),version:sha(JSON.stringify([history,inputs,dependencyMetadata,proof.sha256]))});
  }
  let committed=false;return {decisions,steps,timings,batchTimings,runs,invocations,observation,bytesFor:file=>pending.find(x=>x.output===file)?.bytes,observationMs:performance.now()-t,records:pending.map(({bytes,depBytes,...x})=>x),commit:()=>{if(committed)throw Error('Duplicate commit');for(const x of pending){const {bytes,depBytes,...proofOnly}=x;this.#retained.set(x.output,proofOnly);if(restore){const rows=this.#history.get(x.historyKey)??[];if(!rows.some(r=>r.version===x.version)){const stored=packHistory(x);rows.push(stored);this.#historyOrder.push(stored);this.#historyBytes+=stored.bytes.length+(depBytes?.length??0);}this.#history.set(x.historyKey,rows);}}
   // Cache capacity affects performance only. Eviction removes authority and
   // causes normal execution on a miss; it never substitutes weaker identity.
   while(this.#historyBytes>this.#capacity&&this.#historyOrder.length){const x=this.#historyOrder.shift(),rows=this.#history.get(x.historyKey);const rest=rows.filter(r=>r.version!==x.version);if(rest.length)this.#history.set(x.historyKey,rest);else this.#history.delete(x.historyKey);this.#historyBytes-=x.bytes.length+(x.depBytes?.length??0);}observation.historyBytes=this.#historyBytes;observation.historyCapacityBytes=this.#capacity;committed=true;}};
 }
}

