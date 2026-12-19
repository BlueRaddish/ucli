'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fakeHost,destination}=require('./voice-fixture');

const synthetic='sk-'+'qa'.repeat(12);
const setup=async(t,policy='all')=>{
  const stats={connect:0,turns:0,finish:0,bytes:0,closed:0,policy};
  const h=fakeHost({
    models:{status:()=>({}),connectionStatus:()=>({policy:stats.policy})},
    createSession({key,onState}){
      assert.equal(key,synthetic);
      const update=(stage,answer='')=>onState({stage,answer,turns:stats.turns,detail:'Fixture '+stage});
      stats.update=update;
      return {start(){stats.connect++;update('ready');},
        begin(){stats.turns++;update('recording');},
        audio(b){stats.bytes+=b.length;return !stats.cap;},
        finish(){stats.finish++;update('waiting');},
        close(){stats.closed++;update('closed');}};
    }
  });
  t.after(h.end);
  h.results.input=options=>{
    assert.equal(options.password,true);
    assert.equal(options.ignoreFocusOut,false);
    return synthetic;
  };
  h.results.consent='Continue to key';
  await h.send('edit',{text:'Unsent local text'});
  await destination(h,'conversation');
  return {h,stats};
};
const pcm=b=>b.line('PCM '+Buffer.alloc(3200).toString('base64'));
const windows={skip:process.platform!=='win32'};

test('paid connection and live audio have independent native decisions and never save the key',windows,async t=>{
  const {h,stats}=await setup(t,'noAPI');
  await h.send('rtConnect');
  assert.equal(stats.connect,0);
  stats.policy='all';
  h.results.consent=undefined;
  await h.send('rtConnect');
  assert.equal(stats.connect,0);
  h.results.consent='Continue to key';
  await h.send('rtConnect');
  await h.send('rtConnect');
  await h.send('rtRecord');
  assert.equal(stats.connect,1);assert.equal(h.children.length,0);
  for(const type of ['mic','read','live','clear','import','keys','retry','promptify','conversation'])await h.send(type);
  await destination(h,'draft');
  assert.equal(h.last().destination,'conversation');
  assert.equal(h.children.length,0);
  h.results.consent='Stream audio';
  await h.send('rtRecord');
  assert.equal(h.children.length,1);
  const child=h.children[0];
  assert.equal(child.kind,'capture');
  assert.equal(stats.turns,0);
  child.line('READY');pcm(child);
  assert.equal(stats.turns,1);assert.equal(stats.bytes,3200);
  await h.send('rtFinish');
  pcm(child);
  assert.equal(stats.bytes,3200);
  assert.equal(stats.finish,0);
  child.close();
  assert.equal(stats.finish,1);
  stats.update('replying','progress');
  stats.update('ready','short answer');
  assert.equal(h.last().realtime.answer,'short answer');
  await h.send('rtDisconnect');
  assert.equal(h.last().realtime.stage,'closed');
  await h.send('ready');
  assert.equal(h.last().value,'Unsent local text');
  assert.deepEqual(h.drafts,[]);
  assert.equal(h.children.length,1);
  assert(!JSON.stringify([h.messages,[...h.state]]).includes(synthetic));
});

test('disconnect during key review invalidates the returned credential',windows,async t=>{
  const {h,stats}=await setup(t);
  h.results.input=async()=>{await h.send('rtDisconnect');return synthetic;};
  await h.send('rtConnect');
  assert.equal(stats.connect,0);
  assert.equal(h.last().busy,false);
});

test('a stalled Realtime microphone disconnects without committing a reply or reusing late audio',windows,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {h,stats}=await setup(t);
  await h.send('rtConnect');h.results.consent='Stream audio';await h.send('rtRecord');
  const child=h.children[0];child.line('READY');pcm(child);
  t.mock.timers.tick(5000);
  assert(child.killed);assert(!h.last().busy);assert.equal(h.last().realtime.stage,'closed');
  pcm(child);child.close();
  assert.equal(stats.bytes,3200);assert.equal(stats.closed,1);assert.equal(stats.finish,0);
});

