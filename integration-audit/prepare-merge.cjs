const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(__dirname,'merge');fs.mkdirSync(out,{recursive:true});
const base='112a1c46fa902dcb819ce81b3a5986d15c94e815',features='cac2554797b5d014f44be72305a75c32803fdf21';
const git=args=>cp.spawnSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:10*1024*1024,windowsHide:true});
const files=git(['diff','--name-only',base,features,'--','patchrecall/server','patchrecall/tests']).stdout.trim().split('\n').filter(Boolean);
const result=[];
for(const file of files){
  const ancestor=git(['show',base+':'+file]),incoming=git(['show',features+':'+file]);if(incoming.status!==0)continue;
  const current=fs.existsSync(path.join(root,file))?fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n'):'';
  const name=file.replaceAll('/','__');const paths=['current','base','features'].map(s=>path.join(out,name+'.'+s));
  [current,ancestor.status===0?ancestor.stdout:'',incoming.stdout].forEach((s,i)=>fs.writeFileSync(paths[i],s));
  const merged=cp.spawnSync('git',['merge-file','-p','-L','current consolidated UI/backend','-L','common ancestor','-L','recovered project/model/folder features',...paths],{cwd:root,encoding:'utf8',maxBuffer:10*1024*1024,windowsHide:true});
  fs.writeFileSync(path.join(out,name+'.merged'),merged.stdout);
  result.push({file,conflicts:merged.status,changed:merged.stdout!==current});
}
fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
