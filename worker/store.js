'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const named=(root,name)=>path.join(root,name);

function local(file){
  if(typeof file!=='string'||!path.isAbsolute(file)||/^[/\\]{2}/.test(file)||
      /[\p{Cc}\p{Cf}]/u.test(file)||file.slice(path.parse(file).root.length).includes(':'))
    throw new Error('Choose an absolute local path.');
  return path.resolve(file);
}
function directory(file){
  const abs=local(file),stat=fs.lstatSync(abs);
  if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(abs,fs.realpathSync(abs))!=='')
    throw new Error('Use a real local directory without symbolic links.');
  return abs;
}
function workspace(file){
  const root=directory(file);
  const stat=fs.statSync(root);
  if(process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))
    throw new Error('Use a private directory owned by the worker account.');
  return root;
}
function read(file,max=16384){
  const stat=fs.lstatSync(file,{bigint:true});
  if(!stat.isFile()||stat.nlink!==1n||stat.size>BigInt(max)||path.relative(file,fs.realpathSync(file))!=='')
    throw new Error('Expected a bounded regular file without links.');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const bytes=Buffer.alloc(Number(stat.size));
    const n=fs.readSync(fd,bytes,0,bytes.length,0);
    const end=fs.fstatSync(fd,{bigint:true});
    if(end.dev!==stat.dev||end.ino!==stat.ino||end.size!==stat.size||end.mtimeNs!==stat.mtimeNs||n!==bytes.length)
      throw new Error('File changed while being read.');
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  }finally{fs.closeSync(fd);}
}
function json(file){
  const text=read(file);
  try{return JSON.parse(text);}catch{throw new Error('Invalid worker JSON. Check the local workspace.');}
}
function syncDir(root){
  if(process.platform==='win32')return;
  const fd=fs.openSync(root,'r');
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function make(root){
  fs.mkdirSync(root,{mode:0o700});
  syncDir(path.dirname(root));
}
function atomic(file,content){
  const parent=path.dirname(file);
  const tmp=named(parent,'.tmp-'+randomUUID());
  const fd=fs.openSync(tmp,'wx',0o600);
  try{
    try{fs.writeFileSync(fd,content,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    fs.renameSync(tmp,file);
    syncDir(parent);
  }catch(error){
    try{fs.unlinkSync(tmp);}catch{}
    throw error;
  }
}
const write=(file,value)=>atomic(file,JSON.stringify(value,null,2)+'\n');
function exists(file){
  try{fs.lstatSync(file);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function owner(root){
  const lock=named(root,'active');
  if(!exists(lock))return;
  const record=json(named(directory(lock),'owner.json'));
  if(!idPattern.test(record.id)||record.host!==os.hostname()||!Number.isSafeInteger(record.pid)||record.pid<=0)
    throw new Error('The worker lease cannot be verified on this host.');
  try{process.kill(record.pid,0);}
  catch(error){if(error.code==='ESRCH')return {...record,lost:true};throw error;}
  return {...record,lost:false};
}
// Publish a fully initialized, nonempty directory. A second process cannot
// replace it with rename. Only a confirmed dead local PID allows recovery.
// Keeping a nonempty tombstone prevents racing recoveries moving a new owner.
function acquire(root){
  const lock=named(root,'active'),id=randomUUID(),staging=named(root,'.lease-'+id);
  const previous=owner(root);
  if(previous){
    if(!previous.lost)throw new Error('Another process holds this workspace.');
    const again=owner(root);
    if(again?.id!==previous.id||!again.lost)throw new Error('Workspace owner changed. Review status first.');
    fs.renameSync(lock,named(root,'.lost-'+previous.id));
    syncDir(root);
  }
  make(staging);
  write(named(staging,'owner.json'),{id,pid:process.pid,host:os.hostname()});
  function clean(){
    fs.unlinkSync(named(staging,'owner.json'));fs.rmdirSync(staging);
  }
  try{fs.renameSync(staging,lock);}
  catch{clean();throw new Error('Another process holds this workspace.');}
  syncDir(root);
  return {recovered:!!previous,release(){
    if(owner(root)?.id!==id)throw new Error('Worker lease changed.');
    fs.renameSync(lock,staging);
    clean();
    syncDir(root);
  }};
}
module.exports={digest,idPattern,named,local,directory,workspace,read,json,make,atomic,write,exists,owner,acquire};
