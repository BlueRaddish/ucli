'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {fakeHost,codeFixture,destination,gestureClock}=require('./voice-fixture');
const core=require('../extension/voice-core');

function clock(){
  let now=0;
  const pending=new Map(),actions=[];
  const g=core.gesture(event=>actions.push(event),{
    after(fn,ms){pending.set(fn,now+ms);return fn;},clear(fn){pending.delete(fn);}
  });
  const advance=ms=>{
    now+=ms;
    for(const [fn,due] of pending)if(due<=now){pending.delete(fn);fn();}
  };
  const tap=()=>{g.handle('down');advance(45);g.handle('up');advance(50);};
  return {actions,advance,tap,...g};
}

test('hold waits 300 ms, ignores repeat and releases once',()=>{
  const t=clock();
  t.handle('down');t.advance(299);t.handle('down');
  assert.deepEqual(t.actions,['pending']);
  t.advance(1);t.handle('up');t.handle('up');t.advance(500);
  assert.deepEqual(t.actions,['pending','hold','release']);
});
test('continuous double and window triple taps are mutually exclusive',()=>{
  const t=clock();
  t.tap();t.tap();t.tap();t.advance(1000);
  assert.deepEqual(t.actions,['pending','pending','pending','triple']);
  t.tap();t.tap();t.advance(249);
  assert(!t.actions.includes('double'));
  t.advance(1);assert.equal(t.actions.at(-1),'double');
});
test('extra input cancels pending, in-progress and partial gestures, then re-arms',()=>{
  const t=clock();
  t.handle('down');t.advance(120);t.handle('invalid');t.advance(350);t.handle('up');
  t.tap();t.handle('invalid');t.tap();t.advance(500);
  assert(!t.actions.includes('hold')&&!t.actions.includes('double'));
  t.handle('down');t.advance(300);t.handle('invalid');t.handle('up');
  assert.deepEqual(t.actions.slice(-2),['hold','cancel']);
  t.tap();t.tap();t.advance(450);assert.equal(t.actions.at(-1),'double');
});
test('16 kHz mono PCM round-trips, stereo phone input is downmixed and resampled',()=>{
  const pcm=Buffer.alloc(16000*2);
  for(let i=0;i<16000;i++)pcm.writeInt16LE(Math.round(1000*Math.sin(i/80)),i*2);
  const wave=core.encodePCM(pcm);
  assert.deepEqual(core.normalizeWav(wave),wave);
  const stereo=Buffer.alloc(48000*4);
  for(let i=0;i<48000;i++){
    stereo.writeInt16LE(4000,4*i);stereo.writeInt16LE(-2000,4*i+2);
  }
  const phone=core.encodePCM(stereo);
  phone.writeUInt16LE(2,22);phone.writeUInt32LE(48000,24);
  phone.writeUInt32LE(192000,28);phone.writeUInt16LE(4,32);
  const downmixed=core.normalizeWav(phone);
  assert.equal(downmixed.length,32044);assert.equal(downmixed.readInt16LE(44),1000);
  assert.equal(downmixed.readInt16LE(32042),1000);
});
test('truncated, float, oversized and malformed RIFF audio fails before recognition',()=>{
  const wav=core.encodePCM(Buffer.alloc(50));
  for(const [off,n] of [[0,0],[4,0],[20,3],[22,0],[24,0],[32,0],[40,65535]]){
    const copy=Buffer.from(wav);copy.writeUInt16LE(n,off);assert.throws(()=>core.normalizeWav(copy));
  }
  assert.throws(()=>core.normalizeWav(wav.subarray(0,45)));
  assert.throws(()=>core.encodePCM(Buffer.alloc(core.MAX_MS*32+2)));
  assert.throws(()=>core.encodePCM(Buffer.from([1])));
});
test('technical vocabulary uses exact whole phrases, longest first, with literal replacements',()=>{
  const words=[{heard:'you',term:'wrong'},{heard:'you see ell eye',term:'UCLI'},
    {heard:'c++',term:'$&'},{heard:'UCLI',term:'do not cascade'}];
  assert.equal(core.applyVocabulary('YOU SEE ELL EYE, C++ and young people.',words),'UCLI, $& and young people.');
  assert.equal(core.applyVocabulary('αyou_01',words),'αyou_01');
  assert(!core.validRule({heard:'',term:'x'}));
  assert(!core.validRule({heard:'\n',term:'x'}));
});
test('assistant command recognition accepts only reviewed fixed navigation targets',()=>{
  assert.equal(core.assistantAction('  WHAT    needs me? ')[1],'ucli.assistant');
  for(const raw of ['open notes and send','ucli.chat','run shell','approve','open notes;dir'])
    assert.equal(core.assistantAction(raw),undefined);
});

