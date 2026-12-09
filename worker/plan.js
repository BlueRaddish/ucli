'use strict';

const path=require('node:path');
const {hostname}=require('node:os');
const {randomUUID}=require('node:crypto');
const s=require('./store');

const schema='ucli-worker/v1', staleAfterMs=30000;
const keys=['schema','jobId','mode','model','digest','maxTokens','maxTotalTokens','startAt','everySeconds',
  'count','graceSeconds','inputSha256'];
const iso=ms=>new Date(ms).toISOString();
const number=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
function validDate(value){
  return typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d\d\d)?Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&iso(Date.parse(value))===(value.includes('.')?value:value.slice(0,-1)+'.000Z');
}
function check(job,text){
  if(!job||Object.keys(job).length!==keys.length||keys.some(k=>!Object.hasOwn(job,k))||
    job.schema!==schema||typeof job.jobId!=='string'||!s.idPattern.test(job.jobId))
    throw new Error('Invalid worker plan. Create a new authorized workspace.');
  if(!text.trim()||Buffer.byteLength(text)>16384||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/u.test(text)||
    s.digest(text)!==job.inputSha256)throw new Error('Input must match the reviewed nonempty UTF-8 snapshot (16 KiB maximum).');
  const local=job.mode==='local';
  if(local){
    if(job.model!==null||job.digest!==null||job.maxTokens!==0||job.maxTotalTokens!==0)
      throw new Error('Local report mode cannot select a model or use tokens.');
  }else if(job.mode!=='ollama'||typeof job.model!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._/:+-]{0,179}$/.test(job.model)||
    /(?:^|[:./-])cloud(?:$|[:./-])/i.test(job.model)||typeof job.digest!=='string'||!/^[a-f0-9]{64}$/i.test(job.digest)||
    !number(job.maxTokens,1,2048)||!number(job.maxTotalTokens,1,32768)||job.maxTokens*job.count>job.maxTotalTokens)
    throw new Error('Choose a local model and exact digest. Cover every turn with explicit per-turn and total output limits.');
  if(!number(job.count,1,128)||!number(job.graceSeconds,1,86400))throw new Error('Invalid count or grace window.');
  if(job.startAt===null){
    if(job.count!==1||job.everySeconds!==0)throw new Error('Recurring jobs require a first UTC time.');
  }else if(!validDate(job.startAt)||(job.count===1?job.everySeconds!==0:
      !number(job.everySeconds,local?1:60,604800)||job.graceSeconds>job.everySeconds))
    throw new Error('Use UTC time, a bounded interval and a grace window no longer than the interval.');
  return s.digest(JSON.stringify(keys.map(key=>[key,job[key]])));
}
const approvalFor=(root,job,text)=>s.digest(JSON.stringify([hostname(),root,check(job,text)]));
function load(file){
  const root=s.workspace(file);
  const job=s.json(s.named(root,'job.json')),text=s.read(s.named(root,'input.txt'));
  return {root,job,text,approval:approvalFor(root,job,text)};
}
function initial(job){
  return {schema,jobId:job.jobId,mode:job.mode,state:'ready',heartbeatAt:iso(Date.now()),staleAfterMs,
    occurrence:null,total:job.count,nextAt:job.startAt,missed:0,maxTokens:job.maxTokens,
    maxTotalTokens:job.maxTotalTokens,note:'Awaiting local approval.',receipt:null,result:null};
}
function init(file,options){
  const root=s.local(file);
  s.directory(path.dirname(root));
  const text=s.read(s.local(options.input));
  const job={schema,jobId:randomUUID(),mode:options.mode,model:options.model??null,digest:options.digest??null,
    maxTokens:options.maxTokens??0,maxTotalTokens:options.maxTotalTokens??0,startAt:options.startAt??null,
    everySeconds:options.everySeconds??0,count:options.count??1,graceSeconds:options.graceSeconds??Math.min(86400,options.everySeconds||60),
    inputSha256:s.digest(text)};
  const approval=approvalFor(root,job,text);
  s.make(root);
  s.atomic(s.named(root,'input.txt'),text);
  s.write(s.named(root,'job.json'),job);
  s.write(s.named(root,'status.json'),initial(job));
  return {root,job,text,approval};
}
module.exports={schema,staleAfterMs,iso,check,load,initial,init};
