'use strict';
// Tests never import the production transport directly. Replace its single
// destination in memory, assert the resulting child program is loopback-only,
// and pass generated synthetic bytes over a disposable local WebSocket.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomBytes}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const vm=require('node:vm');
const windows={skip:process.platform!=='win32',timeout:25000};
const route='/v1/realtime?model=gpt-realtime-2.1';
const target='wss://api.openai.com'+route;
const source=fs.readFileSync(path.join(__dirname,'../extension/realtime-transport.js'),'utf8');
const fakeKey=()=> 'sk-synthetic-'+randomBytes(24).toString('hex');

function adapted(port,launch,runtime=process,timer=setTimeout){
  assert(Number.isInteger(port)&&port>=1024&&port<=65535);
  assert.equal(source.split(target).length,2);
  const copy=source.replace(target,'ws://127.0.0.1:'+port+route);
  assert(!copy.includes('api.openai.com'));
  const api={};
  const load=vm.runInThisContext('(function(require,module,process,setTimeout){'+copy+'\n})');
  load(id=>id==='node:child_process'?{spawn:launch}:require(id),api,runtime,timer);
  return api.exports.openSocket;
}
function serverFrame(payload,opcode=1,last=true){
  const bytes=Buffer.isBuffer(payload)?payload:Buffer.from(JSON.stringify(payload));
  const header=Buffer.alloc(bytes.length<126?2:bytes.length<=65535?4:10);
  header[0]=(last?128:0)|opcode;
  if(header.length===2)header[1]=bytes.length;
  else if(header.length===4){header[1]=126;header.writeUInt16BE(bytes.length,2);}
  else{header[1]=127;header.writeBigUInt64BE(BigInt(bytes.length),2);}
  return Buffer.concat([header,bytes]);
}
function observeClient(socket,events){
  let pending=Buffer.alloc(0);
  socket.on('data',chunk=>{
    pending=Buffer.concat([pending,chunk]);
    while(pending.length>=2){
      const length=pending[1]&127;
      const offset=length===127?10:length===126?4:2;
      if(pending.length<offset+4)return;
      const count=offset===10?Number(pending.readBigUInt64BE(2)):offset===4?pending.readUInt16BE(2):length;
      const end=offset+4+count;
      if(end>pending.length)return;
      const data=pending.subarray(offset+4,end);
      const mask=pending.subarray(offset,offset+4);
      const opcode=pending[0]&15;
      assert(pending[1]&128);
      for(let i=0;i<count;i++)data[i]^=mask[i%4];
      pending=pending.subarray(end);
      if(opcode===1)events.push(JSON.parse(data.toString('utf8')));
    }
  });
}
async function until(test,caption){
  const deadline=Date.now()+12000;
  while(!test()){
    if(Date.now()>deadline)throw new Error('Timed out waiting for '+caption);
    await delay(20);
  }
}

