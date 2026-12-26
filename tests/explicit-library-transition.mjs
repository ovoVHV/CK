// Run with the packaged Node and a normal V9 config. The fixture never
// touches installed libraries. Exercise two unknown libraries with the same
// header, API, folder name and source, but different data in a nested header.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {loadConfig} from '../src/config.mjs';
import {BuildController} from '../src/controller.mjs';
import {digest} from '../src/protocol.mjs';
import {formatBuildDiagnostics} from '../src/build-diagnostics.mjs';
import {firmwareData} from './project-folder-fixture.mjs';

const config=loadConfig(process.argv[2]);
const fqbn=process.argv[3]??'arduino:avr:uno';
const controller=new BuildController(config);
const workspace=path.join(config.paths.workspaceRoot,randomUUID());
const sketchDir=path.join(workspace,'source/sketch');
const out=path.join(config.paths.evidenceRoot,'switch-'+randomUUID());
const empty='void setup(){}\nvoid loop(){}\n';
const source='#include <Transition.h>\nvoid setup(){Serial.begin(9600);Serial.print(sample());}\nvoid loop(){}\n';
const rows=[];
function makeLibrary(id){
 const dir=path.join(out,id,'Transition');
 fs.mkdirSync(path.join(dir,'src'),{recursive:true});
 fs.writeFileSync(path.join(dir,'library.properties'),'name=Transition\nversion=1.0.0\narchitectures=*\n');
 fs.writeFileSync(path.join(dir,'src/Transition.h'),'#pragma once\nconst char *sample();\n');
 fs.writeFileSync(path.join(dir,'src/Transition.cpp'),'#include "Transition.h"\n#include "Data.h"\nconst char *sample(){return VALUE;}\n');
 setData(dir,id);
 return dir;
}
function setData(dir,id){fs.writeFileSync(path.join(dir,'src/Data.h'),'#define VALUE "PROBE_RESULT_'+id+'"\n');}
const a=makeLibrary('A'),b=makeLibrary('B');
async function compile(label,library,expected,{clean=false,damage,signature}={}){
 const libraries=library?[library]:[],code=library?source:empty;
 const request={requestId:randomUUID(),sysroot:config.paths.sysroot,workspace,sketchDir,fqbn,
  sourceSha256:digest(code),libraries,buildSignature:digest(signature??JSON.stringify(libraries)),forceClean:clean};
 const w=await controller.submit({protocolVersion:1,request,source:code});
 assert.ok(w.success,JSON.stringify(w.error));
 assert.equal(w.assetProof.sha256,w.postAssetProof.sha256);
 const coreRoot=path.join(workspace,'build','core')+path.sep;
 const core=w.taskDecisions.filter(d=>d.task==='compile'&&d.output.startsWith(coreRoot));
 const kept=core.filter(d=>d.decision==='Reuse').length;
 assert.ok(core.length>10);
 if(w.libraryChange){
  assert.equal(kept,core.length-Number(!!damage));
  assert.equal(w.libraryChange.coreRetained,kept);
  assert.ok(formatBuildDiagnostics(w).includes('板卡核心对象沿用 '+kept+'/'+core.length));
 }
 if(damage)assert.notEqual(core.find(d=>d.output===damage).decision,'Reuse');
 const image=w.artifacts.find(a=>a.name===(fqbn.startsWith('arduino:avr:')?'sketch.ino.hex':'sketch.ino.bin'));
 const bytes=fs.readFileSync(image.file),data=firmwareData(image.name,bytes);
 assert.equal(digest(bytes),image.sha256);
 for(const id of ['A','B','C'])assert.equal(data.includes('PROBE_RESULT_'+id),expected===id,label+' marker '+id);
 const row={label,kept,total:core.length,graph:w.graphReuse,hash:image.sha256,counts:w.counts};
 rows.push(row);
 await controller.acknowledge(request.requestId,{sourceSha256:w.sourceSha256,success:true});
 console.log(label,kept+'/'+core.length,w.counts.CompileGCC,w.graphReuse.reason);
 return {...row,object:core[0].output};
}
try{
 const cold=await compile('cold');
 const first=await compile('add',a,'A');
 const second=await compile('replace',b,'B');
 assert.notEqual(first.hash,second.hash);
 const back=await compile('return',a,'A');
 assert.equal(back.hash,first.hash);assert.equal(back.counts.CompileGCC,0);
 const file=path.join(b,'src/Data.h'),stamp=fs.statSync(file);
 setData(b,'C');fs.utimesSync(file,stamp.atime,stamp.mtime);
 const changed=await compile('modified-offline',b,'C');
 assert.equal(changed.graph.hit,false);assert.notEqual(changed.hash,second.hash);
 const damaged=changed.object,stat=fs.statSync(damaged),bytes=fs.readFileSync(damaged);
 bytes[0]^=1;fs.writeFileSync(damaged,bytes);fs.utimesSync(damaged,stat.atime,stat.mtime);
 const removed=await compile('remove',null,null,{damage:damaged});
 assert.equal(removed.hash,cold.hash);
 const signature=await compile('signature-only',null,null,{signature:'changed-without-libraries'});
 assert.equal(signature.kept,0);assert.equal(signature.hash,cold.hash);
 const fresh=await compile('force-clean',b,'C',{clean:true});
 assert.equal(fresh.kept,0);assert.equal(fresh.hash,changed.hash);
 assert.equal(rows.filter(x=>x.kept>0).length,5);
 console.log('PASS',out);
}finally{
 await controller.close();
 fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(rows,null,2));
}
