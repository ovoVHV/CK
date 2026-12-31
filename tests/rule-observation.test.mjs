import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {observeRules} from '../src/native/rule-observation.mjs';
import {commandKey,NativeScheduler,proof} from '../src/scheduler.mjs';
import {compileIdentity,observeDiscoveryCompile,acceptsDiscoveryCompile} from '../src/native/discovery-compile-proof.mjs';

function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-read-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=name=>path.join(dir,name);
 const write=(name,text)=>fs.writeFileSync(file(name),text);
 write('common.h','A');write('opts','@nested -O2');write('nested','-DBOARD=1');
 const rules=['a','b'].map(name=>{
  const src=name+'.cpp',out=src+'.o',dep=src+'.d';
  write(src,'#include "common.h"');write(out,'object '+name);write(dep,out+': '+src+' common.h\n');
  return {kind:'compile',directory:dir,argv:[process.execPath,'@opts',file(src),'-o',file(out)],inputs:[file(src)],output:file(out),depfile:file(dep)};
 });
 return {dir,file,write,rules};
}

test('receipt binds parsed dependencies, response expansion and cached bytes; no memo survives an edit',t=>{
 const {dir,file,write,rules}=fixture(t);
 write('core.a','archive');
 rules.push({kind:'archive',directory:dir,argv:['ar','rcs'],inputs:rules.map(r=>r.output),output:file('core.a')});
 const stats={reads:0,bytes:0},a=observeRules({rules},stats);
 assert.equal(stats.reads,fs.readdirSync(dir).length);
 assert.deepEqual(a[0].inputs,['a.cpp','opts','nested','common.h'].map(n=>proof(file(n))));
 assert.equal(a[0].key,commandKey(rules[0]));
 assert.deepEqual(a[2].inputs,[a[0].proof,a[1].proof]);
 const st=fs.statSync(file('common.h'));write('common.h','B');fs.utimesSync(file('common.h'),st.atime,st.mtime);
 write('nested','-DBOARD=2');write('a.cpp.o','changed!');write('b.cpp.d','b.cpp.o: b.cpp\n');
 const b=observeRules({rules});
 assert.equal(a[0].bytes.toString(),'object a');
 assert.notEqual(a[0].key,b[0].key);
 assert.notEqual(a[0].inputs.at(-1).sha256,b[0].inputs.at(-1).sha256);
 assert.notDeepEqual(a[1].dependencyMetadata,b[1].dependencyMetadata);
 assert.equal(b[1].inputs.length,3);
 assert.deepEqual(b[2].inputs[0],proof(file('a.cpp.o')));
 write('nested','@opts');assert.throws(()=>observeRules({rules}),/cycle/);
 write('nested','-DOK');write('a.cpp.d','broken');assert.throws(()=>observeRules({rules}),/dependency/);
});
test('discovery reads each response and depfile once; admission still detects a later edit',t=>{
 const {rules:[r],file,write}=fixture(t);
 const identity=compileIdentity(r.argv,r.directory);
 const reads=t.mock.method(fs,'readFileSync');
 const grant=observeDiscoveryCompile({argv:r.argv,identity,cwd:r.directory,source:r.inputs[0],output:r.output,depfile:r.depfile});
 const files=reads.mock.calls.map(c=>c.arguments[0]);
 reads.mock.restore();
 assert.deepEqual(grant.positiveIncludes,[file('a.cpp'),file('common.h')]);
 for(const name of ['opts','nested','a.cpp.d'])assert.equal(files.filter(f=>f===file(name)).length,1);
 assert(acceptsDiscoveryCompile(grant,r));
 write('a.cpp.d','a.cpp.o: a.cpp\n');
 assert(!acceptsDiscoveryCompile(grant,r));
 write('a.cpp.d','a.cpp.o: a.cpp common.h\n');
 write('nested','-DBOARD=2');
 assert(!acceptsDiscoveryCompile(grant,r));
});
test('scheduler repairs a corrupt object and depfile from independently checked history',async t=>{
 const {dir,rules,write,file}=fixture(t);
 const produced=new Map(rules.map(r=>[r.output,observeDiscoveryCompile({
  argv:r.argv,cwd:dir,identity:compileIdentity(r.argv,dir),source:r.inputs[0],output:r.output,depfile:r.depfile
 })]));
 const scheduler=new NativeScheduler(),identity={context:'a',assets:'b',fixedAssets:'b',namespace:'c'};
 const first=await scheduler.execute({}, {rules},identity,{produced});
 assert(first.decisions.every(x=>x.decision==='UseDiscoveryObject'));first.commit();
 write('a.cpp.o','damaged!');write('b.cpp.d','broken');
 const repaired=await scheduler.execute({}, {rules},identity);
 assert.deepEqual(repaired.decisions.map(x=>x.reason),['output-content-changed','dependency-metadata-changed']);
 assert(repaired.decisions.every(x=>x.decision==='Restore'));
 assert.deepEqual(repaired.records,first.records);
 assert.equal(fs.readFileSync(file('a.cpp.o'),'utf8'),'object a');
});
