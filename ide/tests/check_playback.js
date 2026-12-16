'use strict';
// Standalone Windows check. A generated alert and reply travel through
// UCLI Voice, System.Speech synthesis and dictation, entirely in memory.
// Run with node ide/tests/check_playback.js on Windows with English speech support.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const path=require('node:path');
const {createInterface}=require('node:readline');
const {setTimeout:delay}=require('node:timers/promises');
const {fakeHost}=require('./voice-fixture');
const windows=require('../extension/voice-windows');
const {normalizeWav}=require('../extension/voice-core');

// Pin the reviewed helper bodies. Any change requires rechecking both
// device isolation and stream ordering before accepting new fingerprints.
const hashes={
  speak:'3c6e6d1d1cf61c57cd8e9d7a8cd8e0c5262386639ab8453530893df71f23aeb0',
  transcribe:'f536f2a6f27ff1c64e3606378eafe4a9bd05f57ba341abafccd9130f5130ccaa'
};
function reviewed(kind,source){
  const code=source.replace(/\r\n/g,'\n');
  assert.equal(createHash('sha256').update(code).digest('hex'),hashes[kind],
    'Recheck the static speech program for device or storage access before updating its fingerprint.');
  return code;
}
function safePrograms(){
  const native=reviewed('speak',windows.speak);
  const transcribe=reviewed('transcribe',windows.transcribe);
  const ready="[Console]::WriteLine('READY')";
  const redirect='$synth.SetOutputToWaveStream($memory)';
  const speak=native.replace(ready,'$memory=[IO.MemoryStream]::new()\n  '+redirect+'\n  '+ready)+
    "\ntry { [Console]::WriteLine('WAV '+[Convert]::ToBase64String($memory.ToArray())) } finally { $memory.Dispose() }\n";
  assert(speak.includes("$ErrorActionPreference='Stop'"));
  assert(speak.includes(redirect)&&speak.indexOf(redirect)<speak.indexOf(ready));
  assert(speak.indexOf(ready)<speak.indexOf('$synth.Speak('));
  assert(transcribe.includes('$r.SetInputToWaveStream($stream)'));
  assert.doesNotMatch(speak+transcribe,/DefaultAudio|WaveFile|waveInOpen|SetOutputToAudioStream|SetInputToAudioStream/i);
  return {speak,transcribe};
}

const programs=safePrograms(),children=[],hosts=[];
const fixtureModel='local-test';
const alert={id:'first',projectId:'project-1',at:100,source:'Good morning',
  title:'Open the project and review the results.',state:'result',unread:true};
const latest={id:'second',model:fixtureModel,answer:'The weather is sunny today. Have a nice afternoon.'};

function start(kind,input){
  assert(process.platform==='win32'&&/^[a-z]:\\/i.test(process.env.SystemRoot));
  assert(kind==='speak'||kind==='transcribe'&&Buffer.isBuffer(input),'Unexpected helper');
  const binary=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(binary,['-NoProfile','-NonInteractive','-Command',programs[kind]],
    {windowsHide:true,stdio:['pipe','pipe','ignore']});
  const record={kind,child,ready:false,busy:false,invalid:false,closed:false,wave:undefined,words:[]};
  children.push(record);
  const fail=()=>{record.invalid=true;if(!record.closed)child.kill();};
  child.once('error',fail);child.stdin.on('error',()=>{});
  const timeout=setTimeout(fail,40000);
  record.done=new Promise(resolve=>child.once('close',(code,signal)=>{
    clearTimeout(timeout);record.closed=true;record.code=code;record.signal=signal;resolve();
  }));
  createInterface({input:child.stdout}).on('line',line=>{
    if(kind==='speak'){
      if(line==='READY'&&!record.ready&&!record.busy)record.ready=true;
      else if(line==='BUSY'&&!record.ready&&!record.busy)record.busy=true;
      else if(record.ready&&!record.wave&&line.startsWith('WAV ')&&line.length<2000000)
        record.wave=Buffer.from(line.slice(4),'base64');
      else fail();
    }else if(line.startsWith('TEXT ')&&line.length<8192)
      record.words.push(Buffer.from(line.slice(5),'base64').toString('utf8'));
    else fail();
  });
  if(input)child.stdin.end(input);
  return record;
}

