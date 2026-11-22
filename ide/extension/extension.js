'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {createPanes}=require('./panes');

class Items {
  constructor(kind){this.kind=kind;this.items=[];this.change=new vscode.EventEmitter();this.onDidChangeTreeData=this.change.event;}
  getChildren(){return this.items;}
  getTreeItem(value){
    const agent=this.kind==='agents',item=new vscode.TreeItem(agent?value.name:value.title||'New conversation');
    item.id=value.id;item.description=agent?value.status:`${value.messages.length} saved`;
    item.iconPath=new vscode.ThemeIcon(agent?'terminal':'comment-discussion');
    item.tooltip=agent?`${value.name}\n${value.status}\n${value.workspace}`:value.title;
    item.command={command:agent?'ucli.openAgentSession':'ucli.openTask',title:agent?'Show terminal':'Open conversation',arguments:[value.id]};return item;
  }
  update(items){this.items=items;this.change.fire();}
}

async function activate(context){
  const conversations=context.workspaceState.get('ucli.conversations.v1',[]);
  let currentID=context.workspaceState.get('ucli.currentConversation','');
  if(!conversations.some(c=>c.id===currentID))currentID='';
  let scratch=context.workspaceState.get('ucli.scratch',''),panel,inspector,paneManager,notice='',selectedAgent='';
  const sessions=new Map(),terminals=new Map(),tree=new Items('conversations'),agents=new Items('agents');
  context.subscriptions.push(tree.change,agents.change,vscode.window.registerTreeDataProvider('ucli.tasks',tree),vscode.window.registerTreeDataProvider('ucli.activity',agents));
  function current(){return conversations.find(c=>c.id===currentID);}
  function folder(){const root=vscode.workspace.workspaceFolders?.[0];if(!root||root.uri.scheme!=='file')throw new Error('Open a local project folder first.');return root.uri.fsPath;}
  async function persist(){
    await context.workspaceState.update('ucli.conversations.v1',conversations);
    await context.workspaceState.update('ucli.currentConversation',currentID);
    await context.workspaceState.update('ucli.scratch',scratch);
  }
  function snapshot(){return {workspace:vscode.workspace.workspaceFolders?.[0]?.name||'No project',conversation:current()||null,
    messages:current()?.messages||[],draft:current()?current().draft:scratch,agents:[...sessions.values()],notice,status:'Saved locally',modelConnected:false};}
  function refresh(){tree.update(conversations.slice().sort((a,b)=>b.updated.localeCompare(a.updated)));agents.update([...sessions.values()].reverse());vscode.commands.executeCommand('setContext','ucli.noTasks',!conversations.length);panel?.webview.postMessage({type:'state',state:snapshot()});inspector?.webview.postMessage({type:'inspect',agents:[...sessions.values()],selectedAgent,workspace:vscode.workspace.workspaceFolders?.[0]?.uri.fsPath||'No project'});paneManager?.refresh();}
  function report(error){notice=error?.message||'The operation could not complete.';paneManager?.error(error);refresh();}
  function setDraft(text){if(current())current().draft=text;else scratch=text;}
  async function savePrompt(input){
    if(typeof input!=='string'||!input.trim())return;
    if(Buffer.byteLength(input)>128*1024)throw new Error('Keep a saved prompt under 128 KiB; attach a smaller source selection.');
    if(conversations.reduce((n,c)=>n+c.messages.reduce((sum,m)=>sum+m.text.length,0)+c.draft.length,0)+input.length>4*1024*1024)throw new Error('This workspace reached its local conversation limit. Keep additional notes in project files.');
    let conversation=current();const fromScratch=!conversation;
    if(!conversation){conversation={id:crypto.randomUUID(),title:input.split('\n')[0].slice(0,80),draft:'',messages:[],updated:new Date().toISOString()};conversations.push(conversation);currentID=conversation.id;}
    conversation.messages.push({id:crypto.randomUUID(),role:'user',text:input,savedAt:new Date().toISOString()});conversation.draft='';conversation.updated=new Date().toISOString();if(fromScratch)scratch='';
    await persist();notice='Prompt saved locally. Model connections will be added separately.';refresh();
  }
  async function loadConversation(id){if(!conversations.some(c=>c.id===id))throw new Error('This saved conversation is unavailable.');currentID=id;notice='';await persist();await openChat();refresh();}
  async function newChat(){currentID='';notice='';await persist();await openChat();refresh();}
  function html(webview,kind='chat'){
    const nonce=crypto.randomBytes(18).toString('base64'),base=path.join(context.extensionPath,'media');
    const css=webview.asWebviewUri(vscode.Uri.file(path.join(base,'workbench.css'))),script=webview.asWebviewUri(vscode.Uri.file(path.join(base,kind==='workspace'?'workspace.js':'chat.js')));
    const paneCss=webview.asWebviewUri(vscode.Uri.file(path.join(base,'workspace.css')));
    return `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${css}"><link rel="stylesheet" href="${paneCss}"></head><body data-view="${kind}"><main id="app"></main><script nonce="${nonce}" src="${script}"></script></body></html>`;
  }
  async function openChat(position){
    const column=Number.isInteger(position)?position:undefined;
    if(panel){panel.reveal(column??panel.viewColumn??vscode.ViewColumn.Beside);refresh();return;}
    panel=vscode.window.createWebviewPanel('ucli.chat','UCLI Agent',column??vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.file(path.join(context.extensionPath,'media'))]});
    panel.webview.html=html(panel.webview);
    panel.onDidDispose(()=>{panel=undefined;},null,context.subscriptions);
    panel.webview.onDidReceiveMessage(async message=>{
      try{
        switch(message.type){
          case 'ready':refresh();break;
          case 'draft':if(typeof message.text==='string'&&Buffer.byteLength(message.text)<=128*1024){setDraft(message.text);await persist();}break;
          case 'send':await savePrompt(message.input);break;
          case 'new':await newChat();break;
          case 'inspect':await inspect();break;
          case 'roadmap':await roadmap();break;
          case 'agent':await openAgent();break;
          case 'changes':await vscode.commands.executeCommand('workbench.view.scm');break;
          case 'artifact':await openArtifact();break;
          case 'context':await addContext();break;
          case 'workspace':await paneManager.openWorkspace();break;
        }
      }catch(error){report(error);}
    },null,context.subscriptions);refresh();
  }
  async function roadmap(){
    let file;try{file=path.join(folder(),'docs','ide-roadmap.md');}catch{}
    if(!file||!fs.existsSync(file))file=path.join(context.extensionPath,'docs','ide-roadmap.md');
    await vscode.commands.executeCommand('markdown.showPreview',vscode.Uri.file(file));
  }
  async function addContext(){
    const candidates=vscode.window.visibleTextEditors.filter(e=>!e.selection.isEmpty);
    const editor=vscode.window.activeTextEditor|| (candidates.length===1?candidates[0]:undefined);if(!editor||editor.selection.isEmpty)throw new Error('Select source text in one visible editor first.');
    const text=editor.document.getText(editor.selection);if(Buffer.byteLength(text)>64000)throw new Error('Select less than 64 KiB of source context.');
    const name=vscode.workspace.asRelativePath(editor.document.uri),draft=current()?current().draft:scratch;
    setDraft(draft+`\n\nFile: ${name}\n\`\`\`${editor.document.languageId}\n${text}\n\`\`\`\n`);await persist();await openChat();refresh();
  }
  function recordTerminal(terminal,name,owned){
    const id=crypto.randomUUID();sessions.set(id,{id,name,workspace:vscode.workspace.workspaceFolders?.[0]?.name||'Project',status:'Terminal open',openedAt:new Date().toISOString(),owned});terminals.set(id,terminal);refresh();return id;
  }
  async function openAgent(){
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before opening an agent terminal.');
    const choice=await vscode.window.showQuickPick([
      {label:'Codex',description:'Open the native Codex CLI',command:'codex'},
      {label:'Claude Code',description:'Open the native Claude CLI',command:'claude'},
      {label:'Antigravity',description:'Open the native Antigravity CLI',command:'agy'},
      {label:'Shell',description:'Open a project terminal',command:''}
    ],{title:'Open an agent terminal',placeHolder:'Choose a native agent or project shell'});
    if(!choice)return;
    const terminal=vscode.window.createTerminal({name:`${choice.label} · UCLI`,cwd:folder(),location:{viewColumn:vscode.ViewColumn.Active}});
    selectedAgent=recordTerminal(terminal,choice.label,true);terminal.show();if(choice.command)terminal.sendText(choice.command,true);
  }
  async function showSession(id){const terminal=terminals.get(id);if(!terminal)throw new Error('This terminal has closed. Its source changes and saved files remain available.');selectedAgent=id;terminal.show();}
  async function inspect(){
    if(inspector){inspector.reveal(inspector.viewColumn);inspector.webview.postMessage({type:'inspect',agents:[...sessions.values()],selectedAgent,workspace:folder()});return;}
    inspector=vscode.window.createWebviewPanel('ucli.inspector','Agent Work',vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[vscode.Uri.file(path.join(context.extensionPath,'media'))]});
    inspector.webview.html=html(inspector.webview,'inspector');
    inspector.webview.onDidReceiveMessage(async message=>{
      try{
        if(message.type==='ready')await inspector?.webview.postMessage({type:'inspect',agents:[...sessions.values()],selectedAgent,workspace:folder()});
        else if(message.type==='showAgent')await showSession(message.id);
        else if(message.type==='agent')await openAgent();
        else if(message.type==='changes')await vscode.commands.executeCommand('workbench.view.scm');
        else if(message.type==='artifact')await openArtifact();
      }catch(error){report(error);}
    },null,context.subscriptions);
    inspector.onDidDispose(()=>{inspector=undefined;},null,context.subscriptions);
  }
  async function openArtifact(){const files=await vscode.window.showOpenDialog({canSelectMany:false,defaultUri:vscode.workspace.workspaceFolders?.[0]?.uri,openLabel:'Open output or log'});if(files?.[0])await vscode.window.showTextDocument(files[0],{preview:false});}
  function closedTerminal(terminal){for(const[id,t]of terminals)if(t===terminal){terminals.delete(id);const session=sessions.get(id);session.status='Terminal closed';session.exitCode=terminal.exitStatus?.code;refresh();}}
  paneManager=createPanes(context,{folder,openChat,openAgent,html,recordTerminal,closedTerminal});
  const commands={'ucli.chat':openChat,'ucli.newChat':newChat,'ucli.openTask':loadConversation,'ucli.inspectTask':inspect,
    'ucli.workspace':paneManager.openWorkspace,'ucli.openCLI':()=>paneManager.openCLI(),'ucli.openWeb':url=>paneManager.openWeb(typeof url==='string'?url:''),'ucli.openPaneLayout':url=>paneManager.openLayout(typeof url==='string'?url:''),
    'ucli.openAgent':openAgent,'ucli.openAgentSession':showSession,'ucli.showChanges':()=>vscode.commands.executeCommand('workbench.view.scm'),
    'ucli.openArtifact':openArtifact,'ucli.refresh':refresh,'ucli.roadmap':roadmap,'ucli.addContext':addContext};
  for(const[name,handler]of Object.entries(commands))context.subscriptions.push(vscode.commands.registerCommand(name,(...args)=>Promise.resolve(handler(...args)).catch(report)));
  context.subscriptions.push(vscode.window.onDidCloseTerminal(closedTerminal));
  for(const terminal of vscode.window.terminals)recordTerminal(terminal,terminal.name,false);
  refresh();if(process.env.UCLI_IDE_OPEN_ROADMAP==='1')await roadmap();
  if(vscode.workspace.workspaceFolders){if(vscode.workspace.getConfiguration('ucli').get('openWorkspaceOnStartup',true))await paneManager.openWorkspace();else if(vscode.workspace.getConfiguration('ucli').get('openChatOnStartup',true))await openChat();}
  if(process.env.UCLI_IDE_OPEN_ROADMAP==='1')await vscode.commands.executeCommand('workbench.view.extension.ucli');
  return {snapshot,savePrompt,newChat,loadConversation,openChat,refresh,recordTerminal,panes:paneManager};
}
module.exports={activate};
