'use strict';
// Protocol only. No process, WebSocket, account, key lookup or audio device.
const test=require('node:test');
const assert=require('node:assert/strict');
const {createSession}=require('../extension/realtime-session');

const fixtureKey='sk-synthetic-realtime-fixture';
const model={id:'session_1',type:'realtime',model:'gpt-realtime-2.1'};
function fixture(t){
  const states=[],out=[],hooks={};
  let wire,seq=0,opens=0,closes=0,previous=null;
  const client=createSession({key:fixtureKey,
    openSocket(args){
      opens++;wire=args;
      return {send:o=>{out.push(o);return hooks.send?.(o)??true;},
        close(){closes++;wire.onClose();}};
    },
    onState:state=>{states.push(state);hooks.changed?.(state);}
  });
  t.after(()=>client.close());
  const event=(type,data={})=>wire.onMessage({event_id:'event_'+ ++seq,type,...data});
  const last=()=>states.at(-1);
  function connect(change=()=>{}){
    assert(client.start());assert.equal(wire.key,fixtureKey);
    event('session.created',{session:model});
    const session=structuredClone({...model,...out.at(-1).session});
    change(session);
    event('session.updated',{session});
  }
  function commit(){
    assert(client.begin());assert(client.audio(Buffer.alloc(3200)));assert(client.finish());
    assert.equal(last().stage,'waiting');
  }
  function request(){
    const turn=last().turns;
    const input='input_'+turn,output='output_'+turn;
    event('input_audio_buffer.committed',{item_id:input,previous_item_id:previous});
    const request=out.at(-1);
    assert.equal(request.type,'response.create');
    const response={...request.response,conversation_id:'conversation',id:'response_'+turn,status:'in_progress',output:[]};
    const user={id:input,type:'message',role:'user',content:[{type:'input_audio',transcript:null}]};
    event('conversation.item.added',{item:user});
    event('conversation.item.done',{item:user});
    const ids={response_id:response.id,output_index:0};
    const part={...ids,item_id:output,content_index:0};
    const added={id:output,type:'message',status:'in_progress',role:'assistant',content:[]};
    previous=output;
    return {response,ids,part,added};
  }
  function reply(value){
    const {response,part,ids,added}=request();
    event('response.created',{response});
    event('response.output_item.added',{...ids,item:added});
    event('conversation.item.added',{item:added});
    event('response.content_part.added',{...part,part:{type:'text',text:''}});
    event('response.output_text.delta',{...part,delta:value.slice(0,2)});
    assert.equal(last().answer,value.slice(0,2));
    event('response.output_text.delta',{...part,delta:value.slice(2)});
    event('response.output_text.done',{...part,text:value});
    event('response.content_part.done',{...part,part:{type:'text',text:value}});
    const complete={...added,status:'completed',content:[{type:'output_text',text:value}]};
    event('response.output_item.done',{...ids,item:complete});
    event('conversation.item.done',{item:complete});
    event('response.done',{response:{...response,status:'completed',output:[complete]}});
    assert.equal(last().stage,'ready');assert.equal(last().answer,value);
  }
  const count=type=>out.filter(e=>e.type===type).length;
  const pcm=()=>Buffer.concat(out.filter(e=>e.type==='input_audio_buffer.append').map(e=>Buffer.from(e.audio,'base64')));
  return {client,connect,commit,event,request,reply,hooks,out,states,last,count,pcm,
    opens:()=>opens,closes:()=>closes,drop:()=>wire.onClose()};
}

test('no connection before start and no audio before the server confirms strict session settings',t=>{
  const f=fixture(t);
  assert.equal(f.opens(),0);assert(!f.client.begin());assert(!f.client.audio(Buffer.alloc(16)));
  assert(f.client.start());assert(!f.client.start());assert.equal(f.opens(),1);
  assert.equal(f.last().stage,'connecting');assert.deepEqual(f.out,[]);
  f.event('session.created',{session:model});
  const config=f.out[0].session;
  assert.equal(f.out[0].type,'session.update');
  assert.deepEqual(config.audio.input,{format:{type:'audio/pcm',rate:24000},transcription:null,turn_detection:null});
  assert.deepEqual(config.output_modalities,['text']);
  assert.equal(config.tracing,null);assert.equal(config.max_output_tokens,256);assert.deepEqual(config.tools,[]);assert.equal(config.tool_choice,'none');
  assert(!f.client.begin());assert.equal(f.out.length,1);
  f.event('session.updated',{session:{...config,...model}});
  assert.equal(f.last().stage,'ready');assert.equal(f.last().turns,0);
  assert(!JSON.stringify([f.out,f.states]).includes(fixtureKey));
});

