'use strict';

const {setTimeout:delay}=require('node:timers/promises');
const s=require('./store');
const {iso,load,initial,schema,staleAfterMs}=require('./plan');

function status(file){
  const root=s.workspace(file),value=s.json(s.named(root,'status.json'));
  if(value.schema!==schema||!Number.isFinite(Date.parse(value.heartbeatAt)))throw new Error('Invalid worker snapshot.');
  if(value.receipt){
    try{
      if(!Number.isInteger(value.occurrence)||value.occurrence<1||value.occurrence>128)throw new Error();
      const name='run-'+String(value.occurrence).padStart(4,'0');
      const folder=s.directory(s.named(root,name));
      const receipt=s.json(s.named(folder,'receipt.json'));
      if(receipt.schema!==schema||receipt.jobId!==value.jobId||receipt.occurrence!==value.occurrence||
         value.receipt!==name+'/receipt.json'||value.result!==(receipt.resultSha256?name+'/result.txt':null)||
         (!['waiting','stopped'].includes(value.state)&&receipt.state!==value.state))throw new Error();
      ensureResult(folder,receipt);
    }catch{
      return {...value,state:'unknown',health:'receipt mismatch',outcomeUnconfirmed:true,
        note:'Cannot verify the latest saved result or receipt.'};
    }
  }
  const active=['waiting','running'].includes(value.state);
  const age=Date.now()-Date.parse(value.heartbeatAt);
  const lease=active&&s.owner(root);
  const health=!active?'snapshot':!lease||lease.lost?'worker lost':age<0||age>=staleAfterMs?'heartbeat stale':'recent';
  return {...value,health,outcomeUnconfirmed:value.state==='unknown'||active&&health!=='recent'};
}

function report(text){
  return ['Offline text report','UTF-8 bytes: '+Buffer.byteLength(text),
    'Lines: '+text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n').length,
    'Whitespace-separated words: '+text.trim().split(/\s+/u).length,'Input SHA-256: '+s.digest(text)].join('\n')+'\n';
}

function ensureResult(folder,receipt){
  if(receipt.resultSha256!==null){
    const content=s.read(s.named(folder,'result.txt'),65536);
    if(s.digest(content)!==receipt.resultSha256)throw new Error('Saved output differs from its receipt. No retry is allowed.');
  }else if(receipt.state==='finished')throw new Error('Missing result receipt.');
}

