'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {setImmediate:tick}=require('node:timers/promises');

// Exercise the real JSON-line reader and request sequence. Replace only the
// process boundary during module load. No executable, account or filesystem IO.
function isolatedClient(){
  const modulePath=require.resolve('../extension/models-codex');
  const previous=require.cache[modulePath];
  const processAPI=require('../extension/models-process');
  const processModule=require.cache[require.resolve('../extension/models-process')];
  delete require.cache[modulePath];
  processModule.exports={...processAPI,childIO:profile=>profile.io};
  try { return require(modulePath); }
  finally {
    processModule.exports=processAPI;
    if(previous)require.cache[modulePath]=previous;
    else delete require.cache[modulePath];
  }
}
const codex=isolatedClient();
const threadId='thread-synthetic',turnId='turn-synthetic';
const cwd=path.resolve('synthetic','work');
const auth={account:{type:'chatgpt',planType:'plus',email:'fixture@example.invalid'}};
const model='model-test';
const delta=text=>({method:'item/agentMessage/delta',params:{threadId,turnId,delta:text}});
const complete=status=>({method:'turn/completed',params:{threadId,turn:{id:turnId,status}}});

async function fixture({early=[],held=false,startStatus='inProgress'}={}){
  const controller=new AbortController();
  const inbox=[];
  let waiter;
  const f={calls:[],bindings:[],history:[],events:[],content:[],active:true,controller,finalAccount:auth};
  function push(value){
    const line=value===null?null:JSON.stringify(value);
    if(!waiter){inbox.push(line);return;}
    const resume=waiter;
    waiter=undefined;
    resume(line);
  }
  const io={
    close(){f.closed=true;push(null);},
    async line(){
      assert.equal(waiter,undefined,'concurrent reader');
      if(inbox.length)return inbox.shift();
      return new Promise(resolve=>{waiter=resolve;});
    },
    send(message){
      f.calls.push(message);
      const {method,id}=message;
      if(!method||method==='initialized'||method==='turn/steer'||method==='turn/interrupt')return;
      const results={
        initialize:{userAgent:'test/0.179.0'},
        'config/read':{config:{model_provider:'openai'}},
        'account/read':f.finalAccount,'account/rateLimits/read':{},
        'model/list':{data:[{model}]},
        'thread/start':{thread:{id:threadId,cwd,modelProvider:'openai'},cwd,model,modelProvider:'openai',
          approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}},
        'turn/start':{turn:{id:turnId,status:startStatus,items:[]}}
      };
      assert(Object.hasOwn(results,method));
      if(method==='turn/start'){
        for(const event of early)push(event);
        if(held){f.accept=()=>push({id,result:results[method]});return;}
      }
      push({id,result:results[method]});
    }
  };
  f.push=push;
  controller.signal.addEventListener('abort',()=>push(null),{once:true});
  f.result=codex.withCodex({io},cwd,controller.signal,(info,rpc)=>codex.send(rpc,{
    cwd,route:{name:model,digest:info.account,effort:null},text:'initial prompt',signal:controller.signal,
    async beforeSend(row){f.history.push(row);},
    async started(row){f.history.push(row);},
    async onContent(value){f.content.push(value);},
    async onActivity(value){f.events.push(value);},
    checkActive(){if(!f.active)throw Error('Selection changed.');},
    bindControls(value){f.controls=value;f.bindings.push(value);}
  }),true);
  await tick();
  return f;
}

test('steering is bounded plain UTF-8, including whitespace, control and byte limits',()=>{
  for(const value of [null,{},42,'','\t \r\n','a\0','a\x7f','a\u0081','a\u202e','a\ud800','é'.repeat(8193)])
    assert.equal(codex.validSteer(value),false);
  assert.equal(codex.validSteer('a\nb\tc\rd'),true);
  assert.equal(codex.validSteer('é'.repeat(8192)),true);
});

test('single reader correlates steering with the accepted turn and preserves interleaved events',async()=>{
  const f=await fixture({held:true,early:[delta('before')]});
  assert.equal(f.controls,undefined);
  f.accept();
  await tick();
  const controls=f.controls;
  assert.deepEqual(f.history,[{sessionId:threadId,cwd},{turnId}]);
  const pending=controls.steer('synthetic adjustment');
  const {id,method,params}=f.calls.at(-1);
  assert.equal(method,'turn/steer');
  assert.deepEqual(params,{threadId,expectedTurnId:turnId,input:[{type:'text',text:'synthetic adjustment',text_elements:[]}]});
  await assert.rejects(controls.interrupt(),/Another Codex control/);
  await assert.rejects(controls.steer('second'),/Another Codex control/);
  f.push({method:'item/commandExecution/requestApproval',id,params:{threadId,turnId,command:'sensitive'}});
  f.push({id:id+100,result:{turnId:'different'}});
  f.push({method:'item/started',params:{threadId,turnId,item:{type:'commandExecution',command:'sensitive'}}});
  f.push(delta('during'));
  f.push({id,result:{turnId}});
  f.push(delta('after'));
  f.push({method:'thread/tokenUsage/updated',params:{threadId,turnId,tokenUsage:{last:{inputTokens:8,outputTokens:4}}}});
  f.push(complete('completed'));
  assert.equal(await pending,undefined);
  const result=await f.result;
  assert.deepEqual(result,{reason:'completed',input:8,output:4});
  assert.deepEqual(f.bindings,[controls,undefined]);
  assert.deepEqual(f.events,['commandExecutionStart']);
  assert.deepEqual(f.content,['before','during','after']);
  assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1);
  assert.equal(f.calls.filter(c=>c.method==='turn/steer').length,1);
  assert.equal(f.calls.filter(c=>c.method==='turn/interrupt').length,0);
  assert.equal(f.calls.find(c=>c.error)?.error.code,-32601);
  assert(!JSON.stringify([result,f.events,f.history]).includes('synthetic adjustment'));
  await assert.rejects(controls.steer('late'),/unavailable/);
  assert(f.closed);
});

