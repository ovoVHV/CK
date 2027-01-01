import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {discoveryFrontier} from '../src/native/discovery-order.mjs';
import {projectReplay,sketchDiscovery,matchingProbe,rememberProbe} from '../src/native/project-rediscovery.mjs';
import {sketchSnapshot} from '../src/sketch-files.mjs';
import {discover,compilationDatabase} from '../src/discovery.mjs';
import {buildIndex} from '../src/resolver.mjs';
import children from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

test('a new search path re-enables later project probes and preserves resolver order',async t=>{
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'ck-probes-'));
 const sketchDir=path.join(workspace,'source/sketch'),lib=path.join(workspace,'Sensor');
 fs.mkdirSync(sketchDir,{recursive:true});fs.mkdirSync(lib);
 t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
 fs.writeFileSync(path.join(lib,'Sensor.h'),'');
 fs.writeFileSync(path.join(sketchDir,'sketch.ino'),'void setup(){}\nvoid loop(){}\n');
 fs.writeFileSync(path.join(sketchDir,'a.cpp'),'#include <Sensor.h>\n');
 fs.writeFileSync(path.join(sketchDir,'b.cpp'),'');
 const index=buildIndex([{dir:lib,location:'user',single:true}]);
 const c={workspace,sketchDir,sysroot:workspace,jobs:4,discoveryCompileReference:true,discoveryPreprocessReference:true};
 const p={'build.arch':'avr','build.core.path':workspace,'build.variant.path':workspace,'compiler.cpp.flags':'-Os',
  'recipe.cpp.o.pattern':'fake -Os {includes} "{source_file}" -o "{object_file}"'};
 const unchangedUnits=new Set(['sketch.ino.cpp','b.cpp'].map(n=>path.join(workspace,'build/sketch',n)));
 const calls=[];
 let needsLibrary=true;
 const mock=t.mock.method(children,'spawn',(_,args)=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  const file=path.basename(args[args.indexOf('-o')-1]),linked=args.includes('-I'+lib);
  calls.push([file,linked]);
  queueMicrotask(()=>{
   const missing=needsLibrary&&!linked&&file==='a.cpp';
   if(missing)child.stderr.write('fatal error: Sensor.h: No such file or directory');
   child.stderr.end();child.stdout.end();child.emit('close',missing?1:0);
  });
  return child;
 });
 try{
  syncBuiltinESMExports();
  const result=await discover(c,p,index,{unchangedUnits});
  assert.deepEqual(result.includes,[workspace,workspace,lib]);
  assert.deepEqual(calls,[['a.cpp',false],['a.cpp',true],['b.cpp',true]]);
  assert.equal(result.timings.skippedProjectProbes,1);
  calls.length=0;needsLibrary=false;
  const clean=await discover(c,p,index,{unchangedUnits});
  assert.deepEqual(calls,[['a.cpp',false]]);
  assert.equal(clean.timings.skippedProjectProbes,2);
  assert.deepEqual(clean.selected,[]);
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});