function host(){
  const records=[];
  const launch=kind=>{
    assert.equal(kind,'speak','Only memory-routed speech is permitted.');
    const r=start(kind);records.push(r);return r.child;
  };
  const h=fakeHost({events:[alert],models:{status:()=>({latest})},launch});
  hosts.push(h);
  h.records=records;
  h.results.choice=items=>items.find(i=>i.event?.id===alert.id);
  h.results.review=(title,options,...buttons)=>{
    if(title==='Read the latest completed reply aloud?'&&options.detail.includes(latest.answer)&&buttons.includes('Read aloud'))
      return 'Read aloud';
    if(title==='Read this result aloud once?'&&buttons.includes('Read once'))return 'Read once';
  };
  return h;
}
async function until(ready){
  const limit=Date.now()+15000;
  while(!ready()){
    if(Date.now()>limit)throw Error('Timed out waiting for speech helper state.');
    await delay(10);
  }
}
async function completed(r){
  await r.done;
  assert.equal(r.invalid,false,'Unexpected helper output or timeout.');
  assert.equal(r.code,0,'Local Windows speech unavailable. Check the installed English language and voice.');
}
async function recognized(h,action,expected){
  const before=h.records.length;
  await h.send(action);
  assert.equal(h.records.length,before+1);
  const r=h.records.at(-1);
  await completed(r);
  assert(r.ready&&!r.busy&&r.wave?.length>44);
  assert.equal(h.last().detail,'Finished reading.');
  const wav=normalizeWav(r.wave);
  assert(wav.length>32000,'Expected at least one second of speech.');
  const recognition=start('transcribe',wav);
  await completed(recognition);
  assert(expected.every(words=>words.test(recognition.words.join(' '))),'Dictation did not recognize this synthetic phrase.');
  recognition.words.length=0;r.wave.fill(0);wav.fill(0);
  await h.send(action);
  assert.equal(h.records.length,before+1,'A consumed result was replayed.');
  assert.match(h.last().detail,/Already read|No new unsnoozed alerts/);
}
async function interrupted(h,action){
  // Long synthetic input keeps synthesis active after READY even on fast hosts.
  await h.send('edit',{text:'Good morning. This is a test. '.repeat(300)});
  const before=h.records.length;
  await h.send('read');
  assert.equal(h.records.length,before+1);
  const r=h.records.at(-1);
  await until(()=>r.ready||r.closed);
  await delay(25);
  assert(r.ready&&!r.closed&&r.child.stdin.writableFinished&&h.last().busy);
  await h.send(action);
  await r.done;
  assert(r.child.killed&&r.closed&&!r.wave&&!r.invalid&&!h.last().busy);
  if(action==='mute'){
    assert(h.last().muted);await h.send('read');assert.equal(h.records.length,before+1);
    await h.send('mute');assert(!h.last().muted);
  }
}
async function contention(h){
  const rival=host();
  let release;
  await h.voice.speakResult({projectId:alert.projectId,title:'Synthetic result',value:latest.answer,policy:'Fixture',
    claim:check=>{check();return new Promise(resolve=>{release=resolve;});}});
  const held=h.records.at(-1);
  await until(()=>release||held.closed);
  assert(held.ready&&!held.closed&&release);
  try{
    await rival.send('alert');
    const denied=rival.records.at(-1);await denied.done;
    assert(denied.busy&&!denied.ready&&!denied.wave&&!denied.invalid);
    assert.match(rival.last().detail,/Another UCLI window/);
    assert(!held.closed);
  }finally{h.voice.stop();release?.();}
  await held.done;
  assert(held.child.killed&&!held.wave);
  await recognized(rival,'alert',[/morning/i,/project|results/i]);
}
async function check(){
  assert.throws(()=>reviewed('speak',windows.speak+'# changed'),/Recheck/);
  assert.throws(()=>reviewed('transcribe',windows.transcribe+'# changed'),/Recheck/);
  const h=host();
  h.state.set('ucli.assistant.v1',{quiet:{start:'00:00',end:'00:00'}});
  for(const action of ['alert','reply']){
    await h.send(action);assert.equal(h.records.length,0);assert.match(h.last().detail,/Quiet hours/);
  }
  h.state.clear();
  await recognized(h,'alert',[/morning/i,/project|results/i]);
  await recognized(h,'reply',[/weather|sunny/i,/today|afternoon/i]);
  console.log('PASS · Quiet hours, reviewed alert and latest reply, two Windows speech round trips and replay rejection');
  await interrupted(h,'mute');
  await interrupted(h,'stop');
  console.log('PASS · Mute and Stop terminated both Windows helpers');
  await contention(h);
  assert(hosts.every(v=>!v.calls.length&&!v.drafts.length&&v.events[0].unread&&v.children.length===0));
  assert(children.every(r=>r.closed&&!r.invalid));
  console.log('PASS · Windows audio mutex blocked a second Voice controller, then released for a successful retry');
}
check().finally(async()=>{
  for(const h of hosts)h.end();
  for(const r of children)if(!r.closed)r.child.kill();
  await Promise.all(children.map(r=>r.done));
  for(const r of children){r.wave?.fill(0);r.words.length=0;}
}).catch(error=>{
  console.error('FAIL · Windows in-memory speech acceptance · '+(error.code==='ERR_ASSERTION'?error.message.split('\n')[0]:'Helper unavailable.'));
  process.exitCode=1;
});
