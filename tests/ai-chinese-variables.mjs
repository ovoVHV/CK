import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../desktop/apps/desktop');
const require=createRequire(path.join(root,'package.json'));
const B=require('blockly'), {build}=require('esbuild');
const out=path.join(root,'node_modules/.cache','ck-var-test-'+process.pid+'.cjs');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ck-var-'));
try {
    await build({stdin:{contents:`import './src/components/blockly_setup';export * from './src/components/arduino_generator';export * from './src/services/ai_workspace';`,resolveDir:root,loader:'ts'},
        outfile:out,format:'cjs',platform:'node',bundle:true,packages:'external',logLevel:'silent'});
    const api=require(out);
    const ws=new B.Workspace();
    try {
        const map=ws.getVariableMap();
        const globals=ws.newBlock('controls_global_defs_custom'), loop=ws.newBlock('controls_loop_custom');
        const gInput=globals.inputList.find(i=>i.connection).connection;
        let prev;
        for(const [i,name] of ['buttonState','风扇状态'].entries()){
            map.createVariable(name,'');
            const decl=ws.newBlock('var_declare_custom','decl'+i);
            decl.setFieldValue(name,'NAME'); (prev || gInput).connect(decl.previousConnection);prev=decl.nextConnection;
        }
        const set=ws.newBlock('var_set_custom');loop.getInput('DO').connection.connect(set.previousConnection);
        for(const [slot,name] of [['NAME','buttonState'],['VALUE','风扇状态']]){
            const ref=ws.newBlock('var_ref_custom');ref.setFieldValue(name,'NAME');assert.equal(ref.getFieldValue('NAME'),name);
            set.getInput(slot).connection.connect(ref.outputConnection);
        }
        const preview=api.previewAiProposal(ws,api.parseAiProposal({summary:'中文变量名',edits:[{action:'rename_variable',blockId:'decl0',field:'NAME',value:'按键状态'}]}),[]);
        api.applyAiPreview(ws,preview);
        const code=api.stripBlockMarkers(api.arduinoGenerator.workspaceToCode(ws));
        const defs=[...code.matchAll(/\bint (ckv_u_[a-z0-9_]+) = 0;/g)].map(m=>m[1]);
        assert.equal(new Set(defs).size,2);assert(code.includes(`${defs[0]} = ${defs[1]};`));assert(!code.includes('buttonState'));
        if(process.env.CK_TEST_AVR_GXX){
            const src=path.join(temp,'variables.cpp');
            fs.writeFileSync(src,code);
            const core=process.env.CK_TEST_AVR_PLATFORM;
            execFileSync(process.env.CK_TEST_AVR_GXX,['-mmcu=atmega328p','-DF_CPU=16000000UL','-DARDUINO=10819','-std=gnu++11','-I'+path.join(core,'cores/arduino'),'-I'+path.join(core,'variants/standard'),'-c',src,'-o',path.join(temp,'variables.o')],{stdio:'inherit'});
            console.log('Uno AVR object compiled.');
        }
        console.log('CK declarations, rename, references and independent C++ symbols passed.');
    } finally {ws.dispose();}
} finally {
    for(const f of [out,path.join(temp,'variables.cpp'),path.join(temp,'variables.o')]) if(fs.existsSync(f))fs.unlinkSync(f);
    fs.rmdirSync(temp);
}
