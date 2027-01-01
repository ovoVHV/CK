import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {restartCore} from '../src/native/restart-core.mjs';
import {publishCore,readCore} from '../src/native/restart-core-store.mjs';
import {observeRules} from '../src/native/rule-observation.mjs';
import {readNativeDependencies} from '../src/native/depfile.mjs';
import {nativeDependencyTarget} from '../src/native/object-cache.mjs';
import {sha} from '../src/native/plan.mjs';

function fixture(t,{sdk=false}={}){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'ck-core-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const root=path.join(base,'cache'),project=sha('project'),sysroot=path.join(base,'assets');
 const write=(f,b)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,b);return f;};
 const source=write(path.join(sysroot,'packages','platform','core.cpp'),'#include "测试 #$.h"');
 const compiler=sdk?write(path.join(sysroot,'packages','toolchain','gcc.exe'),'toolchain'):'gcc';
 const header=write(path.join(sysroot,'packages','platform','测试 #$.h'),'#define N 7');
 const snapshot=()=>{
  const rows=[source,header,...(sdk?[compiler]:[])].map(f=>[f,'file',fs.statSync(f).size,sha(fs.readFileSync(f))]);
  return {rows,roots:sdk?[path.dirname(compiler),path.dirname(source)]:[],sha256:sha(JSON.stringify(rows))};
 };
 let pending;
 function launch(opts={},names='[]',owner=project){
  const workspaceRoot=fs.mkdtempSync(path.join(base,'session-')),workspace=path.join(workspaceRoot,owner);
  const sketchDir=path.join(workspace,'source/sketch'),build=path.join(workspace,'build');
  const c={restartCoreRoot:root,workspaceRoot,workspace,sketchDir,sysroot,fqbn:'arduino:avr:uno',buildSignature:'flags',
   onRestartCore:pack=>{pending=pack;},sourceDateEpoch:123,...opts};
  const output=path.join(build,'core','nested','core.cpp.o'),depfile=output.slice(0,-2)+'.d';
  const rsp=write(path.join(workspace,'graph','core-file-options.rsp'),'-DARDUINO_CORE_BUILD\n');
  const r={kind:'compile',directory:sysroot,inputs:[source],output,depfile,
   argv:[compiler,'-I'+(sdk&&c.fqbn.startsWith('arduino:avr:')?path.dirname(source):sketchDir),
    '@'+rsp,'-c',source,'-o',output]};
  const plan={build,rules:[r,{name:'core-archive',kind:'archive',inputs:[output]}]};
  const grant=restartCore(c,snapshot(),v=>JSON.stringify([v.fqbn,v.buildSignature,v.workspace,v.sketchDir]),names);
  function compile(extra=[],bytes='object'){
   write(output,bytes);write(depfile,[output,source,header,...extra].map(nativeDependencyTarget).join(' ').replace('.o ','.o: '));
   const records=observeRules({rules:[r]}).map(row=>({...row,output:r.output}));
   grant.finish(plan,{records,bytesFor:f=>records.find(v=>v.proof.file===f).bytes,decisions:[]});
  }
  return {r,rsp,plan,grant,compile,sketchDir};
 }
 return {launch,source,header,root,project,file:path.join(root,project+'.core'),write,
  publish:()=>publishCore(root,project,pending)};
}
const proof=file=>({sha256:sha(fs.readFileSync(file))});

test('only independently eligible Core rules can cross projects after publication',async t=>{
 const f=fixture(t,{sdk:true}),other=sha('other');
 const next=(opts={},names='[]')=>f.launch(opts,names,other);
 f.launch().compile();
 assert(!next().grant.defer);
 assert(f.publish());
 const b=next({},'["Value.h"]');
 assert(b.grant.stats.shared);
 assert((await b.grant.bind(b.plan)([b.r],proof)).has(b.r));
 assert.deepEqual(readNativeDependencies(b.r.depfile,b.r.directory,b.r.output),[f.source,f.header]);
 assert(!fs.existsSync(path.join(f.root,other+'.core')));
 for(const opts of [{buildSignature:'other'},{forceClean:true},{sourceDateEpoch:5},
  {fqbn:'arduino:avr:nano'},{buildProperties:['-DLOCAL=1']}]){
  assert(!next(opts).grant.defer);
 }
 const changed=next();
 changed.r.argv.splice(1,0,'-O3');
 assert.equal(changed.grant.bind(changed.plan),null);
 const bytes=fs.readFileSync(f.file);
 bytes[bytes.length-1]^=1;fs.writeFileSync(f.file,bytes);
 assert(!next().grant.defer);
 assert(f.publish());
 fs.renameSync(f.file,path.join(f.root,sha('forged')+'.core'));
 assert(!next().grant.defer);
});

