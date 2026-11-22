'use strict';
const vscode=require('vscode');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
if(process.env.UCLI_IDE_QA_DIR)fs.writeFileSync(path.join(process.env.UCLI_IDE_QA_DIR,'test-module-loaded.json'),JSON.stringify({loaded:true}));

async function run(){
  const proof=process.env.UCLI_IDE_QA_DIR;
  assert(proof,'Isolated QA directory is required.');
  fs.writeFileSync(path.join(proof,'test-started.json'),JSON.stringify({stage:'run entered'}));
  const extension=vscode.extensions.getExtension('blueraddish.ucli-ide');assert(extension,'extension discovered');
  const api=await extension.activate();
  const root=vscode.workspace.workspaceFolders[0].uri;
  const checks=[];
  if(process.env.UCLI_IDE_QA_RESTORE==='1'){
    const snapshot=api.snapshot();assert.equal(snapshot.messages.length,2);assert.match(snapshot.messages[0].text,/Review this code/);assert.equal(snapshot.draft,'Unsent follow-up survives restart');
    checks.push('Conversation and unsent draft restored in a fresh editor process');
    fs.writeFileSync(path.join(proof,'restore.json'),JSON.stringify({checks,snapshot}));return;
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const source=await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root,'sample.py'));
  const editor=await vscode.window.showTextDocument(source,{preview:false,viewColumn:vscode.ViewColumn.One});
  const edit=new vscode.WorkspaceEdit();edit.replace(source.uri,new vscode.Range(0,0,source.lineCount,0),'def greeting():\n    return "UCLI verified save"\n');
  assert(await vscode.workspace.applyEdit(edit));assert(await source.save());
  assert.match(Buffer.from(await vscode.workspace.fs.readFile(source.uri)).toString(),/UCLI verified save/);
  checks.push('Native code editor applied and saved a real file');
  await vscode.commands.executeCommand('ucli.roadmap');
  let preview=false;
  for(let i=0;i<50&&!preview;i++){await wait(100);preview=vscode.window.tabGroups.all.flatMap(g=>g.tabs).some(t=>t.input instanceof vscode.TabInputWebview&&t.input.viewType.includes('markdown'));}
  fs.writeFileSync(path.join(proof,'tabs.json'),JSON.stringify(vscode.window.tabGroups.all.flatMap(g=>g.tabs).map(t=>({label:t.label,type:t.input?.constructor?.name,viewType:t.input?.viewType}))));
  assert(preview,'rendered Markdown preview opened');
  checks.push('Checklist opened using the native Markdown preview');
  await vscode.window.showTextDocument(source,{preview:false,viewColumn:vscode.ViewColumn.One});
  await vscode.commands.executeCommand('ucli.chat');
  await vscode.commands.executeCommand('workbench.view.extension.ucli');
  fs.writeFileSync(path.join(proof,'ready.json'),JSON.stringify({checks}));
  let last='';
  for(let i=0;i<2400;i++){
    await wait(100);
    const control=path.join(proof,'control.json');if(!fs.existsSync(control))continue;
    let action;try{action=JSON.parse(fs.readFileSync(control,'utf8'));}catch{continue;}
    if(action.id===last)continue;last=action.id;
    try{
      if(action.command==='state'){}
      else if(action.command==='reopen'){await vscode.commands.executeCommand('workbench.action.closeActiveEditor');await api.openChat();}
      else if(action.command==='load'){await api.loadConversation(action.conversation);}
      else if(action.command==='sourceContext'){
        const selected=await vscode.window.showTextDocument(source,{preview:false,viewColumn:vscode.ViewColumn.One});selected.selection=new vscode.Selection(0,0,1,31);await api.openChat();await vscode.commands.executeCommand('ucli.addContext');
      }else if(action.command==='theme'){
        await vscode.workspace.getConfiguration('workbench').update('colorTheme',action.theme,vscode.ConfigurationTarget.Global);
      }else if(action.command==='shell'){
        const terminal=vscode.window.createTerminal({name:'QA project shell',shellPath:process.env.ComSpec,shellArgs:['/d','/q'],cwd:root.fsPath});
        api.recordTerminal(terminal,'QA project shell',true);terminal.show();terminal.sendText('echo UCLI_QA_TERMINAL',true);
      }else if(action.command==='closeShell'){
        for(const terminal of vscode.window.terminals)if(terminal.name==='QA project shell')terminal.dispose();await wait(500);
      }else if(action.command==='workspace'){
        await vscode.commands.executeCommand('ucli.workspace');
      }else if(action.command==='maximize'){
        await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');await wait(250);
      }else if(action.command==='cliProof'){
        let terminal;
        for(let i=0;i<50&&!terminal;i++){terminal=vscode.window.terminals.filter(t=>t.name==='CLI · UCLI').at(-1);if(!terminal)await wait(100);}
        assert(terminal,'CLI pane terminal exists');
        const filename=action.recovery?'cli-recovery-proof.txt':'cli-proof.txt';
        terminal.sendText('echo UCLI_CLI_PANE > '+filename,true);
        const proofFile=path.join(root.fsPath,filename);
        for(let i=0;i<100&&!fs.existsSync(proofFile);i++)await wait(100);
        assert(fs.existsSync(proofFile),'real shell command completed');
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot:{cliInEditor:vscode.window.tabGroups.all.some(g=>g.tabs.some(t=>t.input instanceof vscode.TabInputTerminal))}}));continue;
      }else if(action.command==='layoutState'||action.command==='repeatLayout'){
        if(action.command==='repeatLayout')await vscode.commands.executeCommand('ucli.openPaneLayout');
        for(let i=0;i<50&&api.panes.snapshot().layoutBusy;i++)await wait(100);
        await wait(200);
        const groups=vscode.window.tabGroups.all.slice().sort((a,b)=>a.viewColumn-b.viewColumn);
        const first=groups[0]?.activeTab,middle=groups[1]?.activeTab,lastTab=groups[2]?.activeTab;
        const terminal=vscode.window.terminals.filter(t=>t.name==='CLI · UCLI').at(-1);
        const result={activeGroup:vscode.window.tabGroups.activeTabGroup.viewColumn,threeGroups:groups.length===3,cliFirst:first?.input instanceof vscode.TabInputTerminal,
          agentMiddle:middle?.input instanceof vscode.TabInputWebview&&middle.input.viewType.includes('ucli.chat'),
          browserLast:lastTab?.label==='UCLI browser proof',
          terminalCount:vscode.window.terminals.length,cliPID:terminal?await terminal.processId:null,
          groups:groups.map(g=>({column:g.viewColumn,tabs:g.tabs.map(t=>({label:t.label,type:t.input?.constructor?.name,viewType:t.input?.viewType,active:t.isActive}))}))};
        fs.writeFileSync(path.join(proof,'layout-state.json'),JSON.stringify(result,null,2));
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot:result}));continue;
      }else if(action.command==='settledCLI'){
        const terminals=vscode.window.terminals.filter(t=>t.name==='CLI · UCLI');
        const details=await Promise.all(terminals.map(async t=>{const pid=await t.processId;let alive;try{process.kill(pid,0);alive=true;}catch(error){alive=error.code==='ESRCH'?false:'unknown';}return {pid,alive,exit:t.exitStatus};}));
        const result={cachedCount:terminals.length,liveCount:details.filter(t=>t.alive===true).length,unknownCount:details.filter(t=>t.alive==='unknown').length,terminals:details,tabs:vscode.window.tabGroups.all.flatMap(g=>g.tabs).filter(t=>t.input instanceof vscode.TabInputTerminal).length};
        fs.writeFileSync(path.join(proof,'terminal-recovery.json'),JSON.stringify(result));
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot:result}));continue;
      }else if(action.command==='closeLayoutPanes'){
        const cliTab=vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputTerminal&&t.label==='CLI · UCLI');
        assert(cliTab,'the exact CLI editor tab exists');await vscode.window.tabGroups.close(cliTab);
        const browser=vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.label==='UCLI browser proof');
        assert(browser,'the exact test browser tab exists');await vscode.window.tabGroups.close(browser);
        await wait(250);
        fs.writeFileSync(path.join(proof,'terminal-close-state.json'),JSON.stringify(await Promise.all(vscode.window.terminals.map(async t=>{const pid=await t.processId;let alive;try{process.kill(pid,0);alive=true;}catch(error){alive=error.code==='ESRCH'?false:'unknown';}return {name:t.name,pid,alive,exit:t.exitStatus};})),null,2));
      }else if(action.command==='stopCLI'){
        const terminal=vscode.window.terminals.filter(t=>t.name==='CLI · UCLI').at(-1);
        assert(terminal,'the exact CLI exists before stopping its shell');terminal.sendText('exit',true);
        const pid=await terminal.processId;let exited=false;
        for(let i=0;i<100&&!exited;i++){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')exited=true;else throw error;}if(!exited)await wait(100);}
        assert(exited,'the exact owned shell process has exited');
      }else if(action.command==='recreateLayout'){
        await api.panes.openLayout(action.url);
      }else if(action.command==='done'){
        const snapshot=api.snapshot();assert.equal(snapshot.messages.length,2);assert.equal(snapshot.draft,'Unsent follow-up survives restart');
        fs.writeFileSync(path.join(proof,'host.json'),JSON.stringify({checks,snapshot},null,2));
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot}));return;
      }else throw new Error('Unknown QA action');
      fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot:api.snapshot()}));
    }catch(error){fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:false,error:String(error)}));}
  }
  throw new Error('IDE QA controller timed out.');
}
module.exports={run:async()=>{try{await run();}catch(error){if(process.env.UCLI_IDE_QA_DIR)fs.writeFileSync(path.join(process.env.UCLI_IDE_QA_DIR,'host-failure.txt'),String(error.stack||error));throw error;}}};
