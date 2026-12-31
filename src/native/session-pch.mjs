import fs from 'node:fs';
import path from 'node:path';
import {checkedBuildPath,beneath} from '../paths.mjs';
import {readNativeDependencies} from './depfile.mjs';
import {nativeDependencyTarget} from './object-cache.mjs';
import {sha,responses} from './plan.mjs';
import {coreVersionSupported} from '../targets.mjs';
import {guardedPchHeader} from './library-pch.mjs';

const wrapperSource='#include <Arduino.h>\n';
const issued=new WeakSet();
function settings(rule){
 if(!rule||rule.kind!=='compile'||rule.compilerCache||rule.inputs.length!==1||
    !rule.inputs[0].endsWith('.cpp')||rule.argv.at(-3)!==rule.inputs[0]||
    rule.argv.at(-2)!=='-o'||rule.argv.at(-1)!==rule.output)return null;
 const flags=rule.argv.slice(0,-3);
 const expanded=responses(flags,rule.directory).expanded;
 if(expanded.some(a=>/^(?:-include|-imacros|-Wp,|-Xpreprocessor|-save-temps|-fpreprocessed)/.test(a)))return null;
 return {flags,key:sha(JSON.stringify([rule.directory,expanded]))};
}
function leading(file){
 // The generated sketch has an automatic include; the member mirror may
 // add one line marker. Anything before Arduino.h can change macro state.
 return /^(?:#line 1 "[^\r\n]+"\n)?#include <Arduino\.h>\r?\n/.test(fs.readFileSync(file,'utf8'));
}
function intact(c,grant){
 return fs.statSync(checkedBuildPath(c,grant.wrapper)).size===wrapperSource.length&&
  fs.statSync(checkedBuildPath(c,grant.gch)).size===grant.bytes&&
  fs.readFileSync(grant.wrapper,'utf8')===wrapperSource&&sha(fs.readFileSync(grant.gch))===grant.digest;
}

// A performance hint only. Never load a grant from a receipt or prior process.
// The canonical request still builds independently while this one job runs.
async function build(c,plan,before,opts,run,stats){
 // The original include remains in the source. A replacement core with no
 // guard must not see Arduino.h twice. GCC's -MD below must confirm this path.
 const core=path.resolve(plan.props['build.core.path'],'Arduino.h');
 if(!guardedPchHeader(core)){stats.reason='unguarded-header';return null;}
 const disk=fs.statfsSync(plan.build);
 if(disk.bavail*disk.bsize<256*1024*1024){stats.reason='low-disk-space';return null;}
 const dir=checkedBuildPath(c,path.join(plan.build,'.ck-session'));
 fs.mkdirSync(dir,{recursive:true});
 const wrapper=checkedBuildPath(c,path.join(dir,'a.hpp'));
 const gch=checkedBuildPath(c,wrapper+'.gch'),dep=checkedBuildPath(c,wrapper+'.d');
 fs.writeFileSync(wrapper,wrapperSource);
 const argv=[...opts.flags.filter(a=>!['-c','-MMD'].includes(a)),'-x','c++-header','-MD','-MF',dep,wrapper,'-o',gch];
 stats.started=true;
 const result=await run(argv,c.sysroot);
 stats.createMs=Math.round(result.elapsedMs);
 if(result.code!==0){stats.reason='compiler-declined';return null;}
 const deps=[...new Set(readNativeDependencies(dep,c.sysroot,gch).map(f=>path.resolve(c.sysroot,f)))].filter(f=>f!==wrapper);
 const packages=path.resolve(c.sysroot,'packages');
 if(!deps.includes(core)||deps.some(f=>!beneath(packages,f))){stats.reason='non-platform-header';return null;}
 const assets=new Map(before.rows.filter(r=>r[1]==='file').map(r=>[r[0].toLowerCase(),r[3]]));
 for(const file of deps){
  const bytes=fs.readFileSync(file);
  if(assets.get(file.toLowerCase())!==sha(bytes)||/\b(?:__BASE_FILE__|__INCLUDE_LEVEL__|__TIMESTAMP__|__TIME__|__DATE__)\b/.test(bytes.toString('utf8'))){
   stats.reason='unverified-header';return null;
  }
 }
 const bytes=fs.statSync(gch).size;
 if(!bytes||bytes>128*1024*1024){stats.reason='unexpected-size';return null;}
 const grant=Object.freeze({wrapper,gch,bytes,digest:sha(fs.readFileSync(gch)),deps:Object.freeze(deps),key:opts.key,assets:before.sha256});
 issued.add(grant);stats.ready=true;
 return grant;
}

export function sessionPch(c,plan,before,prior,fresh,run){
 if((!fresh&&!issued.has(prior))||!c.fqbn.startsWith('esp32:esp32:')||c.features.sharedHeaderPch===false||
    c.features.sessionHistory===false||c.historyBytes===0||c.features.coldScheduling===false||
    !coreVersionSupported(path.basename(plan.props['runtime.platform.path']))||
    !['esp32','esp32s3','esp32c3'].includes(plan.props['build.mcu'])||
    c.features.directExecution===false||c.directExecutionReference||c.pchDiagnostics||
    c.coldLibraryPchReference||c.discoveryCompileReference||plan.rules.some(r=>r.kind==='pch'))return null;
 const root=path.join(plan.build,'sketch');
 const sketch=plan.rules.find(r=>r.kind==='compile'&&r.inputs[0]===path.join(root,'sketch.ino.cpp'));
 let opts;
 try{
  opts=settings(sketch);
  if(!opts||!leading(sketch.inputs[0])||sketch.directory!==c.sysroot)return null;
 }catch{return null;}
 const stats={started:false,ready:false,units:[]};
 if(fresh&&(c.jobs??8)>=4){
  const pending=build(c,plan,before,opts,run,stats).catch(()=>{stats.reason='preparation-unavailable';return null;}).finally(()=>{
   if(stats.started&&!stats.ready)try{fs.unlinkSync(checkedBuildPath(c,path.join(plan.build,'.ck-session','a.hpp.gch')));}catch{}
  });
  return {stats,pending};
 }
 if(fresh||prior.assets!==before.sha256||prior.key!==opts.key)return null;
 stats.ready=true;
 return {stats,pending:Promise.resolve(prior),adapt(rules){
  const prepared=new Set();
  const actual=rules.map(r=>{
   if(r.kind!=='compile'||!beneath(root,r.inputs[0]))return r;
   try{if(settings(r)?.key!==prior.key||!leading(r.inputs[0]))return r;}catch{return r;}
   prepared.add(r);
   return {...r,argv:[...r.argv,'-include',prior.wrapper]};
  });
  if(!prepared.size)return null;
  try{if(!intact(c,prior))throw Error('changed');}
  catch{stats.reason='cache-changed';stats.ready=false;return null;}
  return {actual,finish(){
   if(!intact(c,prior))throw Error('Session PCH changed during compilation');
   for(const r of prepared){
    const inputs=readNativeDependencies(r.depfile,r.directory,r.output).map(f=>path.resolve(r.directory,f));
    if(!inputs.includes(r.inputs[0]))throw Error('Missing source in accelerated compile');
    // GCC omits the PCH closure from -MMD. Return normal dependencies to
    // the scheduler so later header edits still invalidate the object.
    const deps=[...new Set([...inputs,...prior.deps])].filter(f=>f!==prior.wrapper&&f!==prior.gch);
    fs.writeFileSync(r.depfile,nativeDependencyTarget(r.output)+': '+deps.map(nativeDependencyTarget).join(' \\\n ' )+'\n');
    stats.units.push(path.relative(root,r.inputs[0]));
   }
  }};
 }};
}
