import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {sessionPch} from '../src/native/session-pch.mjs';
import {nativeDependencyTarget as escape} from '../src/native/object-cache.mjs';
import {readNativeDependencies} from '../src/native/depfile.mjs';
import {sha} from '../src/native/plan.mjs';

function fixture(t){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ck 预编译头-'));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const workspace=path.join(tmp,'session'),build=path.join(workspace,'build');
 const sysroot=path.join(tmp,'sdk'),core=path.join(sysroot,'packages','esp32','3.3.6');
 const c={workspaceRoot:tmp,workspace,sketchDir:path.join(workspace,'source','sketch'),sysroot,
  fqbn:'esp32:esp32:esp32s3',features:{sharedHeaderPch:true},jobs:4};
 function write(file,text){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,text);return file;
 }
 const arduino=write(path.join(core,'Arduino.h'),'#ifndef Arduino_h\n#define Arduino_h\n#include "pins.h"\n#endif\n');
 const pins=write(path.join(core,'pins.h'),'#define LED 4\n');
 const rsp=write(path.join(build,'options.rsp'),'-DBOARD=1');
 function rule(name,text='#include <Arduino.h>\n'){
  const file=write(path.join(build,'sketch',name),text),output=file+'.o';
  return {kind:'compile',inputs:[file],directory:sysroot,output,depfile:file+'.d',
   argv:['g++','-MMD','-c','@'+rsp,'-I'+core,file,'-o',output]};
 }
 const sketch=rule('sketch.ino.cpp'),props={'runtime.platform.path':core,'build.core.path':core,'build.mcu':'esp32s3'};
 const plan={build,props,rules:[sketch]};
 const before={sha256:'asset-proof',rows:[arduino,pins].map(f=>[f,'file',fs.statSync(f).size,sha(fs.readFileSync(f))])};
 const headers=[arduino,pins];
 function dep(file,target,files){write(file,escape(target)+': '+files.map(escape).join(' \\\n ' )+'\n');}
 async function run(argv){
  const out=write(argv.at(-1),'precompiled');
  dep(argv[argv.indexOf('-MF')+1],out,[argv.at(-3),...headers]);
  return {code:0,elapsedMs:2};
 }
 const start=(prior=null,runner=run)=>sessionPch(c,plan,before,prior,!prior,runner);
 return {c,sketch,plan,rule,before,headers,rsp,write,start,dep};
}

test('session PCH keeps normal recipes and restores transitive deps for eligible C++ units only',async t=>{
 const {start,rule,sketch,dep,headers}=fixture(t);
 const member=rule('src/motor.cpp','#line 1 "motor.cpp"\n#include <Arduino.h>\n');
 const macro=rule('src/config.cpp','#define LED 5\n#include <Arduino.h>\n');
 const cold=start(),grant=await cold.pending;
 assert(cold.stats.ready);
 const warm=start(grant),adapted=warm.adapt([sketch,member,macro]);
 assert.equal(adapted.actual[2],macro);
 for(const [i,r] of [sketch,member].entries()){
  assert(!r.argv.includes('-include'));
  assert.deepEqual(adapted.actual[i].argv.slice(-2),['-include',grant.wrapper]);
  dep(r.depfile,r.output,[r.inputs[0],grant.wrapper,grant.gch]);
 }
 adapted.finish();
 assert.deepEqual(warm.stats.units,['sketch.ino.cpp',path.join('src','motor.cpp')]);
 for(const r of [sketch,member])assert.deepEqual(readNativeDependencies(r.depfile,r.directory,r.output),[...r.inputs,...headers]);
});

test('session PCH refuses persisted grants, changed settings, assets and source prefixes',async t=>{
 const {start,write,rsp,before,sketch}=fixture(t);
 const grant=await start().pending;
 assert(grant);
 assert.equal(start(structuredClone(grant)),null);
 before.sha256='different';assert.equal(start(grant),null);before.sha256=grant.assets;
 write(rsp,'-DBOARD=2');assert.equal(start(grant),null);
 write(rsp,'-DBOARD=1 -include other.h');assert.equal(start(),null);
 write(rsp,'-DBOARD=1');
 write(sketch.inputs[0],'#define SOMETHING 1\n#include <Arduino.h>\n');
 assert.equal(start(grant),null);
});

test('tampering is rejected before use and while an accelerated job is in flight',async t=>{
 const {start,write,sketch}=fixture(t);
 const grant=await start().pending;
 const warm=start(grant),active=warm.adapt([sketch]);
 write(grant.gch,'PRECOMPILED');
 assert.throws(()=>active.finish(),/changed during compilation/);
 assert.equal(warm.adapt([sketch]),null);
 assert.equal(warm.stats.reason,'cache-changed');
 assert.equal(warm.stats.ready,false);
});

test('failed preparation, external includes and unverified headers cannot issue a grant',async t=>{
 const {start,headers,write,sketch}=fixture(t);
 const declined=start(null,async()=>({code:1,elapsedMs:4}));
 assert.equal(await declined.pending,null);
 assert.equal(declined.stats.reason,'compiler-declined');
 headers.push(sketch.inputs[0]);
 const external=start();assert.equal(await external.pending,null);
 assert.equal(external.stats.reason,'non-platform-header');
 headers.pop();
 write(headers[1],'#define LED 3\n');
 const changed=start();assert.equal(await changed.pending,null);
 assert.equal(changed.stats.reason,'unverified-header');
});

test('no speculative jobs for reference runs, limited workers, existing PCH plans or other targets',t=>{
 const {start,c,plan}=fixture(t);
 c.jobs=3;assert.equal(start(),null);c.jobs=4;
 c.features.sessionHistory=false;assert.equal(start(),null);c.features.sessionHistory=true;
 c.directExecutionReference=true;assert.equal(start(),null);c.directExecutionReference=false;
 plan.rules.push({kind:'pch'});assert.equal(start(),null);plan.rules.pop();
 plan.props['build.mcu']='esp32c6';assert.equal(start(),null);
 c.fqbn='arduino:avr:uno';assert.equal(start(),null);
});

test('custom cores must guard Arduino.h and not expand time-dependent builtins',async t=>{
 const {start,headers,write,before}=fixture(t);
 function replaceCore(text){
  write(headers[0],text);
  before.rows[0]=[headers[0],'file',Buffer.byteLength(text),sha(text)];
 }
 replaceCore('int unguarded;\n');
 const unguarded=start();
 assert.equal(await unguarded.pending,null);
 assert.equal(unguarded.stats.reason,'unguarded-header');
 assert.equal(unguarded.stats.started,false);
 replaceCore('#pragma once\nconst char* timeOfDay=__TIME__;\n');
 const clock=start();
 assert.equal(await clock.pending,null);
 assert.equal(clock.stats.reason,'unverified-header');
});
