'use strict';

const {spawn}=require('node:child_process');
const path=require('node:path');
const {TextDecoder}=require('node:util');
const maxSend=128*1024,maxReceive=1024*1024,maxTotal=32*1024*1024;
const eventType=value=>typeof value?.type==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(value.type);

// Fixed helper only. PowerShell sees no session data or key as script text.
// Its .NET Framework WebSocket implementation creates an HttpWebRequest via
// WebRequest.Create. Restrict this private process to one exact handshake,
// with credentials attached only by the no-redirect factory below.
const program=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Text.RegularExpressions;

public sealed class RealtimePipe : IWebRequestCreate {
  static readonly Uri Target = new Uri("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1");
  string key;
  int created;
  public WebRequest Create(Uri uri) {
    if (!uri.Equals(Target) || Interlocked.Increment(ref created)!=1)
      throw new InvalidOperationException();
    // CreateDefault uses only the framework's scheme factory, avoiding recursion.
    HttpWebRequest request=(HttpWebRequest)WebRequest.CreateDefault(uri);
    request.AllowAutoRedirect=false;
    request.Proxy=null;
    request.UseDefaultCredentials=false;
    request.Credentials=null;
    request.MaximumResponseHeadersLength=32;
    request.Headers[HttpRequestHeader.Authorization]="Bearer "+key;
    key=null;
    return request;
  }

  static void ReadExactly(Stream stream,byte[] bytes) {
    for (int at=0;at<bytes.Length;) {
      int count=stream.Read(bytes,at,bytes.Length-at);
      if (count==0) throw new EndOfStreamException();
      at+=count;
    }
  }
  static byte[] Frame(Stream stream,int max) {
    byte[] size=new byte[4];
    ReadExactly(stream,size);
    int count=BitConverter.ToInt32(size,0);
    if (count<1 || count>max) throw new InvalidDataException();
    byte[] data=new byte[count];
    ReadExactly(stream,data);
    return data;
  }
  static void Send(Stream input,ClientWebSocket ws,CancellationTokenSource stop) {
    try {
      int remaining=33554432;
      for (;;) {
        byte[] data=Frame(input,131072);
        remaining-=data.Length;
        if (remaining<0 || ws.State!=WebSocketState.Open) break;
        ws.SendAsync(new ArraySegment<byte>(data),WebSocketMessageType.Text,true,stop.Token).GetAwaiter().GetResult();
        Array.Clear(data,0,data.Length);
      }
    } catch {}
    // EOF includes editor process loss, even during the handshake.
    try { stop.Cancel(); ws.Abort(); } catch {}
  }
  static void Receive(Stream output,ClientWebSocket ws,CancellationToken cancellation) {
    byte[] data=new byte[1048576];
    int count=0, remaining=33554432;
    while (ws.State==WebSocketState.Open) {
      if (count==data.Length) return;
      WebSocketReceiveResult result=ws.ReceiveAsync(
        new ArraySegment<byte>(data,count,data.Length-count),cancellation).GetAwaiter().GetResult();
      if (result.MessageType!=WebSocketMessageType.Text) return;
      count+=result.Count;
      remaining-=result.Count;
      if (remaining<0) return;
      if (!result.EndOfMessage) continue;
      if (count==0) return;
      output.Write(BitConverter.GetBytes(count),0,4);
      output.Write(data,0,count);
      output.Flush();
      Array.Clear(data,0,count);
      count=0;
    }
  }

