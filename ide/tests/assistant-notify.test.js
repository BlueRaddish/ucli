'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const path=require('node:path');
const {createStore,advance,binding,sameEvent,parseTime,windowsRequest,deliveryRequest,deferDelivery}=require('../extension/assistant-store');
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
test('editor commit and Windows startup crossing quiet time restore only still-eligible alerts once after restart',async t=>{
  const {windows,helpers}=simulatedWindows();t.after(()=>windows.dispose());
  const types=['waiting','failed'];
  let disk={...state(),notify:types,desktopTypes:types,cueTypes:types,interrupt:['failed'],
    quiet:{start:'22:00',end:'08:00'}};
  const storage={get:()=>structuredClone(disk),update:async(_,s)=>{disk=structuredClone(s);}};
  const reopen=()=>createStore(storage,()=>{});
  const events=[];
  const tick=(store,time)=>store.tick(()=>projects,()=>events,time,true);
  const store=reopen(),pending=[];
  await tick(store,local('21:55'));
  events.push(event,other,...['read','snoozed','later-read'].map(id=>({...event,id,native:undefined})));
  const batch=await tick(store,local('21:59'));
  assert.equal(batch.count,5);
  const ready=group=>deliveryRequest(group,store.read(),projects,events,local('22:00'),delayed=>{
    pending.push(store.update(s=>deferDelivery(s,delayed)));
  });
  windows.send(()=>ready(batch.windows));
  events[2].unread=false;
  await store.update(s=>{s.snoozes=[{ref:binding(events[3]),until:parseTime('2026-12-19 09:00')}];});
  assert.deepEqual(ready({editor:batch.editor}),{count:1});
  const helper=helpers[0];
  helper.line('READY');
  assert.equal(helper.stdin.read().toString(),'1 1\n','only the failure may interrupt');
  helper.line('BUSY');helper.line('SUBMITTED');helper.close();
  await Promise.all(pending);
  for(const field of ['held','cueHeld','desktopHeld']){
    assert.equal(disk[field].length,2);
    assert.deepEqual(disk[field],disk.held);
    assert.doesNotMatch(JSON.stringify(disk[field]),/Private|Claude|snoozed/);
  }
  assert.equal(await tick(store,local('22:05')),undefined);
  events[4].unread=false;
  const morning=parseTime('2026-12-19 08:00');
  const result=await tick(reopen(),morning);
  assert.equal(result.count,1);assert.equal(result.catchup,true);
  assert.deepEqual(windowsRequest(result.windows,disk,projects,events,morning),{count:1,cue:true});
  assert.equal(await tick(reopen(),morning+60000),undefined);
});

test('deferred updates respect a changed rule, consumed alert and invalidated native channel',()=>{
  const one={id:'one',kind:'failed'},two={id:'two',kind:'waiting'};
  const data={...state(),notify:['failed'],delivered:['one','two'],cueTypes:['failed'],desktopTypes:['waiting'],
    desktopSeen:[],held:['one']};
  deferDelivery(data,{editor:[one,two],desktop:[two],cue:[one]});
  assert.deepEqual(data.held,['one']);
  assert.deepEqual(data.desktopHeld,[]);
  assert.deepEqual(data.cueHeld,[]);
});

test('Assistant activation rechecks quiet time after storage commits and delivers one grouped summary',
  {skip:process.platform!=='win32'},async t=>{
    const Module=require('node:module'),load=Module._load;
    const messages=[],requests=[],registration=()=>({dispose(){}});
    const editor={workspace:{isTrusted:true,onDidCloseTextDocument:registration,registerTextDocumentContentProvider:registration},
      window:{showInformationMessage:async text=>{messages.push(text);},showWarningMessage:async text=>{messages.push(text);}}};
    const stub=t.mock.method(Module,'_load',function(name,...args){return name==='vscode'?editor:load.call(this,name,...args);});
    const {createAssistant}=require('../extension/assistant');
    require('../extension/assistant-watch');
    stub.mock.restore();
    let now=local('21:59');
    t.mock.method(Date,'now',()=>now);
    const types=['waiting','failed'];
    let disk={...state(),notify:types,desktopTypes:types,cueTypes:types,desktopSeen:[],cueSeen:[],
      quiet:{start:'22:00',end:'08:00'}};
    async function open(){
      const context={subscriptions:[],workspaceState:{
        get:()=>structuredClone(disk),update:async(_,s)=>{
          disk=structuredClone(s);
          if(now===local('21:59'))now=local('22:00');
        }
      }};
      try{
        createAssistant(context,{projects:{list:()=>projects},activity:{list:()=>[event,other]},
          windows:{send:check=>requests.push(check()),dispose(){}}});
        await new Promise(resolve=>setImmediate(resolve));
      }finally{for(const sub of context.subscriptions)sub.dispose();}
    }
    await open();
    assert.deepEqual(messages,[]);
    assert.deepEqual(requests,[{count:0,cue:false}]);
    assert.equal(disk.held.length,2);
    now=parseTime('2026-12-19 08:00');
    await open();await open();
    assert.deepEqual(messages,['Quiet hours ended. 2 items need attention in UCLI.']);
    assert.deepEqual(requests,[{count:0,cue:false},{count:2,cue:true}]);
  });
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

