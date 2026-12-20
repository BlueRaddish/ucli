'use strict';
// Opt in with node ide/tests/check_ssh.js after staging ssh2@1.16.0 in
// .build/ssh-qa/node_modules. This file also runs from .build/ssh-qa.
// No agent, interactive login, existing host keys, remote shell or jobs.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createRequire}=require('node:module');
const {spawn,spawnSync}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const net=require('node:net');
const http=require('node:http');
const transport=require('../../ide/extension/remoteTransport');

const stage=path.resolve(__dirname,'../../.build/ssh-qa');
const local=createRequire(path.join(stage,'check_ssh.js'));
const manifest=local.resolve('ssh2/package.json');
assert.equal(manifest,path.join(stage,'node_modules','ssh2','package.json'));
assert.equal(local(manifest).version,'1.16.0');
const {Server,utils}=local('ssh2');
const {STATUS_CODE:status,OPEN_MODE:mode}=utils.sftp;
const loop='127.0.0.1',username='ucli_qa',host=username+'@'+loop;
const remoteFile='/only/mock project/notes (1).txt';
const contents=Buffer.from('Synthetic workspace\n'+'context ☕\n'.repeat(2048));
const banner='UCLI synthetic session only';
async function listen(server,port=0){
  server.listen(port,loop);
  await once(server,'listening');
  assert.equal(server.address().address,loop);
  return server.address().port;
}
async function close(server){
  if(!server?.listening)return;
  await new Promise(resolve=>server.close(resolve));
}
async function until(fn){
  for(let i=0;i<100;i++){
    if(fn())return;
    await delay(40);
  }
  throw new Error('Timed out waiting for SSH cleanup.');
}

