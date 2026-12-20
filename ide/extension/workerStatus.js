'use strict';
// Status and result paths are untrusted input. Never launch them or follow
// a route supplied by a report. Reading a result needs its own confirmation.
const path=require('node:path').posix;
const {createHash}=require('node:crypto');
const stamp=s=>typeof s==='string'&&s.length<=30&&Number.isFinite(Date.parse(s))&&s===new Date(s).toISOString();
function parseStatus(raw,expected,now=Date.now()){
  if(typeof raw!=='string'||Buffer.byteLength(raw)>16384)throw Error('Worker report is too large.');
  let v;
  try{v=JSON.parse(raw);}catch{throw Error('Invalid worker report.');}
  const n=i=>Number.isSafeInteger(i)&&i>=0;
  if(v?.schema!=='ucli-worker/v1'||typeof v.jobId!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v.jobId)||
    !['local','ollama'].includes(v.mode)||!['ready','waiting','running','finished','failed','unknown','missed','stopped'].includes(v.state)||
    !n(v.total)||!v.total||v.total>128||!(v.occurrence===null||n(v.occurrence)&&v.occurrence>=1&&v.occurrence<=v.total)||
    !n(v.missed)||!n(v.maxTokens)||!n(v.maxTotalTokens)||v.staleAfterMs!==30000||
    !stamp(v.heartbeatAt)||v.missed>v.total||!(v.nextAt===null||stamp(v.nextAt)))throw Error('Unsupported worker report.');
  if(expected&&expected!==v.jobId)throw Error('The report belongs to another job. Review a new connection.');
  const dir='run-'+String(v.occurrence).padStart(4,'0');
  for(const [key,file] of [['receipt','receipt.json'],['result','result.txt']]){
    if(v[key]!==null&&(!v.occurrence||v[key]!==dir+'/'+file))throw Error('The worker output path does not match this occurrence.');
  }
  const age=now-Date.parse(v.heartbeatAt);
  const stale=['waiting','running'].includes(v.state)&&(age>=30000||age<0);
  const status=stale?'Worker heartbeat stale · outcome unconfirmed':v.state;
  const lines=[v.jobId,status,'Last report · '+v.heartbeatAt,'Mode · '+v.mode,
    'Occurrence · '+(v.occurrence??'None')+' of '+v.total+' · '+v.missed+' missed',
    'Next · '+(v.nextAt||'None'),'Output limits · '+v.maxTokens+' per run, '+v.maxTotalTokens+' total'];
  return {id:v.jobId,state:v.state,occurrence:v.occurrence,maxTokens:v.maxTokens,status,stale,detail:lines.join('\n'),receipt:v.receipt,result:v.result};
}
function related(status,relative){
  if(!status.endsWith('/status.json')||typeof relative!=='string'||relative.length>240||
    !relative.split('/').every(part=>/^[0-9a-zA-Z_][0-9a-zA-Z_.-]*$/.test(part)))
    throw Error('Select a valid worker result or receipt.');
  return path.join(path.dirname(status),relative);
}
// The worker can advance to waiting for another occurrence while the
// previous receipt remains available. Always bind to the displayed run.
function parseReceipt(raw,report){
  if(typeof raw!=='string'||Buffer.byteLength(raw)>16384)throw Error('Invalid worker receipt.');
  let v;
  try{v=JSON.parse(raw);}catch{throw Error('Invalid worker receipt.');}
  const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
  const recovered=v?.state==='unknown'&&v.startedAt===undefined;
  if(!report.receipt||!report.occurrence||v?.schema!=='ucli-worker/v1'||
    v.jobId!==report.id||v.occurrence!==report.occurrence||!digest(v.approval)||
    !['finished','failed','missed','unknown'].includes(v.state)||
    (!['waiting','stopped'].includes(report.state)&&report.state!==v.state)||
    (report.result?!digest(v.resultSha256):v.resultSha256!==null)||
    (v.state==='finished'&&!report.result)||(v.state==='missed'&&report.result)||
    (!recovered&&(!digest(v.inputSha256)||v.maxTokens!==report.maxTokens))||
    !stamp(v.endedAt)||(v.plannedAt!==null&&!stamp(v.plannedAt)))
    throw Error('Worker receipt does not match the selected job and occurrence. Check the original host.');
  const detail=[report.id,'Occurrence '+v.occurrence+' · '+v.state,'Planned · '+(v.plannedAt||'On demand'),
    'Ended · '+v.endedAt,'Approval · '+v.approval,
    'Result SHA-256 · '+(v.resultSha256||'No result')].join('\n');
  return {detail,state:v.state,resultSha256:v.resultSha256};
}
function verifyResult(text,receipt){
  if(typeof text!=='string'||Buffer.byteLength(text)>65536||
     createHash('sha256').update(text).digest('hex')!==receipt.resultSha256)
    throw Error('Worker output differs from its receipt. Check the original host before relying on this result.');
}
module.exports={parseStatus,related,parseReceipt,verifyResult};