test('synthetic audio completes locally and cannot submit a draft before user review',async t=>{
  const h=fakeHost();t.after(h.end);
  await h.send('ready');assert.equal(h.children.length,0);
  await h.send('edit',{text:'Existing'});await h.send('mic');
  const capture=h.children[0];assert.equal(capture.kind,'capture');
  capture.line('READY');assert.equal(h.last().stage,'listening');
  await h.send('mic');assert.equal(h.children.length,1);
  capture.line('PCM '+Buffer.alloc(200).toString('base64'));await h.send('stop');capture.close();
  const recognition=h.children[1];assert.equal(recognition.kind,'transcribe');
  assert.equal(recognition.stdin.read().toString('ascii',0,4),'RIFF');
  recognition.line('TEXT '+Buffer.from('hello there').toString('base64'));recognition.close();
  assert.equal(h.last().value,'Existing hello there');
  assert.equal(h.drafts.length,0);
  await h.send('draft');assert.equal(h.drafts.length,0);
  await destination(h,'draft');await h.send('draft');
  assert.deepEqual(h.drafts,[['Existing hello there','project-1']]);
  await h.send('retry');assert.equal(h.children[2].kind,'transcribe');await h.send('cancel');
  await h.send('clear');assert(!h.last().hasAudio);assert.equal(h.last().value,'');
});
test('early release, switching projects and late child responses cannot restart a capture',async t=>{
  const h=fakeHost();t.after(h.end);
  await h.send('mic');await h.send('stop');
  h.children[0].line('READY');h.children[0].close();
  assert(h.children[0].killed);assert(!h.last().busy);
  await h.send('mic');h.children[1].line('READY');
  h.switchProject();h.children[1].line('PCM AAAA');h.children[1].close();
  assert(h.children[1].killed);assert.equal(h.children.length,2);
  await h.send('draft');assert.equal(h.drafts.length,0);
});
test('alert speech checks the frozen alert and respects quiet hours, mute and interrupt',async t=>{
  const h=fakeHost();t.after(h.end);
  h.results.choice=options=>{h.changeAlert();return options[0];};
  await h.send('alert');assert.equal(h.children.length,0);assert.match(h.last().detail,/changed/);
  h.results.choice=options=>options[0];
  h.state.set('ucli.assistant.v1',{quiet:{start:'00:00',end:'00:00'}});
  await h.send('alert');assert.equal(h.children.length,0);assert.match(h.last().detail,/Quiet/);
  h.state.clear();await h.send('alert');assert.equal(h.children[0].kind,'speak');
  await h.send('mute');assert(h.children[0].killed);
  await h.send('read');assert.equal(h.children.length,1);
});
test('cancelled command review does not open anything, approved navigation never sends text',async t=>{
  const h=fakeHost();t.after(h.end);
  await h.send('edit',{text:'open notes'});
  h.results.consent='Open';await h.send('assistant');assert.deepEqual(h.calls,[]);
  await destination(h,'assistant');h.results.consent=undefined;
  await h.send('assistant');assert.deepEqual(h.calls,[]);
  h.results.consent='Open';await h.send('assistant');
  assert.deepEqual(h.calls,['ucli.notes']);assert.deepEqual(h.drafts,[]);
});
test('global gestures require explicit consent and detach on project change',{skip:process.platform!=='win32'},async t=>{
  const h=fakeHost();t.after(h.end);
  await h.voice.hotkeys();assert.equal(h.children.length,0);
  h.results.consent='Enable for this tab';await h.voice.hotkeys();
  assert.equal(h.children[0].kind,'hotkeys');
  h.children[0].line('READY');assert(h.last().hotkeys);
  h.switchProject();assert(h.children[0].killed);assert(!h.last().hotkeys);
});

