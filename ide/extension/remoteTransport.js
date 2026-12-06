'use strict';
// Only direct OpenSSH destinations. No project or profile command strings,
// command-line aliases, shell interpolation or existing control sockets.
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {access}=require('node:fs/promises');
const {pipeline}=require('node:stream');
const binary=process.platform==='win32'?path.join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe'):'/usr/bin/ssh';
const validHost=host=>typeof host==='string'&&host.length<=286&&
  /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,31}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host)&&
  !host.includes('..')&&!host.endsWith('.')&&!host.includes('.-');
const validPort=(v,min=1)=>/^\d{1,5}$/.test(String(v))&&Number(v)>=min&&Number(v)<=65535;
function argsFor(host,mode,port){
  if(!validHost(host))throw new Error('Enter a direct host name or user@host without options or spaces.');
  const args=['-F','none','-o','ForwardAgent=no','-o','ForwardX11=no','-o','ControlMaster=no','-o','ControlPath=none',
    '-o','PermitLocalCommand=no','-o','UpdateHostKeys=no','-o','ClearAllForwardings=yes','-o','ConnectTimeout=12'];
  if(mode==='terminal')return [...args,'-o','StrictHostKeyChecking=ask',host];
  args.push('-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2');
  if(mode==='read')return [...args,'-s',host,'sftp'];
  if(mode==='tunnel'&&validPort(port))return [...args,'-W','127.0.0.1:'+Number(port),host];
  throw new Error('Invalid SSH operation or port.');
}
async function available(){
  try{await access(binary);}catch{throw new Error('System OpenSSH is unavailable.');}
}
function launch(args){
  return spawn(binary,args,{shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
}
function u32(value){
  const buf=Buffer.alloc(4);buf.writeUInt32BE(value);return buf;
}
function string(bytes){return Buffer.concat([u32(bytes.length),bytes]);}
function payload(frame){
  if(frame.length<9||frame.readUInt32BE(5)!==frame.length-9)throw new Error('Malformed SFTP response.');
  return frame.subarray(9);
}
function decode(bytes){
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch{throw new Error('Select UTF-8 text.');}
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text))
    throw new Error('Unsupported binary data or control characters.');
  return text;
}
const validPath=file=>typeof file==='string'&&file.startsWith('/')&&Buffer.byteLength(file)<=1024&&
  !/[\p{Cc}\p{Cf}]/u.test(file)&&file.slice(1).split('/').every(s=>s&&s!=='.'&&s!=='..');
// Minimal SFTP v3 reader. One bounded request at a time. The path is an
// encoded protocol field, never shell syntax or an sftp batch command.
async function readText(host,file,{start=launch,timeout=30000,signal}={}){
  if(!validPath(file))throw new Error('Choose an absolute remote file path with no dot segments.');
  signal?.throwIfAborted();
  const proc=start(argsFor(host,'read'));
  const stop=()=>{proc.stdout.destroy();proc.stdin.destroy();proc.kill();};
  const timer=setTimeout(stop,timeout);
  proc.on('error',stop);proc.stdin.on('error',stop);
  signal?.addEventListener('abort',stop,{once:true});
  const stream=proc.stdout[Symbol.asyncIterator]();
  let pending=Buffer.alloc(0),id=0;
  async function request(type,...fields){
    const packet=Buffer.concat([Buffer.from([type]),...(type===1?[]:[u32(++id)]),...fields]);
    proc.stdin.write(string(packet));
    while(true){
      if(pending.length>=4){
        const length=pending.readUInt32BE();
        if(length<5||length>65536)throw new Error('Invalid SFTP packet length.');
        if(pending.length>=4+length){
          const frame=pending.subarray(4,4+length);
          pending=pending.subarray(4+length);
          if(type===1){
            if(frame[0]!==2||frame.readUInt32BE(1)!==3)throw new Error('SFTP version 3 is required.');
          }else if(frame.readUInt32BE(1)!==id)throw new Error('Unexpected SFTP response ID.');
          return frame;
        }
      }
      const {done,value}=await stream.next();
      if(done)throw new Error('SFTP closed. Check the host key, key authentication and subsystem support.');
      if(pending.length+value.length>65540)throw new Error('SFTP response too large.');
      pending=Buffer.concat([pending,value]);
    }
  }
  try{
    await request(1,u32(3));
    const opened=await request(3,string(Buffer.from(file)),u32(1),u32(0)); // OPEN, read only, no attributes
    if(opened[0]!==102)throw new Error('Remote file unavailable. Check its path and permissions.');
    const handle=payload(opened);
    if(!handle.length||handle.length>256)throw new Error('Invalid SFTP handle.');
    const chunks=[];
    let offset=0;
    for(let i=0;i<128;i++){
      const frame=await request(5,string(handle),u32(0),u32(offset),u32(16384));
      if(frame[0]===101&&frame.length>=9&&frame.readUInt32BE(5)===1){
        const closed=await request(4,string(handle));
        if(closed[0]!==101||closed.length<9||closed.readUInt32BE(5)!==0)throw new Error('SFTP close failed.');
        return decode(Buffer.concat(chunks));
      }
      if(frame[0]!==103)throw new Error('SFTP read failed.');
      const chunk=payload(frame);
      if(!chunk.length||chunk.length>16384)throw new Error('Invalid SFTP data length.');
      offset+=chunk.length;
      if(offset>128*1024)throw new Error('Select a text file up to 128 KiB.');
      chunks.push(chunk);
    }
    throw new Error('Too many partial SFTP responses.');
  }finally{
    clearTimeout(timer);signal?.removeEventListener('abort',stop);stop();
  }
}
// Own the listener before opening a browser. A failing ssh child cannot
// silently redirect a preview to an unrelated service already on that port.
async function forward(host,remote,local,{start=launch,listen=net.createServer,ensure=()=>{},notify=()=>{}}={}){
  const args=argsFor(host,'tunnel',remote);
  if(!validPort(local,1024))throw new Error('Choose a local port from 1024 to 65535.');
  const peers=new Set();
  let closed=false,failed=false;
  const server=listen(socket=>{
    if(closed||failed||socket.remoteAddress!=='127.0.0.1'||peers.size>=12){socket.destroy();return;}
    let child;
    try{ensure();child=start(args);}catch{socket.destroy();close();return;}
    function release(){
      if(!peers.delete(release))return;
      socket.destroy();child.kill();
    }
    function failure(){
      if(!closed&&!failed){failed=true;notify('SSH forward failed. Check the host key, authentication and remote development port.');}
      release();
    }
    peers.add(release);
    child.once('error',failure);
    child.once('close',code=>{if(code)failure();else release();});
    socket.once('close',release);
    socket.setTimeout(120000,release);
    pipeline(socket,child.stdin,err=>{if(err)release();});
    pipeline(child.stdout,socket,err=>{if(err)release();});
  });
  function close(){
    if(closed)return;
    closed=true;
    server.close();
    for(const release of peers)release();
  }
  await new Promise((resolve,reject)=>{
    server.once('error',err=>{
      if(server.listening)close();
      reject(new Error(err.code==='EADDRINUSE'?'Port already in use. Choose another local port.':'Could not start the loopback listener.'));
    });
    server.listen({host:'127.0.0.1',port:Number(local),exclusive:true},resolve);
  });
  return {url:'http://127.0.0.1:'+Number(local)+'/',close,get closed(){return closed;},
    get state(){return closed?'Closed':failed?'Forwarding error':peers.size+' active streams · remote readiness unknown';}};
}
module.exports={binary,validHost,validPort,validPath,available,argsFor,readText,forward,decode};