  public static void Run() {
    try {
      var input=Console.OpenStandardInput();
      var output=Console.OpenStandardOutput();
      byte[] secret=Frame(input,1024);
      var factory=new RealtimePipe();
      factory.key=Encoding.ASCII.GetString(secret);
      Array.Clear(secret,0,secret.Length);
      if (!Regex.IsMatch(factory.key,@"\Ask-[A-Za-z0-9_-]{16,1021}\z")) return;
      WebRequest.DefaultWebProxy=null;
      ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
      using (var ws=new ClientWebSocket())
      using (var stop=new CancellationTokenSource(190000)) {
        if (!WebRequest.RegisterPrefix(Target.GetLeftPart(UriPartial.Authority)+"/",factory)) return;
        ws.Options.Proxy=null;
        ws.Options.UseDefaultCredentials=false;
        var sender=new Thread(delegate() { Send(input,ws,stop); });
        sender.IsBackground=true;
        sender.Start();
        using (var connect=CancellationTokenSource.CreateLinkedTokenSource(stop.Token)) {
          connect.CancelAfter(15000);
          ws.ConnectAsync(Target,connect.Token).GetAwaiter().GetResult();
        }
        if (factory.created!=1) return;
        Receive(output,ws,stop.Token);
      }
    } catch {}
  }
}
'@
[RealtimePipe]::Run()
} catch { exit 1 }
`;

// Both directions use a four-byte little-endian length and a bounded body.
// The first stdin frame alone is the ASCII key. All later frames are UTF-8 JSON.
function openSocket({key,onMessage,onClose}={}){
  let child,closed=false,ready=false,setup,lifetime;
  let sent=0,received=0,offset=0,body;
  const size=Buffer.alloc(4),decoder=new TextDecoder('utf-8',{fatal:true});
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(setup);
    clearTimeout(lifetime);
    body?.fill(0);
    body=undefined;
    try{child?.stdin?.destroy();}catch{}
    try{if(child&&child.exitCode===null&&!child.killed)child.kill();}catch{}
    queueMicrotask(()=>{try{Promise.resolve(onClose?.()).catch(()=>{});}catch{}});
  }
  function write(text,maximum){
    const bytes=Buffer.byteLength(text);
    if(bytes<1||bytes>maximum||(sent+=bytes)>maxTotal||child.stdin.writableLength+bytes>maxReceive)
      throw new Error('Realtime input limit reached.');
    const frame=Buffer.alloc(bytes+4);
    frame.writeUInt32LE(bytes);
    frame.write(text,4);
    try{child.stdin.write(frame,()=>frame.fill(0));}
    catch(error){frame.fill(0);throw error;}
  }
  function send(event){
    if(closed||!ready)return false;
    try{
      if(!eventType(event)||Array.isArray(event))throw new Error('Invalid realtime event.');
      write(JSON.stringify(event),maxSend);
      return true;
    }catch{close();return false;}
  }
  function read(chunk){
    try{
      let at=0;
      while(!closed&&at<chunk.length){
        const target=body||size;
        const count=chunk.copy(target,offset,at,at+target.length-offset);
        offset+=count;at+=count;
        if(offset!==target.length)continue;
        offset=0;
        if(!body){
          const length=size.readUInt32LE();
          if(!length||length>maxReceive||(received+=length)>maxTotal)throw new Error('Realtime output limit reached.');
          body=Buffer.alloc(length);
          continue;
        }
        const event=JSON.parse(decoder.decode(body));
        body.fill(0);body=undefined;
        if(!eventType(event))throw new Error('Invalid realtime event.');
        if(event.type==='session.created'){
          if(ready)throw new Error('Duplicate session.');
          clearTimeout(setup);
          ready=true;
        }
        const handled=onMessage(event);
        if(handled?.then)Promise.resolve(handled).catch(close);
      }
    }catch{close();}
  }
  const socket={send,close};
  try{
    const root=process.env.SystemRoot;
    if(process.platform!=='win32'||!root||!/^[a-z]:\\/i.test(root)||typeof onMessage!=='function'||
       typeof onClose!=='function'||typeof key!=='string'||!/^sk-[A-Za-z0-9_-]{16,1021}$/.test(key)){
      close();
      return socket;
    }
    const system=path.join(root,'System32');
    const home=path.join(system,'WindowsPowerShell','v1.0');
    child=spawn(path.join(home,'powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',program],{
      cwd:system,windowsHide:true,shell:false,stdio:['pipe','pipe','ignore'],
      env:{SystemRoot:root,WINDIR:root,TEMP:process.env.TEMP,TMP:process.env.TMP,
        PATH:system,PSModulePath:path.join(home,'Modules')}
    });
    child.once('error',close);
    child.once('close',close);
    child.stdin.on('error',close);
    child.stdout.on('error',close);
    child.stdout.on('data',read);
    setup=setTimeout(close,20000);
    lifetime=setTimeout(close,190000);
    write(key,1024);
  }catch{close();}
  finally{key=undefined;}
  return socket;
}

module.exports={openSocket};
