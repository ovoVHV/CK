import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {toolArguments} from '../src/native/tool-arguments.mjs';
import {executeBatch} from '../src/direct-executor.mjs';

function scratch(t){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'ck args '));
 t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 return d;
}
test('only oversized GNU links and archives move to private response files',t=>{
 const directory=scratch(t),output=path.join(directory,'a.elf');
 const argv=['target-g++.exe','@sdk.rsp','C:\\a b\\c.o','he"llo','','a.o','a.o',...Array(4000).fill('objects/b.o')];
 const original=[...argv],rule={kind:'link',argv,output,directory};
 for(const update of [{kind:'compile'},{compilerCache:{}},{argv:['other.exe',...argv.slice(1)]},{argv:argv.slice(0,4)}]){
  assert.deepEqual(toolArguments({...rule,...update}),{args:(update.argv??argv).slice(1)});
 }
 const a=toolArguments(rule),b=toolArguments({...rule,kind:'archive',argv:['avr-gcc-ar.exe',...argv.slice(1)]});
 assert.deepEqual(argv,original);
 assert.notDeepEqual(a.args,b.args);
 for(const item of [a,b]){
  assert.equal(item.args.length,1);assert.match(item.args[0],/^@/);
  const file=path.resolve(directory,item.args[0].slice(1));
  assert.deepEqual(fs.readFileSync(file,'utf8').trimEnd().split('\n').map(s=>JSON.parse(s)),original.slice(1));
  item.cleanup();assert(!fs.existsSync(path.dirname(file)));
 }
 assert.throws(()=>toolArguments({...rule,argv:[...argv,'bad\noperand']}));
});
test('failed process creation drains and removes the response file',async t=>{
 const directory=scratch(t),output=path.join(directory,'file.elf');
 await assert.rejects(executeBatch([{kind:'link',argv:[path.join(directory,'absent-g++.exe'),...Array(5000).fill('module.o')],directory,output}],1),{code:'ENOENT'});
 assert.deepEqual(fs.readdirSync(directory),[]);
});
// Optional integration against an installed GNU cross-toolchain.
for(const prefix of (process.env.CK_TEST_GNU_PREFIXES??'').split(';').filter(Boolean)){
 test(path.basename(prefix)+' real GNU archive and link over 32K, with spaces and nested SDK response',async t=>{
  const directory=scratch(t);
  const run=(name,args)=>{
   const result=spawnSync(prefix+name,args,{cwd:directory,encoding:'utf8',windowsHide:true});
   assert.equal(result.status,0,result.error?.message??result.stderr);return result.stdout.trim();
  };
  fs.writeFileSync(path.join(directory,'source.c'),'int main(void){return 9;}\n');
  const flags=prefix.endsWith('avr-')?['-Os','-flto','-fuse-linker-plugin','-mmcu=atmega328p']:[];
  run('gcc',[...flags,'-c','source.c','-o','main.o']);
  const members=Array.from({length:430},(_,i)=>'spaced member '+i+'-'+'x'.repeat(65)+'.o');
  for(const m of members)fs.copyFileSync(path.join(directory,'main.o'),path.join(directory,m));
  const archive=path.join(directory,'tool test.a');
  const bin=path.join(directory,'image.elf');
  fs.writeFileSync(path.join(directory,'sdk opts.rsp'),'-nostdlib -Wl,-e,main\n');
  fs.writeFileSync(path.join(directory,'empty.c'),'/* no common symbols */\n');
  run('gcc',[...flags,'-c','empty.c','-o','empty.o']);
  const objects=members.map(m=>'data '+m);
  for(const m of objects)fs.copyFileSync(path.join(directory,'empty.o'),path.join(directory,m));
  const driver=flags.length?'gcc':'g++';
  const options=[...flags,'@sdk opts.rsp','-o',bin,'main.o'];
  run(driver,options);
  const reference=fs.readFileSync(bin);
  fs.unlinkSync(bin);
  const link=[prefix+driver+'.exe',...options,...objects];
  const ar=[prefix+'gcc-ar.exe','rcs',archive,...members];
  assert.ok(ar.join(' ').length>32768&&link.join(' ').length>32768);
  await executeBatch([{kind:'archive',directory,output:archive,argv:ar},{kind:'link',directory,output:bin,argv:link}],1);
  assert.deepEqual(run('ar',['t',archive]).split(/\r?\n/),members);
  assert(fs.statSync(bin).size>100);
  for(const [name,from] of [['original',reference],['long',fs.readFileSync(bin)]]){
   fs.writeFileSync(path.join(directory,name+'.elf'),from);
   run('objcopy',['-O','binary',name+'.elf',name+'.bin']);
  }
  const bytes=fs.readFileSync(path.join(directory,'original.bin'));
  assert(bytes.length>0);
  assert.deepEqual(fs.readFileSync(path.join(directory,'long.bin')),bytes);
  assert(!fs.readdirSync(directory).some(f=>f.startsWith('.ck-argv-')));
 });
}