async function run(file,{approval,watch=false,signal=new AbortController().signal,provider}={}){
  const {root,job,text,approval:expected}=load(file);
  if(expected!==approval)throw new Error('Approval does not match this plan and input. Review them on this host.');
  const lease=s.acquire(root);
  const assertPlan=()=>{
    if(load(root).approval!==expected)throw new Error('Plan changed. This worker will not take new instructions.');
  };
  const statusFile=s.named(root,'status.json'),logFile=s.named(root,'events.json');
  let current=initial(job),timer,heartbeatError;
  const interrupt=new AbortController();
  const stop=AbortSignal.any([signal,interrupt.signal]);
  function publish(fields={}){
    current={...current,...fields,heartbeatAt:iso(Date.now())};
    s.write(statusFile,current);
  }
  function history(){
    if(!s.exists(logFile))return [];
    try{
      const items=JSON.parse(s.read(logFile,131072));
      if(Array.isArray(items)&&items.length<=512&&items.every(e=>e&&
         (e.occurrence===null||Number.isInteger(e.occurrence)&&e.occurrence>=1&&e.occurrence<=job.count)))return items;
    }catch{}
    throw new Error('The worker log is invalid.');
  }
  function event(state,occurrence=null){
    const events=history();
    events.push({at:iso(Date.now()),state,occurrence});
    s.write(logFile,events.slice(-512));
  }
  const due=n=>job.startAt===null||n>job.count?null:Date.parse(job.startAt)+(n-1)*job.everySeconds*1000;
  const stamp=n=>due(n)===null?null:iso(due(n));
  const runName=n=>'run-'+String(n).padStart(4,'0');
  function verifyClaims(){
    const previous=s.json(statusFile);
    if(previous.schema!==schema||previous.jobId!==job.jobId||previous.total!==job.count||
        previous.occurrence!==null&&(!Number.isInteger(previous.occurrence)||previous.occurrence<1||previous.occurrence>job.count))
      throw new Error('Status does not belong to this job.');
    let known=Math.max(previous.occurrence||0,...history().map(e=>e.occurrence||0));
    for(let n=job.count;n>=1;n--){
      if(s.exists(s.named(root,runName(n))))known=Math.max(known,n);
      else if(n<=known){
        const note='A recorded claim is missing. Restore the original workspace before continuing.';
        publish({state:'unknown',note,occurrence:known,nextAt:null});
        throw new Error(note);
      }
    }
  }
  async function execute(folder,receipt){
    let result='',dispatched=false,lastWrite=0;
    const output=s.named(folder,'result.txt');
    function checkpoint(content){
      if(stop.aborted)throw new Error('Stop requested.');
      if(typeof content!=='string'||Buffer.byteLength(result)+Buffer.byteLength(content)>65536)
        throw new Error('Output limit exceeded.');
      result+=content;
      if(result&&Date.now()-lastWrite>=500){
        s.atomic(output,result);
        lastWrite=Date.now();
      }
    }
    try{
      stop.throwIfAborted();
      if(job.mode==='local'){
        checkpoint(report(text));
      }else{
        // No endpoint option or remote fallback. All admission checks come from
        // the same cloud-disabled loopback client as the IDE.
        const local=provider||require('../ide/extension/models-ollama');
        const timeout=AbortSignal.any([stop,AbortSignal.timeout(120000)]);
        const {items,version}=await local.catalog(timeout);
        const model=items.find(i=>i.name===job.model&&i.digest===job.digest);
        if(!model)throw new Error('Pinned model unavailable.');
        await local.inspect(model,timeout);
        receipt.version=version;
        assertPlan();
        timeout.throwIfAborted();
        event('dispatching',receipt.occurrence);
        dispatched=true;
        const usage=await local.stream({name:model.name,limit:job.maxTokens,effort:null},
          [{role:'user',content:text}],timeout,checkpoint);
        timeout.throwIfAborted();
        receipt.usage={input:usage.input,output:usage.output,reason:usage.reason};
        if(usage.output>job.maxTokens||!result.trim()||!['stop','length'].includes(usage.reason))
          throw new Error('Response was not confirmed.');
      }
      stop.throwIfAborted();
      s.atomic(output,result);
      receipt.state='finished';
      receipt.note=receipt.usage?.reason==='length'?'Output limit reached. Review the truncated result.':'Local result saved.';
    }catch{
      receipt.state=dispatched?'unknown':'failed';
      receipt.note=dispatched?'Response unconfirmed. Check the local service. No retry.':
        stop.aborted?'Stopped before dispatch. No retry.':'Preparation failed. Check input, storage and pinned local model. No retry.';
      if(result)s.atomic(output,result);
    }
    if(result)receipt.resultSha256=s.digest(result);
  }
  try{
    assertPlan();
    verifyClaims();
    if(lease.recovered)event('recovered-dead-owner');
    timer=setInterval(()=>{
      try{publish();}catch(error){heartbeatError=error;interrupt.abort();}
    },5000);
    timer.unref();
    let missed=0;
    for(let n=1;n<=job.count;n++){
      const name=runName(n);
      const folder=s.named(root,name),receiptFile=s.named(folder,'receipt.json');
      const plannedAt=stamp(n),at=due(n);
      let receipt;
      if(s.exists(folder)){
        s.directory(folder);
        if(s.exists(receiptFile)){
          receipt=s.json(receiptFile);
          if(receipt.schema!==schema||receipt.jobId!==job.jobId||receipt.approval!==approval||receipt.occurrence!==n||
            !['finished','failed','missed','unknown'].includes(receipt.state))
            throw new Error('Conflicting occurrence receipt. Nothing will be replayed.');
          ensureResult(folder,receipt);
        }else{
          // The directory is itself the durable claim, even if the process
          // vanished before writing the first log entry or sending a byte.
          const result=s.named(folder,'result.txt');
          receipt={schema,jobId:job.jobId,approval,occurrence:n,plannedAt,state:'unknown',endedAt:iso(Date.now()),
            note:'Interrupted claim. Prior dispatch and completion are unconfirmed. No retry.',
            resultSha256:s.exists(result)?s.digest(s.read(result,65536)):null};
          s.write(receiptFile,receipt);
          event('unknown',n);
        }
      }else{
        if(at!==null&&at>Date.now()&&!stop.aborted){
          publish({state:watch?'waiting':'stopped',nextAt:plannedAt,
            note:watch?'Waiting on the worker host.':'Not due. Start with --watch to wait here.'});
          if(!watch)return current;
          while(at>Date.now()&&!stop.aborted){
            try{await delay(Math.min(at-Date.now(),60000),undefined,{signal:stop});}
            catch(error){if(!stop.aborted)throw error;}
          }
        }
        if(heartbeatError)throw heartbeatError;
        if(stop.aborted){
          publish({state:'stopped',nextAt:plannedAt,note:'Stopped before the next claim.'});
          event('stopped');
          return current;
        }
        assertPlan();
        s.make(folder);
        event('claimed',n);
        receipt={schema,jobId:job.jobId,approval,occurrence:n,plannedAt,startedAt:iso(Date.now()),
          inputSha256:job.inputSha256,maxTokens:job.maxTokens,resultSha256:null};
        if(at!==null&&Date.now()>=at+job.graceSeconds*1000){
          receipt.state='missed';
          receipt.note='Grace window passed. No catch-up submission.';
        }else{
          publish({state:'running',occurrence:n,nextAt:stamp(n+1),result:null,receipt:null,
            note:'Claimed. Completion unconfirmed until a receipt is saved.'});
          await execute(folder,receipt);
        }
        receipt.endedAt=iso(Date.now());
        s.write(receiptFile,receipt);
        event(receipt.state,n);
      }
      if(receipt.state==='missed')missed++;
      const halted=['failed','unknown'].includes(receipt.state);
      publish({state:receipt.state,occurrence:n,nextAt:halted?null:stamp(n+1),missed,
        note:receipt.note,receipt:name+'/receipt.json',result:receipt.resultSha256?name+'/result.txt':null});
      if(halted||heartbeatError)break;
    }
    if(heartbeatError)throw heartbeatError;
    return current;
  }finally{
    clearInterval(timer);
    lease.release();
  }
}
module.exports={run,status,report};
