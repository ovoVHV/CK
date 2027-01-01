import fs from 'node:fs';
import path from 'node:path';

// Scheduling only: even a conditional include is enough to *delay* work.
// Only a real compiler diagnostic can resolve a library or change -I.
export function discoveryFrontier(index,sketchRoot){
 const headers=new Set(index.libraries.flatMap(l=>l.headers));
 const cache=new Map(),locals=new Map(),risks=new Map();
 let budget=2*1024*1024,lookups=4096;
 function includesOf(file){
  if(cache.has(file))return cache.get(file);
  if(budget<=0)return [];
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.size>Math.min(budget,128*1024))return [];
  budget-=stat.size;
  const text=fs.readFileSync(file,'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' ');
  const names=[];
  let disabled=0;
  for(const line of text.split('\n')){
   // Skip only a literal #if 0 arm. Unknown switches may be enabled by
   // a compiler flag or a transitive header; inspect both arms as hints.
   if(disabled){
    if(/^\s*#\s*(?:if|ifdef|ifndef)\b/.test(line))disabled++;
    if(/^\s*#\s*endif\b/.test(line)||disabled===1&&/^\s*#\s*(?:else|elif)\b/.test(line))disabled--;
    continue;
   }
   if(/^\s*#\s*if\s+0\s*$/.test(line)){disabled=1;continue;}
   const name=line.match(/^\s*#\s*include\s*[<"]([a-zA-Z0-9_.+/-]+)[>"]/i)?.[1];
   if(name)names.push(name);
  }
  cache.set(file,names);
  return names;
 }
 function localFile(base,name){
  const parts=name.split('/');
  if(parts.length>8||parts.some(p=>!p||p==='.'||p==='..'))return null;
  const key=path.join(base,name);
  if(locals.has(key))return locals.get(key);
  locals.set(key,null);
  let file=base;
  for(const part of parts){
   file=path.join(file,part);
   if(--lookups<0)return null;
   const stat=fs.lstatSync(file,{throwIfNoEntry:false});
   if(!stat||stat.isSymbolicLink())return null;
  }
  locals.set(key,file);
  return file;
 }
 function candidates(u){
  if(risks.has(u.file))return risks.get(u.file);
  const base=u.projectUnit?sketchRoot:u.base,names=new Set();
  risks.set(u.file,names);
  if(!base||!/\.(cpp|cc|cxx|c|S)$/.test(u.file))return names;
  const seen=new Set(),todo=[u.file];
  while(todo.length&&seen.size<12&&lookups>0){
   const file=todo.shift();
   if(seen.has(file))continue;
   seen.add(file);
   for(const name of includesOf(file)){
    const local=localFile(path.dirname(file),name)??localFile(base,name);
    if(local){if(todo.length<16)todo.push(local);continue;}
    if(headers.has(name))names.add(name);
   }
  }
  return names;
 }
 return function prefix(units,dirs){
  if(!headers.size)return units.length;
  for(let i=0;i<Math.min(512,units.length);i++){
   const unit=units[i];
   try{
    for(const name of candidates(unit)){
     if(![...dirs,...(unit.extra?[unit.extra]:[])].some(d=>fs.existsSync(path.join(d,name))))return i+1;
    }
   }catch{ /* A scheduling hint must not reject compiler input. */ }
  }
  return units.length;
 };
}
