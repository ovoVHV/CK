import path from 'node:path';

// A sketch may select libraries before the first member file is visited.
// Remember only that prefix, including headers read by failed probes. Never
// preload libraries selected later by project or library translation units.
export function sketchDiscovery(d,generated,sysroot){
 const probes=d.probes.filter(p=>p.unit===generated);
 if(!probes.length||probes.at(-1).code!==0||probes.some(p=>p.kind!=='preprocess'||
    p.positiveObservation!=='compiler-H'||!Array.isArray(p.positiveIncludes)))return null;
 const prefix=[];
 for(const [i,p] of probes.slice(0,-1).entries()){
  const lib=d.selected[i];
  if(!lib||!p.missingHeader||p.code===0)return null;
  prefix.push({header:p.missingHeader,dir:lib.install_dir});
 }
 const inputs=new Set(probes.flatMap(p=>p.positiveIncludes.map(f=>path.resolve(sysroot,f))));
 return {indexSha256:d.indexSha256,prefix,inputs:[...inputs]};
}

export function projectReplay(previous,members,source,index){
 if(!previous||previous.official||previous.source!==source||previous.template?.source!==source||
    !Array.isArray(previous.d?.selected)||!members.units.length||members.other.length||
    previous.memberNames!==JSON.stringify(members.names)||previous.plan.rules.some(r=>r.kind==='pch'))return null;
 const trace=previous.sketchTrace;
 if(!trace?.indexSha256||trace.indexSha256!==index?.sha256||trace.prefix.length>previous.d.selected.length||
    trace.prefix.some(({dir},i)=>previous.d.selected[i].install_dir!==dir))return null;
 const earlier=previous.lastReceipt?.projectFiles,roots=previous.lastReceipt?.assetProof?.roots;
 if(earlier?.length!==members.files.length||!Array.isArray(roots)||!roots.length)return null;
 const root=path.join(previous.plan.build,'sketch');
 const key=file=>path.resolve(file).toLowerCase();
 const stable=new Set([key(path.join(root,'sketch.ino.cpp')),
  key(path.join(previous.plan.build,'build_opt.h')),key(path.join(previous.plan.build,'file_opts'))]);
 if(previous.plan.graph)stable.add(key(path.join(previous.plan.graph,'normal-file-options.rsp')));
 let changed=false;
 for(const [i,f] of members.files.entries()){
  if(earlier[i].name!==f.name||!earlier[i].sha256)return null;
  if(earlier[i].sha256!==f.digest)changed=true;
  else stable.add(key(path.join(root,f.name)));
 }
 if(!changed)return null;
 // A compiler can also see headers outside its project and platform. They
 // have no current asset proof; never infer they stayed put from a filename.
 const assetRoots=roots.map(key);
 function covered(file){
  const f=key(file);
  return stable.has(f)||assetRoots.some(r=>f===r||f.startsWith(r+path.sep));
 }
 // Also consult the actual pre-prototype sketch probe. Its search may have
 // seen an input which the final generated .cpp no longer needs.
 const original=trace.inputs;
 if(!original?.length||!original.every(covered))return null;
 const byOutput=new Map(previous.rules.map(r=>[r.output,r]));
 const unchanged=new Set();
 for(const name of ['sketch.ino.cpp',...members.units]){
  // A final .d can differ from the headers visible before a later library
  // joined the search path. Do not skip other units in that case.
  if(name!=='sketch.ino.cpp'&&previous.d.selected.length)break;
  const file=path.join(root,name);
  const r=byOutput.get(file+'.o');
  if(r?.kind!=='compile'||!r.dependencyMetadata||!r.inputs.some(i=>key(i.file)===key(file)))continue;
  if(r.inputs.every(i=>covered(i.file)))unchanged.add(file);
 }
 if(!unchanged.has(path.join(root,'sketch.ino.cpp')))return null;
 // A successful probe proves only that this unit did not request another
 // library at that point in the queue. Its input set may differ from the
 // final .d (later libraries can affect even an earlier __has_include).
 const verifiedProbes=new Map();
 if(previous.d.selected.length&&previous.d.unitProbes){
  for(const [file,row] of previous.d.unitProbes){
   if(covered(file)&&row.inputs.every(covered))verifiedProbes.set(file,row);
  }
 }
 return {unchangedUnits:unchanged,verifiedProbes};
}

// Only the ordered consumer can publish a successful probe. Failed probes
// and work discarded by an earlier missing header are never replayable.
export function rememberProbe(history,unit,probe,dirs,sysroot){
 if(!history||probe.code!==0||!Array.isArray(probe.positiveIncludes))return;
 const inputs=probe.positiveIncludes.map(f=>path.resolve(sysroot,f));
 if(probe.kind==='compile'){
  if(probe.positiveObservation!=='compiler-MMD-plus-complete-system-asset-proof'||
     !inputs.includes(path.resolve(unit.file)))return;
 }else if(probe.kind!=='preprocess'||probe.positiveObservation!=='compiler-H')return;
 history.set(unit.file,{dirs,inputs});
}

export function matchingProbe(history,unit,dirs){
 const row=history?.get(unit.file);
 return row&&row.dirs.length===dirs.length&&row.dirs.every((d,i)=>d===dirs[i])?row:null;
}
