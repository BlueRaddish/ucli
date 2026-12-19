'use strict';
// Windows-only offline acceptance. Compile the shipped C# helpers, then call
// the sampler and mutual-exclusion guard directly. Never invoke Start(), List(),
// Watch(), Capture() or any keyboard, speaker or microphone API here.
const assert=require('node:assert/strict');
const {waveSource,gestureSource}=require('../extension/voice-windows');
const {codeFixture,destination,gestureClock}=require('./voice-fixture');

const gateTest=String.raw`
public static class GateTest {
  static void Reject(Action observe){
    try{observe();}catch(InvalidOperationException){return;}
    throw new Exception("Disconnected or damaged buffer accepted.");
  }
  public static void Verify(){
    var progress=new UcliCapture.InputProgress();
    if(progress.Poll(0,3200,3200,100)!=-1 || progress.Poll(1,0,3200,3000)!=0)
      throw new Exception("Unready header counted as audio.");
    Reject(delegate{progress.Poll(1,0,3200,3501);});
    progress=new UcliCapture.InputProgress();
    if(progress.Poll(1,3200,3200,3200)!=3200 || progress.Poll(1,2,3200,6500)!=2 ||
        progress.Poll(1,0,3200,9999)!=0)throw new Exception("Valid frame lost.");
    Reject(delegate{progress.Poll(0,3200,3200,10001);});
    Reject(delegate{progress.Poll(1,3202,3200,10002);});
    Reject(delegate{progress.Poll(1,3,3200,10003);});
    Reject(delegate{progress.Poll(1,3202,3202,10004);});
    string name=@"Local\UCLI-Voice-Synthetic-"+Guid.NewGuid().ToString("N");
    int starts=0;
    using(var entered=new ManualResetEvent(false))
    using(var release=new ManualResetEvent(false)){
      var first=new Thread(delegate(){
        UcliCapture.TryExclusive(name,delegate{
          entered.Set();
          release.WaitOne(5000);
        });
      });
      first.IsBackground=true;
      first.Start();
      try{
        if(!entered.WaitOne(3000))throw new Exception("First owner timed out.");
        bool competing=UcliCapture.TryExclusive(name,delegate{starts++;});
        if(competing||starts!=0)throw new Exception("Concurrent input admitted.");
      }finally{
        release.Set();
        if(!first.Join(3000))throw new Exception("First owner did not exit.");
      }
    }
    try{
      UcliCapture.TryExclusive(name,delegate{throw new InvalidOperationException("fixture");});
      throw new Exception("Synthetic failure did not propagate.");
    }catch(InvalidOperationException){}
    bool recovered=false;
    var retry=new Thread(delegate(){
      recovered=UcliCapture.TryExclusive(name,delegate{starts++;});
    });
    retry.IsBackground=true;
    retry.Start();
    if(!retry.Join(3000)||!recovered||starts!=1)
      throw new Exception("Owner failed to recover.");
  }
}
`;

function sample(powershell){
  // Rows are elapsed ms, Ctrl, Win, Shift/Alt and aggregate last-input ticks.
  // A repeated input stamp is a stable chord. No virtual key scan is involved.
  const rows=[
    [0,1,1,0,10],[10,0,0,0,20], // Ignore modifiers already held at startup.
    [50,1,0,0,50],[60,1,1,0,60],[135,1,1,0,135],[150,0,0,0,150],
    [500,1,1,0,500],[550,0,0,0,550],[605,0,0,0,605], // Extra input between taps.
    [680,1,1,0,680],[730,0,0,0,730],
    [1100,1,1,1,1100],[1200,1,1,0,1200],[1550,0,0,0,1550],
    [1700,1,1,0,1700],[1999,1,1,0,1700],[2060,1,1,1,2060],[2100,0,0,0,2100],
    [2300,1,1,0,2300],[2700,1,1,0,2300],[2750,0,0,0,2750]
  ];
  for(const [start,count] of [[3200,2],[3800,2],[4500,3],[5100,3],[5700,3]]){
    for(let n=0;n<count;n++){
      const at=start+n*90;
      rows.push([at,1,1,0,at],[at+45,0,0,0,at+45]);
    }
  }
  const program=[
    "$ErrorActionPreference='Stop'",
    "Add-Type -TypeDefinition @'",waveSource,gateTest,"'@",
    "Add-Type -TypeDefinition @'",gestureSource,"'@ -ReferencedAssemblies 'System.Drawing','System.Windows.Forms'",
    '[GateTest]::Verify()',
    '$mic=[UcliMic]::new()',
    'try {',
    '  $base=$mic.At(0).ToArgb()',
    '  $mic.Change("pending",100)',
    '  $mid=$mic.At(220).ToArgb()',
    '  if($mid -eq $base -or $mid -eq $mic.At(340).ToArgb()){throw "No midpoint"}',
    '  $mic.Change("listening",220)',
    '  if($mic.At(220).ToArgb() -ne $mid -or $mic.Mode -ne "listening"){throw "Discontinuous mic transition"}',
    '  if($mic.At(460).R -ne 193 -or $mic.At(460).B -ne 67){throw "Listening color"}',
    '  $mic.Change("idle",4294967200)',
    '  if($mic.At(144).ToArgb() -ne $base){throw "Tick rollover"}',
    '  foreach($mode in @("pending","listening","idle")){',
    '    $mic.Change($mode,2000)',
    '    $icon=$mic.Draw($mic.At(2240))',
    '    try { $bmp=$icon.ToBitmap();try {',
    '      if($bmp.Width -ne 32 -or $bmp.GetPixel(16,16).A -eq 0){throw "Missing mic icon"}',
    '    } finally { $bmp.Dispose() } } finally { $icon.Dispose() }',
    '  }',
    '} finally { $mic.Dispose() }',
    '$wrap=[UcliChord]::new()',
    '$null=$wrap.Sample($false,$false,$false,1,4294967200)',
    '$null=$wrap.Sample($true,$true,$false,2,4294967230)',
    '$null=$wrap.Sample($false,$false,$false,3,4294967260)',
    "if($wrap.Sample($false,$false,$false,4,45) -ne 'invalid'){throw 'Tick rollover missed cancellation.'}",
    "$sampler=[UcliChord]::new()",
    '$rows=[Console]::In.ReadToEnd() | ConvertFrom-Json',
    'foreach($row in $rows){',
    '  $change=$sampler.Sample([bool]$row[1],[bool]$row[2],[bool]$row[3],[uint32]$row[4],[uint32]$row[0])',
    '  if($change){ [Console]::WriteLine([string]$row[0]+" "+$change) }',
    '}'
  ].join('\n');
  const transitions=powershell(program,JSON.stringify(rows)).toString('utf8').trim().split(/\r?\n/);
  assert.deepEqual(transitions.slice(0,12),['60 down','135 invalid','500 down','550 up','605 invalid',
    '680 down','730 up','1100 invalid','1700 down','2060 invalid','2300 down','2750 up']);
  assert.equal(transitions.length,38);
  return transitions.map(row=>{
    const [ms,change]=row.split(' ');
    assert(['down','up','invalid'].includes(change));
    return [Number(ms),change];
  });
}

