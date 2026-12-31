import fs from 'node:fs';
import path from 'node:path';

// Scheduling hint only: an indexed header outside the current search path
// may force a new include generation. Do not resolve, select or add a path.
// Never probe outside the project / selected library or follow symlinks.
export function discoveryFrontier(index,sketchRoot){
 const headers=new Set(index.libraries.flatMap(l=>l.headers));
 const cache=new Map(),locals=new Map();
 let budget=512*1024,lookups=512;
 function includesOf(file){
  if(cache.has(file))return cache.get(file);
  if(budget<=0)return [];
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.size>Math.min(budget,65536))return [];
  budget-=stat.size;
  const text=fs.readFileSync(file,'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' ');
  const names=[];
  // Look through a conventional include guard but stop before conditionals.
  const body=text.replace(/^\s*#\s*ifndef\s+(\w+)\s+#\s*define\s+\1\b/,'');
  for(const line of body.split('\n')){
   if(/^\s*#\s*(?:if|ifdef|ifndef|elif|else|endif)\b/.test(line))break;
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
 return function prefix(units,dirs){
  if(units.length<2||!headers.size||lookups<=0)return units.length;
  for(let i=0;i<Math.min(8,units.length-1);i++){
   const u=units[i],base=u.projectUnit?sketchRoot:u.base;
   if(!base||!/\.(cpp|cc|cxx)$/.test(u.file))continue;
   try{
    const seen=new Set(),todo=[u.file];
    while(todo.length&&seen.size<12){
     const file=todo.shift();
     if(seen.has(file))continue;
     seen.add(file);
     for(const name of includesOf(file)){
      if(lookups<=0)return units.length;
      const local=localFile(path.dirname(file),name)??localFile(base,name);
      if(local){if(todo.length<16)todo.push(local);continue;}
      if(headers.has(name)&&![...dirs,...(u.extra?[u.extra]:[])].some(d=>fs.existsSync(path.join(d,name))))
       return i+1;
     }
    }
   }catch{ /* A hint must never turn a readable compiler input into a failure. */ }
  }
  return units.length;
 };
}