test('no manual or paid continuation without finish, one response per commit and at most three turns',t=>{
  const f=fixture(t);f.connect();
  f.event('conversation.created',{conversation:{id:'conversation'}});
  for(let turn=1;turn<=3;turn++){
    assert(f.client.begin());assert(!f.client.begin());assert.equal(f.last().turns,turn);
    assert.equal(f.last().answer,'');assert.equal(f.last().stage,'recording');
    assert(f.client.audio(Buffer.alloc(3200)));
    assert.equal(f.count('input_audio_buffer.commit'),turn-1);
    assert(f.client.finish());assert(!f.client.finish());
    assert.equal(f.count('input_audio_buffer.commit'),turn);
    assert.equal(f.count('response.create'),turn-1);
    assert(!f.client.begin());assert(!f.client.audio(Buffer.alloc(3200)));
    f.reply('Answer '+turn);
    f.event('rate_limits.updated',{rate_limits:[]});
    assert.equal(f.count('response.create'),turn);
  }
  assert(!f.client.begin());
  assert.equal(f.last().answer,'Answer 3');
  const requests=f.out.filter(e=>e.type==='response.create').map(e=>e.response);
  assert.equal(new Set(requests.map(r=>r.metadata.ucli_turn)).size,3);
  for(const r of requests){
    assert.equal(r.max_output_tokens,256);assert.deepEqual(r.output_modalities,['text']);
    assert.equal(r.tool_choice,'none');assert.deepEqual(r.tools,[]);
  }
  f.client.close();f.client.close();f.drop();
  assert.equal(f.closes(),1);assert.equal(f.last().stage,'closed');assert.equal(f.last().answer,'');
  assert(!f.client.start());assert.equal(f.opens(),1);
});

test('PCM16 interpolation is continuous across single-sample, odd-count and native packet boundaries',t=>{
  for(const n of [1600,1601,3200,7999]){
    const samples=Buffer.alloc(n*2);
    for(let i=0;i<n;i++)samples.writeInt16LE(i%2?32767:-32768,i*2);
    const expected=Buffer.alloc(Math.ceil(1.5*n)*2);
    for(let i=0;i<expected.length/2;i++){
      const j=2*i/3,base=Math.floor(j),weight=j-base;
      const a=samples.readInt16LE(2*base),b=samples.readInt16LE(2*Math.min(base+1,n-1));
      expected.writeInt16LE(Math.round((1-weight)*a+weight*b),2*i);
    }
    for(const step of [2,422,3200,n*2]){
      const f=fixture(t);f.connect();f.client.begin();
      for(let i=0;i<samples.length;i+=step)assert(f.client.audio(samples.subarray(i,i+step)));
      f.client.finish();assert.deepEqual(f.pcm(),expected);
    }
  }
});

test('15 seconds clips excess audio, never requests output before finishing and bounds frames',t=>{
  const f=fixture(t);f.connect();f.client.begin();
  assert(!f.client.audio(Buffer.alloc(480002,1)));
  assert(!f.client.audio(Buffer.alloc(3200,2)));
  assert.equal(f.last().stage,'recording');assert.equal(f.count('input_audio_buffer.commit'),0);
  assert(f.client.finish());assert.deepEqual(f.pcm(),Buffer.alloc(720000,1));
  assert(f.out.every(m=>JSON.stringify(m).length<4096));
  assert.equal(f.count('response.create'),0);
});

test('unexpected effective settings always close before accepting audio',t=>{
  const changes=[
    s=>s.model='other',s=>s.type='transcription',s=>s.id='changed',s=>s.tracing='auto',
    s=>s.audio.input.turn_detection={type:'server_vad'},s=>delete s.audio.input.turn_detection,
    s=>s.audio.input.transcription={model:'speech'},s=>s.audio.input.format.rate=16000,
    s=>s.audio.input.format.type='audio/pcmu',s=>s.max_output_tokens='inf',
    s=>s.tools=[{type:'function'}],s=>s.tool_choice='auto',s=>s.output_modalities.push('audio')
  ];
  for(const change of changes){
    const f=fixture(t);f.connect(change);
    assert.equal(f.last().stage,'closed',String(change));assert.equal(f.closes(),1);
    assert(!f.client.begin());assert(!f.client.audio(Buffer.alloc(3200)));
    assert.equal(f.count('input_audio_buffer.append'),0);
  }
});

