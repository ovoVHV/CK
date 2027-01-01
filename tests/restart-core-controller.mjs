// Run with the packaged Node: tests/restart-core-controller.mjs <engine.json> <FQBN> [--members]
// Each launch uses a new controller AND worker, with a desktop-shaped project key.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {BuildController} from '../src/controller.mjs';
import {validateConfig} from '../src/config.mjs';
import {digest} from '../src/protocol.mjs';
import {formatBuildDiagnostics} from '../src/build-diagnostics.mjs';
import {avrObjectStructure} from './avr-object-proof.mjs';

const [configFile,fqbn,mode]=process.argv.slice(2);
const multi=mode==='--members';
assert(!mode||multi,'Unknown mode');
assert(configFile&&fqbn,'Requires a local engine.json and FQBN');
const cfg=JSON.parse(fs.readFileSync(configFile,'utf8').replace(/^\uFEFF/,''));
const project=digest('reopen:'+fqbn),avr=fqbn.startsWith('arduino:avr:');
const root=fs.mkdtempSync(path.join(path.dirname(path.resolve(configFile)),'reopen-'));
const cache=path.join(root,'cache'),file=path.join(cache,project+'.core');
const launch=()=>fs.mkdtempSync(path.join(root,'s'));
async function run(id,value,{session=launch(),ack=true,enabled=true,owner=project,extra=false,...options}={}){
 const projectFiles=multi?Object.entries({
  'Value.h':'#pragma once\n#define VALUE '+value+'\n',
  'src/Helper.h':'#pragma once\nint helper();\n',
  'src/Helper.cpp':'#include "Helper.h"\n#include "../Value.h"\nint helper(){return VALUE;}\n',
  ...(extra?{'src/Extra.h':'#define EXTRA 19\n'}:{})
 }).map(([name,code])=>({name,hex:Buffer.from(code).toString('hex')})):[];
 const source=(multi?'#include "src/Helper.h"\n':'')+'#include <Wire.h>\nvoid setup(){ Wire.begin(); }\nvoid loop(){ Wire.beginTransmission(11); Wire.write('+(multi?'helper()':value)+'); Wire.endTransmission(); delay(41); }\n';
 const paths={...cfg.paths,workspaceRoot:path.join(session,'sessions'),evidenceRoot:path.join(root,'evidence',id)};
 if(enabled)paths.restartCoreRoot=cache;else delete paths.restartCoreRoot;
 const workspace=path.join(paths.workspaceRoot,owner),sourceSha256=digest(source);
 const start=performance.now(),ctrl=new BuildController(validateConfig({...cfg,paths}));
 try{
  const r=await ctrl.submit({protocolVersion:1,source,request:{requestId:id,fqbn,sourceSha256,workspace,sysroot:paths.sysroot,
   sketchDir:path.join(workspace,'source/sketch'),libraries:[],projectFiles,buildSignature:digest(fqbn),...options}});
  assert.equal(r.success,true,JSON.stringify(r.error));
  assert(!r.pendingCore);
  assert(!r.graphReuse.hit&&!r.linkHistory.hit&&r.counts.Linker===1);
  if(id==='reject'||id==='seed')assert(!fs.existsSync(file));
  await ctrl.acknowledge(id,{sourceSha256,success:ack});
  console.log(JSON.stringify({id,ms:Math.round(performance.now()-start),gcc:r.counts.CompileGCC,restart:r.restartCore}));
  const artifacts=Object.fromEntries(r.artifacts.map(a=>[a.name,digest(fs.readFileSync(a.file))]));
  const folder=path.join(workspace,'build/core');
  const core=Object.fromEntries(fs.readdirSync(folder,{recursive:true}).filter(f=>f.endsWith('.o')).map(f=>{
   const bytes=fs.readFileSync(path.join(folder,f));
   return [f,avr?digest(JSON.stringify(avrObjectStructure(bytes))):digest(bytes)];
  }));
  const objects=Object.fromEntries(r.objects.map(o=>[path.relative(workspace,o.file),avr?digest(JSON.stringify(avrObjectStructure(fs.readFileSync(o.file)))):o.sha256]));
  return {r,artifacts,core,objects};
 }finally{await ctrl.close();}
}

