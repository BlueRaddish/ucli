'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Duplex,PassThrough}=require('node:stream');
const {setImmediate:tick}=require('node:timers/promises');
const ssh=require('../extension/remoteTransport');
function processStub(){
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),killed:false,
    kill(){this.killed=true;this.stdin.destroy();this.stdout.destroy();}});
  return child;
}
function integer(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;}
function field(bytes){return Buffer.concat([integer(bytes.length),bytes]);}
function sftp(content,fault){
  const child=processStub(),ops=[];
  const data=Buffer.from(content);
  let filename,argv;
  const start=args=>{
    argv=args;
    child.stdin.on('data',buf=>{
      assert.equal(buf.readUInt32BE(0),buf.length-4);
      const type=buf[4],id=buf.readUInt32BE(5);
      ops.push(type);
      if(fault==='timeout')return;
      if(fault==='stream'){child.stdout.end();return;}
      function reply(type,...parts){
        const frame=field(Buffer.concat([Buffer.from([type]),integer(fault==='mismatch'&&type===102?id+1:id),...parts]));
        child.stdout.write(frame.subarray(0,3));
        queueMicrotask(()=>child.stdout.write(frame.subarray(3)));
      }
      if(fault==='oversize'){child.stdout.write(integer(65537));return;}
      if(type===1){assert.equal(id,3);reply(2);}
      else if(type===3){
        const size=buf.readUInt32BE(9);
        filename=buf.subarray(13,13+size).toString();
        assert.equal(buf.readUInt32BE(13+size),1); // read-only OPEN
        if(fault==='denied')reply(101,integer(3));
        else reply(102,field(Buffer.from('H')));
      }else if(type===5){
        const offset=buf.readUInt32BE(18),length=buf.readUInt32BE(22);
        assert.equal(length,16384);
        if(offset===data.length)reply(101,integer(1));
        else reply(103,field(data.subarray(offset,offset+length)));
      }else if(type===4)reply(101,integer(fault==='close'?4:0));
      else assert.fail('unexpected SFTP operation');
    });
    return child;
  };
  return {start,child,ops,get filename(){return filename;},get argv(){return argv;}};
}
test('direct SSH arguments pin host and disable profile commands, multiplexing and agent forwarding',()=>{
  for(const name of ['-test@host','-p22','a@-host','two words','a@b@c','host\n','host.local:2','host..local','user@host/path'])
    assert.throws(()=>ssh.argsFor(name,'terminal'),/host/);
  for(const port of ['0','65536','22:other','-1','1 2'])
    assert.throws(()=>ssh.argsFor('demo','tunnel',port),/port/);
  const terminal=ssh.argsFor('test@host.example','terminal');
  assert.deepEqual(terminal.slice(0,2),['-F','none']);
  for(const token of ['ControlPath=none','ForwardAgent=no','PermitLocalCommand=no','ClearAllForwardings=yes'])assert.ok(terminal.includes(token));
  assert.equal(terminal.at(-1),'test@host.example');
  const tunnel=ssh.argsFor('demo','tunnel',8080);
  assert.deepEqual(tunnel.slice(-3),['-W','127.0.0.1:8080','demo']);
  assert.ok(tunnel.includes('StrictHostKeyChecking=yes'));
});
test('read-only SFTP v3 reads fragmented responses and keeps remote paths outside arguments',async()=>{
  const text='hello ü'.repeat(6200),file='/projects/demo/notes with spaces.log';
  const fixture=sftp(text);
  assert.equal(await ssh.readText('test@host',file,fixture),text);
  assert.equal(fixture.filename,file);
  assert.deepEqual(fixture.argv.slice(-3),['-s','test@host','sftp']);
  assert.ok(!fixture.argv.includes(file));
  assert.deepEqual(fixture.ops,[1,3,5,5,5,5,5,4]);
  assert.ok(fixture.child.killed);
});
test('invalid paths, lost streams, timeouts, refusal, malformed packets and binary content never return partial results',async()=>{
  for(const file of ['relative','/a/../file','/a\nb','//share','/./a']){
    await assert.rejects(ssh.readText('demo',file,{start:()=>assert.fail()}),/absolute/);
  }
  for(const [fault,content,pattern] of [['timeout','',/close|premature/i],['stream','',/closed/],['mismatch','',/ID/],
    ['oversize','',/length/],['denied','',/unavailable/],['close','ok',/close/],['','a'.repeat(131073),/128 KiB/],
    ['',Buffer.from([0xff]),/UTF-8/],['','a\0b',/binary/]]){
    const fixture=sftp(content,fault);
    await assert.rejects(ssh.readText('demo','/abc',{start:fixture.start,timeout:100}),pattern);
    assert.ok(fixture.child.killed);
  }
});
function listener(conflict=false){
  const fixture={children:[]};
  const server=Object.assign(new EventEmitter(),{close(){fixture.closed=true;},listen(options,done){
    fixture.options=options;
    if(conflict)this.emit('error',Object.assign(new Error(),{code:'EADDRINUSE'}));
    else done();
  }});
  fixture.inspect=(remoteAddress='127.0.0.1')=>{
    const output=[];
    const socket=Object.assign(new Duplex({read(){},write(chunk,enc,next){output.push(chunk);next();}}),
      {remoteAddress,setTimeout(){},output});
    fixture.accept(socket);
    return socket;
  };
  fixture.listen=accept=>{fixture.accept=accept;return server;};
  fixture.start=args=>{const child=processStub();fixture.children.push({child,args});return child;};
  return fixture;
}
test('exclusive preview binds loopback only, passes bytes both ways, refuses outsiders and closes all streams',async()=>{
  const fake=listener();
  const stream=await ssh.forward('demo','3000','4111',fake);
  assert.equal(stream.url,'http://127.0.0.1:4111/');
  assert.deepEqual(fake.options,{host:'127.0.0.1',port:4111,exclusive:true});
  assert.equal(fake.inspect('192.0.2.2').destroyed,true);
  assert.equal(fake.children.length,0);
  const socket=fake.inspect();
  const {child,args}=fake.children[0];
  assert.deepEqual(args.slice(-3),['-W','127.0.0.1:3000','demo']);
  socket.push('request');
  child.stdout.write('response');
  await tick();
  assert.equal(child.stdin.read().toString(),'request');
  assert.equal(Buffer.concat(socket.output).toString(),'response');
  fake.inspect();
  assert.match(stream.state,/2 active/);
  stream.close();stream.close();
  assert.ok(socket.destroyed&&fake.closed&&fake.children.every(row=>row.child.killed));
});
test('occupied port, project switch and SSH failure fail closed',async()=>{
  const used=listener(true);
  await assert.rejects(ssh.forward('host',3000,4111,used),/already in use/);
  assert.equal(used.children.length,0);
  const failed=listener(),messages=[];
  const stream=await ssh.forward('host',3000,4111,{...failed,notify:m=>messages.push(m)});
  const socket=failed.inspect();
  failed.children[0].child.emit('error',new Error());
  assert.ok(socket.destroyed);
  assert.equal(messages.length,1);
  stream.close();
  const changed=listener();
  const stop=await ssh.forward('host',3000,4111,{...changed,ensure(){throw new Error('changed');}});
  assert.ok(changed.inspect().destroyed&&stop.closed);
  assert.equal(changed.children.length,0);
});
