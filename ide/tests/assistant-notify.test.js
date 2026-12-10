'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const path=require('node:path');
const {createStore,advance,binding,sameEvent,parseTime,windowsRequest}=require('../extension/assistant-store');
const {compile,windowsDelivery}=require('../extension/assistant-notify');
const {normalizeWav}=require('../extension/voice-core');

const local=value=>parseTime('2026-12-18 '+value);
const projects=[{id:'project'}];
const event={id:'q',projectId:'project',source:'Claude Code',paneId:'pane',turnId:'t',sessionId:'s',
  title:'Private task summary',unread:true,at:local('09:00'),state:'waiting',
  native:{kind:'memberQuestion',team:'demo',member:'first',agentId:'a'}};
const other={...event,id:'f',state:'failed',native:undefined};
const state=()=>({items:[],jobs:[],snoozes:[],delivered:[],held:[],notify:[],quiet:null});

test('a frozen team binding includes the actor, originating tool fields and file',()=>{
  const permission={...event,file:'src/one.js',native:{...event.native,kind:'permission',tool:'Edit',fields:['file_path']}};
  const ref=binding(permission);
  assert(sameEvent(structuredClone(permission),ref));
  assert(sameEvent(permission,permission));
  assert(!sameEvent({...permission,native:{...permission.native,agentId:'b'}},ref));
  assert(!sameEvent({...permission,native:undefined},ref));
  assert(!sameEvent({...permission,file:'src/two.js'},ref));
  assert(!sameEvent({...permission,state:'ended'},ref));
  permission.native.fields.push('content');
  assert(!sameEvent(permission,ref));
});

test('new native rules ignore the backlog, separate types and survive restart without replay',async()=>{
  let disk=state(),writes=0;
  const storage={get:()=>structuredClone(disk),update:async(_,s)=>{writes++;disk=structuredClone(s);}};
  const reopen=()=>createStore(storage,()=>{});
  const first=reopen();let events=[event];
  const tick=store=>store.tick(()=>projects,()=>events,local('09:05'));
  assert.equal(await tick(first),undefined);
  await first.update(s=>{s.desktopTypes=['waiting'];s.cueTypes=['failed'];});
  assert.equal(await tick(first),undefined);
  assert.deepEqual(disk.cueSeen,[]);
  const resumed=reopen();
  const snapshot=writes;
  assert.equal(await tick(resumed),undefined);
  assert.equal(writes,snapshot);
  events.unshift(other);
  const sound=await tick(resumed);
  assert.equal(sound.count,0);
  assert.deepEqual(windowsRequest(sound.windows,disk,projects,events,local('09:05')),{count:0,cue:true});
  assert.equal(await tick(reopen()),undefined);
  events.unshift({...event,id:'q2'});
  const banner=await tick(reopen());
  assert.deepEqual(windowsRequest(banner.windows,disk,projects,events,local('09:05')),{count:1,cue:false});
  assert.doesNotMatch(JSON.stringify(banner),/Private task summary|Claude Code/);
});

test('quiet delivery exceptions apply across channels and resolved or disabled items stay silent',()=>{
  const s={...state(),notify:['waiting'],desktopTypes:['waiting','failed'],cueTypes:['waiting','failed'],
    quiet:{start:'21:00',end:'08:00'},interrupt:['failed']};
  advance(s,projects,[],local('07:00'));
  const events=[event,other];
  const during=advance(s,projects,events,local('07:10'));
  assert.equal(during.count,0);
  assert.deepEqual(windowsRequest(during.windows,s,projects,events,local('07:10')),{count:1,cue:true});
  assert.equal(advance(s,projects,events,local('07:45')),undefined);
  const after=advance(s,projects,events,local('08:00'));
  assert(after.catchup);assert.equal(after.count,1);
  const live=()=>windowsRequest(after.windows,s,projects,events,local('08:01'));
  assert.deepEqual(live(),{count:1,cue:true});
  s.snoozes=[{ref:binding(event),until:local('08:30')}];
  assert.deepEqual(live(),{count:0,cue:false});
  s.snoozes=[];s.cueTypes=[];
  assert.deepEqual(live(),{count:1,cue:false});
  s.quiet.end='08:30';assert.deepEqual(live(),{count:0,cue:false});
  s.quiet=null;events.shift();assert.deepEqual(live(),{count:0,cue:false});
  assert.equal(advance(s,projects,events,local('08:02')),undefined);
});

