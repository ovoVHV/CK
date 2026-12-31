import path from 'node:path';
import fs from 'node:fs';

// CK consumes the memory map, not discarded sections or cross references.
// Keep the real map file and all linker inputs, including the original flags
// file in the rule's proofs. Never edit an installed response file.
export function compactLinkMap(config,props,argv,expanded,build){
 if(props['build.arch']?.toLowerCase()!=='esp32'||config.features?.coldScheduling!==true||
    config.features.directExecution===false||config.directExecutionReference||config.nativeImageReference||
    config.coldPipelineReference||config.buildProperties?.length||props['compiler.c.elf.extra_flags']||
    props['compiler.libraries.ldflags']||!props['compiler.sdk.path'])return null;
 const tools=path.join(config.sysroot,'packages/esp32/tools');
 const relative=file=>path.relative(tools,file).replaceAll('\\','/');
 if(!/^(?:esp-x32\/2511(?:-cn)?\/bin\/xtensa-esp32(?:s2|s3)?|esp-rv32\/2511(?:-cn)?\/bin\/riscv32-esp)-elf-g\+\+\.exe$/i.test(relative(argv[0])))return null;
 const sdk=props['compiler.sdk.path'];
 if(!/^esp32\w*-libs\/3\.3\.6(?:-cn)?$/i.test(relative(sdk)))return null;
 const maps=argv.filter(a=>a.startsWith('-Wl,--Map='));
 if(maps.length!==1||path.resolve(maps[0].slice('-Wl,--Map='.length))!==path.join(build,'sketch.ino.map'))return null;
 const flags=path.resolve(sdk,'flags/ld_flags');
 const match=argv.filter(a=>a.startsWith('@')&&path.resolve(a.slice(1))===flags);
 if(match.length!==1||expanded.filter(a=>a==='-Wl,--cref').length!==1||
    expanded.some(a=>a.includes('print-map-discarded')))return null;
 let text;
 try{text=fs.readFileSync(flags,'utf8');}catch{return null;}
 // No quoting, escaped arguments or nested response files: only flat SDK flags.
 if(!/^[-A-Za-z0-9_.,=\s]+$/.test(text))return null;
 const values=text.trim().split(/\s+/);
 const replace=a=>a==='-Wl,--cref'?'-Wl,--no-print-map-discarded':a;
 const start=expanded.indexOf('-Wl,--cref')-values.indexOf('-Wl,--cref');
 if(start<0||values.filter(a=>a==='-Wl,--cref').length!==1||
    values.some((value,i)=>value!==expanded[start+i]))return null;
 const actual=argv.flatMap(a=>a===match[0]?values.map(replace):[a]);
 if(actual.join(' ').length+2*actual.length>30000)return null;
 return {argv:actual,expanded:expanded.map(replace)};
}
