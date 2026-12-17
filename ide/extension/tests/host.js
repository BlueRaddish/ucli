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
  // Only this disposable test driver redirects the local adapter. Never send to a user's daemon.
  const fromExtension=name=>{
    const file=path.join(extension.extensionPath,name).toLowerCase();
    const entries=Object.values(require.cache).filter(m=>m.filename.toLowerCase()===file);
    assert.equal(entries.length,1,'Expected one loaded '+name+' in the disposable extension');
    return entries[0];
  };
  const loaded=fromExtension('models-ollama.js');
  for(const moduleName of ['models-routes.js','models.js']){
    assert(fromExtension(moduleName).children.includes(loaded),moduleName+' uses the expected adapter');
  }
  const adapter=loaded.exports,fixture=require('./fixture-ollama');
  assert.equal(fixture.endpoint,'http://127.0.0.1:'+process.env.UCLI_IDE_QA_MODEL_PORT);
  Object.assign(adapter,fixture);
  const root=vscode.workspace.workspaceFolders[0].uri;
  const checks=[];
  if(process.env.UCLI_IDE_QA_RESTORE==='1'){
    const snapshot=api.snapshot();assert.equal(snapshot.messages.length,2);assert.match(snapshot.messages[0].text,/Review this code/);assert.equal(snapshot.draft,'Unsent follow-up survives restart');
    checks.push('Conversation and unsent draft restored in a fresh editor process');
    assert.deepEqual(snapshot.attempts.map(a=>a.state),['finished','finished','unknown']);
    assert.equal(snapshot.attempts[2].answer,'Partial result pending stop');
    assert.match(snapshot.attempts[2].events.join(' '),/Stop requested.*Outcome uncertain/);
    assert.match(snapshot.attempts[0].answer,/Complete ☕/);
    assert.equal(snapshot.modelConnected,false);
    checks.push('Completed and interrupted test attempts survive restart with their partial text and no automatic reconnection');
    const [primary,other]=api.projects.list();
    assert.equal(api.projects.current().id,primary.id);
    assert.equal(api.activity.unread(other.id),1);
    assert.equal(api.activity.list().find(e=>e.id==='archived').unread,false);
    assert.equal(api.control.info().running,false);
    const layout=api.layouts.store.list(primary.id)[0];
    assert.equal(layout?.name,'Build and preview');
    const loaded=api.layouts.last();
    assert(loaded&&loaded.layout.groups.some(g=>g.panes.some(p=>p.kind==='agent')),'automatic recovery checkpoint survived restart');
    const initialTerminalCount=vscode.window.terminals.length;
    const recovery=await api.layouts.apply(layout);
    fs.writeFileSync(path.join(proof,'recovery.json'),JSON.stringify({loaded,recovery},null,2));
    assert(recovery.skipped.length===1&&recovery.skipped[0].startsWith('Disconnected shell'),JSON.stringify(recovery));
    assert.equal(vscode.window.terminals.length,initialTerminalCount,'no automatic shell replay');
    assert(vscode.window.tabGroups.all.some(g=>g.tabs.some(t=>t.input?.uri?.fsPath===path.join(root.fsPath,'sample.py'))));
    assert.equal(vscode.window.tabGroups.all.length,3);
    assert.equal(api.snapshot().draft,'Unsent follow-up survives restart');
    checks.push('A saved three-group layout restores files, Agent and Web in a fresh process and reports a disconnected shell');
    const reopened=await api.layouts.apply(layout,{fresh:true});
    assert.deepEqual(reopened.skipped,[]);
    const created=vscode.window.terminals.length;
    assert.equal(created,initialTerminalCount+1);
    await api.layouts.apply(layout,{fresh:true});
    assert.equal(vscode.window.terminals.length,created);
    assert(!fs.existsSync(path.join(root.fsPath,'tasks','unwanted.txt')));
    assert.equal(fs.readFileSync(path.join(root.fsPath,'tasks','approved.txt'),'utf8').trim(),'UCLI_APPROVED');
    checks.push('An explicit fresh shell is reused on repeated restore and no stored project command runs');
    await api.projects.select(other.id);assert.equal(api.snapshot().draft,'Other project draft');
    await api.projects.select(primary.id);
    checks.push('Unread history, read receipts, project drafts and disabled local control survive a fresh process');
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
  let last='',tracked,qaShell,searching,ssh;
  for(let i=0;i<3600;i++){
    await wait(100);
    const control=path.join(proof,'control.json');if(!fs.existsSync(control))continue;
    let action;try{action=JSON.parse(fs.readFileSync(control,'utf8'));}catch{continue;}
    if(action.id===last)continue;last=action.id;
    try{
      if(action.command==='sshFixture'){
        assert.equal(process.env.UCLI_CHECK_SSH,'1');
        assert(['info','read','connected','copy','disconnect','preview','release'].includes(action.step));
        if(action.step==='info'){
          assert(!ssh);
          ssh=await require('./ssh_editor').start(vscode,fromExtension('remoteTransport.js').exports);
        }
        const snapshot=action.step==='info'?ssh.info:await ssh[action.step]();
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot}));continue;
      }
      if(action.command==='modelFixture'){
        for(const key of ['endpoint','catalog','inspect','stream'])assert.equal(adapter[key],fixture[key]);
        assert.equal(action.endpoint,adapter.endpoint);
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot:{endpoint:adapter.endpoint}}));continue;
      }
      if(action.command==='state'){}
      else if(action.command==='voiceWaiting'){
        const doc=await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root,'voice-target.txt'));
        const target=await vscode.window.showTextDocument(doc,{preview:false});
        target.selection=new vscode.Selection(0,0,0,6);
        await api.activity.record({id:'qa-voice-question',state:'waiting',source:'QA',title:'Confirm the blue branch',
          actor:'Reviewer',sessionId:'voice-session',turnId:'voice-turn',paneId:'voice-pane',projectId:api.projects.current().id});
      }else if(action.command==='voiceInsert'){
        const doc=vscode.workspace.textDocuments.find(d=>path.basename(d.fileName)==='voice-target.txt');
        assert(doc);
        for(let i=0;i<50&&doc.getText()!=='after target';i++)await wait(100);
        assert.equal(doc.getText(),'after target');assert(await doc.save());
      }else if(action.command==='voiceUnread'){
        assert.equal(api.activity.list().find(e=>e.id==='qa-voice-question')?.unread,true);
      }
      else if(action.command==='reopen'){await vscode.commands.executeCommand('workbench.action.closeActiveEditor');await api.openChat();}
      else if(action.command==='load'){await api.loadConversation(action.conversation);}
      else if(action.command==='sourceContext'){
        const selected=await vscode.window.showTextDocument(source,{preview:false,viewColumn:vscode.ViewColumn.One});selected.selection=new vscode.Selection(0,0,1,31);await api.openChat();await vscode.commands.executeCommand('ucli.addContext');
      }else if(action.command==='theme'){
        await vscode.workspace.getConfiguration('workbench').update('colorTheme',action.theme,vscode.ConfigurationTarget.Global);
      }else if(action.command==='shell'){
        const terminal=vscode.window.createTerminal({name:'QA project shell',shellPath:process.env.ComSpec,shellArgs:['/d','/q'],cwd:root.fsPath});
        qaShell=terminal;api.recordTerminal(terminal,'QA project shell',true);terminal.show();terminal.sendText('echo UCLI_QA_TERMINAL',true);
      }else if(action.command==='closeShell'){
        assert(Number.isInteger(await qaShell.processId),'QA shell started before requesting disposal');
        qaShell.dispose();
        for(let n=0;n<80&&vscode.window.terminals.includes(qaShell);n++)await wait(50);
        assert(!vscode.window.terminals.includes(qaShell),'the original QA shell closed');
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
        const result={notice:api.panes.snapshot().notice,activeGroup:vscode.window.tabGroups.activeTabGroup.viewColumn,threeGroups:groups.length===3,cliFirst:first?.input instanceof vscode.TabInputTerminal,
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
      }else if(action.command==='startBridge'){
        assert.equal(api.control.info().running,false);
        await api.projects.ready();
        const info=await api.control.start();
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot:info}));continue;
      }else if(action.command==='trackHooks'){
        const target=api.projects.current();
        const pane=api.snapshot().agents.find(s=>s.id===action.pane);
        assert(pane,'selected project owns hook pane');
        const opts=await api.activity.prepareClaude({projectId:target.id,paneId:pane.id,cwd:target.path});
        const hooks=JSON.parse(fs.readFileSync(opts.shellArgs[1],'utf8')).hooks;
        const sample={session_id:'qa-session',prompt_id:'qa-turn',cwd:target.path};
        async function emit(hook_event_name,extra={}){
          const {command,args}=hooks[hook_event_name][0].hooks[0];
          await new Promise((resolve,reject)=>{
            const child=require('node:child_process').spawn(command,args,{windowsHide:true,stdio:['pipe','ignore','pipe']});
            let err='';child.stderr.on('data',d=>{err+=d;});
            child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error('helper exited '+code+' '+err)));
            child.stdin.end(JSON.stringify({...sample,hook_event_name,...extra}));
          });
        }
        await api.projects.select(api.projects.list()[0].id);
        await api.openChat();await wait(350);
        const before=vscode.window.tabGroups.activeTabGroup.activeTab;
        await emit('UserPromptSubmit',{prompt:'sensitive QA prompt'});
        await emit('PostToolUse',{tool_name:'Edit',tool_use_id:'test-tool',tool_input:{file_path:path.join(target.path,'review.txt')}});
        for(let n=0;n<2;n++)await emit('Notification',{notification_type:'permission_prompt',message:'sensitive QA detail'});
        const events=api.activity.list();
        assert.equal(events.length,3);assert.equal(api.activity.unread(),1);
        assert.equal(api.activity.unread(target.id),1);
        assert.equal(events[1].file,'review.txt');
        assert(!JSON.stringify(events).includes('sensitive QA'));
        assert.equal(before,vscode.window.tabGroups.activeTabGroup.activeTab);
        assert.equal(api.snapshot().draft,'Unsent follow-up survives restart');
      }else if(action.command==='jumpToAlert'){
        await vscode.commands.executeCommand('ucli.nextUnread');
        for(let n=0;n<40&&vscode.window.activeTerminal!==tracked;n++)await wait(50);
        assert(tracked&&vscode.window.activeTerminal===tracked,'jump targeted exact sibling shell');
        assert.equal(api.activity.unread(),0);assert.equal(api.projects.current().id,action.target);
        await vscode.commands.executeCommand('ucli.inspectTask');
      }else if(action.command==='rememberShell'){
        const secondShell=()=>vscode.window.terminals.filter(t=>t.name==='CLI · UCLI').at(-1);
        for(let n=0;n<80;n++){
          const candidate=secondShell();
          if(candidate&&candidate===vscode.window.activeTerminal&&candidate.creationOptions.cwd===api.projects.current().path){tracked=candidate;break;}
          await wait(50);
        }
        assert(tracked,'second project shell became active in the exact folder');
        tracked.sendText('echo SIBLING> sibling-proof.txt',true);
        const siblingFile=path.join(api.projects.current().path,'sibling-proof.txt');
        for(let n=0;n<60&&!fs.existsSync(siblingFile);n++)await wait(50);
        assert.equal(fs.readFileSync(siblingFile,'utf8').trim(),'SIBLING');
        assert(!fs.existsSync(path.join(root.fsPath,'sibling-proof.txt')));
      }else if(action.command==='evidence'){
        for(let n=0;n<40&&vscode.window.activeTextEditor?.document.uri.fsPath!==path.join(api.projects.current().path,'review.txt');n++)await wait(50);
        assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath,path.join(api.projects.current().path,'review.txt'));
        await vscode.commands.executeCommand('ucli.inspectTask');
      }else if(action.command==='diffProof'){
        for(let n=0;n<60&&!(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff);n++)await wait(50);
        const input=vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        assert(input instanceof vscode.TabInputTextDiff,'Git diff tab opened, notice '+api.snapshot().notice);
        assert.equal(input.modified.fsPath,path.join(api.projects.current().path,'review.txt'));
      }else if(action.command==='closedAlert'){
        const p=api.projects.current();
        await api.activity.record({id:'archived',state:'result',source:'QA',title:'Stored result',paneId:action.pane,projectId:p.id});
        tracked.dispose();
        for(let n=0;n<60&&api.snapshot().agents.find(s=>s.id===action.pane)?.status!=='Terminal closed';n++)await wait(50);
        await api.openAlert('archived');
        assert.match(api.snapshot().notice,/Original terminal closed/);
        assert.equal(api.activity.unread(),0);
      }else if(action.command==='liveCommand'){
        const shellPath=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
        const script=path.join(vscode.env.appRoot,'out','vs','workbench','contrib','terminal','common','scripts','shellIntegration.ps1');
        assert(fs.existsSync(script));
        const t=vscode.window.createTerminal({name:'QA live output',shellPath,
          shellArgs:['-NoProfile','-NoLogo','-NoExit','-Command',". '"+script.replaceAll("'","''")+"'"],cwd:api.projects.current().path});
        const pane=api.recordTerminal(t,'QA live output',true);
        t.show();
        for(let n=0;n<90&&!t.shellIntegration;n++)await wait(100);
        assert(t.shellIntegration,'PowerShell integration ready');
        await api.tracker.start(t,api.projects.current().id,pane,"Write-Output (300 + 47)");
        let result;
        for(let n=0;n<70&&!result;n++){
          result=api.activity.list().find(e=>e.paneId===pane&&e.state==='result');await wait(100);
        }
        assert(result,'confirmed shell result '+JSON.stringify(api.activity.list().filter(e=>e.paneId===pane)));
        assert.match(api.tracker.get(result.turnId).output,/347/);
        assert(!JSON.stringify(api.activity.list()).includes('Write-Output'));
        await api.activity.markRead(result.id);
      }else if(action.command==='stopBridge'){
        await api.control.stop();
        vscode.window.terminals.find(t=>t.name==='QA live output')?.dispose();
        const [primary,other]=api.projects.list();
        await api.activity.record({id:'persisted',state:'waiting',source:'QA',title:'Pending after restart',paneId:action.pane,projectId:other.id});
        await api.projects.select(primary.id);await api.openChat();
      }else if(action.command==='saveWorkspace'){
        const layout=await api.layouts.capture();
        fs.writeFileSync(path.join(proof,'captured.json'),JSON.stringify(layout,null,2));
        const items=layout.groups.flatMap(g=>g.panes);
        for(const kind of ['cli','agent','web','file'])assert(items.some(p=>p.kind===kind),'missing '+kind+' in captured workspace');
        assert.equal(items.find(p=>p.kind==='web').url,action.url);
        assert.equal(items.find(p=>p.kind==='file').path,'sample.py');
        assert.equal(layout.groups.length,3);
        void vscode.commands.executeCommand('ucli.saveLayout');
      }else if(action.command==='checkWorkspace'){
        const owner=api.projects.current().id;
        for(let i=0;i<50&&!api.layouts.store.list(owner).length;i++)await wait(60);
        const saved=api.layouts.store.list(owner)[0];
        assert.equal(saved?.name,'Build and preview');
        const count=vscode.window.terminals.length;
        const result=await api.layouts.apply(saved);
        assert.deepEqual(result.skipped,[]);
        assert.equal(vscode.window.terminals.length,count);
        const after=await api.layouts.capture();
        assert.equal(after.groups.length,3);
        assert.equal(after.groups.flatMap(g=>g.panes).filter(p=>p.kind==='web').length,1);
      }else if(action.command==='phaseTwo'){
        const [primary,secondary]=api.projects.list();
        assert.equal(api.projects.current().id,primary.id);
        const items=await api.launchers.list();
        assert.equal(items.warning,'');assert.equal(items.items[0].name,'Project test');
        assert.equal(items.items[0].cwd,'tasks');
        assert(!fs.existsSync(path.join(root.fsPath,'tasks','unwanted.txt')));
        await vscode.commands.executeCommand('ucli.nextProject');
        assert.equal(api.projects.current().id,secondary.id);
        assert.equal(api.snapshot().draft,'Other project draft');
        assert.equal(api.layouts.store.list(secondary.id).length,0);
        await vscode.commands.executeCommand('ucli.previousProject');
        assert.equal(api.projects.current().id,primary.id);
        const waitPane=async (stage,valid)=>{
          for(let i=0;i<60;i++){
            const inv=api.navigationInventory();
            const pane=inv.panes.find(p=>p.projectId===primary.id&&p.id===inv.activePane);
            if(pane&&valid(pane))return pane.id;
            await wait(50);
          }
          const tab=vscode.window.tabGroups.activeTabGroup.activeTab;
          throw new Error('Pane focus did not settle: '+JSON.stringify({stage,tab:tab?.label,notice:api.snapshot().notice,...api.navigationInventory()}));
        };
        await api.openChat();
        const before=await waitPane('initial Agent',p=>p.kind==='agent');
        const order=api.navigationInventory().panes.filter(p=>p.projectId===primary.id);
        const prev=order[(order.findIndex(p=>p.id===before)+order.length-1)%order.length].id;
        assert.notEqual(prev,before);
        await vscode.commands.executeCommand('ucli.previousPane');
        await waitPane('previous pane',p=>p.id===prev);
        await vscode.commands.executeCommand('ucli.nextPane');
        await waitPane('next pane',p=>p.id===before);
        await api.projects.select(secondary.id);
        searching=vscode.commands.executeCommand('ucli.searchPrompts');
      }else if(action.command==='checkSearch'){
        await searching;
        assert.equal(api.projects.current().id,api.projects.list()[0].id);
        assert.equal(api.snapshot().draft,'Unsent follow-up survives restart');
        await wait(1000);
        const last=api.layouts.last();
        assert(last?.layout.groups.some(g=>g.panes.some(p=>p.kind==='agent')));
        fs.writeFileSync(path.join(proof,'checkpoint.json'),JSON.stringify(last,null,2));
        await vscode.commands.executeCommand('ucli.workspace');
        const selected=()=>vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType?.endsWith('ucli.workspace');
        for(let n=0;n<60&&!selected();n++)await wait(50);
        assert(selected(),'the workspace launcher is the active tab');
      }else if(action.command==='prepareLaunch'){
        // Use the bundled integration script in the isolated QA profile only.
        const config=vscode.workspace.getConfiguration('terminal.integrated');
        const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
        const script=path.join(vscode.env.appRoot,'out','vs','workbench','contrib','terminal','common','scripts','shellIntegration.ps1');
        await config.update('profiles.windows',{'QA PowerShell':{path:shell,args:['-NoProfile','-NoLogo','-NoExit','-Command',". '"+script.replaceAll("'","''")+"'"]}},vscode.ConfigurationTarget.Global);
        await config.update('defaultProfile.windows','QA PowerShell',vscode.ConfigurationTarget.Global);
        await wait(800);
        void vscode.commands.executeCommand('ucli.projectCommands');
      }else if(action.command==='verifyLaunch'){
        let result;
        for(let i=0;i<130&&!result;i++){
          result=api.activity.list().find(e=>e.state==='result'&&api.tracker.get(e.turnId)?.command==='Add-Content approved.txt UCLI_APPROVED');
          if(!result)await wait(100);
        }
        assert(result,'named project command exited successfully: '+api.snapshot().notice);
        assert.equal(result.projectId,api.projects.current().id);
        await api.activity.markRead(result.id);
        await vscode.workspace.getConfiguration('terminal.integrated').update('defaultProfile.windows','Command Prompt',vscode.ConfigurationTarget.Global);
      }else if(action.command==='endBrowserBridge'){await api.control.stop();
      }else if(action.command==='quietPair'){
        const projectId=api.projects.current().id;
        for(const id of ['one','two'])await api.activity.record({
          id:'quiet-check-'+id,paneId:'quiet-test',projectId,source:'QA',title:'Private deferred failure '+id,state:'failed'});
      }else if(action.command==='quietLog'){
        const current=()=>vscode.window.activeTextEditor?.document.getText()||'';
        for(let i=0;i<40&&!current().includes('Local activity counts');i++)await wait(100);
        assert(current().includes('Failures · 2')&&!current().includes('Private deferred failure'));
        await api.activity.markRead('quiet-check-one');
        await api.activity.markRead('quiet-check-two');
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      }else if(action.command==='clientTeam'){
        const exe=process.env.UCLI_CHECK_CLAUDE;
        assert(exe&&path.isAbsolute(exe)&&path.basename(exe).toLowerCase()==='claude.exe');
        const target=api.projects.current();
        const {test}=require(path.resolve(proof,'../../../ide/tests/check_claude.js'));
        const snapshot=await test(true,{exe,activity:api.activity,projectId:target.id});
        fs.writeFileSync(path.join(proof,'control-result.json'),JSON.stringify({id:last,ok:true,snapshot}));continue;
      }else if(action.command==='teamFixture'){
        const target=api.projects.current();
        const terminal=vscode.window.createTerminal({name:'QA team target',cwd:target.path});
        const paneId=api.recordTerminal(terminal,'QA team target',true);
        assert(paneId,'a live owned shell is required for this event fixture');
        const opts=await api.activity.prepareClaude({projectId:target.id,paneId,cwd:target.path,nativeTeam:true});
        const hooks=JSON.parse(fs.readFileSync(opts.shellArgs[1],'utf8')).hooks;
        const sample={session_id:'qa-native-team',prompt_id:'qa-team-turn',cwd:target.path,agent_id:'runner1',
          teammate_name:'reviewer',team_name:'qa-team',task_id:'42'};
        for(const hook_event_name of ['TaskCreated','PermissionRequest']){
          const {command,args}=hooks[hook_event_name][0].hooks[0];
          const event={...sample,hook_event_name,tool_name:'Read',permission_mode:'default',
            tool_input:{file_path:path.join(target.path,'sample.py'),content:'private fixture body'}};
          await new Promise((resolve,reject)=>{
            const child=require('node:child_process').spawn(command,args,{windowsHide:true,stdio:['pipe','ignore','ignore']});
            child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error('Team helper failed '+code)));
            child.stdin.end(JSON.stringify(event));
          });
        }
        const rows=api.activity.list().filter(e=>e.paneId===paneId);
        assert.equal(rows.filter(e=>e.native).length,2);
        assert(!JSON.stringify(rows).includes('private fixture body'));
        await vscode.commands.executeCommand('ucli.nativeTeam');
      }else if(action.command==='historyFixture'){
        const uri=vscode.Uri.file(path.join(root.fsPath,'qa-history.jsonl'));
        await vscode.window.showTextDocument(uri,{preview:false});
        void vscode.commands.executeCommand('ucli.externalSessions');
      }else if(action.command==='digestSource'){
        for(let i=0;i<50&&vscode.window.activeTextEditor?.document.uri.scheme!=='ucli-report';i++)await wait(100);
        const {selection,document}=vscode.window.activeTextEditor;
        assert.equal(document.uri.scheme,'ucli-report');
        assert.equal(document.getText(selection),document.lineAt(selection.start.line).text);
        assert.match(document.getText(selection),/^1\. .*Check the aqua branch/);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      }else if(action.command==='checkSchedule'){
        const currentText=()=>vscode.window.activeTextEditor?.document.getText()||'';
        for(let i=0;i<60&&!currentText().includes('Schedule ID');i++)await wait(100);
        const text=currentText(),report=vscode.window.activeTextEditor.document;
        assert.equal(report.uri.scheme,'ucli-report');
        assert.equal(report.isDirty,false);
        for(const piece of ['Host ·','Time zone ·','Next ·','Only local tasks','Manual run','Generation ·','Sources ·'])
          assert(text.includes(piece),'Missing schedule detail '+piece);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      }else if(action.command==='checkTranscript'){
        for(let i=0;i<50&&vscode.window.activeTextEditor?.document.uri.scheme!=='ucli-transcript';i++)await wait(100);
        const doc=vscode.window.activeTextEditor.document;
        assert.equal(doc.uri.scheme,'ucli-transcript');
        assert(doc.getText().includes('review the patch')&&doc.getText().includes('qa-history.jsonl')&&
          doc.getText().includes('qa-session')&&!doc.getText().includes('tool-secret'));
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      }else if(action.command==='liveFixture'){
        await api.liveSpeech(vscode.Uri.file(path.join(proof,'qa.wav')));
      }else if(action.command==='speechFixture'){
        await api.importSpeech(vscode.Uri.file(path.join(proof,'qa.wav')));
      }else if(action.command==='tool'){
        assert(['tools','assistant','reminders','notes','schedules','externalSessions','devices','connections','model','workflows','history','voice','browser','chat','remote','transfer','desktop','revokeDesktop','modelDiagnostics','quiet'].includes(action.name));
        if(action.name==='desktop')await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root.fsPath,'sample.py')));
        void vscode.commands.executeCommand('ucli.'+action.name);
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