test('an unsolicited, duplicate, unrelated or post-close commit cannot trigger a paid follow-up',t=>{
  const unexpected=fixture(t);unexpected.connect();
  unexpected.event('input_audio_buffer.committed',{item_id:'unexpected'});
  assert.equal(unexpected.last().stage,'closed');assert.equal(unexpected.count('response.create'),0);
  const wrong=fixture(t);wrong.connect();wrong.commit();
  wrong.event('input_audio_buffer.committed',{item_id:'input',previous_item_id:'other'});
  assert.equal(wrong.last().stage,'closed');assert.equal(wrong.count('response.create'),0);
  const duplicate=fixture(t);duplicate.connect();duplicate.commit();duplicate.request();
  duplicate.event('input_audio_buffer.committed',{item_id:'input_1'});
  assert.equal(duplicate.count('response.create'),1);assert.equal(duplicate.last().stage,'closed');
  const stopped=fixture(t);stopped.connect();stopped.commit();stopped.client.close();
  stopped.event('input_audio_buffer.committed',{item_id:'late'});
  assert.equal(stopped.count('response.create'),0);assert.equal(stopped.closes(),1);
  const expired=fixture(t);expired.connect();expired.commit();expired.reply('First turn');expired.commit();
  expired.event('input_audio_buffer.committed',{item_id:'input_1',previous_item_id:'output_1'});
  assert.equal(expired.last().stage,'closed');assert.equal(expired.count('response.create'),1);
});

test('mismatched creation, item or content events shut down uncertain streams and erase partial text',t=>{
  const cases=[
    (f,r)=>f.event('response.created',{response:{...r.response,metadata:{ucli_turn:'stale'}}}),
    (f,r)=>f.event('response.created',{response:{...r.response,output_modalities:['audio']}}),
    (f,r)=>f.event('response.created',{response:{...r.response,max_output_tokens:4096}}),
    (f,r)=>f.event('response.output_text.delta',{...r.part,delta:'no request acknowledgement'})
  ];
  for(const run of cases){
    const f=fixture(t);f.connect();f.commit();const r=f.request();run(f,r);
    assert.equal(f.last().stage,'closed');assert.equal(f.last().answer,'');
  }
  for(const [type,change] of [
    ['response.output_text.delta',{item_id:'other'}],
    ['response.output_text.delta',{response_id:'wrong'}],
    ['response.output_text.delta',{output_index:1}],
    ['response.output_text.delta',{content_index:1}],
    ['response.output_text.delta',{delta:'x'.repeat(8192)}],
    ['response.output_text.delta',{delta:123}],
    ['response.output_text.done',{text:'different'}],
    ['response.content_part.added',{part:{type:'audio'}}],
    ['response.output_audio.delta',{}],
    ['response.function_call_arguments.delta',{}],
    ['input_audio_buffer.speech_started',{}]
  ]){
    const f=fixture(t);f.connect();f.commit();const r=f.request();
    f.event('response.created',{response:r.response});
    f.event('response.output_text.delta',{...r.part,delta:'partial'});
    assert.equal(f.last().answer,'partial');
    f.event(type,{...r.part,delta:'unexpected',...change});
    assert.equal(f.last().stage,'closed',type);assert.equal(f.last().answer,'');
    assert.equal(f.closes(),1);assert.equal(f.count('response.create'),1);
  }
});

test('only the reviewed response with matching final text may complete the turn',t=>{
  for(const change of [
    r=>r.id='other',r=>r.conversation_id='different',r=>r.status='incomplete',
    r=>r.status='cancelled',r=>r.output.push(r.output[0]),r=>r.output[0].id='different',
    r=>r.output[0].content[0].text='changed',r=>r.output[0].content[0].type='output_audio'
  ]){
    const f=fixture(t);f.connect();f.commit();const {response,part,added}=f.request();
    f.event('response.created',{response});
    f.event('response.output_text.delta',{...part,delta:'preview'});
    const completed={...response,status:'completed',output:[{...added,status:'completed',
      content:[{type:'output_text',text:'preview'}]}]};
    change(completed);f.event('response.done',{response:completed});
    assert.equal(f.last().stage,'closed');assert.equal(f.last().answer,'');assert(!f.client.begin());
  }
});

