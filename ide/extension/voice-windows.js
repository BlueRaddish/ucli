'use strict';
// Trusted static helper programs. Device references and user content travel
// through standard input. Never interpolate recognized text into a command.
const header=String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
`;
const speech=header+String.raw`
Add-Type -AssemblyName System.Speech
`;
const speak=speech+String.raw`
$gate=[Threading.Mutex]::new($false,'Local\UCLI-Voice-Audio')
try { $ok=$gate.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ok=$true }
if(!$ok){ [Console]::WriteLine('BUSY');exit 2 }
try {
  $synth=[System.Speech.Synthesis.SpeechSynthesizer]::new()
  # The reviewed result path reserves delivery only after the audio lock
  # and synthesizer are available. No text is loaded before then.
  [Console]::WriteLine('READY')
  [Console]::Out.Flush()
  try { $synth.Speak([Console]::In.ReadToEnd()) } finally { $synth.Dispose() }
} finally { $gate.ReleaseMutex(); $gate.Dispose() }
`;
const transcribe=speech+String.raw`
$stream=[IO.MemoryStream]::new()
$r=[System.Speech.Recognition.SpeechRecognitionEngine]::new()
try {
  [Console]::OpenStandardInput().CopyTo($stream)
  $stream.Position=0
  $r.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
  $r.SetInputToWaveStream($stream)
  $null=Register-ObjectEvent -InputObject $r -EventName SpeechRecognized -SourceIdentifier phrase
  $null=Register-ObjectEvent -InputObject $r -EventName RecognizeCompleted -SourceIdentifier done
  $r.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
  $complete=$false
  while(!$complete){
    $null=Wait-Event -Timeout 1
    foreach($eventRow in @(Get-Event)){
      if($eventRow.SourceIdentifier -eq 'phrase'){
        $bytes=[Text.Encoding]::UTF8.GetBytes($eventRow.SourceEventArgs.Result.Text)
        [Console]::WriteLine('TEXT '+[Convert]::ToBase64String($bytes))
      }
      if($eventRow.SourceIdentifier -eq 'done'){
        if($eventRow.SourceEventArgs.Error){throw 'Speech recognition failed.'}
        $complete=$true
      }
      Remove-Event -EventIdentifier $eventRow.EventIdentifier
    }
  }
} finally { $r.Dispose();$stream.Dispose() }
`;

// WinMM offers a separate input path for a specific microphone without
// changing Windows' system-wide defaults. Audio never goes to a temp file.
const waveSource=String.raw`
using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
public static class UcliCapture {
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct Caps {
    public ushort vendor, product;
    public uint version;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string name;
    public uint formats;
    public ushort channels, reserved;
  }
  [StructLayout(LayoutKind.Sequential,Pack=2)]
  struct Format {
    public ushort tag,channels;
    public uint rate, bytes;
    public ushort align,bits,extra;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Header {
    public IntPtr data;
    public uint size, recorded;
    public UIntPtr user;
    public uint flags, loops;
    public IntPtr next;
    public UIntPtr reserved;
  }
  [DllImport("winmm.dll")] static extern uint waveInGetNumDevs();
  [DllImport("winmm.dll")] static extern uint waveInGetDevCapsW(UIntPtr index,out Caps caps,uint size);
  [DllImport("winmm.dll")] static extern uint waveInOpen(out IntPtr handle,uint index,ref Format fmt,IntPtr callback,IntPtr user,uint flags);
  [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(IntPtr handle,IntPtr header,uint size);
  [DllImport("winmm.dll")] static extern uint waveInAddBuffer(IntPtr handle,IntPtr header,uint size);
  [DllImport("winmm.dll")] static extern uint waveInStart(IntPtr handle);
  [DllImport("winmm.dll")] static extern uint waveInReset(IntPtr handle);
  [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(IntPtr handle,IntPtr header,uint size);
  [DllImport("winmm.dll")] static extern uint waveInClose(IntPtr handle);

  static readonly uint headerSize=(uint)Marshal.SizeOf(typeof(Header));
  static volatile bool stopping;
  static string Device(uint index){
    Caps caps;
    if(waveInGetDevCapsW((UIntPtr)index,out caps,(uint)Marshal.SizeOf(typeof(Caps)))!=0)return null;
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(caps.name));
  }
  public static void List(){
    uint count=waveInGetNumDevs();
    for(uint i=0;i<count;i++){
      string token=Device(i);
      if(token!=null)Console.WriteLine("INPUT "+i+" "+token);
    }
  }
  static void Check(uint code){
    if(code!=0)throw new InvalidOperationException("Input device unavailable.");
  }
  const int FrameBytes=3200;
  public sealed class InputProgress {
    long received;
    // -1 is pending, 0 is a returned empty header. Neither is a sample,
    // even if a disconnected driver keeps completing empty headers.
    public int Poll(uint flags,uint recorded,uint capacity,long now){
      bool done=(flags&1)!=0;
      if(done && (capacity!=FrameBytes || recorded>capacity || (recorded&1)!=0))
        throw new InvalidOperationException("Invalid input buffer.");
      if(done && recorded>0)received=now;
      else if(now-received>3500)throw new InvalidOperationException("Device stopped.");
      return done?(int)recorded:-1;
    }
  }
  static int Write(IntPtr address,InputProgress progress,long now){
    Header header=(Header)Marshal.PtrToStructure(address,typeof(Header));
    int count=progress.Poll(header.flags,header.recorded,header.size,now);
    if(count>0){
      byte[] pcm=new byte[count];
      Marshal.Copy(header.data,pcm,0,pcm.Length);
      Console.WriteLine("PCM "+Convert.ToBase64String(pcm));
    }
    return count;
  }
  public static void Start(){
    string request=Console.ReadLine();
    if(request==null)return;
    uint index=UInt32.MaxValue;
    if(request!="default"){
      string[] parts=request.Split(' ');
      if(parts.Length!=2 || !UInt32.TryParse(parts[0],out index) ||
          index>=waveInGetNumDevs() || parts[1]!=Device(index)){
        Console.WriteLine("MISSING");return;
      }
    }
    if(!TryExclusive(@"Local\UCLI-Voice-Audio",delegate{Capture(index);}))
      Console.WriteLine("BUSY");
  }
  public static bool TryExclusive(string name,Action record){
    using(var gate=new Mutex(false,name)){
      bool owned;
      try{owned=gate.WaitOne(0);}catch(AbandonedMutexException){owned=true;}
      if(!owned)return false;
      try{record();return true;}finally{gate.ReleaseMutex();}
    }
  }
  static void Capture(uint index){
    var watch=new System.Diagnostics.Stopwatch();
    var fmt=new Format{tag=1,channels=1,rate=16000,bytes=32000,align=2,bits=16};
    var buffers=new IntPtr[10];
    var headers=new IntPtr[10];
    int prepared=0;
    IntPtr handle;
    Check(waveInOpen(out handle,index,ref fmt,IntPtr.Zero,IntPtr.Zero,0));
    try {
      for(int i=0;i<headers.Length;i++){
        buffers[i]=Marshal.AllocHGlobal(FrameBytes);
        headers[i]=Marshal.AllocHGlobal((int)headerSize);
        Marshal.StructureToPtr(new Header{data=buffers[i],size=FrameBytes},headers[i],false);
        Check(waveInPrepareHeader(handle,headers[i],headerSize));
        prepared++;
        Check(waveInAddBuffer(handle,headers[i],headerSize));
      }
      new Thread(new ThreadStart(delegate{try{Console.ReadLine();}finally{stopping=true;}})){IsBackground=true}.Start();
      if(stopping)return;
      Check(waveInStart(handle));
      watch.Start();
      Console.WriteLine("READY");
      int cursor=0;
      var progress=new InputProgress();
      while(!stopping && watch.ElapsedMilliseconds<299900){
        int written=Write(headers[cursor],progress,watch.ElapsedMilliseconds);
        if(written>=0){
          Check(waveInAddBuffer(handle,headers[cursor],headerSize));
          cursor=(cursor+1)%headers.Length;
        }
        if(written<=0)Thread.Sleep(20);
      }
      watch.Stop();
      Check(waveInReset(handle));
      for(int k=0;k<headers.Length;k++)Write(headers[(cursor+k)%headers.Length],progress,watch.ElapsedMilliseconds);
    } finally {
      waveInReset(handle);
      for(int i=0;i<prepared;i++)waveInUnprepareHeader(handle,headers[i],headerSize);
      waveInClose(handle);
      foreach(IntPtr address in headers)if(address!=IntPtr.Zero)Marshal.FreeHGlobal(address);
      foreach(IntPtr address in buffers)if(address!=IntPtr.Zero)Marshal.FreeHGlobal(address);
    }
  }
}
`;
const wave=header+"Add-Type -TypeDefinition @'\n"+waveSource+"\n'@\n";
const inputs=wave+'[UcliCapture]::List()';
const capture=wave+'[UcliCapture]::Start()';


// Sample only Ctrl, Windows, Shift and Alt. An aggregate last-input timestamp
// cancels the chord when extra input arrives. No hooks, key codes, character
// data, foreground window metadata or desktop input injection are needed.
const gestureSource=String.raw`
using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
using System.Runtime.InteropServices;
// This state machine consumes modifier snapshots only. It can also be driven
// without installing the tray, reading real key state or opening a microphone.
public sealed class UcliChord {
  bool initialized,priorDown,priorCtrl,priorWin,recentRelease;
  bool blocked=true;
  uint previousInput,releasedAt;
  public string Sample(bool ctrl,bool win,bool conflict,uint lastInput,uint now){
    bool down=ctrl&&win;
    bool extra=conflict||(initialized&&previousInput!=lastInput&&ctrl==priorCtrl&&win==priorWin);
    string result=null;
    if(recentRelease&&unchecked(now-releasedAt)>=300)recentRelease=false;
    if(initialized&&!blocked){
      if(extra&&(priorDown||down||recentRelease)){
        result="invalid";blocked=true;recentRelease=false;
      }else if(down!=priorDown){
        result=down?"down":"up";
        recentRelease=!down;
        if(recentRelease)releasedAt=now;
      }
    }
    if(!ctrl&&!win)blocked=false;
    initialized=true;previousInput=lastInput;priorDown=down;priorCtrl=ctrl;priorWin=win;
    return result;
  }
}
// The microphone glyph reflects readiness immediately. Its background can
// change direction mid-fade without jumping to a previous target color.
public sealed class UcliMic : IDisposable {
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr handle);
  Color from=Color.FromArgb(56,81,108);
  Color target=Color.FromArgb(56,81,108);
  uint since;
  public string Mode {get;private set;}
  Icon current;
  int painted;
  bool redraw=true;
  public UcliMic(){Mode="idle";}
  public Color At(uint now){
    double t=Math.Min(1.0,unchecked(now-since)/240.0);
    t=t*t*(3-2*t);
    return Color.FromArgb((int)Math.Round(from.R+(target.R-from.R)*t),
      (int)Math.Round(from.G+(target.G-from.G)*t),(int)Math.Round(from.B+(target.B-from.B)*t));
  }
  public void Change(string mode,uint now){
    if(mode==Mode)return;
    from=At(now);
    Mode=mode;
    target=mode=="listening"?Color.FromArgb(193,40,67):
      mode=="pending"?Color.FromArgb(167,91,4):Color.FromArgb(56,81,108);
    since=now;
    redraw=true;
  }
  public Icon Draw(Color color){
    using(var bitmap=new Bitmap(32,32))
    using(var g=Graphics.FromImage(bitmap))
    using(var brush=new SolidBrush(color))
    using(var line=new Pen(Color.White,2.5f)){
      g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
      g.FillEllipse(brush,1,1,30,30);
      g.DrawEllipse(Pens.White,1,1,30,30);
      if(Mode=="listening"){
        g.FillEllipse(Brushes.White,9,9,14,14);
      }else if(Mode=="pending"){
        for(int i=0;i<3;i++)g.FillEllipse(Brushes.White,7+i*7,14,4,4);
      }else{
        line.StartCap=line.EndCap=System.Drawing.Drawing2D.LineCap.Round;
        g.DrawLine(line,16,8,16,16);
        g.DrawArc(line,10,10,12,12,0,180);
        g.DrawLine(line,16,22,16,25);
      }
      IntPtr handle=bitmap.GetHicon();
      try{
        using(var icon=Icon.FromHandle(handle))return (Icon)icon.Clone();
      }finally{DestroyIcon(handle);}
    }
  }
  public void Paint(NotifyIcon tray,uint now){
    Color color=At(now);
    if(!redraw&&color.ToArgb()==painted)return;
    var next=Draw(color);
    try{tray.Icon=next;}catch{next.Dispose();throw;}
    if(current!=null)current.Dispose();
    current=next;painted=color.ToArgb();redraw=false;
  }
  public void Dispose(){if(current!=null)current.Dispose();}
}
public static class UcliGesture {
  [StructLayout(LayoutKind.Sequential)]
  struct LastInput { public uint size,time; }
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
  static bool Held(int key){return (GetAsyncKeyState(key)&0x8000)!=0;}
  static volatile bool closing;
  static volatile string display="idle";
  static void Read(){
    try{
      string line;
      while((line=Console.ReadLine())!=null){
        if(line=="close")break;
        if(line=="idle"||line=="pending"||line=="listening")display=line;
      }
    }finally{closing=true;}
  }
  public static void Start(){
    using(var gate=new Mutex(false,@"Local\UCLI-Voice-Gestures")){
      bool owned;
      try{owned=gate.WaitOne(0);}catch(AbandonedMutexException){owned=true;}
      if(!owned){Console.WriteLine("BUSY");return;}
      try{Watch();}finally{gate.ReleaseMutex();}
    }
  }
  static void Watch(){
    new Thread(Read){IsBackground=true}.Start();
    using(var mic=new UcliMic())
    using(var tray=new NotifyIcon())
    using(var menu=new ContextMenuStrip())
    using(var timer=new System.Windows.Forms.Timer()){
      menu.Items.Add("Stop and disable UCLI voice",null,delegate{closing=true;});
      tray.ContextMenuStrip=menu;
      mic.Paint(tray,unchecked((uint)Environment.TickCount));
      tray.Text="UCLI Voice · Ctrl + Win enabled";
      tray.Visible=true;

      var input=new LastInput{size=(uint)Marshal.SizeOf(typeof(LastInput))};
      var chord=new UcliChord();
      timer.Interval=15;
      timer.Tick+=delegate{
        if(closing){Application.ExitThread();return;}
        uint now=unchecked((uint)Environment.TickCount);
        string state=display;
        if(state!=mic.Mode){
          mic.Change(state,now);
          tray.Text=state=="listening"?"UCLI Voice · Listening":
            state=="pending"?"UCLI Voice · Waiting":"UCLI Voice · Ctrl + Win enabled";
        }
        mic.Paint(tray,now);
        bool ctrl=Held(0x11), win=Held(0x5B)||Held(0x5C);
        if(!GetLastInputInfo(ref input)){Application.ExitThread();return;}
        string transition=chord.Sample(ctrl,win,Held(0x10)||Held(0x12),input.time,unchecked((uint)Environment.TickCount));
        if(transition!=null)Console.WriteLine(transition);
      };
      timer.Start();
      Console.WriteLine("READY");
      Application.Run();
      tray.Visible=false;
    }
  }
}
`;
const hotkeys=header+"Add-Type -TypeDefinition @'\n"+gestureSource+
  "\n'@ -ReferencedAssemblies 'System.Drawing','System.Windows.Forms'\n[UcliGesture]::Start()";

// One bounded live phrase. The fixture path can never open a microphone.
function phraseScript(fixture){
  const source=fixture?
    '$stream=[IO.MemoryStream]::new();[Console]::OpenStandardInput().CopyTo($stream);$stream.Position=0;$r.SetInputToWaveStream($stream)':
    '$r.SetInputToDefaultAudioDevice()';
  return speech+String.raw`
$gate=[Threading.Mutex]::new($false,'Local\UCLI-Voice-Audio')
try { $ok=$gate.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ok=$true }
if(!$ok){ [Console]::WriteLine('BUSY');exit 2 }
$stream=$null
$r=$null
try {
  $r=[System.Speech.Recognition.SpeechRecognitionEngine]::new()
  $r.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
  $r.InitialSilenceTimeout=[TimeSpan]::FromSeconds(8)
  $r.EndSilenceTimeout=[TimeSpan]::FromMilliseconds(900)
  $r.EndSilenceTimeoutAmbiguous=[TimeSpan]::FromMilliseconds(1250)
  `+source+String.raw`
  $null=Register-ObjectEvent -InputObject $r -EventName SpeechHypothesized -SourceIdentifier hypothesis
  $null=Register-ObjectEvent -InputObject $r -EventName RecognizeCompleted -SourceIdentifier done
  $r.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Single)
  [Console]::WriteLine('READY')
  $complete=$false
  while(!$complete){
    $null=Wait-Event -Timeout 1
    foreach($row in @(Get-Event)){
      $prefix='PART '
      if($row.SourceIdentifier -eq 'done'){
        $complete=$true
        if($row.SourceEventArgs.Error){throw 'Recognition failed.'}
        $prefix='TEXT '
      }
      if($row.SourceEventArgs.Result -and $row.SourceEventArgs.Result.Text){
        $bytes=[Text.Encoding]::UTF8.GetBytes($row.SourceEventArgs.Result.Text)
        [Console]::WriteLine($prefix+[Convert]::ToBase64String($bytes))
      }
      Remove-Event -EventIdentifier $row.EventIdentifier
    }
  }
} finally {
  Unregister-Event -SourceIdentifier hypothesis -ErrorAction SilentlyContinue
  Unregister-Event -SourceIdentifier done -ErrorAction SilentlyContinue
  if($r){$r.SetInputToNull();$r.Dispose()}
  if($stream){$stream.Dispose()}
  $gate.ReleaseMutex()
  $gate.Dispose()
}
`;
}
const live=phraseScript(false),liveFixture=phraseScript(true).replace(
  String.raw`'Local\UCLI-Voice-Audio'`,"('Local\\UCLI-Voice-Fixture-'+[Guid]::NewGuid().ToString('N'))");
module.exports={live,liveFixture,inputs,capture,transcribe,speak,hotkeys,waveSource,gestureSource};
