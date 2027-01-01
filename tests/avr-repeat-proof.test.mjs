import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validateAssets,validateSummary,verifyRepeat} from '../src/asset-engine.mjs';

test('bundled repeat rereads contents and both namespaces with the ordinary proof format',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-avr-proof-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const inputs=[path.join(dir,'中文库')],outputs=[path.join(dir,'build'),path.join(dir,'graph')];
 for(const d of [...inputs,...outputs])fs.mkdirSync(d);
 const header=path.join(inputs[0],'Test.h'),artifact=path.join(outputs[0],'sketch.ino.hex');
 fs.writeFileSync(header,'v1');fs.writeFileSync(artifact,'0001');
 const v={mode:'rust',workers:4,openWorkers:4,sizeGrouped:true,bufferBytes:262144};
 const i=validateAssets(inputs,v),o=validateAssets(outputs,v);
 const summary=validateSummary(inputs,v);
 for(const field of ['sha256','namespaceSha256','files','bytes'])assert.equal(summary[field],i[field]);
 const scan=()=>verifyRepeat(inputs,outputs,i.sha256,o.sha256,v);
 const good=scan();assert.ok(good);
 for(const [key,ref] of [['before',i],['after',i],['output',o]]){
  for(const field of ['sha256','namespaceSha256','files','bytes'])assert.equal(good[key][field],ref[field]);
 }
 const stamp=new Date(1700000000000);
 fs.utimesSync(header,stamp,stamp);fs.writeFileSync(header,'v2');fs.utimesSync(header,stamp,stamp);assert.equal(scan(),null);
 fs.unlinkSync(header);assert.equal(scan(),null);
 fs.writeFileSync(header,'v1');const candidate=path.join(inputs[0],'new-library');fs.mkdirSync(candidate);assert.equal(scan(),null);
 fs.rmdirSync(candidate);fs.writeFileSync(artifact,'0002');assert.equal(scan(),null);
 fs.writeFileSync(artifact,'0001');assert.ok(scan());
});

test('only live read leases cover the second pass, not prior calls or open writers',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ck-lease-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const tools=path.join(dir,'tools'),user=path.join(dir,'library'),out=path.join(dir,'build');
 for(const d of [tools,user,out])fs.mkdirSync(d);
 // Exercise the large-toolchain threshold with 8 MiB of physical storage.
 const sdk=path.join(tools,'sdk.a'),lib=path.join(user,'user.a');
 const n=8*1024*1024;
 fs.writeFileSync(sdk,Buffer.alloc(n,7));
 for(let k=1;k<64;k++)fs.linkSync(sdk,path.join(tools,k+'.a'));
 fs.writeFileSync(lib,Buffer.alloc(n,9));
 fs.writeFileSync(path.join(out,'firmware.bin'),'firmware');
 const inputs=[tools,user],v={mode:'rust',workers:4,openWorkers:4,sizeGrouped:true,bufferBytes:262144};
 const i=validateSummary(inputs,v),o=validateSummary([out],v);
 const scan=()=>verifyRepeat(inputs,[out],i.sha256,o.sha256,v,[tools]);
 const ok=scan();
 assert.equal(ok.before.hashedBytes,65*n);
 assert.equal(ok.before.pinnedBytes,64*n);
 assert.equal(ok.after.reusedBytes,64*n);
 assert.equal(ok.after.hashedBytes,n);
 assert.equal(ok.after.sha256,i.sha256);
 const writer=fs.openSync(sdk,'r+');
 try{
  const busy=scan();
  assert.equal(busy.after.reusedBytes,0);
  assert.equal(busy.after.hashedBytes,65*n);
  const stamp=fs.statSync(sdk).mtime;
  fs.writeSync(writer,Buffer.from([42]),0,1,0);
  fs.futimesSync(writer,stamp,stamp);
 }finally{fs.closeSync(writer);}
 assert.equal(scan(),null);
});