async function verify({powershell,wave,transcribe}){
  const transitions=sample(powershell);
  const clock=gestureClock(),cleanups=[];
  const {h,applied}=codeFixture({after:fn=>cleanups.push(fn)},{gestureClock:clock,
    snapshot:()=>({projectId:'project-1',conversation:{id:'local',title:'Synthetic draft'},draft:''})});
  try{
    const current=()=>h.children.at(-1);
    h.results.consent='Enable for this tab';
    await h.voice.hotkeys();const listener=current();
    assert.equal(listener.kind,'hotkeys');listener.line('READY');
    function to(time){
      while(transitions.length&&transitions[0][0]<=time){
        const [at,change]=transitions.shift();
        clock.to(at);listener.line(change);
      }
      clock.to(time);
    }
    to(1999);assert.equal(h.children.length,1,'Conflict, startup or short tap started capture.');
    to(2000);assert.equal(current().kind,'capture');assert.equal(h.last().stage,'capture');
    current().line('READY');assert.equal(h.last().stage,'listening');
    to(2060);assert(current().killed);assert(!h.last().hasAudio);
    to(2600);const recording=current();assert.equal(recording.kind,'capture');recording.line('READY');
    for(let i=44;i<wave.length;i+=3200)recording.line('PCM '+wave.subarray(i,i+3200).toString('base64'));
    to(2750);assert.match(recording.stdin.read().toString(),/stop/);
    recording.close(1); // A synthetic unplug after complete buffers.
    assert(h.last().hasAudio);assert.match(h.last().detail,/interrupted/);
    async function retry(){
      await h.send('retry');
      const recognizer=current();
      assert.equal(recognizer.kind,'transcribe');
      const audio=recognizer.stdin.read();assert.deepEqual(audio,wave);
      const lines=powershell(transcribe,audio).toString('utf8').trim().split(/\r?\n/);
      for(const row of lines)recognizer.line(row);
      recognizer.close();
      assert(h.last().value?.length,'The retry did not return editable text.');
      return h.last().value;
    }
    const answers=['project','UCLIProject'];
    h.results.input=()=>answers.shift();
    h.results.choice=options=>options[0];
    await h.send('vocabulary');
    const corrected=await retry();
    assert.match(corrected,/\bUCLIProject\b/);
    assert.equal(h.drafts.length+applied.length,0);
    h.results.choice=options=>options.find(i=>i.toggle);
    await h.send('vocabulary');
    const plain=await retry();assert.match(plain,/\bproject\b/i);
    assert.doesNotMatch(plain,/UCLIProject/);
    await h.send('edit',{text:corrected+' (reviewed)'});
    await destination(h,'editor');h.results.consent='Insert';await h.send('editor');
    assert.equal(applied.length,1);assert.equal(applied[0][2],corrected+' (reviewed)');
    await destination(h,'draft');await h.send('draft');
    assert.deepEqual(h.drafts,[[corrected+' (reviewed)','project-1']]);
    await destination(h,'review');
    to(3634);assert.equal(h.last().stage,'pending');
    to(3635);assert.equal(current().kind,'capture');
    const continuous=current();continuous.line('READY');
    to(4235);assert.match(continuous.stdin.read().toString(),/stop/);continuous.close();
    const count=h.children.length;
    to(4900);assert(h.last().focus);assert.equal(h.children.length,count);
    await destination(h,'assistant');
    to(5450);assert.equal(current().kind,'capture');
    current().line('READY');to(6020);assert.match(current().stdin.read().toString(),/stop/);
    current().close();assert(!h.last().busy);assert(!transitions.length);
    assert.equal(h.calls.length,0);
    await h.send('keys');assert(listener.killed);assert(!h.last().hotkeys);
    console.log('Windows Voice passed 38 native transitions, exclusive ownership, interruption, offline retries and reviewed destinations.');
  }finally{for(const dispose of cleanups)dispose();}
}
module.exports={verify};
