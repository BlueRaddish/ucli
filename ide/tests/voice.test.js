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

function fakeHost(config={}){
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
    state:{focused:true},
    showQuickPick:async options=>results.choice?.(options),
    showInputBox:async options=>results.input?.(options),
    showWarningMessage:async()=>results.consent,showInformationMessage:async(...args)=>results.review?results.review(...args):results.consent
  },workspace:{isTrusted:true},env:{},commands:{executeCommand:async name=>calls.push(name)},
  ViewColumn:{Active:1},Uri:{joinPath:(...parts)=>path.join(...parts)}};
  config.setup?.(editor);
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
  const events=config.events||[{id:'alert1',projectId:'project-1',title:'Ready',source:'Test',unread:true,at:100}];
  const voice=createVoice(context,{project:()=>current,projects:{onChange:bind('project')},
    appendDraft:async (...args)=>drafts.push(args),models:config.models||{status:()=>({enabled:false})},
    openAlert:async id=>calls.push(id),snapshot:config.snapshot,
    activity:{list:()=>events.map(e=>({...e}))},launch(kind){
      const child=new EventEmitter();
      Object.assign(child,{kind,stdin:new PassThrough(),stdout:new PassThrough(),
        kill(){child.killed=true;},line(text){child.stdout.write(text+'\n');},
        close(code=0){child.stdout.end();child.emit('close',code);}});
      children.push(child);return child;
    }});
  voice.home();
  const send=(type,extra={})=>hooks.message({type,...extra});
  return {hooks,results,send,state,voice,panel,calls,drafts,children,messages,events,editor,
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

function codeFixture(t){
  const uri={scheme:'file',fsPath:'C:/test/src/name.js'},applied=[];
  const selection={start:{line:0,character:4},end:{line:0,character:7}};
  const doc={version:3,uri,getText:()=> 'old',offsetAt:p=>p.character};
  const h=fakeHost({setup:editor=>{
    editor.window.activeTextEditor={document:doc,selection,selections:[selection]};
    editor.workspace.getWorkspaceFolder=()=>({uri:{fsPath:'C:/test'}});
    editor.workspace.textDocuments=[doc];
    editor.WorkspaceEdit=class{replace(...change){this.change=change;}};
    editor.workspace.applyEdit=async edit=>{applied.push(edit.change);return true;};
  }});
  t.after(h.end);
  return {h,uri,applied,doc,selection};
}
const destination=(h,value)=>h.send('destination',{destination:value});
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
    q('#use').onclick();assert.equal(messages.at(-1).type,value==='review'?'keep':value);
  }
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