test('editor insertion needs review, keeps the captured selection and consumes it once',async t=>{
  const {h,uri,applied,selection}=codeFixture(t);
  await destination(h,'editor');assert.match(h.last().targetLabel,/name\.js/);
  await h.send('edit',{text:'newName'});
  h.editor.window.activeTextEditor=undefined;
  await h.send('editor');assert.equal(applied.length,0);
  h.results.review=(title,{detail})=>{
    assert.match(detail,/name\.js[\s\S]*old[\s\S]*newName/);return 'Insert';
  };
  await h.send('editor');await h.send('editor');
  assert.deepEqual(applied,[[uri,selection,'newName']]);
  assert.match(h.last().detail,/Target changed/);
  assert.equal(h.drafts.length,0);
});
test('changing or reopening a document during insertion prevents stale edits',async t=>{
  const {h,applied,doc}=codeFixture(t);
  await destination(h,'editor');await h.send('edit',{text:'new'});
  h.results.review=()=>{doc.version++;return 'Insert';};
  await h.send('editor');assert.equal(applied.length,0);
  h.voice.home();
  h.results.review=()=>{h.editor.workspace.textDocuments=[{...doc}];return 'Insert';};
  await h.send('editor');assert.equal(applied.length,0);
});
test('an Agent draft target cannot silently change conversation or accumulate duplicates',async t=>{
  let id='1';
  const h=fakeHost({snapshot:()=>({projectId:'project-1',conversation:{id,title:'Review'},draft:''})});
  t.after(h.end);await destination(h,'draft');await h.send('edit',{text:'Answer'});
  id='2';await h.send('draft');assert.equal(h.drafts.length,0);
  await destination(h,'draft');await h.send('draft');await h.send('draft');
  assert.deepEqual(h.drafts,[['Answer','project-1']]);
});
test('question binding survives unrelated events and refuses a superseded prompt without sending',async t=>{
  const e={id:'q',projectId:'project-1',paneId:'p',turnId:'turn',sessionId:'s',source:'Agent',
    title:'Confirm?',state:'waiting',unread:true,at:100};
  const h=fakeHost({events:[e]});t.after(h.end);
  h.results.choice=items=>items[0];
  await destination(h,'question');
  await h.send('edit',{text:'Check status first'});
  h.results.review=()=>{h.events.unshift({...e,id:'q2',turnId:'new'});return 'Open prompt';};
  await h.send('question');assert.equal(h.calls.length,0);
  assert.match(h.last().detail,/expired/);
  await destination(h,'question');
  h.results.review=()=>{h.events.unshift({...e,id:'other',paneId:'other'});return 'Open prompt';};
  await h.send('question');assert.deepEqual(h.calls,['q2']);assert.deepEqual(h.drafts,[]);
});
test('focus interruption preserves partial audio and retry replaces the unedited take',async t=>{
  const h=fakeHost();t.after(h.end);
  await h.send('mic');const capture=h.children[0];
  capture.line('READY');capture.line('PCM AAA=');
  h.hooks.focus({focused:false});
  assert(capture.killed);assert(h.last().hasAudio);
  h.state.set('ucli.voice.words.v1.project-1',[{heard:'you see',term:'UC'}]);
  const retry=async()=>{
    await h.send('retry');
    const task=h.children.at(-1);
    task.line('TEXT '+Buffer.from('you see').toString('base64'));task.close();
  };
  await retry();assert.equal(h.last().value,'UC');
  h.results.choice=options=>options.find(i=>i.toggle);
  await h.send('vocabulary');await retry();assert.equal(h.last().value,'you see');
});
test('recent takes search beyond the preview, local Promptify stays offline',async t=>{
  const h=fakeHost();t.after(h.end);
  const value='Um,  write '+'a'.repeat(900)+' helperTerm';
  await h.send('edit',{text:value});await h.send('keep');await h.send('clear');
  h.results.choice=options=>options[0];
  h.results.input=()=> 'helperterm';
  await h.send('recent');assert.equal(h.last().value,value);
  await h.send('promptify');assert.equal(h.last().original,value);
  assert.match(h.last().proposal,/^write a/);
  assert.equal(h.children.length,0);assert.equal(h.drafts.length,0);
});
test('snoozed and completed speech are suppressed while interrupted speech is retryable',async t=>{
  const h=fakeHost();t.after(h.end);
  h.results.choice=options=>options[0];
  h.state.set('ucli.assistant.v1',{snoozes:[{ref:h.events[0],until:Date.now()+60000}]});
  await h.send('alert');assert.equal(h.children.length,0);
  h.state.clear();await h.send('alert');await h.send('stop');
  await h.send('alert');h.children[1].close();
  await h.send('alert');assert.equal(h.children.length,2);
});
function modelFixture(t){
  const sent=[];
  let latest;
  const models={status:()=>({latest,enabled:true,label:'Synthetic route',detail:'Fixture only'}),
    send:async request=>{sent.push(request);}};
  const h=fakeHost({models});t.after(h.end);
  const finish=(answer,i=sent.length-1)=>{
    latest={id:'answer'+i,answer};
    sent[i].onFinish(answer);sent[i].onSettled();
  };
  return {h,sent,finish};
}
test('model-backed Promptify reviews a single ordinary project note and ignores cancelled output',async t=>{
  const {h,sent,finish}=modelFixture(t);
  const note={id:'note',projectId:'project-1',kind:'note',text:'Only this note',updated:100};
  h.state.set('ucli.assistant.v1',{items:[note,{...note,source:{paneId:'private'},text:'Hidden'},
    {...note,projectId:'other',text:'Another project'}]});
  h.results.choice=items=>{
    assert.deepEqual(items.map(i=>i.label),['No note',note.text]);return items[1];
  };
  await h.send('context');await h.send('edit',{text:'Draft'});
  h.results.choice=items=>items.find(i=>i.label.startsWith('Rewrite'));
  await h.send('promptify');assert.equal(sent.length,0);
  h.results.consent='Continue';await h.send('promptify');
  assert.match(sent[0].text,/Only this note/);
  assert.doesNotMatch(sent[0].text,/Hidden|Another project/);
  assert.equal(h.last().hasNote,false);assert.equal(h.last().stage,'model');
  await h.send('stop');assert(sent[0].signal.aborted);
  finish('Outdated');assert(!h.messages.some(m=>m.proposal==='Outdated'));
  await h.send('promptify');assert.doesNotMatch(sent[1].text,/Only this note/);
  finish('Fresh');assert.equal(h.last().proposal,'Fresh');
});
test('spoken turns require review, honor mute, carry one exchange and never reopen the microphone',async t=>{
  const {h,sent,finish}=modelFixture(t);
  await destination(h,'conversation');await h.send('edit',{text:'One'});
  await h.send('conversation');assert.equal(sent.length,0);
  h.results.consent='Continue';await h.send('conversation');finish('First answer');
  assert.equal(h.children[0].kind,'speak');h.children[0].close();
  await h.send('reply');assert.equal(h.children.length,1);
  await h.send('next');await h.send('mute');await h.send('edit',{text:'Two'});
  await h.send('conversation');assert.match(sent[1].text,/One[\s\S]*First answer[\s\S]*Two/);
  finish('Second answer');assert.equal(h.last().exchange,'Second answer');assert.equal(h.children.length,1);
  await h.send('next');await h.send('edit',{text:'Three'});await h.send('conversation');
  assert.doesNotMatch(sent[2].text,/First answer/);
  h.switchProject();assert(sent[2].signal.aborted);finish('Too late');
  assert(!h.messages.some(m=>m.exchange==='Too late'));
});

