'use strict';
// Loaded exclusively by the disposable desktop driver. Keep the editor's
// SSH workflow intact, substituting only local transport launch parameters.
const assert=require('node:assert/strict');
const path=require('node:path');
const net=require('node:net');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
async function until(fn){
  for(let i=0;i<150;i++){
    const match=fn();if(match)return match;
    await delay(75);
  }
  throw Error('Timed out waiting for the SSH editor route.');
}
async function bind(port){
  const probe=net.createServer();
  probe.listen({host:'127.0.0.1',port,exclusive:true});
  await once(probe,'listening');
  const actual=probe.address().port;
  await new Promise(done=>probe.close(done));
  return actual;
}
async function start(vscode,transport){
  const proof=process.env.UCLI_IDE_QA_DIR;
  assert.equal(process.env.UCLI_CHECK_SSH,'1');
  assert.match(path.basename(proof),/^qa-\d{8}T\d{6}$/);
  const {run}=require(path.resolve(proof,'../../../ide/tests/check_ssh.js'));
  const original={...transport};
  const ready=Promise.withResolvers(),done=Promise.withResolvers();
  const task=run(async fixture=>{
    const {host,appPort,remoteFile,start,stats,contents}=fixture;
    const fs=require('node:fs/promises');
    for(const file of ['status.json','run-0002/receipt.json','run-0002/result.txt']){
      const bytes=await fs.readFile(path.join(proof,'offline-job',file));
      assert(bytes.length>0&&bytes.length<16384);
      fixture.snapshots.set('/qa/'+file,bytes);
    }
    const port=await bind(0);
    let stream,tab,docCopy,connections=0;
    const tabs=()=>vscode.window.tabGroups.all.flatMap(group=>group.tabs);
    const existing=new Set(tabs());
    transport.argsFor=(target,mode)=>{
      assert.equal(target,host);assert.equal(mode,'terminal');
      return fixture.terminalArgs();
    };
    transport.readText=(target,file,options)=>{
      assert.equal(target,host);assert(fixture.snapshots.has(file));
      return original.readText(target,file,{...options,start});
    };
    transport.forward=async(target,remote,local,options)=>{
      assert.equal(target,host);assert.equal(+remote,appPort);assert.equal(+local,port);
      stream=await original.forward(target,remote,local,{...options,start});
      return stream;
    };
    const timeout=setTimeout(()=>done.reject(Error('SSH editor deadline.')),52000);
    try{
      ready.resolve({
        info:{host,appPort,port,remoteFile},
        async read(){
          const doc=await until(()=>{
            const d=vscode.window.activeTextEditor?.document;
            return d?.isUntitled&&d.getText()===contents.toString('utf8')&&d;
          });
          assert.equal(doc.languageId,'plaintext');
          assert.equal(stats.opens,1);assert.equal(stats.closes,1);
          docCopy=doc;
          return {reads:stats.reads};
        },
        async connected(){
          const name='SSH agent · '+host;
          const live=await until(()=>stats.banners===connections+1&&vscode.window.terminals.find(t=>t.name===name&&!t.exitStatus));
          assert.equal(stats.exec,0);
          connections++;
          return {connections,name:live.name};
        },
        async copy(){
          await until(()=>vscode.window.activeTextEditor?.document===docCopy);
          assert.equal(stats.opens,1);
          await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
          return {copies:stats.opens};
        },
        async disconnect(){
          const live=vscode.window.terminals.find(t=>t.name==='SSH agent · '+host&&!t.exitStatus);
          assert(live);
          fixture.endShell();
          await until(()=>!vscode.window.terminals.includes(live));
          return {connections,exec:stats.exec};
        },
        async preview(){
          tab=await until(()=>stream&&!stream.closed&&stats.requests>0&&
            tabs().find(t=>!existing.has(t)&&!t.input&&t.label.includes('UCLI SSH preview')));
          return {page:tab.label,requests:stats.requests,verified:stats.verified};
        },
        async release(){
          assert(tab&&stream&&!stream.closed);
          assert(await vscode.window.tabGroups.close(tab));
          await until(()=>stream.closed);
          await bind(port);
          done.resolve();
          await task;
          assert.equal(stats.exec,0);
          assert.equal(stats.opens,4);assert.equal(stats.closes,4);
          return {...stats,released:true};
        }
      });
      await done.promise;
    }finally{
      clearTimeout(timeout);stream?.close();Object.assign(transport,original);
    }
  });
  task.catch(error=>ready.reject(error));
  return ready.promise;
}
module.exports={start};
