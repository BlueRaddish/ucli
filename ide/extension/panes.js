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

function createPanes(context,{folder,openChat,openAgent,html,recordTerminal,closedTerminal}){
  let workspacePanel,cli,lastBrowser,layoutOperation,notice='';
  const change=new vscode.EventEmitter();
  const commands=[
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

  function browserOpen(){return lastBrowser&&vscode.window.tabGroups.all.some(group=>group.tabs.includes(lastBrowser));}
  function snapshot(){return {workspace:vscode.workspace.workspaceFolders?.[0]?.name||'No project',notice,
    cliOpen:!!cli&&vscode.window.terminals.includes(cli),webOpen:!!browserOpen(),
    layoutBusy:!!layoutOperation,groups:vscode.window.tabGroups.all.length};}
  function refresh(){workspacePanel?.webview.postMessage({type:'workspace',state:snapshot()});change.fire();}
  function error(problem){notice=problem?.message||'The pane could not be opened.';refresh();}
  async function openCLI(options={}){
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before opening a CLI pane.');
    const terminal=vscode.window.createTerminal({name:'CLI · UCLI',cwd:folder(),location:{viewColumn:options.viewColumn??vscode.ViewColumn.Active}});
    cli=terminal;recordTerminal(terminal,'CLI',true);terminal.show();notice='';refresh();return terminal;
  }
  async function openWeb(value='',options={}){
    const url=webAddress(value),available=await vscode.commands.getCommands(true);
    if(!available.includes('workbench.action.browser.open'))throw new Error('This editor build does not include the integrated browser.');
    await vscode.commands.executeCommand('workbench.action.browser.open',{url,openToSide:!!options.side});
    lastBrowser=vscode.window.tabGroups.activeTabGroup.activeTab;
    notice='';refresh();return lastBrowser;
  }
  async function focusTab(tab){
    const group=vscode.window.tabGroups.all.find(g=>g.tabs.includes(tab));
    if(!group)return false;
    const names=['First','Second','Third','Fourth','Fifth','Sixth','Seventh','Eighth','Ninth'];
    if(!names[group.viewColumn-1])return false;
    await vscode.commands.executeCommand('workbench.action.focus'+names[group.viewColumn-1]+'EditorGroup');
    for(let i=0;i<=group.tabs.length;i++){
      if(group.activeTab===tab)return true;
      await vscode.commands.executeCommand('workbench.action.nextEditorInGroup');
    }
    return group.activeTab===tab;
  }
  async function waitForCLIEditor(timeout){
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      if(vscode.window.activeTerminal===cli&&vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTerminal)return true;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    return false;
  }
  async function pruneExitedCLI(){
    const candidate=cli;
    if(!candidate)return;
    const pid=await Promise.race([candidate.processId,new Promise(resolve=>setTimeout(resolve,500))]);
    if(!Number.isInteger(pid))return;
    try{process.kill(pid,0);}catch(problem){
      if(problem.code!=='ESRCH')return;
      // The pinned editor can retain a terminal API handle after its shell exits.
      // Only a confirmed absent process clears it; errors/unknowns preserve it.
      closedTerminal(candidate);if(cli===candidate)cli=undefined;refresh();
    }
  }
  async function makeLayout(url){
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before opening a layout with a CLI.');
    const address=webAddress(url);
    await vscode.commands.executeCommand('vscode.setEditorLayout',{orientation:0,groups:[{size:.3},{size:.4},{size:.3}]});
    await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
    await pruneExitedCLI();
    let reusedCLI=false;
    if(cli&&vscode.window.terminals.includes(cli)){
      try{cli.show();reusedCLI=true;}catch(problem){
        // Disposal can precede the asynchronous onDidCloseTerminal notification.
        if(!/Terminal has already been disposed/.test(problem?.message||''))throw problem;
        await pruneExitedCLI();
        if(cli)throw new Error('The CLI is still closing. Its existing process has been preserved.');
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
    }
    else await openCLI({viewColumn:vscode.ViewColumn.One});
    await openChat(vscode.ViewColumn.Two);
    if(browserOpen()&&await focusTab(lastBrowser)){
      await vscode.commands.executeCommand('moveActiveEditor',{to:'last',by:'group'});
    }else{
      await vscode.commands.executeCommand('workbench.action.focusThirdEditorGroup');
      await openWeb(address);
    }
    notice='';refresh();
  }
  async function openLayout(url=''){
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
        else if(message.type==='cli')await openCLI();
        else if(message.type==='agentView')await openChat();
        else if(message.type==='web')await openWeb(message.url);
        else if(message.type==='layout')await openLayout(message.url);
        else if(message.type==='nativeAgent')await openAgent();
      }catch(problem){error(problem);}
    },null,context.subscriptions);refresh();
  }
  context.subscriptions.push(vscode.window.onDidCloseTerminal(terminal=>{if(terminal===cli)cli=undefined;refresh();}),vscode.window.tabGroups.onDidChangeTabs(event=>{refresh();if(event.closed.some(tab=>tab.input instanceof vscode.TabInputTerminal))pruneExitedCLI().catch(error);}),vscode.window.tabGroups.onDidChangeTabGroups(refresh));
  return {openWorkspace,openCLI,openWeb,openLayout,snapshot,refresh,error};
}
module.exports={createPanes,webAddress};
