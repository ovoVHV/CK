import fs from 'node:fs';
import path from 'node:path';

// Keep the canonical argv for scheduling, dependency proofs and diagnostics.
// Only change transport at the last hop. GCC and GNU ar accept libiberty
// response files. Count UTF-16 code units, with room for Windows quoting.
export function toolArguments({kind,argv,directory,output,compilerCache}) {
 const args=argv.slice(1);
 if(compilerCache||!['link','archive'].includes(kind)||
    !/(?:^|[-\\/])(?:g\+\+|gcc|ar)(?:\.exe)?$/i.test(argv[0])||
    argv.reduce((n,s)=>n+s.length+3+(s.match(/["\\]/g)?.length??0),0)<30000)
  return {args};
 if(args.some(s=>/[\0\r\n]/.test(s)))throw Error('Invalid multiline tool argument');
 const dir=fs.mkdtempSync(path.join(path.dirname(output),'.ck-argv-'));
 const file=path.join(dir,'args.rsp');
 const cleanup=()=>{fs.rmSync(file,{force:true,maxRetries:3});fs.rmdirSync(dir);};
 try {
  // Escape both quotes and backslashes. One argument per line, including
  // empty ones. Existing @SDK files stay in their original position and cwd.
  // Older gcc-ar wrappers parse the operation before forwarding to ar.
  // Keep the operation and archive outside the member list.
  // Older AVR drivers expand @argv then spawn collect2 with the whole
  // command. Pass the contiguous object run through to the linker itself.
  const avr=kind==='link'&&/(?:^|[\\/])avr-(?:g\+\+|gcc)(?:\.exe)?$/i.test(argv[0]);
  const object=a=>a&&!a.startsWith('-')&&a.endsWith('.o');
  const first=avr?args.findIndex(object):-1;
  const split=first>=0?first:kind==='archive'&&/^(?:rcs|cr)$/.test(args[0])?2:0;
  let end=first>=0?first:args.length;
  while(object(args[end]))end++;
  const text=args.slice(split,end).map(s=>'"'+s.replace(/["\\]/g,'\\$&')+'"').join('\n')+'\n';
  // A supplemental GNU ld INPUT script is an ordinary positional file.
  // Unlike @file, it is not expanded by either gcc or collect2 on Windows.
  const listing=first<0?text:'INPUT(\n'+args.slice(split,end).map(name=>{
   if(name.includes('"'))throw Error('Invalid GNU object path');
   return '"'+name.replaceAll('\\','/')+'"';
  }).join('\n')+'\n)\n';
  fs.writeFileSync(file,listing,{flag:'wx'});
  const rel=path.relative(directory,file);
  const ref=rel.length<file.length?rel:file;
  return {args:[...args.slice(0,split),first>=0?ref:'@'+ref,...args.slice(end)],cleanup};
 }catch(error){cleanup();throw error;}
}