test('Voice page exposes each reviewed output, restores an exact original and preserves recent take controls',()=>{
  const html=require('../extension/voice-view')('nonce','vscode-webview:',name=>name);
  const selectors=new Map(),listeners={},messages=[];
  const q=selector=>{
    if(!selectors.has(selector)){
      if(/^#[\w-]+$/.test(selector))assert(html.includes('id="'+selector.slice(1)+'"'),selector);
      selectors.set(selector,{value:'',setAttribute(){},addEventListener(){},focus(){},scrollIntoView(){}});
    }
    return selectors.get(selector);
  };
  const context={document:{querySelector:q,body:{dataset:{}}},window:{addEventListener:(key,fn)=>{listeners[key]=fn;}},
    acquireVsCodeApi:()=>({postMessage:m=>messages.push(m)}),clearInterval};
  const js=require('node:fs').readFileSync(path.join(__dirname,'../extension/media/voice.js'),'utf8');
  require('node:vm').runInNewContext(js,context);
  const render=extra=>listeners.message({data:{stage:'idle',project:'Demo',input:'Windows default microphone',
    destination:'review',history:1,canBindAlert:true,...extra}});
  const original='Um,  original \n take';
  render({value:original,proposal:'Original take',original});
  assert.equal(q('#recent').textContent,'Recent takes (1)');
  assert(q('#stop').disabled);
  q('#accept').onclick();assert.equal(messages.at(-1).text,'Original take');
  q('#accept').onclick();assert.equal(messages.at(-1).text,original);
  for(const value of ['review','editor','draft','assistant','question','conversation']){
    assert(html.includes('value="'+value+'"'));
    render({destination:value});
    assert.equal(q('#rebind').hidden,value!=='question');
    if(value==='question'){
      q('#rebind').onclick();assert.equal(messages.at(-1).destination,'question');
      assert.equal(messages.at(-1).type,'destination');
    }
    q('#use').onclick();assert.equal(messages.at(-1).type,value==='review'?'keep':value);
  }
  render({stage:'pending',destination:'question'});assert(q('#destination').disabled&&q('#rebind').disabled);
  assert(!q('#stop').disabled);assert(!q('#cancel').disabled);
  render({busy:true,stage:'model'});assert(q('#use').disabled);assert(!q('#stop').disabled);
  q('#stop').onclick();assert.equal(messages.at(-1).type,'stop');
});
test('a snooze applied during voice review blocks stale speech',async t=>{
  const h=fakeHost();t.after(h.end);
  h.results.choice=items=>{
    h.state.set('ucli.assistant.v1',{snoozes:[{ref:h.events[0],until:Date.now()+60000}]});
    return items[0];
  };
  await h.send('alert');assert.equal(h.children.length,0);assert.match(h.last().detail,/changed/);
});
test('changing an optional project note during review blocks model dispatch',async t=>{
  const {h,sent}=modelFixture(t);
  const note={id:'n',kind:'note',projectId:'project-1',text:'Old context',updated:1};
  h.state.set('ucli.assistant.v1',{items:[note]});
  await destination(h,'conversation');h.results.choice=items=>items[1];
  await h.send('context');await h.send('edit',{text:'Q'});
  h.results.review=()=>{note.text='Changed context';return 'Continue';};
  await h.send('conversation');assert.equal(sent.length,0);assert.match(h.last().detail,/changed/);
});

test('Stop, Escape, hide and blur disarm pending local gestures before the 300 ms capture delay',async t=>{
  const clock=gestureClock(),h=fakeHost({gestureClock:clock});t.after(h.end);
  const down=async()=>{
    await h.send('gesture',{event:'down'});assert.equal(h.last().stage,'pending');
  };
  await down();clock.to(299);h.voice.stop();clock.to(400);
  assert.equal(h.last().stage,'idle');
  await down();clock.to(500);await h.send('cancel');clock.to(1000);
  await down();h.panel.visible=false;h.hooks.visible();clock.to(1400);
  assert.equal(h.last().stage,'idle');h.panel.visible=true;
  await down();h.hooks.focus({focused:false});clock.to(1900);
  assert.equal(h.last().stage,'idle');assert.equal(h.children.length,0);
  await down();clock.to(2200);assert.equal(h.children.length,1);
  await h.send('gesture',{event:'up'});assert(h.children[0].killed);
  h.children[0].line('READY');assert.equal(h.last().stage,'idle');
});

test('pending global taps cannot restart recording after cancellation and unrelated holds leave a toggle alone',
  {skip:process.platform!=='win32'},async t=>{
    const clock=gestureClock(),h=fakeHost({gestureClock:clock});t.after(h.end);
    h.results.consent='Enable for this tab';
    await h.voice.hotkeys();
    const listener=h.children[0];listener.line('READY');
    const tap=at=>{clock.to(at);listener.line('down');clock.to(at+45);listener.line('up');};
    tap(0);tap(90);await h.send('cancel');clock.to(500);
    assert.equal(h.children.length,1);
    tap(600);tap(690);clock.to(1035);
    const recording=h.children[1];recording.line('READY');
    assert.equal(h.last().stage,'listening');
    listener.line('down');clock.to(1400);listener.line('invalid');
    assert(!recording.killed);assert(!recording.stdin.writableEnded);
    listener.line('down');clock.to(1750);listener.line('up');
    assert(!recording.stdin.writableEnded);
    await h.send('stop');assert(recording.stdin.writableEnded);
    recording.close();assert.equal(h.last().stage,'idle');
  });

test('busy and missing audio inputs never enter Listening or overwrite the retained retry audio',async t=>{
  const h=fakeHost();t.after(h.end);
  await h.send('mic');const first=h.children[0];
  first.line('READY');first.line('PCM AAA=');first.close(1);
  assert(h.last().hasAudio);
  const prior=h.messages.length;
  for(const reason of ['BUSY','MISSING']){
    await h.send('mic');const child=h.children.at(-1);
    child.line(reason);assert(child.killed);child.line('READY');child.close();
    assert.equal(h.last().stage,'idle');assert(h.last().hasAudio);
  }
  assert(!h.messages.slice(prior).some(m=>m.stage==='listening'));
  await h.send('retry');const retry=h.children.at(-1);
  assert.deepEqual(retry.stdin.read(),core.encodePCM(Buffer.alloc(2)));
});

test('a synthetic microphone selection stays bound and device reordering requires fresh review',async t=>{
  const h=fakeHost();t.after(h.end);
  h.results.choice=rows=>rows[1];
  const loading=h.send('input');const list=h.children.at(-1);
  const name=Buffer.from('Synthetic headset').toString('base64');
  list.line('INPUT 4 '+name);list.close();await loading;
  assert.equal(h.last().input,'Synthetic headset');
  await h.send('mic');const capture=h.children.at(-1);
  assert.equal(capture.stdin.read().toString(),'4 '+name+'\n');
  capture.line('MISSING');capture.close();
  assert.match(h.last().detail,/Select a microphone again/);
  assert.equal(h.children.length,2);
});

test('a damaged microphone packet retains only the preceding complete samples for explicit retry',async t=>{
  const h=fakeHost();t.after(h.end);
  await h.send('mic');const capture=h.children[0];
  capture.line('READY');capture.line('PCM AQI=');capture.line('PCM AQID');
  assert(capture.killed);assert(h.last().hasAudio);
  assert.match(h.last().detail,/incomplete audio.*Retry audio/);
  capture.close();assert.equal(h.children.length,1);
  await h.send('retry');const retry=h.children[1];
  assert.deepEqual(retry.stdin.read(),core.encodePCM(Buffer.from([1,2])));
});

test('hung input startup stops promptly and a late connection cannot replace a new take',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fakeHost();t.after(h.end);
  await h.send('mic');const stalled=h.children[0];
  t.mock.timers.tick(11999);assert(h.last().busy);
  t.mock.timers.tick(1);assert(stalled.killed);assert.equal(h.last().stage,'idle');
  assert.match(h.last().detail,/did not open/);
  await h.send('mic');const fresh=h.children[1];
  stalled.line('READY');stalled.line('PCM AQI=');stalled.close();
  assert.equal(h.last().stage,'capture');
  fresh.line('READY');fresh.line('PCM AwQ=');await h.send('stop');fresh.close();
  assert.deepEqual(h.children[2].stdin.read(),core.encodePCM(Buffer.from([3,4])));
});