function simulatedWindows(){
  const helpers=[];
  const windows=windowsDelivery(()=>{
    const child=new EventEmitter();
    Object.assign(child,{stdout:new PassThrough(),stdin:new PassThrough(),kill(){this.killed=true;},
      line(value){child.stdout.write(value+'\n');},close(){child.stdout.end();child.emit('close',0);}});
    helpers.push(child);return child;
  });
  return {windows,helpers};
}
test('native helper receives only a count and gate bit after startup, batches work and drops late responses',t=>{
  const {windows,helpers}=simulatedWindows();t.after(()=>windows.dispose());
  let enabled=true;
  windows.send(()=>({count:enabled?4:0,cue:enabled}));
  windows.send(()=>({count:1,cue:false}));
  enabled=false;
  const first=helpers[0];assert.equal(first.stdin.read(),null);
  first.line('READY');assert.equal(first.stdin.read().toString(),'1 0\n');
  windows.send(()=>({count:0,cue:true}));
  first.line('SUBMITTED');first.close();
  assert.equal(helpers.length,2);
  const second=helpers[1];second.line('READY');
  assert.equal(second.stdin.read().toString(),'0 1\n');
  second.line('BUSY');second.close();
  assert.match(windows.status(),/skipped/);
  windows.send(()=>{assert.fail('Disposed delivery was evaluated');});windows.dispose();
  helpers[2].line('READY');assert(helpers[2].killed);assert.equal(helpers[2].stdin.read(),null);
});

// Compile the same .NET code as the optional Windows helper. The injected
// callback only copies an already loaded PCM stream to memory. The production
// Cue and Desktop entry points are never called, even when the gate is free.
test('Windows cue loads into a memory stream, respects exclusive ownership and never requests playback',
  {skip:process.platform!=='win32'},()=>{
    const gate=String.raw`
public static class MemoryFixture {
  public static byte[] Check(){
    string name=@"Local\UCLI-Cue-Fixture-"+Guid.NewGuid().ToString("N");
    byte[] audio=null;
    using(var gate=new Mutex(true,name)){
      bool busy=false,entered=false;
      var competitor=new Thread(delegate(){
        busy=!UcliNotice.Play(name,delegate(SoundPlayer player){entered=true;});
      });
      competitor.IsBackground=true;
      competitor.Start();
      if(!competitor.Join(3000)||!busy||entered)throw new Exception("Competing cue was admitted.");
      gate.ReleaseMutex();
    }
    bool loaded=UcliNotice.Play(name,delegate(SoundPlayer player){
      if(!player.IsLoadCompleted)throw new Exception("Buffer failed to load.");
      audio=((MemoryStream)player.Stream).ToArray();
    });
    if(!loaded||audio==null)throw new Exception("Missing chime.");
    return audio;
  }
}
`;
    const program=compile.replace("\n'@ -ReferencedAssemblies",'\n'+gate+"\n'@ -ReferencedAssemblies")+
      '$wave=[MemoryFixture]::Check()\n[Console]::OpenStandardOutput().Write($wave,0,$wave.Length)';
    const binary=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const result=spawnSync(binary,['-NoProfile','-NonInteractive','-Command',program],
      {windowsHide:true,maxBuffer:262144,timeout:20000});
    if(result.error)throw result.error;
    assert.equal(result.status,0,result.stderr.toString().slice(0,600));
    const wave=normalizeWav(result.stdout);
    assert.equal(wave.length,44+2880*2);
    let peak=0;
    for(let pos=44;pos<wave.length;pos+=2)peak=Math.max(peak,Math.abs(wave.readInt16LE(pos)));
    assert(peak>=2300&&peak<=2400);
    assert.equal(wave.readInt16LE(44),0);assert.equal(wave.readInt16LE(wave.length-2),0);
  });

test('a team member stopping during quiet hours drops only its stale deferred interruption',()=>{
  const s={...state(),notify:['waiting'],cueTypes:['waiting'],desktopTypes:['waiting'],quiet:{start:'21:00',end:'08:00'}};
  const sibling={...event,id:'other',native:{...event.native,agentId:'b',member:'second'}};
  const stop={...event,id:'stopped',native:{kind:'memberStop',agentId:'a'},unread:false,state:'log'};
  advance(s,projects,[],local('07:30'));
  const events=[sibling,event];
  assert.equal(advance(s,projects,events,local('07:50')),undefined);
  events.unshift(stop);
  const batch=advance(s,projects,events,local('08:00'));
  assert.equal(batch.count,1);
  assert.equal(batch.windows.desktop.length,1);assert.match(batch.windows.desktop[0].id,/other/);
  events.unshift({...stop,id:'other-stop',native:{kind:'memberStop',agentId:'b'}});
  assert.deepEqual(windowsRequest(batch.windows,s,projects,events,local('08:01')),{count:0,cue:false});
});
