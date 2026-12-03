'use strict';
const vscode=require('vscode');

function webAddress(value){
  const text=String(value??'').trim();
  if(!text||text==='about:blank')return 'about:blank';
  let candidate=text;
  if(!/^[a-z][a-z0-9+.-]*:/i.test(text))candidate=(/^(localhost|127\.|\[::1\])([:/]|$)/i.test(text)?'http://':'https://')+text;
  // localhost:3000 is a host/port, not a custom URL scheme.
  if(/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]):\d+(\/|$)/i.test(text))candidate='http://'+text;
  let url;try{url=new URL(candidate);}catch{throw new Error('Enter a valid http:// or https:// web address.');}
  if(!['http:','https:'].includes(url.protocol)||!url.hostname)throw new Error('Web panes accept http:// and https:// addresses.');
  return url.href;
}

function createPanes(context,{folder,openChat,openAgent,html,recordTerminal,closedTerminal,project,registerBrowser,browserMove,selectProject,addProject,nextUnread,inboxCount,assistantStatus,layoutStatus,bindTerminal}){
  let workspacePanel,layoutOperation,notice='';
  const groups=new Map();
  function active(){
    const id=project()?.id;
    if(!groups.has(id))groups.set(id,{});
    return groups.get(id);
  }
  const change=new vscode.EventEmitter();
  const commands=[
    {id:'assistant',label:'Assistant',description:'What needs me?',icon:'bell',command:'ucli.assistant'},
    {id:'tools',label:'All tools',description:'Ctrl+Alt+Shift+T',icon:'tools',command:'ucli.tools'},
    {id:'layouts',label:'Saved layouts',description:'Save or restore',icon:'layout-panel',command:'ucli.layouts'},
    {id:'commands',label:'Project commands',description:'Review and run',icon:'run-all',command:'ucli.projectCommands'},
    {id:'cli',label:'CLI',description:'Project shell',icon:'terminal',command:'ucli.openCLI'},
    {id:'agent',label:'Agent',description:'Conversation workspace',icon:'comment-discussion',command:'ucli.chat'},
    {id:'web',label:'Web',description:'Integrated browser',icon:'globe',command:'ucli.openWeb'},
    {id:'layout',label:'Three-pane layout',description:'CLI · Agent · Web',icon:'layout',command:'ucli.openPaneLayout'}
  ];
  const provider={onDidChangeTreeData:change.event,getChildren:()=>commands,getTreeItem:entry=>{
    const item=new vscode.TreeItem(entry.label);item.id=entry.id;item.description=entry.description;
    item.iconPath=new vscode.ThemeIcon(entry.icon);item.command={command:entry.command,title:entry.label};return item;
  }};
  context.subscriptions.push(change,vscode.window.registerTreeDataProvider('ucli.panes',provider));

  function browserOpen(){const {lastBrowser}=active();return lastBrowser&&vscode.window.tabGroups.all.some(group=>group.tabs.includes(lastBrowser));}
  function snapshot(){const {cli}=active(),p=project();return {...layoutStatus(),assistant:assistantStatus(),workspace:p?.name||'No project',projectId:p?.id,branch:p?.branch,path:p?.path,unread:inboxCount(),notice,
    cliOpen:!!cli&&vscode.window.terminals.includes(cli),webOpen:!!browserOpen(),
    layoutBusy:!!layoutOperation,groups:vscode.window.tabGroups.all.length};}
  function refresh(){workspacePanel?.webview.postMessage({type:'workspace',state:snapshot()});change.fire();}
  function error(problem){notice=problem?.message||'The pane could not be opened.';refresh();}
  async function openCLI(options={}){
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before opening a CLI pane.');
    const group=active();
    const terminal=vscode.window.createTerminal({name:options.name?options.name+' · UCLI':'CLI · UCLI',cwd:options.cwd||folder(),location:{viewColumn:options.viewColumn??vscode.ViewColumn.Active}});
    group.cli=terminal;
    recordTerminal(terminal,options.name||'CLI',true);terminal.show();
    if(await until(()=>vscode.window.activeTerminal===terminal&&vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTerminal))
      bindTerminal(vscode.window.tabGroups.activeTabGroup.activeTab,terminal);
    notice='';refresh();return terminal;
  }
  async function until(test,timeout=1800){
    const deadline=Date.now()+timeout;
    while(!test()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
    return !!test();
  }
  async function openWeb(value='',options={}){
    const group=active(),owner=project(),url=webAddress(value),available=await vscode.commands.getCommands(true);
    if(!available.includes('workbench.action.browser.open'))throw new Error('This editor build does not include the integrated browser.');
    const prior=new Set(vscode.window.tabGroups.all.flatMap(g=>g.tabs));
    await vscode.commands.executeCommand('workbench.action.browser.open',{url,openToSide:!!options.side});
    // The pinned editor exposes native browser tabs with an undefined TabInput.
    // Never record the previous editor while the new native tab is arriving.
    if(!await until(()=>{
      const tab=vscode.window.tabGroups.activeTabGroup.activeTab;
      return tab&&!prior.has(tab)&&!tab.input;
    }))throw new Error('Could not identify a new browser tab. Check the open tabs.');
    const lastBrowser=vscode.window.tabGroups.activeTabGroup.activeTab;
    if(!lastBrowser)throw new Error('The browser tab did not open.');
    group.lastBrowser=lastBrowser;
    registerBrowser(lastBrowser,owner,url);
    notice='';refresh();return lastBrowser;
  }
  async function focusTab(tab){
    const names=['First','Second','Third','Fourth','Fifth','Sixth','Seventh','Eighth','Ninth'];
    const groups=vscode.window.tabGroups;
    // Group objects can change while a previous reveal settles. Reacquire
    // the exact Tab before each action and never follow a label or index.
    const locate=()=>groups.all.find(g=>g.tabs.includes(tab));
    const limit=(locate()?.tabs.length||0)+4;
    for(let i=0;i<limit;i++){
      const group=locate();
      if(!group||!names[group.viewColumn-1])return false;
      if(groups.activeTabGroup!==group){
        await vscode.commands.executeCommand('workbench.action.focus'+names[group.viewColumn-1]+'EditorGroup');
        await until(()=>groups.activeTabGroup===group,500);
      }else if(group.activeTab===tab){
        await new Promise(resolve=>setTimeout(resolve,40));
        if(groups.activeTabGroup.activeTab===tab)return true;
      }else{
        const previous=group.activeTab;
        await vscode.commands.executeCommand('workbench.action.nextEditorInGroup');
        await until(()=>groups.activeTabGroup.activeTab!==previous,500);
      }
    }
    return groups.activeTabGroup.activeTab===tab;
  }
  async function waitForCLIEditor(timeout){
    const {cli}=active();
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      const tab=vscode.window.tabGroups.activeTabGroup.activeTab;
      if(vscode.window.activeTerminal===cli&&tab?.input instanceof vscode.TabInputTerminal){
        bindTerminal(tab,cli);
        return true;
      }
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    return false;
  }
  async function pruneExitedCLI(){
    const group=active(),candidate=group.cli;
    if(!candidate)return;
    const pid=await Promise.race([candidate.processId,new Promise(resolve=>setTimeout(resolve,500))]);
    if(!Number.isInteger(pid))return;
    try{process.kill(pid,0);}catch(problem){
      if(problem.code!=='ESRCH')return;
      // The pinned editor can retain a terminal API handle after its shell exits.
      // Only a confirmed absent process clears it; errors/unknowns preserve it.
      closedTerminal(candidate);if(group.cli===candidate)group.cli=undefined;refresh();
    }
  }
  async function revealExisting(){
    notice='';
    await pruneExitedCLI();
    const {cli,lastBrowser}=active();
    if(cli&&vscode.window.terminals.includes(cli)){
      try{cli.show();}catch{/* A disconnected shell stays disconnected. */}
    }
    if(browserOpen())await focusTab(lastBrowser);
    refresh();
  }
  async function makeLayout(url){
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before opening a layout with a CLI.');
    const address=webAddress(url);
    const groups=vscode.window.tabGroups.all;
    if(groups.length===3&&groups.find(g=>g.viewColumn===3)?.activeTab===active().lastBrowser&&browserOpen()&&
       groups.find(g=>g.viewColumn===2)?.activeTab?.input?.viewType?.includes('ucli.chat')){
      await pruneExitedCLI();
      if(active().cli&&vscode.window.terminals.includes(active().cli)){
        active().cli.show();
        if(await waitForCLIEditor(500)&&vscode.window.tabGroups.activeTabGroup.viewColumn===1){
          if(await focusTab(active().lastBrowser))return;
        }
      }
    }
    await vscode.commands.executeCommand('vscode.setEditorLayout',{orientation:0,groups:[{size:.3},{size:.4},{size:.3}]});
    await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
    await pruneExitedCLI();
    const {cli,lastBrowser}=active();
    let reusedCLI=false;
    if(cli&&vscode.window.terminals.includes(cli)){
      try{cli.show();reusedCLI=true;}catch(problem){
        // Disposal can precede the asynchronous onDidCloseTerminal notification.
        if(!/Terminal has already been disposed/.test(problem?.message||''))throw problem;
        await pruneExitedCLI();
        if(active().cli)throw new Error('The CLI is still closing. Its existing process has been preserved.');
      }
    }
    if(reusedCLI){
      if(!await waitForCLIEditor(300)){
        if(vscode.window.activeTerminal!==cli)throw new Error('The CLI could not be selected; its existing process has been preserved.');
        // Closing an editor tab can detach its live terminal. Reattach that same
        // active instance through native terminal commands, preserving its process.
        await vscode.commands.executeCommand('workbench.action.terminal.moveToTerminalPanel');
        await vscode.commands.executeCommand('workbench.action.terminal.moveToEditor');
        if(!await waitForCLIEditor(2000))throw new Error('The live CLI could not be restored to an editor pane.');
      }
      await vscode.commands.executeCommand('moveActiveEditor',{to:'first',by:'group'});
      // Moving across groups can replace the Tab object while keeping the process.
      await until(()=>vscode.window.tabGroups.activeTabGroup.viewColumn===1);
      await waitForCLIEditor(500);
    }
    else await openCLI({viewColumn:vscode.ViewColumn.One});
    await openChat(vscode.ViewColumn.Two);
    // A background group can already have Agent selected. Wait for the
    // reveal to acquire focus before handing it to the browser group.
    if(!await until(()=>{
      const current=vscode.window.tabGroups.activeTabGroup;
      return current.viewColumn===2&&current.activeTab?.input?.viewType?.endsWith('ucli.chat');
    }))throw new Error('Agent view did not reach the middle group. Reopen the layout.');
    if(browserOpen()){
      if(!await focusTab(lastBrowser))throw new Error('The existing browser could not be focused. Its input was preserved.');
      if(vscode.window.tabGroups.activeTabGroup.viewColumn!==3){
        const prior=new Set(vscode.window.tabGroups.all.flatMap(g=>g.tabs));
        const bind=browserMove(lastBrowser),group=active();
        await vscode.commands.executeCommand('moveActiveEditor',{to:'last',by:'group'});
        if(!await until(()=>{
          const target=vscode.window.tabGroups.activeTabGroup,tab=target.activeTab;
          return target.viewColumn===3&&tab&&!tab.input&&
            (tab===lastBrowser||(!prior.has(tab)&&!browserOpen()));
        }))throw new Error('Could not confirm the moved browser tab. Check the open tabs.');
        const moved=vscode.window.tabGroups.activeTabGroup.activeTab;
        bind(moved);group.lastBrowser=moved;
      }
    }else{
      await vscode.commands.executeCommand('workbench.action.focusThirdEditorGroup');
      await openWeb(address);
    }
    notice='';refresh();
  }
  async function openLayout(url=''){
    if(layoutStatus()?.restoring)throw new Error('Wait for workspace recovery to finish.');
    if(layoutOperation)return layoutOperation;
    layoutOperation=makeLayout(url);refresh();
    try{return await layoutOperation;}finally{layoutOperation=undefined;refresh();}
  }
  async function openWorkspace(){
    if(workspacePanel){workspacePanel.reveal(workspacePanel.viewColumn);refresh();return;}
    workspacePanel=vscode.window.createWebviewPanel('ucli.workspace','UCLI Workspace',vscode.ViewColumn.Active,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.joinPath(context.extensionUri,'media')]});
    workspacePanel.webview.html=html(workspacePanel.webview,'workspace');
    workspacePanel.onDidDispose(()=>{workspacePanel=undefined;},null,context.subscriptions);
    workspacePanel.webview.onDidReceiveMessage(async message=>{
      try{
        if(message.type==='ready')refresh();
        else if(message.type==='switch')await selectProject();
        else if(message.type==='addProject')await addProject();
        else if(message.type==='nextUnread')await nextUnread();
        else if(message.projectId!==project()?.id)throw new Error('The active project changed. Please try again.');
        else if(['layouts','resumeLayout','saveLayout','projectCommands','pickPane','searchPrompts','assistant','workflows','tools','voice','notes','history','model','remote','browser'].includes(message.type))
          await vscode.commands.executeCommand('ucli.'+message.type);
        else if(message.type==='cli')await openCLI();
        else if(message.type==='agentView')await openChat();
        else if(message.type==='web')await openWeb(message.url);
        else if(message.type==='layout')await openLayout(message.url);
        else if(message.type==='nativeAgent')await openAgent();
      }catch(problem){error(problem);}
    },null,context.subscriptions);refresh();
  }
  context.subscriptions.push(vscode.window.onDidCloseTerminal(terminal=>{for(const group of groups.values())if(terminal===group.cli)group.cli=undefined;refresh();}),vscode.window.tabGroups.onDidChangeTabs(event=>{refresh();if(event.closed.some(tab=>tab.input instanceof vscode.TabInputTerminal))pruneExitedCLI().catch(error);}),vscode.window.tabGroups.onDidChangeTabGroups(refresh));
  return {openWorkspace,revealExisting,focusTab,openCLI,openWeb,openLayout,snapshot,refresh,error};
}
module.exports={createPanes,webAddress};
