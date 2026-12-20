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
    assert.ok(/^(?:[a-z0-9 .-]+|job\/(?:status\.json|run-0001\/(?:receipt\.json|result\.txt)))$/.test(name)&&!name.includes('..'));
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
    const {parseStatus,related,parseReceipt,verifyResult}=require('../extension/workerStatus');
    const cli=path.resolve(__dirname,'../../worker/cli.js');
    const run=async(...args)=>{
      const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)(
        process.execPath,[cli,...args],{env,cwd,windowsHide:true,timeout:15000});
      return JSON.parse(stdout);
    };
    const job=path.join(cwd,'job'),input=path.join(cwd,'synthetic.txt');
    await fs.writeFile(input,'UCLI offline SFTP fixture.',{flag:'wx'});
    const init=await run('init',job,'--input',input,'--mode','local');
    const ready=parseStatus(await read('job/status.json'),init.jobId);
    assert.equal(ready.status,'ready');
    const plan=await run('review',job);
    assert.equal(plan.text,'UCLI offline SFTP fixture.');
    assert.equal(plan.job.mode,'local');
    await run('run',job,'--approve',plan.approval);
    const completed=parseStatus(await read('job/status.json'),ready.id);
    assert.equal(completed.status,'finished');
    const raw=await read(related('/job/status.json',completed.receipt).slice(1));
    const receipt=JSON.parse(raw),bound=parseReceipt(raw,completed);
    const output=await read(related('/job/status.json',completed.result).slice(1));
    verifyResult(output,bound);
    assert.throws(()=>verifyResult(output+'changed',bound),/differs/);
    assert.equal(receipt.jobId,init.jobId);
    assert.equal(receipt.occurrence,1);
    assert.equal(receipt.resultSha256,require('node:crypto').createHash('sha256').update(output).digest('hex'));
    console.log('PASS · Separate worker process · SFTP status, exact receipt and result match');
  }finally{
    assert.equal(path.dirname(cwd),temp);
    assert.match(path.basename(cwd),/^ucli-sftp-[a-zA-Z0-9]+$/);
    for(const name of fixtures.keys())await fs.rm(path.join(cwd,name),{force:true});
    await fs.rm(path.join(cwd,'synthetic.txt'),{force:true});
    await fs.rm(path.join(cwd,'job'),{recursive:true,force:true});
    await fs.rmdir(cwd);
  }
  console.log('PASS · Git for Windows SFTP · exact 128 KiB UTF-8 read, oversized, missing and binary refusals · fixtures intact and removed');
}
check().catch(error=>{console.error(error);process.exitCode=1;});