test('interrupt acknowledgement waits for the real outcome, including completion racing the request',async()=>{
  for(const status of ['interrupted','completed','failed']){
    const f=await fixture();
    const controls=f.controls;
    const pending=controls.interrupt();
    const {id,method,params}=f.calls.at(-1);
    assert.equal(method,'turn/interrupt');
    assert.deepEqual(params,{threadId,turnId});
    f.push({id,result:{}});
    await pending;
    assert(!f.closed);
    await assert.rejects(controls.interrupt(),/already acknowledged/);
    await assert.rejects(controls.steer('late'),/already acknowledged/);
    f.push(delta('last'));
    f.push(complete(status));
    const result=await f.result;
    assert.equal(result.outcome??result.reason,status);
    assert.deepEqual(f.content,['last']);
    assert.equal(f.calls.filter(c=>c.method==='turn/interrupt').length,1);
    assert.equal(f.calls.filter(c=>c.method==='account/read').length,3);
    assert.equal(f.controls,undefined);
  }
});

test('rejections, a different turn id and malformed interrupt replies cannot change outcome or replay',async()=>{
  for(const [action,reply,reason] of [
    ['steer',{result:{turnId:'unrelated'}},/did not confirm/],
    ['steer',{result:{threadId:'other-thread',turnId}},/did not confirm/],
    ['steer',{error:{code:-32601,message:'secret server text'}},/rejected turn\/steer/],
    ['interrupt',{result:{status:'interrupted'}},/Unexpected/],
    ['interrupt',{result:null},/Unexpected/],
    ['interrupt',{error:{message:'secret server text'}},/rejected turn\/interrupt/]
  ]){
    const f=await fixture();
    const control=f.controls[action]('change');
    f.push({id:f.calls.at(-1).id,...reply});
    await assert.rejects(control,error=>reason.test(error.message)&&!error.message.includes('secret'));
    f.push(complete('completed'));
    assert.equal((await f.result).reason,'completed');
    assert.equal(f.calls.filter(c=>c.method?.startsWith('turn/')).length,2);
  }
});

test('a missing reply times out without losing the turn, and its late reply cannot acknowledge a later action',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=await fixture();
  const pending=f.controls.steer('test');
  const id=f.calls.at(-1).id;
  f.push({id:String(id),result:{turnId}});
  await tick();
  t.mock.timers.tick(10000);
  await assert.rejects(pending,/timed out/);
  const stop=f.controls.interrupt();
  const stopId=f.calls.at(-1).id;
  assert.notEqual(id,stopId);
  f.push({id,result:{turnId}});
  f.push(delta('still here'));
  f.push({id:stopId,result:{}});
  await stop;
  f.push(complete('interrupted'));
  assert.equal((await f.result).outcome,'interrupted');
  assert.deepEqual(f.content,['still here']);
});

test('a terminal event wins before acknowledgement, even when followed immediately by a late reply',async()=>{
  const f=await fixture();
  const control=f.controls.steer('change');
  const {id}=f.calls.at(-1);
  f.push(complete('completed'));
  f.push({id,result:{turnId}});
  await assert.rejects(control,/ended before/);
  assert.equal((await f.result).reason,'completed');
  assert.equal(f.controls,undefined);
  const early=await fixture({held:true,early:[delta('queued'),complete('completed')]});
  early.accept();
  assert.equal((await early.result).reason,'completed');
  assert.deepEqual(early.content,['queued']);
  assert.deepEqual(early.bindings,[]);
  const ending=await fixture({startStatus:'interrupted'});
  assert.deepEqual(ending.bindings,[]);
  ending.push(complete('interrupted'));
  assert.equal((await ending.result).outcome,'interrupted');
});

test('inactive selections and invalid text cannot write, errors and cancellation revoke both controls',async()=>{
  for(const reason of ['abort','close','account','model']){
    const f=await fixture();
    const controls=f.controls;
    const count=f.calls.length;
    await assert.rejects(controls.steer('\0'),/nonblank/);
    f.active=false;
    await assert.rejects(controls.steer('change'),/Selection/);
    await assert.rejects(controls.interrupt(),/Selection/);
    assert.equal(f.calls.length,count);
    f.active=true;
    const pending=controls.interrupt();
    if(reason==='abort')f.controller.abort();
    if(reason==='close')f.push(null);
    if(reason==='account')f.push({method:'account/updated'});
    if(reason==='model')f.push({method:'model/rerouted',params:{threadId}});
    await Promise.all([assert.rejects(pending,/ended before/),assert.rejects(f.result)]);
    assert.deepEqual(f.bindings,[controls,undefined]);
    await assert.rejects(controls.interrupt(),/unavailable/);
  }
});

test('a final account mismatch still rejects an acknowledged interrupted turn',async()=>{
  const f=await fixture();
  const pending=f.controls.interrupt();
  f.push({id:f.calls.at(-1).id,result:{}});
  await pending;
  f.finalAccount={account:{...auth.account,email:'other@example.invalid'}};
  f.push(complete('interrupted'));
  await assert.rejects(f.result,/account changed/);
  assert.equal(f.controls,undefined);
});