async function checkMembers(){
 // Change only a real header value, keeping the main sketch byte-identical.
 const seed=await run('seed',13);
 assert(seed.r.restartCore.staged&&fs.existsSync(file));
 const owner=digest('another-folder:'+fqbn),session=launch();
 const hit=await run('changed',23,{owner,session});
 assert(hit.r.restartCore.shared&&hit.r.restartCore.hit);
 assert.equal(hit.r.restartCore.objects,Object.keys(seed.core).length);
 const image=avr?'sketch.ino.hex':'sketch.ino.bin';
 assert(seed.artifacts[image]&&hit.artifacts[image]);
 assert.notEqual(seed.artifacts[image],hit.artifacts[image]);
 const helper=Object.keys(hit.objects).find(name=>name.endsWith('Helper.cpp.o'));
 assert(helper&&seed.objects[helper]!==hit.objects[helper]);
 const clean=await run('clean',23,{owner,session,forceClean:true});
 assert.equal(hit.r.counts.CompileGCC+hit.r.restartCore.objects,clean.r.counts.CompileGCC);
 assert.deepEqual(hit.objects,clean.objects);
 assert.deepEqual(hit.artifacts,clean.artifacts);
 if(!avr){
  const added=await run('added',23,{owner:digest('added:'+fqbn),extra:true});
  assert.equal(added.r.restartCore.objects,0);
  assert.equal(added.r.counts.CompileGCC,clean.r.counts.CompileGCC);
 }
 console.log('PASS',fqbn,'multi-file',Object.keys(hit.objects).length,'objects,',Object.keys(hit.artifacts).length,'artifacts');
}

async function checkReopen(){
 const refused=await run('reject',11,{ack:false});
 assert(refused.r.restartCore.staged&&!fs.existsSync(file));
 const seed=await run('seed',12);
 assert(!seed.r.restartCore.hit&&seed.r.restartCore.staged&&fs.existsSync(file));
 const owner=digest('new-project:'+fqbn),other=launch();
 const shared=await run('newproject',17,{session:other,owner});
 assert(shared.r.restartCore.shared&&shared.r.restartCore.hit);
 assert.equal(shared.r.restartCore.objects,Object.keys(shared.core).length);
 assert(!fs.existsSync(path.join(cache,owner+'.core')));
 const fresh=await run('newclean',17,{session:other,owner,enabled:false});
 assert.equal(shared.r.counts.CompileGCC+shared.r.restartCore.objects,fresh.r.counts.CompileGCC);
 assert.deepEqual(shared.artifacts,fresh.artifacts);
 assert.deepEqual(shared.core,fresh.core);
 const session=launch(),hit=await run('reopened',13,{session});
 assert(hit.r.restartCore.hit);
 assert.equal(hit.r.restartCore.objects,Object.keys(hit.core).length);
 assert.match(formatBuildDiagnostics(hit.r),/从本机缓存恢复了/);
 // Same new workspace path for the reference: debug paths also affect ELF.
 const clean=await run('clean',13,{session,forceClean:true});
 assert.equal(clean.r.restartCore.reason,'forced-clean');
 assert.equal(hit.r.counts.CompileGCC+hit.r.restartCore.objects,clean.r.counts.CompileGCC);
 assert.deepEqual(hit.artifacts,clean.artifacts);
 assert.deepEqual(hit.core,clean.core);
 const data=fs.readFileSync(file),time=fs.statSync(file).mtime;
 data[data.length-1]^=1;fs.writeFileSync(file,data);fs.utimesSync(file,time,time);
 const repaired=await run('damaged',13,{session});
 assert.equal(repaired.r.restartCore.reason,'invalid-snapshot');
 assert.equal(repaired.r.counts.CompileGCC,clean.r.counts.CompileGCC);
 assert.deepEqual(repaired.artifacts,clean.artifacts);
 const off=await run('disabled',13,{session,enabled:false});
 assert.equal(off.r.restartCore,undefined);
 assert.deepEqual(off.artifacts,clean.artifacts);
 console.log('PASS',fqbn,Object.keys(hit.core).length,'Core objects,',Object.keys(hit.artifacts).length,'artifacts');
}

try{
 if(multi)await checkMembers();else await checkReopen();
}finally{fs.rmSync(root,{recursive:true,force:true});}