test('ESP rediscovery follows nested missing headers in compiler order without building unused PCHs',async t=>{
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'ck-nested-'));
 t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
 const sketchDir=path.join(workspace,'source/sketch'),libs=path.join(workspace,'libs');
 fs.mkdirSync(sketchDir,{recursive:true});
 fs.writeFileSync(path.join(sketchDir,'sketch.ino'),'#include <Sensor.h>\nvoid setup(){}\nvoid loop(){}\n');
 fs.writeFileSync(path.join(sketchDir,'member.cpp'),'void example(){}\n');
 for(const name of ['Sensor','Wire']){
  const dir=path.join(libs,name);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,name+'.h'),'#pragma once\n');
 }
 const sensor=path.join(libs,'Sensor'),wire=path.join(libs,'Wire');
 fs.writeFileSync(path.join(sensor,'Private.h'),'#ifndef LOCAL_H\n#define LOCAL_H\n#include <Wire.h>\n#endif\n');
 for(const name of ['a','b','c','d'])fs.writeFileSync(path.join(sensor,name+'.cpp'),
  '#include "Sensor.h"\n'+(name==='a'?'#include "Private.h"\n':''));
 const c={workspace,workspaceRoot:path.dirname(workspace),sketchDir,sysroot:workspace,jobs:5,discoveryCompileReference:true,discoveryPreprocessReference:true};
 const p={'build.arch':'esp32','build.core.path':workspace,'build.variant.path':workspace,'compiler.cpp.flags':'-Os',
  'recipe.cpp.o.pattern':'"'+process.execPath+'" -Os -c -MMD {includes} "{source_file}" -o "{object_file}"'};
 const index=buildIndex([{dir:libs,location:'user'}]),calls=[];
 const mock=t.mock.method(children,'spawn',(_,args)=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  const file=path.basename(args[args.indexOf('-o')-1]);
  const missing=!args.includes('-I'+sensor)?'Sensor.h':file==='a.cpp'&&!args.includes('-I'+wire)?'Wire.h':null;
  calls.push([file,missing,args.includes('-E')]);
  queueMicrotask(()=>{
   if(missing)child.stderr.write('fatal error: '+missing+': No such file or directory');
   child.stderr.end();child.stdout.end();child.emit('close',missing?1:0);
  });
  return child;
 });
 try{
  syncBuiltinESMExports();
  const d=await discover(c,p,index);
  assert.deepEqual(d.selected.map(l=>l.name),['Sensor','Wire']);
  assert.equal(d.timings.deferredByIncludeHint,3);
  assert.equal(d.timings.deferredByProjectBoundary,4);
  assert.deepEqual(calls.map(c=>c[0]),['sketch.ino.cpp','sketch.ino.cpp','member.cpp','a.cpp','a.cpp','b.cpp','c.cpp','d.cpp']);
  assert(calls.every(c=>c[2]));
  const generated=path.join(workspace,'build/sketch/sketch.ino.cpp');
  const trace=sketchDiscovery(d,generated,workspace);
  assert.deepEqual(trace.prefix,[{header:'Sensor.h',dir:sensor}]);
  calls.length=0;
  const replay={unchangedUnits:new Set([generated]),sketchPrefix:trace.prefix};
  const edited=await discover(c,p,index,replay);
  assert.equal(edited.timings.replayedSketchSelections,1);
  assert.deepEqual(edited.selected,d.selected);
  assert.deepEqual(calls.map(c=>c[0]),['member.cpp','a.cpp','a.cpp','b.cpp','c.cpp','d.cpp']);
  calls.length=0;
  const again=await discover(c,p,index,{...replay,verifiedProbes:edited.unitProbes});
  assert.deepEqual(calls,[['a.cpp','Wire.h',true]],'only the missing-header probe is run again');
  assert.deepEqual(again.selected,d.selected);
  assert.equal(again.timings.skippedLibraryProbes,4);
  assert.equal(again.timings.replayedProjectUnits,1);
  assert.equal(again.unitProbes.size,5);
  assert.equal(JSON.parse(JSON.stringify(again)).unitProbes,undefined);
  fs.writeFileSync(path.join(sensor,'Private.h'),'#pragma once\n');
  calls.length=0;
  const mismatch=await discover(c,p,index,{...replay,sketchPrefix:[{header:'Sensor.h',dir:wire}]});
  assert.equal(calls[0][0],'sketch.ino.cpp');
  assert.equal(mismatch.timings.skippedProjectProbes,0);
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});

test('a request uses the same captured bytes and units for discovery and the compilation database',async t=>{
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'ck-snapshot-'));
 t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
 const sketchDir=path.join(workspace,'source/sketch'),empty=path.join(workspace,'empty');
 fs.mkdirSync(sketchDir,{recursive:true});fs.mkdirSync(empty);
 const source='void setup(){}\nvoid loop(){}\n';
 fs.writeFileSync(path.join(sketchDir,'sketch.ino'),source);
 fs.writeFileSync(path.join(sketchDir,'only.cpp'),'int value=100;');
 const project={source,members:sketchSnapshot(sketchDir)};
 fs.writeFileSync(path.join(sketchDir,'only.cpp'),'int value=200;');
 fs.writeFileSync(path.join(sketchDir,'new.cpp'),'int next=3;');
 fs.writeFileSync(path.join(sketchDir,'sketch.ino'),'void setup(){bad();}\n');
 const c={workspace,sketchDir,sysroot:workspace,jobs:2,discoveryCompileReference:true};
 const p={'build.arch':'avr','build.core.path':empty,'build.variant.path':empty,
  'recipe.cpp.o.pattern':'fake -Os {includes} "{source_file}" -o "{object_file}"'};
 const unchangedUnits=new Set(['sketch.ino.cpp','only.cpp'].map(n=>path.join(workspace,'build/sketch',n)));
 const d=await discover(c,p,{libraries:[]},{unchangedUnits,project});
 const db=compilationDatabase(c,p,d,project.members);
 assert.deepEqual(db.map(r=>path.basename(r.file)),['only.cpp','sketch.ino.cpp']);
 assert.match(fs.readFileSync(db[0].file,'utf8'),/value=100/);
 assert(!fs.readFileSync(db[1].file,'utf8').includes('bad()'));
 assert.notEqual(sketchSnapshot(sketchDir).identity,project.members.identity);
});

