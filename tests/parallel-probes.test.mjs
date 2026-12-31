import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {buildIndex} from '../src/resolver.mjs';
import {parallelProbes,probePrefixes} from '../src/native/parallel-probes.mjs';
import {DiscoveryPool} from '../src/native/discovery-pool.mjs';
import {withBuildDiagnostics,currentWarningCount,observeCommandDiagnostics} from '../src/build-resource-evidence.mjs';

function fixture(t){
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'ck 发现-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const source=path.join(cwd,'sketch.cpp'),scratch=path.join(cwd,'scratch'),rsp=path.join(cwd,'opts.rsp');
 fs.mkdirSync(scratch);
 fs.writeFileSync(source,'#include <Alpha.h>\n');
 fs.writeFileSync(rsp,'-DFLAG=1');
 const makeCommand=dirs=>[process.execPath,'-E','-CC','-x','c++','@'+rsp,...dirs.map(d=>'-I'+d),source,'-o',path.join(scratch,'main.cpp'),'-dD','-H'];
 const first=['A'],second=['A','B'],pool=new DiscoveryPool(4);
 const start=(run,prefixes=[first,second])=>parallelProbes({prefixes,makeCommand,source,cwd,scratch,pool,run});
 return {cwd,source,scratch,rsp,first,second,makeCommand,start};
}
const output=argv=>argv[argv.indexOf('-o')+1];

test('include hints respect local shadowing, order, duplicates and worker budget',t=>{
 const {cwd}=fixture(t),root=path.join(cwd,'libraries');
 for(const name of ['Alpha','Beta','Gamma','Local']){
  fs.mkdirSync(path.join(root,name),{recursive:true});
  fs.writeFileSync(path.join(root,name,name+'.h'),'');
 }
 fs.writeFileSync(path.join(cwd,'Local.h'),'');
 const index=buildIndex([{dir:root,location:'user'}]);
 const hints=probePrefixes(index,['Local.h','Beta.h','Beta.h','Unknown.h','Alpha.h','Gamma.h'],'esp32',[cwd],['core'],2);
 const beta=path.join(root,'Beta');
 assert.deepEqual(hints,[['core',beta],['core',beta,path.join(root,'Alpha')]]);
 // The entry itself does not name Gamma. Follow a sibling header once,
 // leave a cycle and a path escaping the library alone.
 fs.writeFileSync(path.join(beta,'Beta.h'),'#include "Bridge.h"\n');
 fs.writeFileSync(path.join(beta,'Bridge.h'),'#include "Beta.h"\n#include "../Alpha/Alpha.h"\n#include <Gamma.h>\n');
 const nested=buildIndex([{dir:root,location:'user'}]);
 assert.deepEqual(probePrefixes(nested,['Beta.h'],'esp32',[cwd],[],2),[[beta],[beta,path.join(root,'Gamma')]]);
 assert.deepEqual(probePrefixes(nested,['Beta.h'],'esp32',[cwd],[],1),[[beta]]);
});

test('only a matching ordered probe publishes its bytes or diagnostics',async t=>withBuildDiagnostics(async()=>{
 const {start,first,second,makeCommand,scratch}=fixture(t),paths=new Set();
 const probes=start(async argv=>{
  paths.add(output(argv));
  const ok=argv.includes('-IB');
  const stderr=ok?'warning: checked\n':'fatal error: Beta.h: No such file or directory\n';
  const result={code:ok?0:1,stderr,stderrBytes:Buffer.from(stderr)};
  observeCommandDiagnostics(result);
  if(ok)fs.writeFileSync(output(argv),'preprocessed');
  return result;
 });
 // Missing predictions must not yield to lower priority work in the pool.
 assert.equal(probes.take(['B','A'],makeCommand(['B','A'])),null);
 assert.equal(probes.take(first,[...makeCommand(first),'-DOTHER']),null);
 const miss=await probes.take(first,makeCommand(first));
 assert.equal(miss.result.code,1);
 assert.equal(miss.result.stderrBytes.toString(),miss.result.stderr);
 assert.equal(currentWarningCount(),0);
 const hit=await probes.take(second,makeCommand(second));
 assert.equal(hit.bytes.toString(),'preprocessed');
 assert.equal(probes.take(second,makeCommand(second)),null);
 await probes.close();
 assert.equal(currentWarningCount(),1);
 assert.equal(paths.size,2);
 assert(!paths.has(output(makeCommand(first))));
 assert.deepEqual(fs.readdirSync(scratch),[]);
 assert.deepEqual(probes.stats,{started:2,consumed:2,discarded:0});
}));

test('ignore changed response files, changed source, errors and missing captures',async t=>{
 const {source,rsp,start,first,makeCommand,scratch}=fixture(t);
 for(const fail of ['source','flags','unreadable','diagnostic','spawn','missing']){
  const probes=start(async argv=>{
   if(fail==='spawn')throw Error('compiler unavailable');
   if(fail==='diagnostic')return {code:1,stderr:'preprocessor failed'};
   if(fail!=='missing')fs.writeFileSync(output(argv),'early');
   if(fail==='flags')fs.appendFileSync(rsp,' -DNEW');
   if(fail==='source')fs.appendFileSync(source,'int x;');
   if(fail==='unreadable')fs.unlinkSync(rsp);
   return {code:0};
  },[first]);
  assert.equal(await probes.take(first,makeCommand(first)),null,fail);
  await probes.close();
  assert.deepEqual(probes.stats,{started:1,consumed:0,discarded:1});
  assert.deepEqual(fs.readdirSync(scratch),[]);
  fs.writeFileSync(rsp,'-DFLAG=1');
 }
});

test('closing after an unrelated discovery failure drains writers and suppresses unused warnings',async t=>withBuildDiagnostics(async()=>{
 const {start,first,makeCommand,scratch}=fixture(t);
 const gate=Promise.withResolvers(),started=Promise.withResolvers();
 const probes=start(async argv=>{
  started.resolve();
  await gate.promise;
  const result={code:0,stderr:'warning: speculative only'};
  observeCommandDiagnostics(result);
  fs.writeFileSync(output(argv),'discard');
  return result;
 });
 await started.promise;
 let closed=false;
 const closing=probes.close().then(()=>closed=true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(closed,false);
 gate.resolve();
 await closing;
 assert.equal(probes.take(first,makeCommand(first)),null);
 assert.equal(probes.stats.discarded,2);
 assert.equal(currentWarningCount(),0);
 assert.deepEqual(fs.readdirSync(scratch),[]);
}));
