import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {independentPartitions} from '../src/scheduler.mjs';

function fixture(){
 const build=path.resolve('中文 项目','build'),directory=path.dirname(build);
 const csv=path.join(build,'partitions.csv'),output=path.join(build,'sketch.ino.partitions.bin');
 const link={name:'link',kind:'link',directory,inputs:[path.join(build,'core.a')],output:path.join(build,'sketch.ino.elf')};
 const part={name:'partitions',kind:'image',directory,inputs:[csv],output,
  argv:[path.join(directory,'gen_esp32part.exe'),'-q',csv,output]};
 const merge={name:'merge',kind:'image',directory,inputs:[link.output,output],output:path.join(build,'sketch.ino.merged.bin')};
 const plan={build,props:{'build.arch':'ESP32'},rules:[link,part,merge]};
 return {plan,link,part,csv};
}

test('overlap only independent partition conversion; keep serial and diagnostic paths intact',()=>{
 const {plan,part}=fixture();
 assert.equal(independentPartitions({jobs:2},plan),part);
 for(const c of [{jobs:1},{directExecutionReference:true},{nativeImageReference:true},{coldPipelineReference:true},
  {features:{coldScheduling:false}},{features:{directExecution:false}}]){
  assert.equal(independentPartitions(c,plan),null);
 }
 plan.props['build.arch']='AVR';
 assert.equal(independentPartitions({},plan),null);
});

test('custom commands, dependent inputs and ambiguous producers keep original barriers',()=>{
 for(const change of [
  ({part})=>part.argv[0]='custom.exe',
  ({part})=>part.argv.push('--extra'),
  ({part,link})=>part.inputs.push(link.output),
  ({part,link})=>part.argv[2]=link.output,
  ({part,link})=>link.inputs.push(part.output),
  ({plan,csv})=>plan.rules.push({kind:'image',output:csv}),
  ({plan,part})=>plan.rules.push({...part}),
  ({link})=>link.windowsVerbatimArguments=true,
  ({part})=>part.nativeMergeBin=true,
 ]){
  const f=fixture();
  change(f);
  assert.equal(independentPartitions({},f.plan),null,String(change));
 }
});
