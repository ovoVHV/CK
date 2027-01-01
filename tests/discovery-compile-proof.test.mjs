import {DiscoveryPool} from '../src/native/discovery-pool.mjs';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import test from 'node:test';import assert from 'node:assert/strict';
import {compileIdentity,observeDiscoveryCompile,acceptsDiscoveryCompile,discoveryHeaderBatch} from '../src/native/discovery-compile-proof.mjs';
import {createHash} from 'node:crypto';
import {RequestLibraryPch} from '../src/native/library-pch.mjs';
test('discovery objects require a live grant, final command and intact source, dependencies and outputs',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-early-object-'));
 try{
  const source=path.join(dir,'library.cpp'),header=path.join(dir,'library.h'),output=path.join(dir,'library.o'),depfile=path.join(dir,'library.d'),rsp=path.join(dir,'opts.rsp');
  for(const [file,bytes]of [[source,'source'],[header,'header'],[output,'object'],[rsp,'-DFLAG=1']])fs.writeFileSync(file,bytes);
  const makePath=f=>f.replaceAll('\\','/').replaceAll(' ','\\ ');
  fs.writeFileSync(depfile,`${makePath(output)}: ${makePath(source)} ${makePath(header)}\n`);
  const argv=[process.execPath,'-c','@'+rsp,'-Ifirst','-Isecond',source,'-o',output],identity=compileIdentity(argv,dir);
  const grant=observeDiscoveryCompile({argv,cwd:dir,source,output,depfile,identity}),rule={kind:'compile',argv,directory:dir,output,depfile,inputs:[source]};
  assert(acceptsDiscoveryCompile(grant,rule));assert(!acceptsDiscoveryCompile(JSON.parse(JSON.stringify(grant)),rule));
  assert.equal(observeDiscoveryCompile({argv,actualArgv:[...argv,'-include','untrusted.hpp'],pchGrant:{},cwd:dir,source,output,depfile,identity}),null);
  assert(!acceptsDiscoveryCompile(grant,{...rule,argv:argv.map(x=>x==='-Ifirst'?'-Isecond':x==='-Isecond'?'-Ifirst':x)}));
  assert(!acceptsDiscoveryCompile(grant,{...rule,argv:[...argv,'-DNEW=1']}));
  for(const file of [source,header,output,depfile,rsp]){const bytes=fs.readFileSync(file),s=fs.statSync(file);fs.writeFileSync(file,Buffer.alloc(bytes.length,120));fs.utimesSync(file,s.atime,s.mtime);assert(!acceptsDiscoveryCompile(grant,rule),file);fs.writeFileSync(file,bytes);}
  fs.unlinkSync(output);assert(!acceptsDiscoveryCompile(grant,rule));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('one batch shares input reads but rechecks each output and never carries proof to the next batch',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-object-batch-'));
 try{
  const header=path.join(dir,'common.h');fs.writeFileSync(header,'first!');
  const records=['a','b'].map(name=>{
   const source=path.join(dir,name+'.cpp'),output=path.join(dir,name+'.o'),depfile=path.join(dir,name+'.d');
   fs.writeFileSync(source,'source');fs.writeFileSync(output,'object');
   const escape=f=>f.replaceAll('\\','/').replaceAll(' ','\\ ');
   fs.writeFileSync(depfile,`${escape(output)}: ${escape(source)} ${escape(header)}\n`);
   const argv=[process.execPath,'-c',source,'-o',output],rule={kind:'compile',argv,directory:dir,output,depfile,inputs:[source]};
   return {rule,record:observeDiscoveryCompile({argv,cwd:dir,source,output,depfile,identity:compileIdentity(argv,dir)})};
  });
  const reads=new Map(),memo=new Map(),get=file=>{if(!memo.has(file)){reads.set(file,(reads.get(file)??0)+1);memo.set(file,{sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')});}return memo.get(file);};
  for(const {rule,record} of records)assert(acceptsDiscoveryCompile(record,rule,get));
  assert.equal(reads.get(header),1);
  const {rule,record}=records[1];fs.writeFileSync(rule.output,'forged');assert(!acceptsDiscoveryCompile(record,rule,get));
  fs.writeFileSync(rule.output,'object');const s=fs.statSync(header);fs.writeFileSync(header,'second');fs.utimesSync(header,s.atime,s.mtime);
  memo.clear();for(const {rule,record} of records)assert(!acceptsDiscoveryCompile(record,rule,get));
  assert.equal(reads.get(header),2);
  assert(!acceptsDiscoveryCompile(JSON.parse(JSON.stringify(record)),rule,get));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});


test('only verified installed headers share reads until seal; admission needs fresh bytes',t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'ck-sdk-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const sdk=path.join(cwd,'packages','vendor','tools','sdk'),user=path.join(cwd,'libraries');
 for(const dir of [sdk,user])fs.mkdirSync(dir,{recursive:true});
 const header=path.join(sdk,'Public.h'),privateHeader=path.join(user,'Public.h'),unlisted=path.join(sdk,'Extra.h');
 const props={'compiler.sdk.path':sdk},config={sysroot:cwd};
 const digest=s=>createHash('sha256').update(s).digest('hex');
 const rows=[header,privateHeader].map(file=>[file,'file',3,digest('old')]);
 for(const f of [header,privateHeader,unlisted])fs.writeFileSync(f,'old');
 const batch=discoveryHeaderBatch(config,props,rows);
 const compile=(name,group)=>{
  const source=path.join(cwd,name+'.cpp'),output=path.join(cwd,name+'.o'),depfile=path.join(cwd,name+'.d');
  const argv=[process.execPath,'-c',source,'-o',output],rule={kind:'compile',argv,directory:cwd,output,depfile,inputs:[source]};
  const esc=f=>f.replaceAll('\\','/').replaceAll(' ','\\ ');
  fs.writeFileSync(source,'source');fs.writeFileSync(output,'obj');
  fs.writeFileSync(depfile,esc(output)+': '+[source,header,privateHeader,unlisted].map(esc).join(' ')+'\n');
  const record=group.observe({argv,cwd,source,output,depfile,identity:compileIdentity(argv,cwd)});
  return ()=>acceptsDiscoveryCompile(record,rule);
 };
 const first=compile('a',batch);
 for(const f of [privateHeader,unlisted])fs.writeFileSync(f,'new');
 const second=compile('b',batch);
 assert(!first());assert(!second());
 batch.seal();
 assert.equal(batch.stats.shared,1);assert.equal(batch.stats.rechecked,1);
 assert(!first());assert(second());
 assert.throws(()=>compile('c',batch),/Closed/);
 const later=discoveryHeaderBatch(config,props,rows),third=compile('c',later);
 const st=fs.statSync(header);
 fs.writeFileSync(header,'bad');fs.utimesSync(header,st.atime,st.mtime);
 assert(!second());
 assert.throws(()=>later.seal(),/Installed header changed/);
 assert.throws(()=>later.seal(),/Closed/);
 assert(!third());
 const fresh=discoveryHeaderBatch(config,props,rows);
 assert.throws(()=>compile('d',fresh),/Installed header changed/);
 assert.equal(discoveryHeaderBatch({...config,features:{batchInputProof:false}},props,rows),null);
 assert.equal(discoveryHeaderBatch(config,props,undefined),null);
});

test('PCH observations bind original header bytes once and recheck them at object admission',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-pch-proof-'));
 const workspace=path.join(dir,'session'),cwd=dir,source=path.join(dir,'a.cpp'),header=path.join(dir,'original.h');
 const output=path.join(dir,'a.o'),depfile=path.join(dir,'a.d'),argv=[process.execPath,'-c',source,'-o',output];
 const rule={kind:'compile',argv,directory:cwd,output,depfile,inputs:[source]};
 const escape=file=>file.replaceAll('\\','/').replaceAll(' ','\\ ');
 const writeDeps=(file,target,deps)=>fs.writeFileSync(file,`${escape(target)}: ${deps.map(escape).join(' ')}\n`);
 const pch=new RequestLibraryPch({workspaceRoot:dir,workspace,sketchDir:path.join(workspace,'source/sketch'),sysroot:cwd},
  {run:(_priority,fn)=>fn()},async args=>{
   const target=args[args.indexOf('-o')+1];
   fs.writeFileSync(target,'binary');
   if(args.includes('-MF'))writeDeps(args[args.indexOf('-MF')+1],target,[header]);
   else writeDeps(depfile,target,[source]);
   return {code:0,elapsedMs:1};
  },()=>[]);
 try{
  fs.writeFileSync(header,'first!');fs.writeFileSync(source,'#include "original.h"\n');
  const plan=await pch.build({header,args:[process.execPath],entries:[1,2,3]});
  const {actual,grant}=await pch.compile(plan,argv,cwd),identity=compileIdentity(argv,cwd);
  const observe=()=>observeDiscoveryCompile({argv,actualArgv:actual,pchGrant:grant,cwd,source,output,depfile,identity});
  const record=observe();assert(acceptsDiscoveryCompile(record,rule));assert.equal(observe(),null);
  const s=fs.statSync(header);fs.writeFileSync(header,'wrong!');fs.utimesSync(header,s.atime,s.mtime);
  assert(!acceptsDiscoveryCompile(record,rule));
  await assert.rejects(pch.compile(plan,argv,cwd),/PCH input\/output changed/);
 }finally{await pch.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('PCH proof waits outside the pool, covers only its submission batch and rejects changed bytes',async t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'ck-pch-batch-')),workspace=path.join(cwd,'session');
 const header=path.join(cwd,'original.h'),pool=new DiscoveryPool(1);
 const escape=f=>f.replaceAll('\\','/').replaceAll(' ','\\ ');
 let mutate=null;
 const run=async args=>{
  const target=args[args.indexOf('-o')+1],build=args.includes('-MF');
  const file=build?args[args.indexOf('-MF')+1]:target.replace(/\.o$/,'.d');
  if(target.endsWith('broken.o'))return {code:1};
  if(target.endsWith('abort.o'))throw Error('interrupted');
  fs.writeFileSync(target,'binary');
  fs.writeFileSync(file,escape(target)+': '+escape(build?header:args[2])+'\n');
  if(target.endsWith('last.o')&&mutate){await new Promise(r=>setImmediate(r));mutate();}
  return {code:0,elapsedMs:1};
 };
 const pch=new RequestLibraryPch({workspaceRoot:cwd,workspace,sketchDir:path.join(workspace,'source/sketch'),sysroot:cwd},pool,run,()=>[]);
 t.after(async()=>{await pch.close();fs.rmSync(cwd,{recursive:true,force:true});});
 fs.writeFileSync(header,'first!');
 const plan=await pch.build({header,args:[process.execPath],entries:[1,2,3]});
 const compile=name=>{
  const source=path.join(cwd,name+'.cpp'),output=path.join(cwd,name+'.o');
  fs.writeFileSync(source,'#include "original.h"\n');
  return pch.compile(plan,[process.execPath,'-c',source,'-o',output],cwd);
 };
 const first=await Promise.allSettled(['one','broken','abort','last'].map(compile));
 assert(first[0].value.grant&&first[3].value.grant);
 assert.equal(first[1].value.grant,null);
 assert.match(first[2].reason.message,/interrupted/);
 assert.equal(plan.row.proofBatches,1);
 for(const file of [header,plan.wrapper,plan.gch]){
  const original=fs.readFileSync(file),stat=fs.statSync(file);
  mutate=()=>{fs.writeFileSync(file,Buffer.alloc(original.length,120));fs.utimesSync(file,stat.atime,stat.mtime);};
  const bad=await Promise.allSettled(['one','two','last'].map(compile));
  for(const r of bad){assert.equal(r.status,'rejected');assert.match(r.reason.message,/PCH input\/output changed/);}
  fs.writeFileSync(file,original);
 }
 mutate=null;
 assert((await compile('one')).grant);
 assert.equal(plan.row.proofBatches,2);
 for(const ext of ['.o','.d']){
  mutate=()=>fs.writeFileSync(path.join(cwd,'one'+ext),'overwritten');
  const [first]=await Promise.all(['one','last'].map(compile));
  const source=path.join(cwd,'one.cpp'),output=path.join(cwd,'one.o'),depfile=path.join(cwd,'one.d');
  const argv=[process.execPath,'-c',source,'-o',output];
  const observe=()=>observeDiscoveryCompile({argv,cwd,actualArgv:first.actual,pchGrant:first.grant,source,output,depfile,identity:compileIdentity(argv,cwd)});
  if(ext==='.d')assert.throws(observe,/dependency file changed/);
  else assert(!acceptsDiscoveryCompile(observe(),{kind:'compile',argv,directory:cwd,output,depfile,inputs:[source]}));
 }
});