test('an incomplete helper response cannot be reported as silent success',t=>{
  const {windows,helpers}=simulatedWindows();t.after(()=>windows.dispose());
  windows.send(()=>({count:1,cue:true}));
  helpers[0].line('READY');
  helpers[0].line('PLAYED');
  helpers[0].close();
  assert.match(windows.status(),/unavailable/);
  windows.send(()=>({count:0,cue:false}));
  helpers[1].line('READY');helpers[1].close();
  assert.match(windows.status(),/No eligible/);
  windows.send(()=>({count:1,cue:false}));
  helpers[2].line('READY');helpers[2].line('PLAYED');
  assert(helpers[2].killed);
  assert.match(windows.status(),/unavailable/);
});

function memoryCheck(source,command){
  const program=compile.replace("\n'@ -ReferencedAssemblies",'\n'+source+"\n'@ -ReferencedAssemblies")+command;
  const binary=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=spawnSync(binary,['-NoProfile','-NonInteractive','-Command',program],
    {windowsHide:true,maxBuffer:262144,timeout:20000});
  if(result.error)throw result.error;
  assert.equal(result.status,0,result.stderr.toString().slice(0,600));
  return result.stdout;
}

// Marshal the actual NOTIFYICONDATAW into private memory. Only the fake
// delegate gets the two sentinel handles. No window, shell call or playback.
test('Windows banner payload has the native layout and silent count-only flags, with cleanup on failure',
  {skip:process.platform!=='win32'},()=>{
    const fixture=String.raw`
public static class BannerFixture {
  static void Require(bool ok){if(!ok)throw new Exception("Banner contract failed.");}
  static void Run(int count,int reject,bool pumpError,string expected){
    string calls="";
    IntPtr host=new IntPtr(123),icon=new IntPtr(456);
    UcliNotice.Shell fake=delegate(uint action,ref UcliNotice.Notice data){
      calls+=action.ToString();
      bool wide=IntPtr.Size==8;
      int size=wide?976:956;
      Require(data.size==size && data.id==1 && data.window==host && data.icon==icon);
      IntPtr copy=Marshal.AllocHGlobal(size);
      try{
        Marshal.StructureToPtr(data,copy,false);
        Require(Marshal.ReadInt32(copy)==size);
        Require(Marshal.ReadIntPtr(copy,wide?8:4)==host);
        Require(Marshal.ReadIntPtr(copy,wide?32:20)==icon);
        int flags=Marshal.ReadInt32(copy,wide?20:12);
        if(action==0){
          Require(flags==6 && Marshal.PtrToStringUni(IntPtr.Add(copy,wide?40:24))=="UCLI Assistant");
        }else if(action==1){
          Require(flags==0x50 && Marshal.ReadInt32(copy,wide?948:932)==0x91);
          Require(Marshal.PtrToStringUni(IntPtr.Add(copy,wide?820:804))=="UCLI Assistant");
          string text=count+(count==1?" item needs":" items need")+" attention. Open Assistant to review.";
          Require(Marshal.PtrToStringUni(IntPtr.Add(copy,wide?304:288))==text);
        }
      }finally{Marshal.FreeHGlobal(copy);}
      return action!=reject;
    };
    try{
      bool ok=UcliNotice.Submit(count,host,icon,fake,delegate(){
        calls+="P";if(pumpError)throw new InvalidOperationException();
      });
      Require(!pumpError && ok==(expected=="01P2"));
    }catch(InvalidOperationException){Require(pumpError);}
    Require(calls==expected);
  }
  public static string Check(){
    Run(1,-1,false,"01P2");Run(9999,-1,false,"01P2");
    Run(0,-1,false,"");Run(10000,-1,false,"");
    Run(1,0,false,"0");Run(2,1,false,"012");Run(3,-1,true,"01P2");
    return "BANNER_OK";
  }
}
`;
    assert.equal(memoryCheck(fixture,'[BannerFixture]::Check()').toString().trim(),'BANNER_OK');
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
    const wave=normalizeWav(memoryCheck(gate,
      '$wave=[MemoryFixture]::Check()\n[Console]::OpenStandardOutput().Write($wave,0,$wave.Length)'));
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
