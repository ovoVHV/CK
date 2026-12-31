import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {compactLinkMap} from '../src/native/link-map.mjs';
import {responses} from '../src/native/plan.mjs';
import {linkExecution} from '../src/native/link-paths.mjs';

function fixture(t,riscv=false){
 const sysroot=fs.mkdtempSync(path.join(os.tmpdir(),'ck 链接-'));
 t.after(()=>fs.rmSync(sysroot,{recursive:true,force:true}));
 const tools=path.join(sysroot,'packages/esp32/tools');
 const sdk=path.join(tools,riscv?'esp32c3-libs/3.3.6-cn':'esp32s3-libs/3.3.6');
 const compiler=path.join(tools,riscv?'esp-rv32/2511/bin/riscv32-esp-elf-g++.exe':'esp-x32/2511/bin/xtensa-esp32s3-elf-g++.exe');
 const flags=path.join(sdk,'flags/ld_flags'),libs=path.join(sdk,'flags/ld_libs');
 fs.mkdirSync(path.dirname(flags),{recursive:true});
 fs.writeFileSync(flags,'-nostartfiles -Wl,--cref -Wl,--gc-sections -u app_main\n');
 fs.writeFileSync(libs,'-la -lb -la');
 const build=path.join(sysroot,'build'),config={sysroot,features:{coldScheduling:true}};
 const props={'build.arch':'ESP32','compiler.sdk.path':sdk};
 const argv=[compiler,'-Wl,--Map='+path.join(build,'sketch.ino.map'),'@'+flags,'-Wl,--start-group','@'+libs,'-Wl,--end-group','-o',path.join(build,'sketch.ino.elf')];
 const expanded=responses(argv.slice(1),sysroot).expanded;
 const select=()=>compactLinkMap(config,props,argv,expanded,build);
 return {flags,config,props,argv,expanded,build,select};
}

test('compact output preserves map, repeated libraries, options and Unicode build paths',t=>{
 for(const riscv of [false,true]){
  const {flags,config,argv,expanded,build,select}=fixture(t,riscv);
  const bytes=fs.readFileSync(flags),result=select();
  const expected=expanded.map(a=>a==='-Wl,--cref'?'-Wl,--no-print-map-discarded':a);
  assert.deepEqual(result.expanded,expected);
  assert.deepEqual(responses(result.argv.slice(1),config.sysroot).expanded,expected);
  assert.deepEqual(fs.readFileSync(flags),bytes);
  const actual=linkExecution(result.argv,config.sysroot,build,{expanded:result.expanded});
  assert.equal(actual.directory,build);
  assert.equal(actual.argv[1],'-Wl,--Map=./sketch.ino.map');
  assert.deepEqual(actual.argv.filter(x=>x.startsWith('-l')),['-la','-lb','-la']);
  assert.equal(argv[2],'@'+flags);
 }
});

test('custom and ambiguous link recipes keep full map diagnostics',t=>{
 for(const change of [
  f=>f.config.features.coldScheduling=false,
  f=>f.config.nativeImageReference=true,
  f=>f.config.buildProperties=['compiler.extra_flags=-DDEMO'],
  f=>f.props['compiler.c.elf.extra_flags']='-Wl,--verbose',
  f=>f.props['build.arch']='AVR',
  f=>f.argv[0]=f.argv[0].replace('2511','unknown'),
  f=>f.argv[1]='-Wl,--Map=other.map',
  f=>f.argv.push(f.argv[2]),
  f=>f.expanded.push('-Wl,--cref'),
  f=>f.expanded.push('-Wl,--print-map-discarded'),
  f=>fs.appendFileSync(f.flags,' @nested'),
  f=>fs.appendFileSync(f.flags,' "-DName=two words"'),
  f=>fs.writeFileSync(f.flags,'-nostartfiles'),
  f=>f.argv.push('x'.repeat(30000)),
 ]){
  const f=fixture(t);
  change(f);
  assert.equal(f.select(),null,String(change));
 }
});