async function fixture(t,mode='open'){
  const clients=new Set(),requests=[],received=[],sent=[],closed=[];
  let peer,child,options,transport,port,session;
  const states=[];
  const key=fakeKey();
  const server=http.createServer((req,res)=>{
    requests.push(req.url);
    res.writeHead(404);res.end();
  });
  server.on('connection',socket=>{
    clients.add(socket);
    socket.once('close',()=>clients.delete(socket));
    socket.on('error',()=>{});
  });
  server.on('upgrade',(req,socket)=>{
    requests.push(req.url);
    assert.equal(req.headers.host,'127.0.0.1:'+port);
    assert(req.headers.authorization==='Bearer '+key,'synthetic bearer arrived at the single endpoint');
    assert.equal(req.headers.cookie,undefined);
    assert.equal(req.headers['proxy-authorization'],undefined);
    peer=socket;
    if(mode==='stall')return;
    if(mode==='redirect'){
      socket.end('HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:'+port+
        '/unexpected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept=createHash('sha1').update(req.headers['sec-websocket-key']+
      '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+
      accept+'\r\n\r\n');
    observeClient(socket,received);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  port=server.address().port;
  t.after(async()=>{
    session?.close();
    transport?.close();
    if(child&&child.exitCode===null&&child.signalCode===null)child.kill();
    for(const socket of clients)socket.destroy();
    await new Promise(resolve=>server.close(resolve));
  });
  const openSocket=adapted(port,(file,args,opts)=>{
    assert(args.at(-1).includes('ws://127.0.0.1:'+port+route));
    assert(!args.at(-1).includes('api.openai.com'));
    assert(!JSON.stringify([file,args,opts]).includes(key));
    options=opts;
    return child=spawn(file,args,opts);
  });
  if(mode==='session'){
    const {createSession}=require('../extension/realtime-session');
    session=createSession({key,openSocket:args=>transport=openSocket(args),onState:value=>states.push(value)});
    assert(session.start());
  }else transport=openSocket({key,onMessage:event=>sent.push(event),onClose:(...args)=>closed.push(args)});
  assert(child&&options?.windowsHide&&!options.shell);
  assert.deepEqual(options.stdio,['pipe','pipe','ignore']);
  assert(!transport.send({type:'session.update'}));
  await until(()=>peer||closed.length,'loopback handshake');
  assert(peer,'Windows helper closed before the loopback handshake');
  return {transport,peer,child,requests,received,sent,closed,session,states};
}

test('Windows helper streams fragmented UTF-8 JSON both ways and explicit closure is terminal',windows,async t=>{
  const {transport,peer,requests,received,sent,closed}=await fixture(t);
  assert.deepEqual(requests,[route]);
  const event={type:'session.created',session:{id:'synthetic ☕'}};
  const bytes=Buffer.from(JSON.stringify(event));
  const index=bytes.indexOf(Buffer.from('☕'))+1;
  peer.write(Buffer.concat([serverFrame(bytes.subarray(0,index),1,false),serverFrame(bytes.subarray(index),0),
    serverFrame({type:'session.updated'})]));
  await until(()=>sent.length===2||closed.length,'server events');
  assert.deepEqual(sent,[event,{type:'session.updated'}]);
  const update={type:'session.update',session:{instructions:'literal $(not-a-command) ☕\nnew line'}};
  const append={type:'input_audio_buffer.append',audio:'A'.repeat(6400)};
  assert(transport.send(update));
  assert(transport.send(append));
  await until(()=>received.length===2,'client events');
  assert.deepEqual(received,[update,append]);
  transport.close();transport.close();
  await until(()=>closed.length,'terminal callback');
  assert.deepEqual(closed,[[]]);
  assert(!transport.send(update));
});

test('Windows helper rejects redirect without contacting the target or replaying authentication',windows,async t=>{
  const {requests,closed,sent}=await fixture(t,'redirect');
  await until(()=>closed.length,'rejected redirect');
  assert.deepEqual(requests,[route]);
  assert.deepEqual(sent,[]);
  assert.deepEqual(closed,[[]]);
});

test('manual session binds the real Windows transport for one synthetic PCM turn and verified text reply',windows,async t=>{
  const {session,states,peer,received,requests}=await fixture(t,'session');
  let sequence=0;
  const emit=(type,content)=>peer.write(serverFrame({type,event_id:'event_'+ ++sequence,...content}));
  const model={id:'session_example',type:'realtime',model:'gpt-realtime-2.1'};
  assert.equal(received.length,0);
  emit('session.created',{session:model});
  await until(()=>received.length,'session configuration');
  assert.equal(received[0].type,'session.update');
  const settings=received[0].session;
  assert.equal(settings.audio.input.turn_detection,null);
  assert.deepEqual(settings.tools,[]);
  emit('session.updated',{session:{...model,...settings}});
  await until(()=>states.at(-1).stage==='ready','review-ready session');
  assert(session.begin());
  assert(session.audio(Buffer.alloc(3200)));
  await until(()=>received.length===2,'first synthetic audio frame');
  assert.equal(received.at(-1).type,'input_audio_buffer.append');
  assert(session.finish());
  await until(()=>received.at(-1).type==='input_audio_buffer.commit','explicit commit');
  assert.equal(received.length,4);
  assert(received.slice(1,-1).every(e=>e.type==='input_audio_buffer.append'&&
    Buffer.from(e.audio,'base64').equals(Buffer.alloc(2400))));
  emit('input_audio_buffer.committed',{item_id:'input_1',previous_item_id:null});
  await until(()=>received.at(-1).type==='response.create','single response request');
  const response={...received.at(-1).response,id:'response_1',conversation_id:'conversation_1',
    status:'in_progress',output:[]};
  assert.deepEqual(response.output_modalities,['text']);
  assert.equal(response.max_output_tokens,256);
  emit('response.created',{response});
  const text='Offline fixture ☕';
  const ids={response_id:response.id,output_index:0,item_id:'output_1',content_index:0};
  emit('response.output_text.delta',{...ids,delta:text});
  emit('response.output_text.done',{...ids,text});
  const output=[{id:'output_1',type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text}]}];
  emit('response.done',{response:{...response,status:'completed',output}});
  await until(()=>states.at(-1).stage==='ready'&&states.at(-1).answer===text,'completed text');
  assert.equal(received.filter(e=>e.type==='response.create').length,1);
  assert.deepEqual(requests,[route]);
  session.close();
  assert.equal(states.at(-1).stage,'closed');
  assert.equal(states.at(-1).answer,'');
});

for(const mode of ['open','stall'])test('Windows helper exits on editor pipe EOF during '+mode,windows,async t=>{
  const {child,closed,requests}=await fixture(t,mode);
  const started=Date.now();
  child.stdin.end();
  await until(()=>closed.length,'EOF shutdown');
  assert(Date.now()-started<5000,'EOF shutdown must preempt the normal session deadline');
  assert.deepEqual(requests,[route]);
  assert.deepEqual(closed,[[]]);
});

for(const mode of ['binary','oversize'])test('Windows helper drops '+mode+' server messages before JSON delivery',windows,async t=>{
  const {peer,closed,sent}=await fixture(t);
  peer.write(mode==='binary'?serverFrame({type:'session.created'},2):serverFrame(Buffer.alloc(1048577,32)));
  await until(()=>closed.length,'malformed server message');
  assert.deepEqual(sent,[]);
  assert.deepEqual(closed,[[]]);
});

function packet(value){
  const payload=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));
  const size=Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  return Buffer.concat([size,payload]);
}
function localAdapter({key=fakeKey(),receive,platform='win32'}={}){
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),exitCode:null,
    kill(){this.killed=true;}});
  const frames=[],sent=[],closed=[],launches=[],timers=[];
  child.stdin.on('data',chunk=>frames.push(Buffer.from(chunk)));
  const runtime={platform,env:{SystemRoot:'C:\\Windows',TEMP:'C:\\Temp',TMP:'C:\\Temp',
    OPENAI_API_KEY:'not-forwarded',HTTPS_PROXY:'not-forwarded',PSModulePath:'not-forwarded',PATH:'not-forwarded'}};
  const open=adapted(49152,(...args)=>{launches.push(args);return child;},runtime,
    (fire,ms)=>{timers.push({fire,ms});return 0;});
  const socket=open({key,onMessage:event=>{sent.push(event);return receive?.(event);},
    onClose:(...args)=>closed.push(args)});
  return {socket,key,frames,launches,child,sent,closed,timers};
}

