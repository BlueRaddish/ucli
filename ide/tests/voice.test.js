'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const path=require('node:path');
const Module=require('node:module');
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

function fakeHost(){
  const state=new Map(),calls=[],messages=[],children=[],drafts=[];
  const results={consent:undefined,choice:undefined};
  let owner={name:'Demo',id:'project-1',path:'C:/test'},current=owner;
  const hooks={};
  const bind=name=>fn=>{hooks[name]=fn;return {dispose(){}};};
  const panel={visible:true,viewColumn:1,reveal(){this.visible=true;},dispose(){hooks.closed();},
    onDidChangeViewState:bind('visible'),onDidDispose:bind('closed'),webview:{
      asWebviewUri:s=>s,cspSource:'vscode-webview:',onDidReceiveMessage:bind('message'),
      postMessage:m=>{messages.push(m);return Promise.resolve(true);}
    }};
  const editor={window:{
    createWebviewPanel(){return panel;},onDidChangeWindowState:bind('focus'),
    showQuickPick:async options=>results.choice?.(options),
    showWarningMessage:async()=>results.consent,showInformationMessage:async()=>results.consent
  },workspace:{isTrusted:true},env:{},commands:{executeCommand:async name=>calls.push(name)},
  ViewColumn:{Active:1},Uri:{joinPath:(...parts)=>path.join(...parts)}};
  const load=Module._load;
  let createVoice;
  try{
    Module._load=function(name,...args){return name==='vscode'?editor:load.call(this,name,...args);};
    ({createVoice}=require('../extension/voice'));
  }finally{
    Module._load=load;delete require.cache[require.resolve('../extension/voice')];
  }
  const context={extensionUri:'extension',subscriptions:[],workspaceState:{
    get:(k,d)=>state.has(k)?state.get(k):d,update:async(k,v)=>state.set(k,v)
  }};
  let events=[{id:'alert1',projectId:'project-1',title:'Ready',source:'Test',unread:true,at:100}];
  const voice=createVoice(context,{project:()=>current,projects:{onChange:bind('project')},
    appendDraft:async (...args)=>drafts.push(args),models:{status:()=>({enabled:false})},
    activity:{list:()=>events.map(e=>({...e}))},launch(kind){
      const child=new EventEmitter();
      Object.assign(child,{kind,stdin:new PassThrough(),stdout:new PassThrough(),
        kill(){child.killed=true;},line(text){child.stdout.write(text+'\n');},
        close(code=0){child.stdout.end();child.emit('close',code);}});
      children.push(child);return child;
    }});
  voice.home();
  const send=(type,extra={})=>hooks.message({type,...extra});
  return {hooks,results,send,state,voice,panel,calls,drafts,children,messages,
    last:()=>messages.at(-1),switchProject(){current={...owner,id:'project-2'};hooks.project();},
    changeAlert(){events[0].turnId='a newer turn';},end(){panel.dispose();}};
}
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
  await h.send('draft');assert.deepEqual(h.drafts,[['Existing hello there','project-1']]);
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
