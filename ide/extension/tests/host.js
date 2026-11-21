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