async function run(editorCallback=undefined){
  assert(editorCallback===undefined||typeof editorCallback==='function');
  assert.equal(process.platform,'win32','Requires Windows system OpenSSH');
  await transport.available();
  assert.equal(transport.binary,path.join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe'));
  const hostKey=utils.generateKeyPairSync('ed25519'),userKey=utils.generateKeyPairSync('ed25519');
  const approved=utils.parseKey(userKey.public);
  const stats={verified:0,opens:0,reads:0,closes:0,requests:0,forwards:0,banners:0,exec:0};
  const snapshots=new Map([[remoteFile,contents]]);
  const clients=new Set(),children=new Set(),sockets=new Set(),faults=[];
  let tunnel,sshPort,appPort,hold,probe,activeShell;
  const app=http.createServer((req,res)=>{
    if(editorCallback&&req.method==='GET'&&req.url==='/'&&req.socket.remoteAddress===loop){
      ++stats.requests;
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Connection':'close'});
      return res.end('<!doctype html><title>UCLI SSH preview</title><body>Only this isolated app answered.</body>');
    }
    if(req.method!=='GET'||req.url!=='/proof'||req.socket.remoteAddress!==loop){
      res.writeHead(403);return res.end();
    }
    ++stats.requests;
    res.setHeader('Connection','close');
    res.end('Only this isolated app answered.');
  });
  const ssh=new Server({hostKeys:[hostKey.private]},(client,info)=>{
    clients.add(client);
    client.on('error',()=>{});
    client.once('close',()=>clients.delete(client));
    if(info.ip!==loop)return client.end();
    let signed=false;
    client.on('authentication',ctx=>{
      if(ctx.method!=='publickey'||ctx.username!==username||ctx.key.algo!==approved.type||
         !approved.getPublicSSH().equals(ctx.key.data))return ctx.reject(['publickey']);
      if(ctx.signature){
        if(approved.verify(ctx.blob,ctx.signature,ctx.hashAlgo)!==true)return ctx.reject();
        signed=true;
      }
      ctx.accept();
    });
    client.on('ready',()=>{
      if(!signed){faults.push('missing signature');return client.end();}
      ++stats.verified;
      client.on('session',accept=>{
        const session=accept();
        session.on('error',()=>{});
        session.on('exec',(_,reject)=>{++stats.exec;reject();});
        session.on('shell',allow=>{
          const channel=allow();
          channel.on('error',()=>{});
          ++stats.banners;
          channel.write(banner+'\n');
          if(editorCallback){
            activeShell=channel;
            channel.once('close',()=>{if(activeShell===channel)activeShell=undefined;});
            return;
          }
          channel.exit(0);
          channel.end();
        });
        session.on('sftp',allow=>{
          const sftp=allow(),handle=Buffer.from('only');
          let open=false,selected;
          sftp.on('error',()=>{});
          sftp.on('OPEN',(id,file,flags)=>{
            if(open||!snapshots.has(file)||flags!==mode.READ)return sftp.status(id,status.PERMISSION_DENIED);
            ++stats.opens;
            selected=snapshots.get(file);
            open=true;
            sftp.handle(id,handle);
          });
          sftp.on('READ',(id,key,offset,length)=>{
            if(!open||!key.equals(handle)||!Number.isSafeInteger(offset)||offset<0||length>16384)
              return sftp.status(id,status.PERMISSION_DENIED);
            if(offset>=selected.length)return sftp.status(id,status.EOF);
            ++stats.reads;
            sftp.data(id,selected.subarray(offset,offset+Math.min(length,7001)));
          });
          sftp.on('CLOSE',(id,key)=>{
            if(!open||!key.equals(handle))return sftp.status(id,status.FAILURE);
            open=false;
            ++stats.closes;
            sftp.status(id,status.OK);
          });
        });
      });
      client.on('tcpip',(allow,reject,info)=>{
        if(info.destIP!==loop||info.destPort!==appPort){faults.push('wrong destination');return reject();}
        ++stats.forwards;
        const channel=allow();
        const socket=net.connect({host:loop,port:appPort});
        sockets.add(socket);
        socket.once('close',()=>sockets.delete(socket));
        channel.on('error',()=>socket.destroy());
        socket.on('error',()=>channel.destroy());
        channel.once('close',()=>socket.destroy());
        channel.pipe(socket).pipe(channel);
      });
    });
  });
  const dir=await fs.mkdtemp(path.join(stage,'fixture-'));
  const key=path.join(dir,'identity'),known=path.join(dir,'known_hosts');
  let expire;
  const deadline=new Promise((_,reject)=>{expire=reject;});
  const timeout=setTimeout(()=>{
    faults.push('deadline');
    for(const child of children)child.kill();
    for(const client of clients)client.end();
    tunnel?.close();
    if(editorCallback)expire(new Error('Editor SSH check exceeded 65 seconds'));
  },editorCallback?65000:30000);
  function isolatedArgs(args){
    const expected=['read','terminal','tunnel'].map(mode=>transport.argsFor(host,mode,appPort));
    assert(expected.some(row=>JSON.stringify(row)===JSON.stringify(args)));
    assert.equal(args[0],'-F');assert.equal(args[1],'none');
    assert.equal(ssh.address()?.port,sshPort);
    const settings=['BatchMode=yes','StrictHostKeyChecking=yes','IdentitiesOnly=yes','IdentityAgent=none',
      'AddKeysToAgent=no','PreferredAuthentications=publickey','PasswordAuthentication=no','KbdInteractiveAuthentication=no',
      'HostbasedAuthentication=no','CertificateFile=none','GlobalKnownHostsFile=none',
      'UserKnownHostsFile="'+known.replaceAll('\\','/')+'"','ProxyCommand=none','VerifyHostKeyDNS=no',
      'CanonicalizeHostname=no','NumberOfPasswordPrompts=0','ConnectTimeout=4'];
    return [...args.slice(0,2),'-p',String(sshPort),'-i',key,...settings.flatMap(value=>['-o',value]),...args.slice(2)];
  }
  function start(args){
    const argv=isolatedArgs(args);
    const root=process.env.SystemRoot;
    const child=spawn(transport.binary,argv,{cwd:dir,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],
      env:{SystemRoot:root,WINDIR:root,PATH:path.join(root,'System32'),TEMP:dir,TMP:dir,
        HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,ProgramData:dir,SSH_ASKPASS_REQUIRE:'never'}});
    children.add(child);
    child.once('close',()=>children.delete(child));
    child.stderr.on('data',data=>{
      const text=data.toString().toLowerCase();
      for(const label of ['host key verification failed','permission denied','bad configuration option',
        'bad permissions','no such identity','unprotected private key','connection refused','connection timed out'])
        if(text.includes(label))faults.push(label);
    });
    return child;
  }
  try{
    // Windows ignores mode 0600. Restrict only this new empty directory,
    // before creating the identity. Use its owner SID without resolving names.
    const root=process.env.SystemRoot;
    const ps=path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const locked=spawnSync(ps,['-NoProfile','-NonInteractive','-Command',String.raw`
      $ErrorActionPreference='Stop'
      $folder=[Environment]::CurrentDirectory
      if([IO.Path]::GetFileName($folder) -notmatch '^fixture-[a-zA-Z0-9]+$' -or
         [IO.Directory]::GetFileSystemEntries($folder).Length -ne 0){exit 2}
      $acl=[IO.Directory]::GetAccessControl($folder)
      $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier])
      $acl.SetAccessRuleProtection($true,$false)
      $rule=[Security.AccessControl.FileSystemAccessRule]::new($owner,'FullControl','ObjectInherit,ContainerInherit','None','Allow')
      $acl.SetAccessRule($rule)
      [IO.Directory]::SetAccessControl($folder,$acl)
    `],{cwd:dir,windowsHide:true,shell:false,timeout:5000,stdio:'ignore',
      env:{SystemRoot:root,WINDIR:root,PATH:path.join(root,'System32'),TEMP:dir,TMP:dir}});
    assert.equal(locked.status,0,'Could not protect the isolated key directory');
    appPort=await listen(app);
    sshPort=await listen(ssh);
    const trust=publicKey=>'['+loop+']:'+sshPort+' '+publicKey.trim()+'\n';
    if(editorCallback){
      await fs.writeFile(key,userKey.private,{mode:0o600,flag:'wx'});
      await fs.writeFile(known,trust(hostKey.public),{mode:0o600,flag:'wx'});
      await Promise.race([editorCallback({host,sshPort,appPort,start,remoteFile,contents,stats,snapshots,
        terminalArgs:()=>['-T',...isolatedArgs(transport.argsFor(host,'terminal'))],
        endShell(){
          assert(activeShell);
          activeShell.exit(0);activeShell.end();activeShell=undefined;
        }}),deadline]);
      assert.equal(stats.exec,0);
      assert.deepEqual(faults,[]);
      return;
    }
    await fs.writeFile(key,utils.generateKeyPairSync('ed25519').private,{mode:0o600,flag:'wx'});
    await fs.writeFile(known,trust(userKey.public),{mode:0o600,flag:'wx'});
    await assert.rejects(transport.readText(host,remoteFile,{start,timeout:5000}),/SFTP closed/);
    await until(()=>!children.size);
    assert.equal(stats.verified,0);
    assert(faults.includes('host key verification failed'));
    faults.length=0;
    console.log('PASS unknown host key rejected before authentication');
    await fs.writeFile(known,trust(hostKey.public));
    await assert.rejects(transport.readText(host,remoteFile,{start,timeout:5000}),/SFTP closed/);
    await until(()=>!children.size);
    assert.equal(stats.verified,0);
    assert(faults.includes('permission denied'));
    faults.length=0;
    console.log('PASS unrelated synthetic client identity rejected');
    await fs.writeFile(key,userKey.private);
    const expected=contents.toString('utf8');
    assert.equal(await transport.readText(host,remoteFile,{start,timeout:5000}),expected);
    await assert.rejects(transport.readText(host,'/denied',{start,timeout:5000}),/unavailable/);
    assert.equal(stats.opens,1);assert(stats.reads>1);assert.equal(stats.closes,1);
    console.log('PASS authenticated SFTP v3 read-only UTF-8 chunks and denied path');
    for(let i=0;i<2;i++){
      const proc=start(transport.argsFor(host,'terminal'));
      let text='';
      proc.stdout.on('data',chunk=>text+=chunk.toString('utf8'));
      const closed=once(proc,'close');
      proc.stdin.end();
      assert.equal((await closed)[0],0);
      assert.equal(text.trim(),banner);
    }
    assert.equal(stats.banners,2);
    assert.equal(stats.exec,0);
    console.log('PASS terminal banner and reconnect without remote program execution');
    probe=net.createServer();
    const port=await listen(probe);
    await close(probe);
    tunnel=await transport.forward(host,appPort,port,{start,notify:()=>faults.push('forward failed')});
    assert.equal(tunnel.url,'http://'+loop+':'+port+'/');
    const body=await new Promise((resolve,reject)=>{
      const req=http.get({host:loop,port,path:'/proof',agent:false},res=>{
        let text='';
        res.on('error',reject);
        res.on('data',chunk=>text+=chunk);
        res.on('end',()=>resolve([res.statusCode,text]));
      });
      req.on('error',reject);
      req.setTimeout(7000,()=>req.destroy(new Error('HTTP forward timed out.')));
    });
    assert.deepEqual(body,[200,'Only this isolated app answered.']);
    await until(()=>!children.size);
    assert.equal(stats.forwards,1);assert.equal(stats.requests,1);
    assert.equal(stats.verified,5);
    assert.deepEqual(faults,[]);
    // Keep a second authenticated stream open when the owner closes the
    // listener. Neither the backing OpenSSH process nor its peers may linger.
    hold=net.connect({host:loop,port});
    hold.on('error',()=>{});
    await until(()=>stats.forwards===2&&children.size===1&&sockets.size===1);
    tunnel.close();tunnel.close();
    assert(tunnel.closed);
    await until(()=>hold.destroyed&&!sockets.size&&!children.size&&!clients.size);
    assert.equal(stats.verified,6);
    assert.equal(stats.requests,1);
    assert.equal(stats.exec,0);
    assert.deepEqual(faults,[]);
    await listen(probe,port);
    await close(probe);
    console.log('PASS authenticated OpenSSH -W HTTP request and listener release');
    console.log(JSON.stringify(stats));
  }catch(error){
    if(faults.length)console.error('Fixture diagnostics',faults);
    throw error;
  }finally{
    clearTimeout(timeout);
    try{
      tunnel?.close();
      hold?.destroy();
      for(const child of children)child.kill();
      for(const socket of sockets)socket.destroy();
      for(const client of clients)client.end();
      app.closeAllConnections();
      await close(probe);
      await close(app);
      await new Promise(resolve=>ssh.close(resolve));
      await until(()=>!children.size);
    }finally{
      for(const file of [key,known])await fs.rm(file,{force:true});
      await fs.rmdir(dir);
    }
  }
}

module.exports={run};
if(require.main===module)run().catch(error=>{console.error(error.message);process.exitCode=1;});
