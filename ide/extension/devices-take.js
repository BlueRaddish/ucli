'use strict';

// A worker holds exactly one invited recording, only in RAM. This module has
// no storage, media devices, transcription, network destinations or playback.
const net=require('node:net');
const {randomBytes,randomUUID,createHash,timingSafeEqual}=require('node:crypto');
const lifetime=120000,pipeTimeout=10000,maxBytes=9600044;
const digest=value=>createHash('sha256').update(value).digest('hex');
const isHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const isId=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const validBytes=n=>Number.isSafeInteger(n)&&n>=46&&n<=maxBytes&&n%2===0;
function check(ok){
  if(!ok)throw new Error('Recording unavailable or changed. Request a new invitation.');
}

// Accept only the Recorder's exact PCM layout. Do not tolerate metadata,
// extra chunks, odd frames, masked high bits in tags or ambiguous lengths.
function canonical(b){
  return Buffer.isBuffer(b)&&validBytes(b.length)&&b.toString('latin1',0,4)==='RIFF'&&
    b.readUInt32LE(4)===b.length-8&&b.toString('latin1',8,16)==='WAVEfmt '&&
    b.readUInt32LE(16)===16&&b.readUInt16LE(20)===1&&b.readUInt16LE(22)===1&&
    b.readUInt32LE(24)===16000&&b.readUInt32LE(28)===32000&&
    b.readUInt16LE(32)===2&&b.readUInt16LE(34)===16&&
    b.toString('latin1',36,40)==='data'&&b.readUInt32LE(40)===b.length-44;
}

// The sender binds the random pipe address to the reviewed take. A stale
// receipt cannot be combined with another device, invitation or expiry.
const binding=(nonce,take)=>digest(JSON.stringify(['ucli-wav-v1',nonce,take.id,take.deviceId,take.until,take.bytes,take.digest]));
function address(id){
  check(isHash(id));
  if(process.platform==='win32')return '\\\\.\\pipe\\ucli-wav-'+id;
  if(process.platform==='linux')return '\0ucli-wav-'+id;
  throw new Error('Recording transfer requires a supported local pipe.');
}

