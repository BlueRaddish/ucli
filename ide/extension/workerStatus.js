'use strict';
// Status and result paths are untrusted input. Never launch them or follow
// a route supplied by a report. Reading a result needs its own confirmation.
const path=require('node:path').posix;
function parseStatus(raw,expected,now=Date.now()){
  if(typeof raw!=='string'||Buffer.byteLength(raw)>16384)throw Error('Worker report is too large.');
  let v;
  try{v=JSON.parse(raw);}catch{throw Error('Invalid worker report.');}
  const stamp=s=>typeof s==='string'&&s.length<=30&&Number.isFinite(Date.parse(s))&&s===new Date(s).toISOString();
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
  return {id:v.jobId,status,stale,detail:lines.join('\n'),receipt:v.receipt,result:v.result};
}
function related(status,relative){
  if(!status.endsWith('/status.json')||typeof relative!=='string'||relative.length>240||
    !relative.split('/').every(part=>/^[0-9a-zA-Z_][0-9a-zA-Z_.-]*$/.test(part)))
    throw Error('Select a valid worker result or receipt.');
  return path.join(path.dirname(status),relative);
}
module.exports={parseStatus,related};
