'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {TextDecoder}=require('node:util');
const MAX_FILE=512*1024,MAX_TOTAL=12*1024*1024,MAX_VISITS=3000,MAX_FILES=240,MAX_MATCHES=200;
const note=/\.(md|markdown)$/i;
const hidden=part=>!part||part.startsWith('.')||/^(?:node_modules|vendor|__pycache__)$/i.test(part)||/[:\p{Cc}\p{Cf}]/u.test(part);
const same=(a,b)=>path.relative(a,b)==='';
const category=relative=>/(?:^|[\\/._ -])digests?(?=[\\/._ -]|$)/i.test(relative)?'Digest':
  /(?:^|[\\/._ -])(?:sessions?|worklogs?)(?=[\\/._ -]|$)/i.test(relative)?'Session':'Note';
const classify=(root,name)=>category(path.join(path.basename(root),name));
const supported=file=>note.test(file)||(/\.txt$/i.test(file)&&category(file)!=='Note');
function relative(root,file){
  const value=path.relative(root,file);
  if(!value||path.isAbsolute(value)||value.split(path.sep).some(hidden)||!supported(path.join(path.basename(root),value)))
    throw new Error('Choose a supported note inside the selected folder.');
  return value;
}
// Some Windows virtual drives reject the native final-path query. The JS
// resolver walks components with lstat/readlink and still resolves symlinks.
const walkPath=require('node:util').promisify(require('node:fs').realpath);
async function resolveNotePath(file){
  try{return await fs.realpath(file);}
  catch(error){
    if(process.platform!=='win32'||error.code!=='UNKNOWN')throw error;
    return walkPath(file);
  }
}
async function rootOf(folder){
  if(!path.isAbsolute(folder)||/^[/\\]{2}/.test(folder))throw new Error('Choose a local notes folder.');
  const root=await resolveNotePath(folder);
  if(!same(root,folder)||same(path.dirname(root),root)||!(await fs.stat(root)).isDirectory())
    throw new Error('Choose a specific local directory without symbolic links.');
  return root;
}
async function snapshot(root,file){
  const name=relative(root,file);
  if(!same(await resolveNotePath(file),file))throw new Error('Choose the original note without symbolic links.');
  const stat=await fs.lstat(file,{bigint:true});
  if(!stat.isFile()||stat.size>MAX_FILE)throw new Error('Choose a regular note up to 512 KiB.');
  const handle=await fs.open(file,'r');
  try{
    const current=await handle.stat({bigint:true});
    if(current.ino!==stat.ino||current.dev!==stat.dev||current.size!==stat.size)throw new Error('Note changed during search.');
    const bytes=Buffer.alloc(Number(current.size));
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
    const end=await handle.stat({bigint:true});
    if(bytesRead!==bytes.length||end.size!==current.size||end.mtimeNs!==current.mtimeNs)
      throw new Error('Note changed during search.');
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(text.includes('\0'))throw new Error('Choose a UTF-8 text note.');
    return {file,root,name,text,size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
  }finally{await handle.close();}
}
async function enumerate(root,filter,stop=()=>false){
  const queue=[root],files=[];
  let visits=0,skipped=0;
  while(queue.length&&!stop()){
    const folder=queue.shift();
    if(!same(await resolveNotePath(folder).catch(()=>path.dirname(folder)),folder)){skipped++;continue;}
    const dir=await fs.opendir(folder).catch(()=>null);
    if(!dir){skipped++;continue;}
    for await(const entry of dir){
      if(++visits>MAX_VISITS||files.length>=MAX_FILES||stop())return {files,skipped,limited:true};
      if(hidden(entry.name)||entry.isSymbolicLink())continue;
      const file=path.join(folder,entry.name);
      if(entry.isDirectory())queue.push(file);
      else if(entry.isFile()){
        const rel=path.relative(root,file);
        if(supported(path.join(path.basename(root),rel))&&(!filter||classify(root,rel)===filter))files.push({root,file,name:rel});
      }
    }
  }
  return {files,skipped,limited:false};
}
// Only literal wiki and Markdown destinations directly referenced by this
// chosen hub. No recursive expansion, external URLs or glob resolution.
function linked(root,hub,text){
  const paths=new Map();
  for(const match of text.matchAll(/\[\[([^\]\r\n]{1,512})\]\]|\]\(([^()\r\n]{1,512})\)/g)){
    let value=(match[1]||match[2]).split(/[|#]/)[0].trim();
    if(!value||value.includes('\\')||value.startsWith('/')||/[:?%]/.test(value))continue;
    if(!path.extname(value))value+='.md';
    const base=/^(?:0-Inbox|1-Projects|2-Areas|3-Resources|4-Archives)\//.test(value)?root:path.dirname(hub);
    const file=path.resolve(base,value);
    if(same(file,hub))continue;
    let name;
    try{name=relative(root,file);}catch{continue;}
    if(!/^(?:0-Inbox|1-Projects|2-Areas|3-Resources|4-Archives)[\\/]/.test(name))continue;
    paths.set(name,{file,root,name,linked:true});
    if(paths.size>=100)break;
  }
  return [...paths.values()];
}
async function search(files,query,{stop=()=>false,guard=()=>{},progress=()=>{}}={}){
  const needle=query.trim().toLowerCase();
  if(!needle||needle.length>160)throw new Error('Use 1–160 characters of text.');
  const hits=[];
  let bytes=0,read=0,skipped=0,limited=false;
  for(const entry of files){
    if(stop())return {cancelled:true};
    guard();
    if(bytes>=MAX_TOTAL||read+skipped>=MAX_FILES||hits.length===MAX_MATCHES){limited=true;break;}
    progress(entry.name);
    let doc;
    try{doc=await snapshot(entry.root,entry.file);}catch{skipped++;continue;}
    if(doc.size>MAX_TOTAL-bytes){limited=true;break;}
    bytes+=doc.size;read++;
    const lines=doc.text.split(/\r\n|\n|\r/);
    for(let i=0;i<lines.length;i++){
      const at=lines[i].toLowerCase().indexOf(needle);
      if(at===-1)continue;
      const from=Math.max(0,at-70);
      hits.push({...entry,digest:doc.digest,line:i,kind:entry.linked?'Linked':classify(entry.root,entry.name),
        sample:(from?'…':'')+lines[i].slice(from,from+280)});
      if(hits.length===MAX_MATCHES){limited=true;break;}
    }
  }
  return {hits,read,skipped,limited};
}
async function excerpt(hit,count){
  const doc=await snapshot(hit.root,hit.file);
  if(doc.digest!==hit.digest)throw new Error('This note changed. Search again before attaching it.');
  const lines=doc.text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g);
  if(!Number.isInteger(hit.line)||hit.line<0||!lines[hit.line]||![1,3,8,20].includes(count))
    throw new Error('Select a line and excerpt length.');
  const end=Math.min(lines.length-1,hit.line+count);
  const text=lines.slice(hit.line,end).join('').replace(/(?:\r\n|\n|\r)$/,'');
  if(!text.trim()||text.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text))
    throw new Error('Select a visible excerpt of up to 4,000 characters.');
  return {text,end,name:doc.name};
}
module.exports={resolveNotePath,rootOf,enumerate,linked,search,snapshot,excerpt,category,relative};