test('a limit stops capture without committing a reply, local dictation stays available',windows,async t=>{
  const {h,stats}=await setup(t);
  await h.send('rtConnect');
  stats.cap=true;
  h.results.consent='Stream audio';await h.send('rtRecord');
  const mic=h.children[0];
  mic.line('READY');pcm(mic);mic.close();
  assert.equal(h.last().realtime.capped,true);
  assert.equal(stats.finish,0);
  await h.send('rtDisconnect');
  await destination(h,'review');
  await h.send('mic');
  assert.equal(h.children[1].kind,'capture');
  assert.equal(stats.finish,0);
  assert.equal(h.last().realtime,undefined);
});

for(const type of ['hidden','focus','switch','policy','close','server','stop']){
  test('live capture cannot continue after '+type,windows,async t=>{
    const {h,stats}=await setup(t);
    await h.send('rtConnect');
    h.results.consent='Stream audio';await h.send('rtRecord');
    const child=h.children[0];child.line('READY');pcm(child);
    if(type==='hidden'){h.panel.visible=false;h.hooks.visible();}
    if(type==='focus')h.hooks.focus({focused:false});
    if(type==='switch')h.switchProject();
    if(type==='policy')stats.policy='local';
    if(type==='close')h.end();
    if(type==='server')stats.update('closed');
    if(type==='stop')h.voice.stop();
    pcm(child);child.close();
    assert.equal(child.killed,true);
    assert.equal(stats.closed,1);
    assert.equal(stats.bytes,3200);
    assert.equal(stats.finish,0);
  });
}

test('Voice sends only approved PCM through the session and releases local controls after a reply',windows,async t=>{
  const frames=[];
  let wire,serial=0,closed=0;
  const h=fakeHost({
    models:{status:()=>({}),connectionStatus:()=>({policy:'all'})},
    openSocket(options){
      wire=options;
      return {send:event=>{frames.push(event);return true;},close(){closed++;}};
    }
  });
  t.after(h.end);
  const event=(type,data)=>wire.onMessage({event_id:'e'+ ++serial,type,...data});
  await h.send('edit',{text:'Private local text'});
  await destination(h,'conversation');
  h.results.input=()=>synthetic;
  h.results.consent='Continue to key';await h.send('rtConnect');
  assert.equal(wire.key,synthetic);
  const session={type:'realtime',model:'gpt-realtime-2.1',id:'s1'};
  event('session.created',{session});
  assert.equal(frames[0].type,'session.update');
  event('session.updated',{session:{...frames[0].session,...session}});
  assert.equal(h.last().realtime.stage,'ready');
  h.results.consent='Stream audio';await h.send('rtRecord');
  const mic=h.children[0];
  mic.line('READY');pcm(mic);
  await h.send('rtFinish');
  assert.equal(frames.at(-1).type,'input_audio_buffer.append');
  mic.close();
  assert.equal(frames.at(-1).type,'input_audio_buffer.commit');
  event('input_audio_buffer.committed',{item_id:'i1'});
  assert.equal(frames.at(-1).type,'response.create');
  const response={...frames.at(-1).response,id:'r1',conversation_id:'c1',status:'in_progress',output:[]};
  const part={response_id:'r1',item_id:'a1',output_index:0,content_index:0};
  event('response.created',{response});
  event('response.output_text.delta',{...part,delta:'Answer'});
  assert.equal(h.last().realtime.answer,'Answer');
  event('response.output_text.done',{...part,text:'Answer'});
  const output=[{id:'a1',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Answer'}]}];
  event('response.done',{response:{...response,status:'completed',output}});
  assert.equal(h.last().realtime.stage,'ready');
  assert.equal(h.last().realtime.turns,1);
  assert(!JSON.stringify(frames).includes('Private local text'));
  assert(!JSON.stringify([frames,h.messages,[...h.state]]).includes(synthetic));
  await h.send('rtDisconnect');await h.send('ready');
  assert.equal(closed,1);
  assert.equal(h.last().busy,false);
  assert.equal(h.last().value,'Private local text');
  assert.equal(h.last().realtime.answer,'');
  assert.deepEqual(h.drafts,[]);
});
