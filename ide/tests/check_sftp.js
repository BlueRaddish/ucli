'use strict';
// Optional Windows integration: node ide/tests/check_sftp.js
// Exercise the production reader over pipes to a local read-only SFTP v3
// subsystem. No SSH transport, authentication, network or test host.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {spawn}=require('node:child_process');
const {readText}=require('../extension/remoteTransport');

async function check(){
  assert.equal(process.platform,'win32','Requires Git for Windows.');
  const usr=path.join(process.env.ProgramFiles,'Git','usr');
  const exe=path.join(usr,'lib','ssh','sftp-server.exe');
  await fs.access(exe);
  const temp=await fs.realpath(os.tmpdir());
  assert.match(temp,/^[A-Za-z]:\\/,'Requires a local temporary directory.');
  const cwd=await fs.mkdtemp(path.join(temp,'ucli-sftp-'));
  const posix=cwd.replaceAll('\\','/').replace(/^([A-Za-z]):/,(_,letter)=>'/'+letter.toLowerCase());
  const valid='x'.repeat(16383)+'✓\r\n'+'z'.repeat(128*1024-16388);
  const fixtures=new Map([['multiframe text.log',Buffer.from(valid)],['oversized.txt',Buffer.alloc(128*1024+1,97)],
    ['binary.txt',Buffer.from([0,255])]]);
  const root=process.env.SystemRoot;
  const env={SystemRoot:root,WINDIR:root,PATH:[path.join(usr,'bin'),path.join(root,'System32')].join(';'),
    HOME:cwd,USERPROFILE:cwd,TEMP:cwd,TMP:cwd,LANG:'C.UTF-8'};
  async function read(name){
    assert.equal(path.basename(name),name);
    let child,closed,spawnError;
    const start=args=>{
      assert.deepEqual(args.slice(-3),['-s','fixture.invalid','sftp']);
      child=spawn(exe,['-R','-p','open,read,close'],{cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
      child.once('error',error=>{spawnError=error;});
      closed=new Promise(resolve=>child.once('close',resolve));
      return child;
    };
    try{return await readText('fixture.invalid',posix+'/'+name,{start,timeout:10000});}
    finally{
      if(child)await closed;
      if(spawnError)throw spawnError;
    }
  }
  try{
    for(const [name,bytes] of fixtures)await fs.writeFile(path.join(cwd,name),bytes,{flag:'wx'});
    assert.equal(Buffer.byteLength(valid),128*1024);
    assert.equal(await read('multiframe text.log'),valid);
    await assert.rejects(read('oversized.txt'),/up to 128 KiB/);
    await assert.rejects(read('missing.txt'),/Remote file unavailable/);
    await assert.rejects(read('binary.txt'),/UTF-8/);
    assert.deepEqual((await fs.readdir(cwd)).sort(),[...fixtures.keys()].sort());
    for(const [name,bytes] of fixtures)assert.deepEqual(await fs.readFile(path.join(cwd,name)),bytes);
  }finally{
    assert.equal(path.dirname(cwd),temp);
    assert.match(path.basename(cwd),/^ucli-sftp-[a-zA-Z0-9]+$/);
    for(const name of fixtures.keys())await fs.rm(path.join(cwd,name),{force:true});
    await fs.rmdir(cwd);
  }
  console.log('PASS · Git for Windows SFTP · exact 128 KiB UTF-8 read, oversized, missing and binary refusals · fixtures intact and removed');
}
check().catch(error=>{console.error(error);process.exitCode=1;});