test('missing audio times out from the last complete sample, preserving silence for manual retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=fakeHost();t.after(h.end);
  await h.send('mic');const capture=h.children[0];
  t.mock.timers.tick(9000);capture.line('READY');
  t.mock.timers.tick(4900);capture.line('PCM AQI=');
  t.mock.timers.tick(4900);capture.line('PCM AAA=');
  t.mock.timers.tick(4999);assert.equal(h.last().stage,'listening');
  t.mock.timers.tick(1);assert(capture.killed);assert.equal(h.last().stage,'idle');
  assert.match(h.last().detail,/Retry audio/);
  capture.line('PCM AwQ=');capture.close();assert.equal(h.children.length,1);
  await h.send('mic');const noData=h.children[1];noData.line('READY');
  t.mock.timers.tick(5000);assert(noData.killed);assert(h.last().hasAudio);
  await h.send('retry');
  assert.deepEqual(h.children[2].stdin.read(),core.encodePCM(Buffer.from([1,2,0,0])));
});

test('empty, invalid, oversized and duplicate input events stop capture without automatic transcription',async t=>{
  const h=fakeHost();t.after(h.end);
  for(const line of ['PCM ','PCM AQI=!','PCM '+Buffer.alloc(3202).toString('base64'),'READY']){
    await h.send('mic');const capture=h.children.at(-1);
    capture.line('READY');capture.line('PCM AQI=');capture.line(line);
    assert(capture.killed);assert(h.last().hasAudio);capture.close();
    assert.equal(h.children.at(-1),capture);
  }
  await h.send('retry');
  assert.deepEqual(h.children.at(-1).stdin.read(),core.encodePCM(Buffer.from([1,2])));
});

