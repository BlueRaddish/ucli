'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const readline=require('node:readline');

// No titles, messages, project names or user text leave the extension host.
// The desktop balloon is explicitly silent. Only the independent sound choice
// may play this short PCM cue, guarded by Voice's named audio mutex.
const source=String.raw`
using System;
using System.Drawing;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
public static class UcliNotice {
  public static MemoryStream Wave(){
    const int rate=16000, samples=2880;
    var stream=new MemoryStream();
    var writer=new BinaryWriter(stream);
    writer.Write(0x46464952);writer.Write(36+samples*2);writer.Write(0x45564157);
    writer.Write(0x20746d66);writer.Write(16);writer.Write((short)1);writer.Write((short)1);
    writer.Write(rate);writer.Write(2*rate);writer.Write((short)2);writer.Write((short)16);
    writer.Write(0x61746164);writer.Write(2*samples);
    for(int i=0;i<samples;i++){
      double envelope=Math.Min(1.0,Math.Min(i/240.0,(samples-i-1)/960.0));
      writer.Write((short)(2400*envelope*Math.Sin(i*2*Math.PI*660/rate)));
    }
    writer.Flush();stream.Position=0;
    return stream;
  }
  public static bool Play(string gateName,Action<SoundPlayer> output){
    using(var gate=new Mutex(false,gateName)){
      bool owned;
      try{owned=gate.WaitOne(0);}catch(AbandonedMutexException){owned=true;}
      if(!owned)return false;
      try{
        using(var stream=Wave())
        using(var player=new SoundPlayer(stream)){
          player.Load();
          output(player);
        }
        return true;
      }finally{gate.ReleaseMutex();}
    }
  }
  public static bool Cue(){
    return Play(@"Local\UCLI-Voice-Audio",delegate(SoundPlayer player){player.PlaySync();});
  }

  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  internal struct Notice {
    public uint size;
    public IntPtr window;
    public uint id,flags,callback;
    public IntPtr icon;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string tip;
    public uint state,mask;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=256)] public string body;
    public uint timeout;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=64)] public string title;
    public uint infoFlags;
    public Guid guid;
    public IntPtr balloonIcon;
  }
  [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
  static extern bool Shell_NotifyIconW(uint message,ref Notice data);
  internal delegate bool Shell(uint message,ref Notice data);
  internal static bool Submit(int count,IntPtr window,IntPtr icon,Shell send,Action pump){
    if(count<1||count>9999||window==IntPtr.Zero||icon==IntPtr.Zero)return false;
    var data=new Notice{size=(uint)Marshal.SizeOf(typeof(Notice)),window=window,
      id=1,flags=6,icon=icon,tip="UCLI Assistant"};
    if(!send(0,ref data))return false;
    try{
      data.flags=0x10|0x40; // NIF_INFO | NIF_REALTIME
      data.infoFlags=1|0x10|0x80; // NIIF_INFO | NIIF_NOSOUND | NIIF_RESPECT_QUIET_TIME
      data.title="UCLI Assistant";
      data.body=count+(count==1?" item needs":" items need")+" attention. Open Assistant to review.";
      if(!send(1,ref data))return false;
      pump();
      return true;
    }finally{send(2,ref data);}
  }
  public static bool Desktop(int count){
    var host=new NativeWindow();
    host.CreateHandle(new CreateParams());
    try{
      return Submit(count,host.Handle,SystemIcons.Application.Handle,Shell_NotifyIconW,delegate(){
        for(int i=0;i<100;i++){Application.DoEvents();Thread.Sleep(50);}
      });
    }finally{host.DestroyHandle();}
  }
}
`;
const compile="$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\n"+source+
  "\n'@ -ReferencedAssemblies 'System.Drawing','System.Windows.Forms'\n";
const program=compile+String.raw`
[Console]::WriteLine('READY')
$line=[Console]::ReadLine()
if($line -notmatch '^([0-9]{1,4}) ([01])$'){exit 2}
$count=[int]$Matches[1]
$cue=$Matches[2] -eq '1'
if($cue){
  try{if([UcliNotice]::Cue()){[Console]::WriteLine('PLAYED')}else{[Console]::WriteLine('BUSY')}}
  catch{[Console]::WriteLine('AUDIO_ERROR')}
}
if($count -gt 0){
  if([UcliNotice]::Desktop($count)){[Console]::WriteLine('SUBMITTED')}
  else{[Console]::WriteLine('DESKTOP_ERROR')}
}
`;

function launch(){
  const binary=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return spawn(binary,['-NoProfile','-NonInteractive','-Command',program],{windowsHide:true,stdio:['pipe','pipe','ignore']});
}

function windowsDelivery(start=launch){
  const waiting=[];
  let active,closed=false,status='No Windows delivery requested in this window.';
  function stop(){
    if(active){clearTimeout(active.timer);active.child.kill();active=undefined;}
  }
  function send(recheck){
    if(closed)return;
    if(active){waiting.push(recheck);return;}
    let child;
    try{child=start();}catch{status='Windows notification helper unavailable.';return;}
    const task=active={child};
    const reports=[];
    status='Checking Windows delivery…';
    const fail=()=>{
      if(task!==active)return;
      waiting.length=0;stop();status='Windows helper unavailable. Review pending items in Assistant.';
    };
    task.timer=setTimeout(fail,15000);
    child.once('error',fail);child.stdin.once('error',fail);
    child.once('close',code=>{
      if(active!==task)return;
      if(code!==0||!task.started||task.audio||task.desktop)return fail();
      clearTimeout(task.timer);active=undefined;
      status=reports.join(' · ')||'No eligible items when Windows became ready.';
      if(waiting.length)send(waiting.shift());
    });
    const outcomes={BUSY:'Audio in use by Voice. Cue skipped.',PLAYED:'Played one cue.',
      AUDIO_ERROR:'Audio unavailable.',SUBMITTED:'Sent to Windows. Visibility depends on system settings.',
      DESKTOP_ERROR:'Windows did not accept the notification.'};
    readline.createInterface({input:child.stdout}).on('line',line=>{
      if(active!==task)return;
      if(line==='READY'&&!task.started){
        task.started=true;
        try{
          const eligible=[recheck,...waiting.splice(0)].map(check=>check());
          const count=eligible.reduce((n,batch)=>n+batch.count,0);
          const cue=eligible.some(batch=>batch.cue);
          if(!Number.isSafeInteger(count)||count<0||count>9999)return fail();
          task.audio=cue;
          task.desktop=count>0;
          child.stdin.end(count+' '+(cue?'1':'0')+'\n');
        }catch{fail();}
      }else if(Object.hasOwn(outcomes,line)){
        const channel=line==='SUBMITTED'||line==='DESKTOP_ERROR'?'desktop':'audio';
        if(!task[channel])return fail();
        task[channel]=false;
        reports.push(outcomes[line]);
      }
    });
  }
  return {send,status:()=>status,dispose(){closed=true;waiting.length=0;stop();}};
}
module.exports={windowsDelivery,compile};