test('discovery drains the boot image writer before fallback and reports its own failure',async t=>{
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'ck-boot-queue-'));
 t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
 const sketchDir=path.join(workspace,'source/sketch');
 fs.mkdirSync(sketchDir,{recursive:true});
 fs.writeFileSync(path.join(sketchDir,'sketch.ino'),'void setup(){}\nvoid loop(){}\n');
 const c={workspace,sketchDir,sysroot:workspace,jobs:4,discoveryCompileReference:true};
 const p={'build.arch':'esp32','build.core.path':workspace,'build.variant.path':workspace,
  'compiler.cpp.flags':'-Os','recipe.cpp.o.pattern':'fake -Os {includes} "{source_file}" -o "{object_file}" {unsupported}'};
 const began=Promise.withResolvers(),finish=Promise.withResolvers();
 let completed=false;
 const waiting=discover(c,p,{libraries:[]},{prepareBoot:async()=>{
  began.resolve();
  await finish.promise;
  fs.writeFileSync(path.join(workspace,'converted.bin'),'ready');
 }}).finally(()=>{completed=true;});
 const rejected=assert.rejects(waiting,/Unresolved recipe/);
 await began.promise;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(completed,false);
 finish.resolve();
 await rejected;
 assert.equal(fs.readFileSync(path.join(workspace,'converted.bin'),'utf8'),'ready');
 const unchangedUnits=new Set([path.join(workspace,'build/sketch/sketch.ino.cpp')]);
 await assert.rejects(discover(c,p,{libraries:[]},{unchangedUnits,prepareBoot:async()=>{throw Error('conversion failed');}}),/conversion failed/);
});

test('discovery bounds the prefix at the first potential missing library without changing order',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ck-order-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'lib'),src=path.join(dir,'src');
 fs.mkdirSync(src,{recursive:true});fs.mkdirSync(path.join(root,'wire'));
 const units=['a.cpp','b.cpp','c.cpp','d.cpp'].map(n=>({file:path.join(dir,n),base:dir}));
 const index={libraries:[{headers:['Wire.h','Foo.h']}]};
 const fresh=()=>discoveryFrontier(index,dir);
 fs.writeFileSync(units[0].file,'/*\n#include <Foo.h>\n*/\n#if 0\n#include <Wire.h>\n#endif\n');
 fs.writeFileSync(units[1].file,'#include "src/Motor.h"\n');
 fs.writeFileSync(path.join(src,'Motor.h'),'#ifndef MOTOR_H\n#define MOTOR_H\n#include "Motor.h"\n#include <Wire.h>\n#endif');
 fs.writeFileSync(units[2].file,'#include "b.cpp"');
 fs.writeFileSync(units[3].file,'');
 const original=structuredClone(units),prefix=fresh();
 assert.equal(prefix(units,[]),2);
 fs.writeFileSync(path.join(root,'wire/Wire.h'),'#pragma once\n');
 assert.equal(prefix(units,[path.join(root,'wire')]),4);
 assert.deepEqual(units,original);
 assert.equal(fresh()(units.map(x=>({...x,projectUnit:true,base:null})),[]),2);
 fs.writeFileSync(path.join(src,'Wire.h'),'');
 assert.equal(fresh()(units,[]),4);
});
test('late transitive dependencies fence a bulk queue without selecting inactive headers',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-wide-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const units=Array.from({length:48},(_,i)=>({file:path.join(dir,i+'.c'),base:dir}));
 for(const u of units)fs.writeFileSync(u.file,'#include "common.h"\n');
 fs.writeFileSync(path.join(dir,'common.h'),'#if 0\n#include <Never.h>\n#endif\n');
 fs.writeFileSync(units[39].file,'#include "adapter.h"\n');
 fs.writeFileSync(path.join(dir,'adapter.h'),'#ifdef CONFIG_USE_SENSOR\n#include <Sensor.h>\n#endif\n');
 const hint=discoveryFrontier({libraries:[{headers:['Never.h','Sensor.h']}]},dir);
 assert.equal(hint(units,[]),40);
 const lib=path.join(dir,'lib');fs.mkdirSync(lib);fs.writeFileSync(path.join(lib,'Sensor.h'),'');
 assert.equal(hint(units,[lib]),48);
});
test('project hints adapt to search order, including unrelated libraries and shadowing',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-multi-order-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const units=['Motor.cc','Display.cpp','Clock.cxx','Main.cpp'].map(name=>({file:path.join(dir,name),projectUnit:true}));
 const libraries=['SPI','SoftSerial','RTC'].map((name,i)=>{
  const root=path.join(dir,name);
  fs.mkdirSync(root);fs.writeFileSync(path.join(root,name+'.h'),'#pragma once\n');
  fs.writeFileSync(units[i].file,'#include "'+name+'.h"\n');
  return {root,headers:[name+'.h']};
 });
 fs.writeFileSync(units[3].file,'');
 const hint=discoveryFrontier({libraries},dir),dirs=[];
 for(const [i,lib] of libraries.entries()){
  assert.equal(hint(units,dirs),i+1);
  dirs.push(lib.root);
 }
 assert.equal(hint(units,dirs),units.length);
 fs.writeFileSync(path.join(dir,'SPI.h'),'// local instead of the installed SPI\n');
 assert.equal(discoveryFrontier({libraries},dir)(units,[]),2);
});