test('the five minute buffer ceiling stops once and excludes late data',async t=>{
  const h=fakeHost();t.after(h.end);
  await h.send('mic');const capture=h.children[0];capture.line('READY');
  const frame='PCM '+Buffer.alloc(3200).toString('base64');
  for(let i=0;i<core.MAX_MS/100;i++)capture.line(frame);
  assert(capture.stdin.writableEnded);
  assert.equal(capture.stdin.read().toString(),'default\nstop\n');
  capture.line('PCM AQI=');capture.close();
  const wave=h.children[1].stdin.read();
  assert.equal(wave.length,44+core.MAX_MS*32);assert.equal(wave.readUInt16LE(wave.length-2),0);
  assert.equal(h.children.length,2);
});

test('a delayed hold from an earlier recording cannot arm a new take after Stop',async t=>{
  const clock=gestureClock(),h=fakeHost({gestureClock:clock});t.after(h.end);
  await h.send('mic');const original=h.children[0];original.line('READY');
  await h.send('gesture',{event:'down'});clock.to(200);
  await h.send('stop');original.close();clock.to(400);
  assert.equal(h.children.length,1);assert.equal(h.last().stage,'idle');
});

test('live phrase needs explicit consent, holds interim captions apart and never sends automatically',async t=>{
  const h=fakeHost();t.after(h.end);
  await destination(h,'conversation');
  await h.send('live');
  assert.equal(h.children.length,0);
  h.results.consent='Listen';
  await h.send('live');
  const child=h.children[0];
  assert.equal(child.kind,'live');
  child.line('READY');
  assert.equal(h.last().stage,'listening');
  child.line('PART '+Buffer.from('a tentative phrase').toString('base64'));
  assert.equal(h.last().caption,'a tentative phrase');
  assert.equal(h.last().value,undefined);
  child.line('TEXT '+Buffer.from('review this').toString('base64'));
  child.close();
  assert.equal(h.last().value,'review this');
  assert.equal(h.last().busy,false);
  assert.equal(h.drafts.length,0);
  await h.send('live');
  h.hooks.focus({focused:false});
  assert(h.children[1].killed);
  h.children[1].line('TEXT '+Buffer.from('stale').toString('base64'));
  h.children[1].close();
  assert(!h.messages.some(m=>m.value?.includes('stale')));
});

