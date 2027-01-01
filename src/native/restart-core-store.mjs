// Local T1 cache. The controller alone publishes, after the host export ACK.
// A user-local key protects against damaged/replaced snapshots, not a hostile
// process running as the same user. No executable commands are persisted.
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,randomUUID,createHmac,timingSafeEqual} from 'node:crypto';
import {zstdCompressSync,zstdDecompressSync,constants} from 'node:zlib';
import {rejectReparse} from '../paths.mjs';

const MAX_PACK=8*1024*1024,MAX_RAW=16*1024*1024,MAX_ENTRIES=8;
const projectPattern=/^[a-f0-9]{64}$/;
function read(file,limit,prefix){
 rejectReparse(file);
 const info=fs.lstatSync(file);
 if(!info.isFile()||info.nlink!==1)throw Error('Not a regular cache file');
 const fd=fs.openSync(file,'r');
 try{
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.size<1||stat.size>limit||stat.nlink!==1)throw Error('Invalid snapshot file');
  const bytes=Buffer.alloc(prefix??stat.size);
  if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length)throw Error('Incomplete snapshot');
  return bytes;
 }finally{fs.closeSync(fd);}
}
function key(root,create){
 const file=path.join(root,'local.key');
 if(create&&!fs.existsSync(file)){
  try{fs.writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600});}
  catch(e){if(e.code!=='EEXIST')throw e;}
 }
 const bytes=read(file,32);
 if(bytes.length!==32)throw Error('Invalid cache key');
 return bytes;
}
function tag(root,project,bytes,create=false){
 return createHmac('sha256',key(root,create)).update('ck-core-v1:').update(project).update(bytes).digest();
}
// Only a lookup hint. The full pack (including the hint) is still authenticated
// under its publishing project's key; never use the hint to authorize a hit.
const sharedMarker=Buffer.from('CKS1');
const hint=scope=>Buffer.concat([sharedMarker,Buffer.from(scope,'hex')]);
export function encodeCore(data){
 const bytes=Buffer.from(JSON.stringify(data));
 if(bytes.length>MAX_RAW)throw Error('Oversized Core');
 const compressed=zstdCompressSync(bytes,{params:{[constants.ZSTD_c_compressionLevel]:1}});
 const pack=data.shared?Buffer.concat([hint(data.shared),compressed]):compressed;
 if(pack.length>MAX_PACK)throw Error('Oversized snapshot');
 return pack.toString('base64');
}
export function readCore(root,project){
 if(!projectPattern.test(project))throw Error('Invalid project');
 const file=read(path.join(root,project+'.core'),MAX_PACK+32),pack=file.subarray(32);
 if(!pack.length||!timingSafeEqual(file.subarray(0,32),tag(root,project,pack)))throw Error('Invalid snapshot');
 const payload=pack.subarray(0,4).equals(sharedMarker)?pack.subarray(36):pack;
 return JSON.parse(zstdDecompressSync(payload,{maxOutputLength:MAX_RAW}).toString('utf8'));
}
export function readSharedCore(root,project,scope){
 rejectReparse(root);
 const expected=hint(scope);
 let scanned=0;
 for(const name of fs.readdirSync(root)){
  if(!/^[a-f0-9]{64}\.core$/.test(name)||name===project+'.core')continue;
  if(++scanned>MAX_ENTRIES)break;
  try{
   const header=read(path.join(root,name),MAX_PACK+32,32+expected.length);
   if(!header.subarray(32).equals(expected))continue;
   const candidate=readCore(root,name.slice(0,64));
   if(candidate.shared===scope&&candidate.objects?.length)return candidate;
  }catch{/* A missing, replaced or damaged sibling is not a cache grant. */}
 }
}
function prune(root){
 const entries=[];
 for(const name of fs.readdirSync(root)){
  if(/^[a-f0-9-]{36}\.partial$/.test(name)){
   const file=path.join(root,name),stat=fs.lstatSync(file,{throwIfNoEntry:false});
   if(stat?.isFile()&&stat.nlink===1&&Date.now()-stat.mtimeMs>86400000)fs.unlinkSync(file);
   continue;
  }
  if(!/^[a-f0-9]{64}\.core$/.test(name))continue;
  const file=path.join(root,name),stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(stat?.isFile()&&stat.nlink===1)entries.push({file,time:stat.mtimeMs});
 }
 // Time is an eviction hint only; never a cache hit criterion.
 for(const row of entries.sort((a,b)=>b.time-a.time).slice(MAX_ENTRIES))fs.unlinkSync(row.file);
}
export function publishCore(root,project,candidate){
 if(!root||!projectPattern.test(project)||typeof candidate!=='string'||candidate.length>4*Math.ceil(MAX_PACK/3))return false;
 let temp;
 try{
  const pack=Buffer.from(candidate,'base64');
  if(!pack.length||pack.length>MAX_PACK)return false;
  rejectReparse(root);
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const disk=fs.statfsSync(root);
  if(disk.bavail*disk.bsize<256*1024*1024+pack.length)return false;
  const dest=path.join(root,project+'.core');
  rejectReparse(dest);
  const signature=tag(root,project,pack,true);
  temp=path.join(root,randomUUID()+'.partial');
  fs.writeFileSync(temp,Buffer.concat([signature,pack]),{flag:'wx',mode:0o600});
  fs.renameSync(temp,dest);temp=null;
  prune(root);
  return true;
 }catch{return false;}
 finally{if(temp)try{fs.unlinkSync(temp);}catch{}}
}