test('bad input, refused writes and transport failures do not retry or expose raw details',t=>{
  for(const packet of [Buffer.alloc(0),Buffer.alloc(3),'not audio',Buffer.alloc(3198)]){
    const f=fixture(t);f.connect();f.client.begin();f.client.audio(packet);f.client.finish();
    assert.equal(f.last().stage,'closed');assert.equal(f.count('input_audio_buffer.commit'),0);
  }
  for(const write of ['session.update','input_audio_buffer.append','input_audio_buffer.commit','response.create']){
    const f=fixture(t);
    f.hooks.send=o=>o.type!==write;
    if(write==='session.update'){
      f.client.start();f.event('session.created',{session:model});
    }else{
      f.connect();f.client.begin();f.client.audio(Buffer.alloc(3200));f.client.finish();
      f.event('input_audio_buffer.committed',{item_id:'input'});
    }
    assert.equal(f.count(write),1);assert.equal(f.last().stage,'closed');assert.equal(f.closes(),1);
    assert(!f.client.start());
  }
  const f=fixture(t);f.connect();
  f.event('error',{error:{message:fixtureKey+' raw error',type:'abc'}});
  assert.equal(f.last().stage,'closed');
  assert(!JSON.stringify(f.states).includes('raw error'));assert(!JSON.stringify(f.states).includes(fixtureKey));
  const g=fixture(t);g.connect();g.commit();g.drop();g.drop();
  assert.equal(g.closes(),1);assert.equal(g.count('response.create'),0);
});

test('connection, acknowledgement and total timeouts stop cleanly without retries',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const a=fixture(t);a.client.start();t.mock.timers.tick(20000);assert.equal(a.last().stage,'closed');
  const b=fixture(t);b.connect();b.commit();t.mock.timers.tick(10000);
  assert.equal(b.last().stage,'closed');assert.equal(b.count('response.create'),0);
  const c=fixture(t);c.connect();c.commit();c.request();t.mock.timers.tick(45000);
  assert.equal(c.last().stage,'closed');assert.equal(c.count('response.create'),1);
  const d=fixture(t);d.connect();d.client.begin();d.client.audio(Buffer.alloc(3200));
  t.mock.timers.tick(15000);
  assert(!d.client.audio(Buffer.alloc(3200)));assert.equal(d.count('input_audio_buffer.commit'),0);
  assert(d.client.finish());d.reply('After mic stop');
  t.mock.timers.tick(164999);assert.equal(d.last().stage,'ready');
  t.mock.timers.tick(1);assert.equal(d.last().stage,'closed');assert.equal(d.last().answer,'');
  assert.equal(d.closes(),1);
});

test('a repeated event, a caller stopping from a state callback and failed setup cannot re-arm the session',t=>{
  const f=fixture(t);
  f.connect();
  f.event('rate_limits.updated',{event_id:'duplicate',rate_limits:[]});
  f.event('rate_limits.updated',{event_id:'duplicate',rate_limits:[]});
  assert.equal(f.last().stage,'closed');assert.equal(f.closes(),1);
  const g=fixture(t);
  g.hooks.changed=state=>{if(state.stage==='waiting')g.client.close();};
  g.connect();g.client.begin();g.client.audio(Buffer.alloc(3200));assert(!g.client.finish());
  assert.equal(g.closes(),1);assert.equal(g.count('input_audio_buffer.commit'),0);
  const h=fixture(t);
  h.hooks.changed=state=>{if(state.stage==='connecting')h.client.close();};
  assert(!h.client.start());assert.equal(h.opens(),0);assert.equal(h.last().stage,'closed');
  const states=[];
  const client=createSession({key:fixtureKey,openSocket:()=>{throw new Error(fixtureKey);},onState:s=>states.push(s)});
  assert(!client.start());assert(!client.start());assert.equal(states.at(-1).stage,'closed');
  assert(!JSON.stringify(states).includes(fixtureKey));
});

test('the protocol rejects malformed acknowledgements before any approved turn',t=>{
  for(const event of [
    {type:'session.created',session:{...model,tracing:'auto'}},
    {type:'session.created',session:{...model,model:'unreviewed-model'}},
    {type:'session.updated',session:model},{type:'rate_limits.updated',rate_limits:[]},{}
  ]){
    const f=fixture(t);f.client.start();f.event(event.type,event);
    assert.equal(f.last().stage,'closed');assert.equal(f.out.length,0);
  }
});