function createTakes(clock=Date.now){
  let slot;
  function clear(entry){
    if(!entry||slot!==entry)return;
    slot=undefined;
    clearTimeout(entry.expiry);
    clearTimeout(entry.deadline);
    entry.request?.destroy();
    entry.peer?.destroy();
    if(entry.server?.listening)entry.server.close();
    entry.wav?.fill(0);
  }
  function expire(){
    if(!slot)return;
    const remaining=slot.take.until-clock();
    if(remaining<=0||remaining>lifetime)clear(slot);
  }
  function current(entry){
    expire();
    check(entry&&slot===entry);
  }
  function view(deviceId){
    expire();
    if(!slot||slot.server||deviceId!==undefined&&deviceId!==slot.take.deviceId)return;
    return {...slot.take};
  }
  function offer(deviceId){
    expire();
    check(isId(deviceId));
    if(slot)throw new Error('A recording is already pending. Cancel or wait for it to expire.');
    const entry=slot={take:{id:randomUUID(),deviceId,until:clock()+lifetime,state:'open'}};
    entry.expiry=setTimeout(()=>clear(entry),lifetime);
    entry.expiry.unref();
    return {...entry.take};
  }
  function cancel(id){
    current(slot);
    check(id===slot.take.id);
    clear(slot);
    return {ok:true};
  }
  function revoke(deviceId){
    if(slot?.take.deviceId===deviceId)clear(slot);
  }
  function stop(){clear(slot);}

  // Called under the engine's serialization lock. Never hold that lock while
  // waiting for an upload, so revoke, forget, cancel and stop still work.
  function reserve(deviceId,id,req){
    const entry=slot;
    current(entry);
    const take=entry.take;
    check(take.deviceId===deviceId&&take.id===id&&take.state==='open');
    const length=req.headers['content-length'];
    const bytes=Number(length);
    if(!validBytes(bytes)||String(bytes)!==length){
      clear(entry);
      const error=new Error('Invalid recording size.');
      error.statusCode=413;
      throw error;
    }
    take.state='receiving';
    entry.request=req;
    entry.deadline=setTimeout(()=>clear(entry),6000);
    entry.deadline.unref();
    return async function receive(){
      try{
        current(entry);
        const wav=entry.wav=Buffer.alloc(bytes);
        let offset=0;
        for await(const chunk of req.iterator({destroyOnReturn:false})){
          current(entry);
          check(Buffer.isBuffer(chunk)&&offset+chunk.length<=bytes);
          chunk.copy(wav,offset);
          if(offset<44&&offset+chunk.length>=44)check(canonical(wav));
          offset+=chunk.length;
        }
        current(entry);
        check(req.complete&&offset===bytes&&canonical(wav));
        const hash=digest(wav);
        current(entry);
        clearTimeout(entry.deadline);
        entry.request=undefined;
        Object.assign(take,{bytes,digest:hash,state:'ready'});
        return {ok:true};
      }catch(error){
        // Preserve a valid HTTP error response for malformed complete bodies.
        entry.request=undefined;
        clear(entry);
        throw error;
      }
    };
  }

  async function collect({id,deviceId,digest:expected}){
    const entry=slot;
    current(entry);
    const take=entry.take;
    check(!entry.server&&take.state==='ready'&&id===take.id&&deviceId===take.deviceId&&expected===take.digest);
    const nonce=randomBytes(32).toString('hex'),pipeId=binding(nonce,take);
    const server=entry.server=net.createServer(socket=>{
      if(slot!==entry||entry.peer)return socket.destroy();
      entry.peer=socket;
      server.close();
      const auth=Buffer.alloc(32);
      let offset=0;
      socket.on('error',()=>clear(entry));
      socket.once('close',()=>clear(entry));
      socket.on('data',chunk=>{
        expire();
        if(slot!==entry||offset+chunk.length>auth.length)return clear(entry);
        offset+=chunk.copy(auth,offset);
        if(offset!==auth.length)return;
        if(!timingSafeEqual(auth,Buffer.from(nonce,'hex')))return clear(entry);
        socket.end(entry.wav,()=>{
          // All bytes are handed to the OS. Release the slot even if the
          // reader has not yet sent its final close notification.
          entry.peer=undefined;
          clear(entry);
          socket.setTimeout(1000,()=>socket.destroy());
        });
      });
    });
    server.maxConnections=1;
    entry.deadline=setTimeout(()=>clear(entry),Math.min(pipeTimeout,take.until-clock()));
    entry.deadline.unref();
    try{
      await new Promise((resolve,reject)=>{
        server.on('error',()=>{clear(entry);reject(new Error('Local recording pipe failed.'));});
        server.once('close',()=>reject(new Error('Local recording pipe expired.')));
        server.listen(address(pipeId),resolve);
      });
      current(entry);
      return {pipeId,nonce,bytes:take.bytes};
    }catch(error){clear(entry);throw error;}
  }
  return {view,offer,cancel,reserve,collect,revoke,stop,expire};
}

async function receiveTake(receipt,take){
  const {pipeId,nonce,bytes}=receipt||{};
  check(isHash(nonce)&&isHash(pipeId)&&validBytes(bytes)&&take?.state==='ready'&&
    isId(take.id)&&isId(take.deviceId)&&isHash(take.digest)&&bytes===take.bytes&&
    Number.isSafeInteger(take.until)&&take.until>Date.now()&&take.until-Date.now()<=lifetime&&
    pipeId===binding(nonce,take));
  const {until,digest:expected}=take;
  const socket=net.createConnection(address(pipeId));
  const deadline=setTimeout(()=>socket.destroy(new Error('Recording transfer expired.')),Math.min(pipeTimeout,until-Date.now()));
  const wav=Buffer.alloc(bytes);
  let offset=0;
  try{
    socket.write(Buffer.from(nonce,'hex'));
    for await(const chunk of socket){
      check(offset+chunk.length<=bytes&&Date.now()<until);
      offset+=chunk.copy(wav,offset);
    }
    check(offset===bytes&&canonical(wav)&&digest(wav)===expected&&Date.now()<until);
    return wav;
  }catch{
    wav.fill(0);
    throw new Error('Recording transfer failed or expired. Request a new invitation.');
  }finally{clearTimeout(deadline);socket.destroy();}
}

module.exports={createTakes,receiveTake,canonical};