test('header edit re-probes its consumers, never guesses changed sketch or prior library resolution',t=>{
 const build=fs.mkdtempSync(path.join(os.tmpdir(),'ck-project-hint-'));
 t.after(()=>fs.rmSync(build,{recursive:true,force:true}));
 const root=path.join(build,'sketch'),file=n=>path.join(root,n);
 fs.mkdirSync(file('src'),{recursive:true});
 for(const n of ['Sketch.h','src/Delay.h','Motor.cpp','Other.cpp'])fs.writeFileSync(file(n),'A');
 const unchangedProjectUnits=(...args)=>projectReplay(...args)?.unchangedUnits??null;
 const prev=sketchSnapshot(root),source='void setup(){}\nvoid loop(){}\n';
 function rule(name,...deps){
  return {kind:'compile',output:file(name)+'.o',dependencyMetadata:{sha256:'dep'},
   inputs:[name,...deps].map(f=>({file:file(f)}))};
 }
 const core=path.join(build,'core');
 const rules=[rule('sketch.ino.cpp','Sketch.h','../core/Arduino.h'),rule('Motor.cpp','src/Delay.h'),rule('Other.cpp')];
 const index={sha256:'original'},sketchTrace={indexSha256:index.sha256,inputs:[file('Sketch.h')],prefix:[]};
 const state={source,template:{source},sketchTrace,plan:{build,rules},rules,d:{selected:[]},memberNames:JSON.stringify(prev.names),
  lastReceipt:{assetProof:{roots:[core]},projectFiles:prev.files.map(f=>({name:f.name,sha256:f.digest}))}};
 fs.writeFileSync(file('src/Delay.h'),'#include <SPI.h>\n');
 const current=sketchSnapshot(root);
 assert.deepEqual(unchangedProjectUnits(state,current,source,index),new Set([file('sketch.ino.cpp'),file('Other.cpp')]));
 assert.equal(unchangedProjectUnits(state,current,source,{sha256:'other'}),null);
 const chosen={...state,d:{selected:[{install_dir:'chosen'}]}};
 assert.deepEqual(unchangedProjectUnits(chosen,current,source,index),new Set([file('sketch.ino.cpp')]));
 const probes=chosen.d.unitProbes=new Map(),dirs=[core,root];
 for(const [name,header] of [['Other.cpp','Sketch.h'],['Motor.cpp','src/Delay.h'],
   ['../core/external.cpp','../unverified.h'],['../core/reads.cpp','src/Delay.h']]){
  const unit={file:file(name)};
  rememberProbe(probes,unit,{code:0,kind:'preprocess',positiveObservation:'compiler-H',
   positiveIncludes:[file(header)]},dirs,build);
 }
 const {verifiedProbes}=projectReplay(chosen,current,source,index);
 assert.deepEqual([...verifiedProbes.keys()],[file('Other.cpp')]);
 const unit={file:file('Other.cpp')};
 assert(matchingProbe(verifiedProbes,unit,dirs));
 assert(!matchingProbe(verifiedProbes,unit,[root,core]));
 assert(!matchingProbe(verifiedProbes,unit,[...dirs,build]));
 assert(!matchingProbe(verifiedProbes,unit,[core]));
 for(const code of [0,1]){
  const invalid=new Map();
  rememberProbe(invalid,unit,{code,kind:'compile',positiveObservation:'compiler-MMD-plus-complete-system-asset-proof',
   positiveIncludes:code?[unit.file]:[file('Sketch.h')]},dirs,build);
  assert.equal(invalid.size,0);
 }
 const input=f=>({sketchTrace:{...sketchTrace,inputs:[f]}});
 for(const patch of [{official:true},{template:null},{source:source+' '},{memberNames:''},
   {lastReceipt:{...state.lastReceipt,assetProof:null}},input(path.join(build,'core-local','Arduino.h')),
   {rules:[rule('sketch.ino.cpp','../source/sketch/src/Delay.h'),...rules.slice(1)]},
   {sketchTrace:null},input(file('src/Delay.h')),{rules:rules.slice(1)},{plan:{build,rules:[...rules,{kind:'pch'}]}}])
  assert.equal(unchangedProjectUnits({...state,...patch},current,source,index),null);
 fs.writeFileSync(file('Sketch.h'),'B');
 assert.equal(unchangedProjectUnits(state,sketchSnapshot(root),source,index),null);
});
