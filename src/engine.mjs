import {reportActivity} from './build-activity.mjs';
import {withBuildDiagnostics,currentWarningCount,buildResourceEvidence} from './build-resource-evidence.mjs';
import {ENGINE_VERSION,CACHE_SCHEMA,artifactsFor} from './version.mjs';
import {targetAssetRoots,propertiesCovered} from './targets.mjs';
import {validateAssets,validateSummary,verifyRepeat,outputSummary} from './asset-engine.mjs';
import {buildValidation} from './avr-repeat-validation.mjs';
import {NativeScheduler} from './scheduler.mjs';
import {avrProperties} from './avr-properties.mjs';
import {esp32Properties} from './esp32-properties.mjs';
import {isResourceExhaustion,attachFallbackAttempt} from './build-failures.mjs';
import {observeNoOpTree,proveNoOp} from './noop.mjs';
import {restartCore} from './native/restart-core.mjs';
import {sessionPch} from './native/session-pch.mjs';
import {projectReplay,sketchDiscovery} from './native/project-rediscovery.mjs';
import {sketchSnapshot,mirrorMembers} from './sketch-files.mjs';
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {randomUUID} from 'node:crypto';
import {read,write,sha,buildIndex} from './resolver.mjs';
import {run,asyncRun,baseArgs,properties,officialLibraries,prepare,discover,compilationDatabase,frontendObject,artifactNames,NeedsOfficial,clearBuild} from './discovery.mjs';
import {createPlan,emitGraph,writeChanged,responses} from './native/plan.mjs';
import {generateSketch,discoveryProfile,NeedsOfficialFrontend} from './native/frontend.mjs';
import {readNativeDependencies} from './native/depfile.mjs';
import {compileIdentity,observeDiscoveryCompile} from './native/discovery-compile-proof.mjs';
import {fingerprint,bodyContract} from './source-contract.mjs';
import {requestScope} from './qualification.mjs';import {captureTemplate,replayTemplate} from './frontend.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const norm=s=>s.replace(/^\uFEFF/,'').replaceAll('\r\n','\n');
export function roots(c){const metadata=fs.readdirSync(c.sysroot).filter(n=>/^package.*\.json$/.test(n)||n==='inventory.yaml').sort().map(n=>path.join(c.sysroot,n));return [...new Set([...c.assetRoots,...targetAssetRoots(c.sysroot,c.fqbn),...metadata,...(c.collections??[]),...(c.explicitLibraries??[])])];}
const envKeys=['SOURCE_DATE_EPOCH','TZ','PATH','ComSpec','CPATH','C_INCLUDE_PATH','CPLUS_INCLUDE_PATH','GCC_EXEC_PREFIX','LIBRARY_PATH','COMPILER_PATH','GCC_COMPARE_DEBUG'];
const context=c=>JSON.stringify([ENGINE_VERSION,CACHE_SCHEMA,c.features,c.workspace,c.sketchDir,c.fqbn,c.buildSignature,c.buildProperties,c.collections,c.explicitLibraries,c.userLibraries,Object.fromEntries(envKeys.map(k=>[k,process.env[k]??null])),c.pchDiagnostics??false]);
// The host signature includes the explicit library list. Core commands use
// only Core/variant search paths. Both validators walk roots in order, with
// explicit libraries appended last. Keep the complete base tree (even when
// a supplied library overlaps a platform root), never subtract path prefixes.
function coreProof(c,before,baseRoots,names){
 if(!baseRoots.length||!Array.isArray(before.rows)||!Array.isArray(before.roots))return null;
 const base=baseRoots.map(p=>path.resolve(p));
 if(!base.every((p,i)=>p===before.roots[i]))return null;
 let end=before.rows.length;
 // Walk backwards so that a nested root also present in an earlier tree
 // cannot truncate the platform manifest. Unknown layouts fail closed.
 for(let i=before.roots.length-1;i>=base.length;i--){
  while(end>0&&before.rows[end-1][0]!==before.roots[i])end--;
  end--;
  if(end<=0||before.rows[end][1]!=='directory')return null;
 }
 const scope=context({...c,buildSignature:null,explicitLibraries:[]});
 const digest=end===before.rows.length?before.sha256:sha(JSON.stringify([base,before.rows.slice(0,end)]));
 return sha(JSON.stringify([scope,c.sysroot,c.sourceDateEpoch,names,digest]));
}
const statProof=f=>{const b=fs.readFileSync(f);return {file:f,bytes:b.length,sha256:sha(b)};};
const existingProof=f=>{try{return statProof(f);}catch{return null;}};
function ruleInputs(rule){const all=[...rule.inputs,...responses(rule.argv.slice(1),rule.directory).files];if(rule.depfile&&fs.existsSync(rule.depfile))all.push(...readNativeDependencies(rule.depfile,rule.directory,rule.output).map(f=>path.resolve(rule.directory,f)));return [...new Set(all)].map(statProof);}
function ruleKey(rule){return sha(JSON.stringify([rule.kind,rule.argv,rule.directory,responses(rule.argv.slice(1),rule.directory).expanded]));}
function restoreDerived(c,plan){const repairs=[];function set(file,bytes){if(writeChanged(file,bytes))repairs.push({file,reason:'reconstructed-from-qualified-recipe-or-validated-asset'});}
 set(path.join(plan.graph,'core-file-options.rsp'),'-DARDUINO_CORE_BUILD\n');set(path.join(plan.graph,'normal-file-options.rsp'),'');set(path.join(plan.build,'build_opt.h'),'');set(path.join(plan.build,'file_opts'),'');set(path.join(plan.build,'compile_commands.json'),JSON.stringify(plan.db,null,2)+'\n');
 for(const r of plan.rules.filter(r=>r.kind==='pch'))set(r.inputs[0],fs.readFileSync(path.join(plan.props['build.core.path'],'Arduino.h')));return repairs;}