test('sketch search, response content, local dependencies and embedded paths restrict sharing',t=>{
 const f=fixture(t,{sdk:true}),esp={fqbn:'esp32:esp32:esp32s3'};
 const other=()=>f.launch(esp,'[]',sha('other'));
 f.launch(esp).compile();assert(f.publish());
 assert(other().grant.stats.shared);
 assert(!f.launch(esp,'["Wire.h"]',sha('other')).grant.defer);
 const withHeader=f.launch(esp,'["Wire.h"]');
 withHeader.compile();assert(f.publish());
 assert(!other().grant.defer);
 for(const mutate of [
  a=>a.r.argv.splice(1,0,'-I'+path.dirname(f.root)),
  a=>a.r.argv.splice(1,0,'-include','local.h'),
  a=>f.write(a.rsp,'-DLOCAL=1'),
 ]){
  const a=f.launch(esp);
  mutate(a);a.compile();assert(f.publish());
  assert(!other().grant.defer);
  assert(f.launch(esp).grant.defer);
 }
 const leak=f.launch(esp);
 leak.compile([],leak.r.output);assert(f.publish());
 assert(!other().grant.defer);
 const local=f.launch(esp);
 local.compile([f.write(path.join(local.sketchDir,'local.h'),'int x;')]);
 assert.equal(local.grant.stats.staged,false);
});

test('ESP32 shares only SDK Core with exactly matching project file names',async t=>{
 const f=fixture(t,{sdk:true}),esp={fqbn:'esp32:esp32:esp32s3'};
 const members=['Value.h','src/Helper.cpp','src/Helper.h'];
 const fresh=names=>f.launch(esp,JSON.stringify(names),sha('fresh'));
 const seed=f.launch(esp,JSON.stringify(members));
 f.write(path.join(seed.sketchDir,'Value.h'),'#define VALUE 13');
 seed.compile();assert(f.publish());
 const other=fresh(members);
 f.write(path.join(other.sketchDir,'Value.h'),'#define VALUE 23');
 assert(other.grant.stats.shared);
 assert((await other.grant.bind(other.plan)([other.r],proof)).has(other.r));
 assert.deepEqual(readNativeDependencies(other.r.depfile,other.r.directory,other.r.output),[f.source,f.header]);
 for(const names of [[],members.slice(1),['value.h',...members.slice(1)],
  ['src/Value.h',...members.slice(1)],['Arduino.h',...members],[...members,'src/Extra.h']]){
  assert.equal(fresh(names).grant.defer,false,JSON.stringify(names));
 }
 const local=fixture(t,{sdk:true}),a=local.launch(esp,JSON.stringify(members));
 a.compile([local.write(path.join(a.sketchDir,'Value.h'),'#define VALUE 42')]);
 assert.equal(a.grant.stats.staged,false);
 assert.equal(local.publish(),false);
});

test('Windows SDK dependencies can use a lowercased GCC spelling but not an alias outside the manifest',
 {skip:process.platform!=='win32'},async t=>{
 const f=fixture(t,{sdk:true}),a=f.launch();
 const lower=f.header.toLowerCase();
 assert.notEqual(lower,f.header);
 a.compile([lower]);
 assert(a.grant.stats.staged&&f.publish());
 const b=f.launch({},'[]',sha('another'));
 assert(b.grant.stats.shared);
 assert((await b.grant.bind(b.plan)([b.r],proof)).has(b.r));
 assert(readNativeDependencies(b.r.depfile,b.r.directory,b.r.output).includes(f.header));
 const unknown=f.write(path.join(path.dirname(f.header),'Local.h'),'#define N 7');
 const changed=f.launch();
 changed.compile([unknown.toLowerCase()]);
 assert.equal(changed.grant.stats.staged,false);
});

test('restart binds fresh rules, regenerates nested depfile targets and rejects changed plans',async t=>{
 const f=fixture(t),a=f.launch();
 a.compile();assert.equal(a.grant.stats.staged,true);assert.equal(f.launch().grant.defer,false);
 assert(f.publish());
 const b=f.launch(),restore=b.grant.bind(b.plan);
 assert((await restore([b.r],proof)).has(b.r));
 assert.equal(fs.readFileSync(b.r.output,'utf8'),'object');
 assert.deepEqual(readNativeDependencies(b.r.depfile,b.r.directory,b.r.output),[f.source,f.header]);
 assert(!fs.readFileSync(b.r.depfile,'utf8').includes(a.r.output));
 const changed=f.launch();f.write(changed.rsp,'-DDIFFERENT');
 assert.equal(changed.grant.bind(changed.plan),null);
 const altered=f.launch();altered.r.argv.push('-O3');
 assert.equal(altered.grant.bind(altered.plan),null);
 const mismatch=f.launch();mismatch.plan.rules[1].inputs.push('other.o');
 assert.equal(mismatch.grant.bind(mismatch.plan),null);
 const occupied=f.launch();
 f.write(occupied.r.output,'existing');
 assert.equal((await occupied.grant.bind(occupied.plan)([occupied.r],proof)).size,0);
 assert.equal(fs.readFileSync(occupied.r.output,'utf8'),'existing');
 const late=f.launch(),admit=late.grant.bind(late.plan);
 f.write(f.header,'#define N 8');
 assert.equal((await admit([late.r],proof)).size,0);
 assert(!fs.existsSync(late.r.output));
 assert.equal(f.launch().grant.stats.reason,'inputs-changed');
});