test('only stdin carries the synthetic key and event frames; the helper uses no ambient proxy, PATH or account',async()=>{
  const {socket,key,frames,launches,child,sent,closed}=localAdapter();
  assert.equal(launches.length,1);
  const args=JSON.stringify(launches);
  assert(!args.includes(key)&&!args.includes('not-forwarded'));
  assert.match(args,/AllowAutoRedirect=false/);
  assert.match(args,/request\.Proxy=null/);
  assert.match(args,/ws\.Options\.Proxy=null/);
  assert.deepEqual(frames,[packet(Buffer.from(key))]);
  const first={type:'session.created',session:{id:'opaque ☕'}};
  const parts=packet(first);
  for(const byte of parts)child.stdout.write(Buffer.of(byte));
  assert.deepEqual(sent,[first]);
  const event={type:'session.update',session:{instructions:'private synthetic message'}};
  assert(socket.send(event));
  assert(!args.includes(event.session.instructions));
  assert.deepEqual(frames[1],packet(event));
  child.emit('error',new Error('private error'));
  child.emit('close',1);
  socket.close();
  await delay(0);
  assert.deepEqual(closed,[[]]);
  assert(child.killed);
});

test('untrusted key shapes or unsupported hosts close asynchronously before spawning a helper',async()=>{
  for(const options of [{platform:'linux'},{key:'bad'},{key:fakeKey()+'\nX-Debug: no'},{key:'sk-'+'x'.repeat(1022)}]){
    const {socket,closed,launches}=localAdapter(options);
    assert.equal(launches.length,0);
    assert.equal(closed.length,0);
    assert(!socket.send({type:'session.update'}));
    await delay(0);
    assert.deepEqual(closed,[[]]);
  }
});

test('invalid or unbounded helper output and duplicate session creation all terminate once',async()=>{
  const opened=packet({type:'session.created'});
  const huge=Buffer.alloc(4);huge.writeUInt32LE(1048577);
  for(const frame of [Buffer.alloc(4),huge,packet(Buffer.of(255)),packet(Buffer.from('{')),
    packet([]),packet({type:123}),packet({type:'bad\nkey'}),opened]){
    const {child,closed,sent}=localAdapter();
    child.stdout.write(Buffer.concat([opened,frame,packet({type:'after.close'})]));
    await delay(0);
    assert.deepEqual(sent,[{type:'session.created'}]);
    assert.deepEqual(closed,[[]]);
    assert(child.killed);
  }
});

test('expired deadlines, callback errors and oversized sends cannot leave a child or writable session',async()=>{
  for(const mode of ['setup','session','overLimit','backlog','listener']){
    const {child,closed,socket,timers}=localAdapter({receive:()=>{if(mode==='listener')throw new Error('private');}});
    if(mode==='setup')timers.find(t=>t.ms===20000).fire();
    else{
      child.stdout.write(packet({type:'session.created'}));
      if(mode==='session')timers.find(t=>t.ms===190000).fire();
      if(mode==='overLimit')assert(!socket.send({type:'session.update',extra:'a'.repeat(131072)}));
      if(mode==='backlog'){
        child.stdin.cork();
        const large={type:'input_audio_buffer.append',audio:'A'.repeat(120000)};
        for(let i=0;i<8;i++)assert(socket.send(large));
        assert(!socket.send(large));
      }
    }
    await delay(0);
    assert(!socket.send({type:'session.update'}));
    assert(child.killed);
    assert.deepEqual(closed,[[]]);
  }
});