test('question review rejects stale transcripts, cancellation, long saves and a stopped teammate',async t=>{
  const e={id:'q',projectId:'project-1',paneId:'p',turnId:'turn',sessionId:'s',source:'Claude Code',
    title:'Confirm?',state:'waiting',unread:true,at:100,native:{kind:'memberQuestion',member:'builder',agentId:'alpha'}};
  const saved=[],commands=[];
  const h=fakeHost({events:[e],saveReply:request=>saved.push(request),
    setup:editor=>{editor.commands.executeCommand=(...args)=>commands.push(args);}});
  t.after(h.end);h.results.choice=items=>items[0];
  await destination(h,'question');await h.send('edit',{text:'Reply'});
  h.results.review=async()=>{await h.send('edit',{text:'Updated reply'});return 'Save private reply';};
  await h.send('question');assert.match(h.last().detail,/updated transcript/);
  h.results.review=async()=>{await h.send('cancel');return 'Save private reply';};
  await h.send('question');assert.match(h.last().detail,/updated transcript/);
  await h.send('edit',{text:'x'.repeat(501)});
  h.results.review=(title,{detail},...buttons)=>{
    assert.match(detail,/500 characters/);assert(!buttons.includes('Save private reply'));return 'Save private reply';
  };
  await h.send('question');assert.deepEqual(saved,[]);
  await h.send('edit',{text:'Updated reply'});
  h.results.review=()=> 'Open prompt';
  await h.send('question');assert.deepEqual(commands,[['ucli.nativeReview',e.id]]);
  h.results.review=()=>{
    h.events.unshift({...e,id:'stop',state:'log',native:{...e.native,kind:'memberStop'}});return 'Save private reply';
  };
  await h.send('question');assert.match(h.last().detail,/expired/);
  assert.deepEqual(saved,[]);assert.equal(h.calls.length+h.children.length+h.drafts.length,0);
});