test('response bytes are shared only within one Core scan and rechecked at admission',async t=>{
 const f=fixture(t);
 const launch=()=>{
  const a=f.launch();
  const output=a.r.output.replace('core.cpp.o','extra.cpp.o');
  const extra={...a.r,output,depfile:output.slice(0,-2)+'.d',argv:[...a.r.argv.slice(0,-1),output]};
  a.plan.rules[1].inputs.push(extra.output);
  a.plan.rules.push(extra);
  return {...a,rules:[a.r,extra]};
 };
 const first=launch();
 for(const r of first.rules){
  f.write(r.output,'object');
  f.write(r.depfile,nativeDependencyTarget(r.output)+': '+nativeDependencyTarget(f.source));
 }
 const records=observeRules({rules:first.rules}).map(row=>({...row,output:row.proof.file}));
 const original=fs.readFileSync;
 let reads=0;
 t.mock.method(fs,'readFileSync',function(file,...args){
  if(file===first.rsp)reads++;
  return original(file,...args);
 });
 first.grant.finish(first.plan,{records,bytesFor:file=>records.find(r=>r.output===file).bytes,decisions:[]});
 assert.equal(reads,1);
 assert(f.publish());
 const next=launch(),restore=next.grant.bind(next.plan);
 f.write(next.rsp,'-DARDUINO_CORE_BUILD  \n'); // same tokens, different bytes
 assert.equal((await restore(next.rules,proof)).size,0);
 for(const r of next.rules)assert(!fs.existsSync(r.output));
 assert.equal(next.grant.bind(next.plan),null);
});

test('restart rejects sketch dependencies, different targets, reference modes and missing host identity',t=>{
 const f=fixture(t),a=f.launch();
 a.compile([f.write(path.join(a.sketchDir,'local.h'),'int local;')]);
 assert.equal(a.grant.stats.staged,false);
 assert.equal(f.publish(),false);
 f.launch().compile();assert(f.publish());
 for(const opts of [{fqbn:'arduino:avr:nano'},{buildSignature:'different'},{forceClean:true},{sourceDateEpoch:1}])
  assert.equal(f.launch(opts).grant.defer,false);
 assert.equal(f.launch({},'["Arduino.h"]').grant.defer,false);
 for(const opts of [{restartCoreRoot:null},{historyReference:true},{coldReference:true},{forceOfficial:true},{buildSignature:null}])
  assert.equal(f.launch(opts).grant,null);
 f.write(f.header,'#define BUILD_WHEN __TIMESTAMP__');
 const timed=f.launch();timed.compile();assert.equal(timed.grant.stats.staged,false);
});

test('snapshot tampering, cross-project copy, key loss, and bounded eviction never authorize objects',t=>{
 const f=fixture(t);f.launch().compile();assert(f.publish());
 const copy=sha('another project');
 fs.copyFileSync(f.file,path.join(f.root,copy+'.core'));
 assert.throws(()=>readCore(f.root,copy));
 const bytes=fs.readFileSync(f.file),time=fs.statSync(f.file).mtime;
 bytes[bytes.length-1]^=1;fs.writeFileSync(f.file,bytes);fs.utimesSync(f.file,time,time);
 assert.equal(f.launch().grant.stats.reason,'invalid-snapshot');
 assert(f.publish());fs.unlinkSync(path.join(f.root,'local.key'));
 assert.equal(f.launch().grant.defer,false);
 assert(f.publish());
 const unrelated=f.write(path.join(f.root,'unrelated.core'),'unrelated');
 for(let i=0;i<10;i++)assert(publishCore(f.root,sha(String(i)),'QUJD'));
 assert.equal(fs.readdirSync(f.root).filter(n=>/^[a-f0-9]{64}\.core$/.test(n)).length,8);
 assert.equal(fs.readFileSync(unrelated,'utf8'),'unrelated');
});