export class BuildSession {
 #scheduler;#state=null;#graphs=new Map();id=randomUUID();
 constructor({historyBytes=128*1024*1024}={}){this.#scheduler=new NativeScheduler({historyBytes});}
 reset(){this.#scheduler.reset();this.#graphs.clear();this.#state=null;this.id=randomUUID();}
 async build(c,options={}){return withBuildDiagnostics(()=>this.buildObserved(c,options));}
 async buildObserved(c,{label='run',mode='auto',frontendReplay=true,linkHistory=true,objectRestore=true,noOpFastPath=true}={}){
 const at=performance.now(),sourceFile=path.join(c.sketchDir,'sketch.ino'),source=norm(fs.readFileSync(sourceFile,'utf8')),receipt={label,startedUnixMs:Date.now(),sessionId:this.id,success:false,phases:{},steps:[],productAuthorized:false,continuousNamespaceProof:false,diskGraphAuthority:false,mode};
 const validation=buildValidation(c,this.#state?.source===source && noOpFastPath && c.features.noOpFastPath && mode!=='official',!!this.#state);
 if(validation!==c.validation)c={...c,validation};
 const activity=message=>reportActivity(c,message);
 receipt.executionJobs=c.jobs??8;activity('资产校验：开始完整输入内容验证');
 let state=this.#state,p,d,front,plan,template,bootResult=null,fullFrontend=false,frontendReady=false,provisionalIncludes=null;
 const sameContext=state?.context===context(c),members=sketchSnapshot(c.sketchDir),names=JSON.stringify(members.names);
 // One immutable request snapshot feeds all native frontend stages. Before
 // committing the build, unchanged() still reads the whole project again.
 const project={source,members};
 let earlyHot=null,restart=null;
 const sameMembers=state?.memberIdentity===members.identity&&!members.other.length;
 const baseRoots=roots({...c,explicitLibraries:[]});
 const inputs=[...new Set([...baseRoots,...(c.explicitLibraries??[])])];
 let bundle=null;
 const bundledRepeat=c.fqbn.startsWith('arduino:avr:')?c.features.avrRepeatValidation!==false:
    c.fqbn.startsWith('esp32:esp32:')&&c.features.esp32RepeatValidation!==false;
 if(state?.outputIdentity&&sameContext&&sameMembers&&state.source===source&&bundledRepeat
    &&noOpFastPath&&c.features.noOpFastPath&&!c.validationReference
    &&mode!=='official'&&c.validation?.mode==='rust'){
  const tools=targetAssetRoots(c.sysroot,c.fqbn).filter(root=>path.basename(path.dirname(root))==='tools');
  bundle=verifyRepeat(inputs,[state.plan.build,state.plan.graph],state.assetSha256,state.outputIdentity,c.validation,tools);
  if(bundle&&JSON.stringify(inputs)!==JSON.stringify(roots(c)))throw Error('Asset roots changed during No-Op build');
 }
 let before=bundle?.before??validateAssets(inputs,c.validation??{mode:'node'});receipt.phases.inputValidationMs=before.elapsedMs;receipt.assetProof={...before,rows:undefined};
 const buildPlan=()=>{const gt=performance.now();try{if(!propertiesCovered(p,before.roots))throw Error('Expanded tool/platform paths outside complete asset proof');plan=createPlan({...c,objectCache:false,pipeCompilation:false,discoveryHistory:false},front);}catch(e){e.code='NOT_QUALIFIED';e.fallbackSafe=true;throw e;}receipt.phases.graphMs=performance.now()-gt;};
 const coldFrontend=discovered=>{
  activity('原型处理：正在运行 Sketch 前端');
  receipt.derivedRepairs=restoreDerived(c,plan);const ft=performance.now(),g=generateSketch(c,plan,discovered.sketchPreprocess,project);discovered.sketchPreprocess=null;
  receipt.frontend={replayed:false,reason:'real-frontend-required'};receipt.prototypePreprocessReused=g.preprocessReused;receipt.generatedWritten=writeChanged(g.generated,g.code);
  template=captureTemplate(source,g.code,g.preprocessedText);receipt.phases.prototypeMs=performance.now()-ft;frontendReady=true;
 };
 const sameAssets=state?.assetSha256===before.sha256;
 const coreKey=sameContext&&sameAssets&&state.memberNames===names?state.coreKey:coreProof(c,before,baseRoots,names);
 const libraries=JSON.stringify(c.explicitLibraries??[]);
 const libraryChange=!!state&&state.libraries!==libraries;
 const canDeferCore=(c.deferCoreOnRediscovery??c.features?.deferCoreOnRediscovery)!==false
   &&!!state&&sameMembers&&!state.official&&mode!=='official';
 const coreTransition=!!(libraryChange&&canDeferCore&&coreKey&&coreKey===state.coreKey);
 if(libraryChange)receipt.libraryChange={previous:JSON.parse(state.libraries).length,current:c.explicitLibraries?.length??0};
 let directives,sourceContractError,extended=false;try{({key:directives,extended}=discoveryProfile(source));}catch(e){sourceContractError=String(e.message);}
 receipt.sourceEligibility={eligible:!!directives,extended,reason:sourceContractError??'supported-sketch-directives-and-syntax'};
 const unchanged=()=>{const now=sketchSnapshot(c.sketchDir);return now.identity===members.identity&&JSON.stringify(now.other)===JSON.stringify(members.other)&&norm(fs.readFileSync(sourceFile,'utf8'))===source;};
 receipt.projectFiles=members.files.map(({name,digest})=>({name,sha256:digest}));
 const keepGraphs=mode!=='official'&&objectRestore&&linkHistory&&frontendReplay&&c.features.sessionHistory&&c.historyBytes!==0;
 // A graph restored from history is deliberately missing live cache grants.
 // Only the active session can authorize a header with this same namespace.
 const priorHot=keepGraphs&&sameContext&&sameAssets&&state.memberNames===names?state.hot:null;
 if(!keepGraphs||!sameMembers||state?.official||(!coreTransition&&(!sameContext||!sameAssets)))this.#graphs.clear();
 const graphKey=keepGraphs&&directives&&!members.other.length?sha(JSON.stringify([context(c),before.sha256,members.identity,names,source])):null;
 const activeGraph=mode!=='official'&&sameContext&&sameAssets&&directives&&directives===state.directives&&sameMembers&&!state.official;
 // A historical graph still requires the *full* current context, asset
 // manifest, project members and source to match its original graphKey.
 const historic=!activeGraph&&graphKey?this.#graphs.get(graphKey):null;
 const graphAllowed=activeGraph||!!historic;
 receipt.graphReuse={hit:!!graphAllowed,reason:historic?'live-session-exact-graph-history':activeGraph?'live-session-input-proof':!state?'no-live-authority':!sameContext?'build-context-changed':!sameAssets?'asset-or-namespace-changed':!directives?'source-contract-not-supported':'source-discovery-contract-changed'};
 try{
  if(c.features.noOpFastPath&&noOpFastPath&&mode!=='official'&&sameContext&&sameAssets&&sameMembers&&state.source===source){
   activity('相同源码：正在验证已有构建输出');
   const candidate=proveNoOp(state,state.plan,c.validation,bundle?.output);receipt.noOpFastPath=candidate;
   receipt.phases.noOpOutputValidationMs=candidate.elapsedMs??0;
   if(candidate.hit){
    receipt.graphReuse={hit:true,reason:'live-session-input-proof'};
    activity('资产复核：确认完整输入内容一致');const after=bundle?.after??validateAssets(roots(c),c.validation);receipt.phases.postValidationMs=after.elapsedMs;
    if(bundle)receipt.noOpFastPath.validationTransport=bundle.after.reusedBytes>0?'single-process-pinned-tools':'single-process-three-full-scans';
    if(before.sha256!==after.sha256||!unchanged())throw Error('Input changed during No-Op build');
    const previous=state.lastReceipt;
    receipt.resources=previous.resources;
    Object.assign(receipt,{success:true,artifacts:candidate.artifacts,postAssetProof:{...after,rows:undefined},objects:previous.objects,pch:previous.pch,generatedSha256:previous.generatedSha256,compileDatabase:previous.compileDatabase,selectedLibraries:previous.selectedLibraries,sketchCommand:previous.sketchCommand,sourceSha256:sha(source),fqbn:c.fqbn,officialFrontendInvoked:false,compilerInvoked:false,ninjaInvocations:0,frontendMode:'session-identical-transform',frontend:{replayed:true,reason:'identical-validated-source'},generatedWritten:false,derivedRepairs:[],restoredObjects:[],linkHistory:{hit:false},stageTimings:[],batchTimings:[],observation:{optimize:false,noop:true,reads:candidate.proof.files,bytes:candidate.proof.bytes},counts:Object.fromEntries(Object.keys(previous.counts).map(k=>[k,k==='ObjectRetained'?previous.objects.length:0])),taskDecisions:previous.taskDecisions.map(d=>({...d,decision:d.task==='frontend'?'Replay':'Reuse',reason:'full-content-noop-proof',actualWrites:0}))});
    receipt.phases.executeMs=0;receipt.phases.ruleObservationMs=0;receipt.phases.prototypeMs=0;
    receipt.wallMs=performance.now()-at;write(path.join(c.evidence,label+'.receipt.json'),receipt);return receipt;
   }
   if(bundle)throw Error('Output changed after full repeat verification');
  }
  if(graphAllowed){if(historic)state=historic;activity('依赖发现：复用已验证的会话发现图');mirrorMembers(c,members);p=state.p;d=state.d;front=state.front;plan=state.plan;}
  else {
   const q=requestScope(c);let useOfficial=mode==='official'||!c.features.independentDiscovery||!q.qualified||!directives;
   if(useOfficial)receipt.officialReason=mode==='official'?'explicit-official-request':!c.features.independentDiscovery?'independent-discovery-disabled':!q.qualified?q.reason:sourceContractError;
   if(useOfficial){activity('官方前端：正在解析板卡、库及 Sketch');clearBuild(c);const t=performance.now(),r=await asyncRun([...baseArgs(c),'--only-compilation-database','--verbose','--json','--clean',c.sketchDir],c.sysroot);receipt.phases.officialFrontendMs=performance.now()-t;write(path.join(c.evidence,label+'.official.json'),r);if(r.code)throw Error(r.stderr+r.stdout.slice(-2000));front=JSON.parse(r.stdout);p=properties(front);d={selected:officialLibraries(front),probes:[],decisions:[]};fullFrontend=true;receipt.discoveryMode='official';state=null;}
   else {activity('板卡配置：正在解析实际参数和库候选');if(!state||(!sameContext&&!coreTransition)||state.memberNames!==names||state.official)clearBuild(c);const t=performance.now();const esp32=c.fqbn.startsWith('esp32:esp32:');
    const expanded=(esp32?c.features.esp32Properties!==false&&!c.esp32PropertiesReference:c.features.avrProperties!==false&&!c.avrPropertiesReference)?(esp32?esp32Properties(c):avrProperties(c)):{hit:false,reason:'reference-or-feature-disabled'};
    if(expanded.hit)p=expanded.properties;else{const r=run([...baseArgs(c),'--show-properties=expanded','--json',c.sketchDir],{cwd:c.sysroot});const info=JSON.parse(r.stdout);if(info.compiler_out||info.builder_result.used_libraries?.length)throw Error('Property bootstrap performed discovery');p=properties(info);}
    receipt.propertyExpansion={native:expanded.hit,reason:expanded.reason,coreVersion:path.basename(p['runtime.platform.path'])};receipt.phases.propertiesMs=performance.now()-t;
    let prepareBoot;
    const deferBoot=esp32&&c.features.coldScheduling!==false&&(c.jobs??8)>=4&&!c.nativeImageReference&&!c.coldPipelineReference
     ?work=>{prepareBoot=async()=>{bootResult=await work();};}:undefined;
    const prepAt=performance.now();bootResult=prepare(c,p,{before,deferBoot,prior:sameAssets&&sameContext&&!members.other.length&&!state?.official?state?.bootResult:null});receipt.phases.prepareMs=performance.now()-prepAt;
    const indexAt=performance.now(),index=buildIndex([{dir:path.join(p['runtime.platform.path'],'libraries'),location:'platform'},{dir:c.userLibraries,location:'user'},...(c.collections??[]).map(dir=>({dir,location:'user'})),...(c.explicitLibraries??[]).map(dir=>({dir,location:'unmanaged',single:true}))]);if(index.diagnostics.length)throw new NeedsOfficial('Index diagnostics');receipt.phases.indexMs=performance.now()-indexAt;
    const rediscover=state&&sameAssets&&sameContext&&state.memberNames===names&&!sameMembers;
    const replayPlan=rediscover&&frontendReplay&&!c.discoveryCompileReference&&!c.pchDiagnostics&&c.features.coldScheduling!==false
     ?projectReplay(state,members,source,index):null;
    const {unchangedUnits,verifiedProbes}=replayPlan??{};
    if(!state&&keepGraphs&&!members.other.length&&c.restartCoreRoot){
     restart=restartCore(c,before,context,names);
     if(restart)receipt.restartCore=restart.stats;
    }
    const deferCore=!!restart?.defer||coreTransition||(canDeferCore&&sameContext&&sameAssets&&state.memberNames===names);
    receipt.deferredCoreAdmission=deferCore;
    activity('依赖发现：开始 GCC 探测和并行编译');const dt=performance.now();d=await discover(rediscover?{...c,discoveryCompileReference:true}:c,p,index,{assetRows:before.rows,prepareBoot,deferCore,unchangedUnits,verifiedProbes,compileChanged:!!unchangedUnits&&!state.d.selected.length,sketchPrefix:unchangedUnits?state.sketchTrace.prefix:null,project,onSketchReady:rediscover||members.units.length||c.discoveryCompileReference||c.coldPipelineReference||c.pchDiagnostics?undefined:async(discovered,pool)=>{
     provisionalIncludes=discovered.includes.join('\0');compilationDatabase(c,p,discovered,members);front=frontendObject(p,discovered.selected);buildPlan();coldFrontend(discovered);
     const sketch=plan.rules.find(r=>r.kind==='compile'&&r.inputs[0]===path.join(plan.build,'sketch/sketch.ino.cpp'));
     // PCH-dependent recipes keep the ordinary PCH-before-Sketch scheduler.
     if(sketch.inputs.length!==1||plan.rules.some(r=>r.kind==='pch'))return;
     const queuedAt=performance.now(),sketchJob=pool.run(c.discoveryBatchReference!==false?0:-1,async()=>{
      activity('编译 Sketch：开始 sketch.ino.cpp');const start=performance.now(),identity=compileIdentity(sketch.argv,sketch.directory),r=await asyncRun(sketch.argv,sketch.directory);
      activity('编译 Sketch：'+(r.code===0?'完成':'失败')+' sketch.ino.cpp');
      receipt.coldPipeline={sketchStartedMs:start-dt,sketchFinishedMs:performance.now()-dt,queueMs:start-queuedAt,processMs:r.elapsedMs};
      receipt.coldPipeline.compiled=1;receipt.coldPipeline.exitCode=r.code;
      if(r.code!==0)return; // Final dependency closure may still change the command; scheduler decides.
      const record=observeDiscoveryCompile({argv:sketch.argv,cwd:sketch.directory,source:sketch.inputs[0],output:sketch.output,depfile:sketch.depfile,identity});
      if(record){record.producer='sketch-pipeline';discovered.compiledObjects.set(sketch.output,record);}
      receipt.coldPipeline.compiled=1;
     });
     // With a deferred Core we can warm the next edit's PCH while the
     // sketch compiles. Give library work priority; never use this PCH
     // for the current build or after a change in final include order.
     const overlapWarmup=deferCore&&discovered.selected.length>0&&discovered.timings.workers>=4&&
      plan.db.length-plan.coreObjects<discovered.timings.workers;
     if(keepGraphs&&!state&&(!discovered.selected.length||overlapWarmup))earlyHot=sessionPch(c,plan,before,null,true,
      (argv,cwd)=>pool.run(overlapWarmup?2:0,()=>asyncRun(argv,cwd)));
     await sketchJob;
     if(!overlapWarmup)await earlyHot?.pending;
    }});receipt.phases.discoveryMs=performance.now()-dt;
    if(bootResult)receipt.bootloaderPreparation={reused:bootResult.reused,sha256:bootResult.sha256,parallelMs:bootResult.reused?undefined:bootResult.parallelMs};
    receipt.coldDiscovery=d.timings;receipt.libraryPch=d.libraryPch??[];write(path.join(c.evidence,label+'.discovery.json'),d);write(path.join(c.evidence,label+'.index.json'),index);if(provisionalIncludes!==null&&provisionalIncludes!==d.includes.join('\0')){
    if(earlyHot){
     await earlyHot.pending;
     receipt.discardedSessionPch=earlyHot.stats.started;
     earlyHot=null;
    }
    plan=null;frontendReady=false;template=null;if(receipt.coldPipeline)receipt.coldPipeline.invalidatedByFinalDiscovery=true;}compilationDatabase(c,p,d,members);front=frontendObject(p,d.selected);receipt.discoveryMode='independent';
   }
   if(!plan)buildPlan();
  }
  const qualifiedPlan=plan;
  if(plan.rules.some(r=>r.kind==='link'&&r.compactMap))receipt.compactLinkMap=true;
  // Diagnostic-only request: do not inject -H into Arduino's discovery probes.
  // Keep the actual command and the diagnostic context in session identity.
  if(c.pchDiagnostics){plan=structuredClone(plan);const sketch=plan.rules.find(r=>r.kind==='compile'&&r.inputs[0]===path.join(plan.build,'sketch/sketch.ino.cpp'));if(!sketch.argv.includes('-H'))sketch.argv.push('-H');receipt.pchDiagnostics=true;}
  receipt.derivedRepairs=restoreDerived(c,plan);const ft=performance.now();let generated=path.join(plan.build,'sketch/sketch.ino.cpp');
  if(!fullFrontend&&!frontendReady){activity('原型处理：检查可复用转换并生成 CPP');const reuseProject=receipt.coldDiscovery?.skippedProjectProbes>0&&
    d.selected.length===state.d.selected.length&&d.selected.every((lib,i)=>lib.install_dir===state.d.selected[i].install_dir);
   const replay=frontendReplay&&!extended&&(graphAllowed||reuseProject)?replayTemplate(state.template,source):{hit:false,reason:'real-frontend-required'};receipt.frontend={replayed:replay.hit,reason:replay.reason};if(replay.hit){receipt.generatedWritten=writeChanged(generated,replay.code);template=replay.template??{...state.template,source,generated:replay.code,contract:bodyContract(source)};}else{const g=generateSketch(c,plan,graphAllowed?null:d.sketchPreprocess,project);if(d.sketchPreprocess)d.sketchPreprocess=null;receipt.prototypePreprocessReused=g.preprocessReused;receipt.generatedWritten=writeChanged(g.generated,g.code);template=captureTemplate(source,g.code,g.preprocessedText);}receipt.phases.prototypeMs=performance.now()-ft;}else if(fullFrontend)receipt.frontend={replayed:false,reason:'official-transform'};
  if(d.sketchPreprocess)d.sketchPreprocess=null;
  if(template)write(path.join(c.evidence,label+'.prototype-template.json'),template);if(!fullFrontend&&!receipt.frontend.replayed)fs.copyFileSync(path.join(plan.graph,'frontend/sketch_merged.cpp'),path.join(c.evidence,label+'.preprocessed.cpp'));
  writeChanged(path.join(plan.build,'file_opts'),'');
  if(graphAllowed&&state.auxiliary)for(const x of state.auxiliary)writeChanged(x.file,x.bytes);
  const fixedAssets=sha(JSON.stringify(before.rows.filter(r=>!r[0].toLowerCase().startsWith(path.resolve(c.userLibraries).toLowerCase()+path.sep))));
  activity('任务调度：验证依赖、对象和历史产物');
  const execAt=performance.now();
  const hot=earlyHot??(keepGraphs&&!fullFrontend?sessionPch(c,plan,before,priorHot,!state,asyncRun):null);
  const execution=hot?.stats.started&&!hot.stats.ready?{...c,jobs:(c.jobs??8)-1}:c;
  const schedule=this.#scheduler.execute(execution,plan,{context:context(c),assets:before.sha256,fixedAssets,namespace:sha(JSON.stringify([before.namespaceSha256,names])),coreKey:fullFrontend?null:coreKey,coreTransition:coreTransition&&!fullFrontend},{restore:objectRestore&&linkHistory,hot,restoreCore:restart?.bind(plan),produced:!graphAllowed&&d.compiledObjects?d.compiledObjects:new Map()});
  const [result,warm]=await Promise.allSettled([schedule,hot?.pending]);
  if(result.status==='rejected')throw result.reason;
  const scheduled=result.value;
  if(hot)receipt.sessionPch=hot.stats;
  if(receipt.libraryChange){
   const outputs=new Set(plan.rules.find(r=>r.name==='core-archive')?.inputs??[]);
   receipt.libraryChange.coreObjects=outputs.size;
   receipt.libraryChange.coreRetained=scheduled.decisions.filter(d=>outputs.has(d.output)&&d.decision==='Reuse').length;
  }
  if(d.compiledObjects)d.compiledObjects=null;
  receipt.phases.executeMs=performance.now()-execAt;receipt.phases.ruleObservationMs=scheduled.observationMs;receipt.observation=scheduled.observation;
  receipt.steps=scheduled.steps;receipt.stageTimings=scheduled.timings;receipt.batchTimings=scheduled.batchTimings;receipt.taskDecisions=[{task:'discovery',decision:graphAllowed?'Reuse':'Rebuild',reason:receipt.graphReuse.reason},{task:'frontend',decision:receipt.frontend.replayed?'Replay':'Rebuild',reason:receipt.frontend.reason},...scheduled.decisions];
  receipt.restoredObjects=scheduled.decisions.filter(x=>['compile','pch'].includes(x.task)&&x.decision==='Restore');
  receipt.linkHistory={hit:scheduled.decisions.some(x=>x.task==='link'&&x.decision==='Restore')};
  const sizeRule=plan.rules.find(rule=>rule.sizePolicy);
  receipt.resources=buildResourceEvidence(scheduled.bytesFor(sizeRule.output),sizeRule.sizePolicy,currentWarningCount());
  write(path.join(c.evidence,label+'.ninja.json'),scheduled.runs);
  receipt.sketchCommand=[...plan.rules.find(r=>r.kind==='compile'&&r.inputs[0]===path.join(plan.build,'sketch/sketch.ino.cpp')).argv];
  if(p['build.arch'].toLowerCase()==='esp32')writeChanged(path.join(plan.build,'boot_app0.bin'),fs.readFileSync(path.join(p['runtime.platform.path'],'tools/partitions/boot_app0.bin')));
  const destination=path.join(c.evidence,label,'artifacts');if(c.captureEvidence)fs.mkdirSync(destination,{recursive:true});receipt.artifacts=artifactsFor(c.fqbn).map(name=>{const file=path.join(plan.build,name),bytes=fs.readFileSync(file);if(c.captureEvidence)fs.writeFileSync(path.join(destination,name),bytes);return {name,file,bytes:bytes.length,sha256:sha(bytes)};});
  const objects=path.join(c.evidence,label,'objects');if(c.captureEvidence)fs.mkdirSync(objects,{recursive:true});receipt.objects=plan.rules.filter(r=>r.kind==='compile').map(r=>{const proof=c.receiptOptimize?scheduled.records.find(x=>x.output===r.output).proof:statProof(r.output);const dest=sha(r.output)+'.o';if(c.captureEvidence){if(c.receiptOptimize)fs.writeFileSync(path.join(objects,dest),scheduled.bytesFor(r.output));else fs.copyFileSync(r.output,path.join(objects,dest));}return {...proof,stored:dest};});
  receipt.pch=plan.rules.filter(r=>r.kind==='pch').map(r=>({output:c.receiptOptimize?scheduled.records.find(x=>x.output===r.output).proof:statProof(r.output),command:ruleKey(r),argv:r.argv,expanded:responses(r.argv.slice(1),r.directory).expanded,dependencies:c.receiptOptimize?scheduled.records.find(x=>x.output===r.output).inputs:ruleInputs(r),assetIdentity:before.sha256,context:context(c)}));
  receipt.generatedSha256=sha(fs.readFileSync(generated));fs.copyFileSync(generated,path.join(c.evidence,label+'.ino.cpp'));receipt.compileDatabase=plan.db;receipt.selectedLibraries=d.selected.map(l=>({name:l.name,source_dir:l.source_dir,install_dir:l.install_dir,version:l.version??null}));
  const ruleProof=scheduled.records;
  const auxiliary=(p['build.arch'].toLowerCase()==='avr'?['build.options.json']:['partitions.csv','sketch.ino.bootloader.bin','sdkconfig','build.options.json']).map(n=>{const file=path.join(plan.build,n);return {file,bytes:fs.readFileSync(file)};});
  activity('资产复核：再次完整验证输入内容');
  // All writers have finished. Read disjoint output and input trees; drain
  // both checks on failure before releasing or reusing this workspace.
  const rescan=buildValidation(c,false,true);
  const [outCheck,inputCheck]=await Promise.allSettled([
   c.features.noOpFastPath?outputSummary([plan.build,plan.graph],c.validation):null,
   Promise.resolve().then(()=>(c.validationReference?validateAssets:validateSummary)(roots(c),rescan??{mode:'node'}))
  ]);
  if(inputCheck.status==='rejected')throw inputCheck.reason;if(outCheck.status==='rejected')throw outCheck.reason;
  const after=inputCheck.value,outputIdentity=outCheck.value?.sha256??null;
  receipt.phases.noOpAuthorityCaptureMs=outCheck.value?.nativeElapsedMs??0;
  receipt.phases.postValidationMs=after.elapsedMs;receipt.postAssetProof={...after,rows:undefined};if(before.sha256!==after.sha256||!unchanged())throw Error('Input changed during build');
  if(graphAllowed)bootResult=state.bootResult;
  if(bootResult&&receipt.artifacts.find(a=>a.name==='sketch.ino.bootloader.bin')?.sha256!==bootResult.sha256)throw Error('Bootloader differs from the verified conversion');
  activity('固件验证：输入及产物验证完成，准备宿主交付');
  restart?.finish(plan,scheduled);
  scheduled.commit();
  const sketchTrace=graphAllowed||receipt.coldDiscovery?.skippedProjectProbes
   ?state?.sketchTrace
   :sketchDiscovery(d,generated,c.sysroot);
  this.#state={context:context(c),hot:hot?.stats.ready?warm.value:null,sketchTrace,coreKey,libraries,assetSha256:before.sha256,namespace:before.namespaceSha256,fixedAssets,source,directives,p,d,front,plan:qualifiedPlan,template,rules:ruleProof,auxiliary,bootResult};
  receipt.success=true;receipt.wallMs=performance.now()-at;receipt.officialFrontendInvoked=fullFrontend;receipt.frontendMode=receipt.frontend.replayed?'session-prototype-replay':fullFrontend?'official':'compiler-and-ctags';receipt.compilerInvoked=receipt.steps.some(x=>x.kind==='COMPILE');receipt.ninjaInvocations=scheduled.invocations;receipt.sourceSha256=sha(source);receipt.fqbn=c.fqbn;
  const unusedSpeculative=!graphAllowed&&!fullFrontend?(d.speculativeCompiles??[]).filter(p=>!p.consumed&&Number.isInteger(p.pid)):[];
  const discoveryCompiles=!graphAllowed&&!fullFrontend?d.probes.filter(p=>p.kind==='compile').length+unusedSpeculative.length:0;
  receipt.speculativeCompilation=graphAllowed?{started:0,consumed:0,discarded:0}:{started:d.speculativeCompiles?.length??0,consumed:d.speculativeCompiles?.filter(p=>p.consumed).length??0,discarded:unusedSpeculative.length};
  receipt.counts={LibraryPchGCC:graphAllowed?0:d.libraryPch?.length??0,DiscoveryGCC:receipt.graphReuse.hit?0:null,DiscoveryCompileGCC:discoveryCompiles,PrototypeGCC:receipt.frontend.replayed||receipt.prototypePreprocessReused?0:1,CTags:receipt.frontend.replayed?0:1,CompileGCC:receipt.steps.filter(x=>x.kind==='COMPILE').length+discoveryCompiles+(receipt.coldPipeline?.compiled??0),PipelinedSketchGCC:receipt.coldPipeline?.compiled??0,SchedulerCompileGCC:receipt.steps.filter(x=>x.kind==='COMPILE').length,ObjectProducedDuringDiscovery:scheduled.decisions.filter(x=>x.decision==='UseDiscoveryObject').length,PchGCC:Number(!!receipt.discardedSessionPch)+(hot?.stats.started?1:0)+receipt.steps.filter(x=>x.kind==='PCH').length+(!graphAllowed?(d.libraryPch?.length??0):0),Linker:receipt.steps.filter(x=>x.kind==='LINK').length,ImageGenerator:receipt.steps.filter(x=>x.kind==='IMAGE').length,CacheRestored:scheduled.decisions.filter(x=>x.decision==='Restore').length,ObjectRestored:scheduled.decisions.filter(x=>x.task==='compile'&&x.decision==='Restore').length,ObjectRetained:scheduled.decisions.filter(x=>x.task==='compile'&&x.decision==='Reuse').length,PchRestored:scheduled.decisions.filter(x=>x.task==='pch'&&x.decision==='Restore').length,LinkRestored:scheduled.decisions.filter(x=>x.task==='link'&&x.decision==='Restore').length,ImageRestored:scheduled.decisions.filter(x=>x.task==='image'&&x.decision==='Restore').length,RestoredFileWrites:scheduled.decisions.reduce((n,x)=>n+(x.actualWrites??0),0)};if(!fullFrontend)receipt.counts.DiscoveryGCC=receipt.graphReuse.hit?0:d.probes.filter(p=>p.kind!=='compile').length+(d.timings?.parallelProbes?.discarded??0);
  receipt.compilerInvoked=receipt.compilerInvoked||discoveryCompiles>0||(receipt.coldPipeline?.compiled??0)>0;
  Object.assign(this.#state,{outputIdentity,lastReceipt:receipt,memberIdentity:members.identity,memberNames:names,official:fullFrontend});
  if(graphKey&&!fullFrontend&&template){
   // Never retain probe logs, compiled objects or the previous output-tree
   // grant here. Restoration still runs the ordinary content-checking scheduler.
   this.#graphs.delete(graphKey);
   this.#graphs.set(graphKey,{sketchTrace,p,d:{selected:d.selected},front,plan:qualifiedPlan,template,auxiliary,bootResult});
   if(this.#graphs.size>4)this.#graphs.delete(this.#graphs.keys().next().value);
  }
  write(path.join(c.evidence,label+'.receipt.json'),receipt);return receipt;
 }catch(e){
  // Do not let a warmup process write into a reset/fallback workspace.
  await earlyHot?.pending;
  this.reset();receipt.error=String(e.stack);receipt.wallMs=performance.now()-at;
  if(isResourceExhaustion(e)){e.code='RESOURCE_EXHAUSTED';e.fallbackSafe=false;receipt.errorCode=e.code;try{write(path.join(c.evidence,label+'.receipt.json'),receipt);}catch{}throw e;}
  write(path.join(c.evidence,label+'.receipt.json'),receipt);
  if(mode!=='official'&&(e instanceof NeedsOfficial||e instanceof NeedsOfficialFrontend)){
   activity('兼容回退：独立前端未满足条件，改用官方发现');
   const result=await this.build(c,{label:label+'-fallback',mode:'official',frontendReplay:false});
   const combined=attachFallbackAttempt(result,receipt,performance.now()-at);write(path.join(c.evidence,label+'.result.json'),combined);return combined;
  }
  throw e;
 }
 }
}