test('switching away from a bound draft rejects late draft messages and recaptures on reselection',async t=>{
  let id='conversation-a';
  const h=fakeHost({snapshot:()=>({projectId:'project-1',conversation:{id,title:id},draft:''})});
  t.after(h.end);await destination(h,'draft');await h.send('edit',{text:'Draft'});
  await destination(h,'assistant');await h.send('draft');assert.deepEqual(h.drafts,[]);
  id='conversation-b';await destination(h,'draft');assert.equal(h.last().targetLabel,id);
  await h.send('draft');assert.deepEqual(h.drafts,[['Draft','project-1']]);
});

test('reselecting a question keeps the transcript and cancellation retains the original target',async t=>{
  const a={id:'a',projectId:'project-1',paneId:'p1',turnId:'turn',sessionId:'s',source:'Agent',
    title:'First question',state:'waiting',unread:true,at:100};
  const b={...a,id:'b',paneId:'p2',title:'Second question'};
  const h=fakeHost({events:[a,b]});t.after(h.end);
  h.results.choice=items=>items[0];
  await destination(h,'question');await h.send('edit',{text:'My reply'});
  h.results.choice=async items=>{await h.send('cancel');return items[1];};
  await destination(h,'question');assert.equal(h.last().targetLabel,a.title);
  h.results.choice=items=>items[1];
  await destination(h,'question');assert.equal(h.last().targetLabel,b.title);
  let reviewed;
  h.results.review=(title,{detail})=>{reviewed=detail;return 'Open prompt';};
  await h.send('question');assert.match(reviewed,/Second question[\s\S]*My reply/);
  assert.deepEqual(h.calls,['b']);assert.deepEqual(h.drafts,[]);
});

test('pending gestures cannot redirect a take and Stop cancels a pending review',async t=>{
  const clock=gestureClock(),{h,applied}=codeFixture(t,{gestureClock:clock});
  await h.send('gesture',{event:'down'});await destination(h,'assistant');assert.equal(h.last().destination,'review');
  h.voice.stop();clock.to(400);assert.equal(h.children.length,0);
  await destination(h,'assistant');await h.send('edit',{text:'open notes'});
  h.results.review=()=>{h.voice.stop();return 'Open';};
  await h.send('assistant');assert.deepEqual(h.calls,[]);
  await destination(h,'editor');
  h.results.review=()=>{h.voice.stop();return 'Insert';};
  await h.send('editor');assert.equal(applied.length,0);
  h.results.review=()=> 'Insert';
  await h.send('editor');assert.equal(applied.length,1);
});
