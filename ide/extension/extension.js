'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {createProjects}=require('./projects');
const {createActivity}=require('./activity');
const {createDesktop}=require('./desktop');
const {createControl,operations,reviews}=require('./control');
const {createHistory}=require('./history');
const {createModels}=require('./models');
const {nativeConnections}=require('./models-native');
const {createWorkflows}=require('./workflows');
const {createAssistant}=require('./assistant');
const {createPublish}=require('./publish');
const {createWatch}=require('./assistant-watch');
const {createDevices}=require('./devices');
const {createBrowser}=require('./browser');
const {createVoice}=require('./voice');
const {createPreview}=require('./preview');
const {createRemote}=require('./remote');
const {createInbox,evidence,commandTracker,createNativeWork}=require('./work');
const {createLayouts}=require('./layouts');
const {createLaunchers}=require('./launchers');
const {createNavigation}=require('./navigation');
const {safeURL}=require('./recipes');
const {createPanes}=require('./panes');

class Items {
  constructor(kind){this.kind=kind;this.items=[];this.change=new vscode.EventEmitter();this.onDidChangeTreeData=this.change.event;}
  getChildren(){return this.items;}
  getTreeItem(value){
    const agent=this.kind==='agents',item=new vscode.TreeItem(agent?value.name:value.title||'New conversation');
    item.id=value.id;item.description=agent?[value.unread?value.unread+' unread':'',value.latest,value.status].filter(Boolean).join(' · '):`${value.messages.length} saved`;
    item.iconPath=new vscode.ThemeIcon(agent?(value.unread?'bell-dot':'terminal'):'comment-discussion');
    item.tooltip=agent?`${value.name}\n${value.status}\n${value.workspace}`:value.title;
    item.command={command:agent?'ucli.openAgentSession':'ucli.openTask',title:agent?'Show terminal':'Open conversation',arguments:[value.id]};return item;
  }
  update(items){this.items=items;this.change.fire();}
}

async function activate(context){
  let nativeWork,isolated,panel,inspector,paneManager,layouts,inbox,tracker,assistant,models,notice='',selectedAgent='',selectedEvent='';
  const chatIDs=new Map();
  const sessions=new Map(),terminals=new Map(),tree=new Items('conversations'),agents=new Items('agents');
  const browsers=new Map(), remembered=new Map(), books=new Map();
  const activity=createActivity(context,refreshActivity);
  const projects=createProjects(context,{onSelect:switchProject,unread:activity.unread,
    latest:id=>activity.list().find(e=>e.projectId===id&&e.unread)?.title});
  const project=()=>projects.current();
  const store=context.workspaceState;
  const initial=projects.list()[0]?.id;
  // The original single set of drafts belonged to the first local folder.
  if(initial&&!store.get('ucli.originalProject'))await store.update('ucli.originalProject',initial);
  function book(id=project()?.id){
    if(!books.has(id)){
      let saved=store.get('ucli.book.'+(id||'empty'));
      if(!saved&&store.get('ucli.originalProject')===id){
        saved={conversations:store.get('ucli.conversations.v1',[]),currentID:store.get('ucli.currentConversation',''),scratch:store.get('ucli.scratch','')};
      }
      books.set(id,saved||{conversations:[],currentID:'',scratch:''});
    }
    return books.get(id);
  }
  function persist(id=project()?.id){
    return store.update('ucli.book.'+(id||'empty'),structuredClone(book(id)));
  }
  const current=(b=book())=>b.conversations.find(c=>c.id===b.currentID);
  const folder=()=>{const p=project();if(!p)throw new Error('Open a local project folder first.');return p.path;};
  const perProject=()=>[...sessions.values()].filter(s=>s.projectId===project()?.id).reverse();
  function displayProject(){
    const p=project();
    if(!p)return 'No project';
    return projects.list().some(other=>other.id!==p.id&&other.name===p.name)
      ? path.join(path.basename(path.dirname(p.path)),p.name) : p.name;
  }
  function snapshot(){
    const {label,detail,enabled,busy,selector}=models?.status()||{};
    const conversationId=current()?.id||book().scratchID;
    return {model:{label,detail,enabled,busy,selector},attempts:conversationId?models?.messages(conversationId)||[]:[],
      workspace:displayProject(),projectId:project()?.id,conversation:current()||null,
    messages:current()?.messages||[],draft:current()?current().draft:book().scratch,agents:perProject(),notice,status:'Saved locally',modelConnected:!!enabled};}
  function sendInspector(){
    if(!inspector)return;
    const events=activity.list().filter(e=>e.projectId===project()?.id);
    const outputs={};
    for(const event of events){
      const stream=tracker?.get(event.turnId);
      if(stream)outputs[event.turnId]=stream;
    }
    inspector.webview.postMessage({type:'inspect',agents:perProject(),selectedAgent,selectedEvent,
      workspace:project()?.path||'No project',projectId:project()?.id,events,outputs,notice});
  }
  function refreshActivity(){
    const events=activity.list();
    agents.update(perProject().map(s=>{
      const items=events.filter(e=>e.paneId===s.id);
      return {...s,unread:items.filter(e=>e.unread).length,latest:items[0]?.title};
    }));
    projects.refresh();inbox?.refresh();nativeWork?.refresh();sendInspector();paneManager?.refresh();
  }
  function refresh(){
    const {conversations}=book();
    tree.update(conversations.slice().sort((a,b)=>b.updated.localeCompare(a.updated)));
    vscode.commands.executeCommand('setContext','ucli.noTasks',!conversations.length);
    panel?.webview.postMessage({type:'state',state:snapshot()});refreshActivity();
  }
  function report(error){
    notice=error?.message||'The operation could not complete.';paneManager?.error(error);refresh();
    if(!panel?.visible&&!inspector?.visible)vscode.window.showWarningMessage(notice);
  }
  function setDraft(text,b=book()){if(current(b))current(b).draft=text;else b.scratch=text;}
  async function appendDraft(text,projectId,receipt){
    if(!projectId||project()?.id!==projectId||typeof text!=='string'||!text.trim())throw new Error('Open the intended project and review the draft again.');
    const b=book(),value=[current(b)?.draft??b.scratch,text].filter(Boolean).join('\n\n');
    if(Buffer.byteLength(value)>128*1024)throw new Error('Keep the combined draft below 128 KiB.');
    if(receipt&&b.imports?.includes(receipt))throw new Error('This transfer already reached this project.');
    const previous=current(b)?.draft??b.scratch,imports=b.imports;
    if(receipt)b.imports=[receipt,...(imports||[])].slice(0,256);
    setDraft(value,b);
    try{await persist(projectId);}catch(error){
      if((current(b)?.draft??b.scratch)===value){setDraft(previous,b);b.imports=imports;}
      throw error;
    }
    if(project()?.id===projectId){await openChat();refresh();}
  }
  async function savePrompt(input){
    const b=book(),{conversations}=b;
    if(typeof input!=='string'||!input.trim())return;
    if(Buffer.byteLength(input)>128*1024)throw new Error('Keep a saved prompt under 128 KiB. Attach a smaller source selection.');
    if(conversations.reduce((n,c)=>n+c.messages.reduce((sum,m)=>sum+m.text.length,0)+c.draft.length,0)+input.length>4*1024*1024)throw new Error('This project reached its conversation limit. Keep additional notes in project files.');
    let conversation=current();
    if(!conversation){
      conversation={id:b.scratchID||crypto.randomUUID(),title:input.split('\n')[0].slice(0,80),draft:'',messages:[],updated:new Date().toISOString()};
      conversations.push(conversation);b.currentID=conversation.id;b.scratch='';delete b.scratchID;
    }
    conversation.messages.push({id:crypto.randomUUID(),role:'user',text:input,savedAt:new Date().toISOString()});
    conversation.draft='';conversation.updated=new Date().toISOString();
    await persist();notice='Prompt saved locally. No model request was sent.';refresh();
  }
  async function loadConversation(id){
    if(!book().conversations.some(c=>c.id===id))throw new Error('This saved conversation is unavailable.');
    book().currentID=id;notice='';await persist();await openChat();refresh();
  }
  async function newChat(){book().currentID='';notice='';await persist();await openChat();refresh();}
  function remember(){
    const p=project(),tab=vscode.window.tabGroups.activeTabGroup.activeTab;
    if(!p||!tab)return;
    const entry=[...browsers].find(([,b])=>b.tab===tab);
    if(entry&&entry[1].projectId===p.id)remembered.set(p.id,{id:entry[0]});
    else if(tab.input instanceof vscode.TabInputTerminal){
      const pair=[...terminals].find(([,t])=>t===vscode.window.activeTerminal);
      if(pair&&sessions.get(pair[0]).projectId===p.id)remembered.set(p.id,{id:pair[0]});
    }else if(tab.input instanceof vscode.TabInputText&&vscode.workspace.getWorkspaceFolder(tab.input.uri)?.uri.fsPath===p.path){
      remembered.set(p.id,{tab});
    }else if(panel?.active)remembered.set(p.id,{chat:true});
  }
  async function switchProject(id){
    if(layouts?.busy()||paneManager?.snapshot().layoutBusy)throw new Error('Wait for the layout to finish opening before switching projects.');
    selectedAgent='';selectedEvent='';notice='';
    if(panel&&!chatIDs.has(id))chatIDs.set(id,crypto.randomUUID());
    refresh();
    const last=remembered.get(id);
    // Go straight to the remembered pane. Revealing unrelated shells and
    // browsers first leaves asynchronous focus events racing the next key.
    if(last?.tab&&await paneManager.focusTab(last.tab))return;
    if(last?.id&&await liveTerminal(last.id))return showSession(last.id);
    if(last?.id&&browsers.has(last.id)&&await paneManager.focusTab(browsers.get(last.id).tab))return;
    if(panel||last?.chat)await openChat();
    else if(paneManager.snapshot().cliOpen||paneManager.snapshot().webOpen)await paneManager.revealExisting();
    else await paneManager.openWorkspace();
  }
  context.subscriptions.push(tree.change,agents.change,vscode.window.registerTreeDataProvider('ucli.tasks',tree),
    vscode.window.registerTreeDataProvider('ucli.activity',agents),projects.onChange(()=>paneManager?.refresh()),
    vscode.window.tabGroups.onDidChangeTabGroups(remember),vscode.window.onDidChangeActiveTerminal(remember),
    vscode.window.tabGroups.onDidChangeTabs(event=>{
      for(const [id,b] of browsers)if(event.closed.includes(b.tab))browsers.delete(id);
      remember();
    }));
  function html(webview,kind='chat'){
    const nonce=crypto.randomBytes(18).toString('base64'),base=path.join(context.extensionPath,'media');
    const css=webview.asWebviewUri(vscode.Uri.file(path.join(base,'workbench.css'))),script=webview.asWebviewUri(vscode.Uri.file(path.join(base,kind==='browser'?'browser.js':kind==='workspace'?'workspace.js':'chat.js')));
    const paneCss=webview.asWebviewUri(vscode.Uri.file(path.join(base,'workspace.css')));
    return `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${css}"><link rel="stylesheet" href="${paneCss}"></head><body data-view="${kind}"><main id="app"></main><script nonce="${nonce}" src="${script}"></script></body></html>`;
  }
  // WebviewPanel.reveal returns before native focus changes. Keep subsequent
  // layout and navigation steps behind the actual editor selection.
  async function waitForPanel(target,column){
    const active=()=>{
      const group=vscode.window.tabGroups.activeTabGroup;
      return (!column||group.viewColumn===column)&&group.activeTab?.input?.viewType?.endsWith(target.viewType);
    };
    for(let i=0;i<80;i++){
      if(target!==panel&&target!==inspector)throw new Error('The view closed during navigation.');
      if(active()){
        await new Promise(resolve=>setTimeout(resolve,40));
        if(active())return;
      }
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw new Error('Could not focus '+target.title+'. Select its tab and try again.');
  }
  async function openChat(position){
    const column=Number.isInteger(position)?position:undefined;
    if(panel){
      panel.reveal(column??panel.viewColumn??vscode.ViewColumn.Beside);
      refresh();return waitForPanel(panel,column);
    }
    chatIDs.set(project()?.id,crypto.randomUUID());
    panel=vscode.window.createWebviewPanel('ucli.chat','UCLI Agent',column??vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.file(path.join(context.extensionPath,'media'))]});
    panel.webview.html=html(panel.webview);
    panel.onDidChangeViewState(remember,null,context.subscriptions);
    panel.onDidDispose(()=>{panel=undefined;chatIDs.clear();},null,context.subscriptions);
    const sender=panel;
    panel.webview.onDidReceiveMessage(async message=>{
      try{
        if(message.type!=='ready'&&message.projectId!==project()?.id){
          if(message.type==='draft'&&books.has(message.projectId)&&typeof message.text==='string'&&Buffer.byteLength(message.text)<=128*1024){
            setDraft(message.text,book(message.projectId));await persist(message.projectId);
          }
          return refresh();
        }
        switch(message.type){
          case 'ready':refresh();break;
          case 'draft':{
            let saved=false;
            try{
              if(typeof message.text!=='string'||Buffer.byteLength(message.text)>128*1024)
                throw new Error('Keep a draft under 128 KiB.');
              setDraft(message.text);await persist();saved=true;
            }finally{
              if(panel===sender)sender.webview.postMessage({type:'draftResult',revision:message.revision,saved});
            }
            break;
          }
          case 'send':await savePrompt(message.input);break;
          case 'modelSend':{
            if((current()?.id||'')!==message.conversationId)throw new Error('Conversation changed. Review the current draft.');
            const b=book(),projectId=message.projectId;
            if(!current(b)&&!b.scratchID){b.scratchID=crypto.randomUUID();await persist(projectId);}
            if(projectId!==project()?.id||(current(b)?.id||'')!==message.conversationId)throw new Error('Target changed. Review the current draft.');
            notice='';
            await models.send({text:message.input,projectId,conversationId:current(b)?.id||b.scratchID});
            break;
          }
          case 'editPin':await models.editPin(message.field,message.token);break;
          case 'attempt':await models.attempt(message.id);break;
          case 'model':case 'planModel':case 'attempts':case 'stopModel':case 'tools':case 'voice':case 'history':
            await vscode.commands.executeCommand('ucli.'+message.type);break;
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
    return waitForPanel(panel,column);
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
    const owner=project(),uri=editor.document.uri;
    if(!owner||uri.scheme!=='file'||vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath!==owner.path)
      throw new Error('Select source text from the active project before attaching it.');
    const name=vscode.workspace.asRelativePath(uri,false),draft=current()?current().draft:book().scratch;
    if(Buffer.byteLength(text+draft+name+editor.document.languageId)+25>128*1024)throw new Error('Keep the combined draft below 128 KiB.');
    setDraft(draft+`\n\nFile: ${name}\n\`\`\`${editor.document.languageId}\n${text}\n\`\`\`\n`);await persist();await openChat();refresh();
  }
  function recordTerminal(terminal,name,owned,id=crypto.randomUUID(),p=project()){
    sessions.set(id,{id,projectId:p?.id,name,workspace:p?.name||'Project',status:'Terminal open',openedAt:new Date().toISOString(),owned});
    terminals.set(id,terminal);refreshActivity();return id;
  }
  async function openAgent(){
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before opening an agent terminal.');
    const choice=await vscode.window.showQuickPick([
      {label:'Claude Code with activity',description:'Enable local event hooks for this launch only',tracked:true},
      {label:'Claude Code with team activity',description:'Observe tool types, task IDs and member labels. Review prompts in the native terminal.',tracked:true,nativeTeam:true},
      {label:'Codex',description:'Open the native Codex CLI',command:'codex'},
      {label:'Claude Code',description:'Open the native Claude CLI',command:'claude'},
      {label:'Antigravity',description:'Open the native Antigravity CLI',command:'agy'},
      {label:'Shell',description:'Open a project terminal'}
    ],{title:'Open an agent terminal',placeHolder:'Choose a native agent or project shell'});
    if(!choice)return;
    const p=project(),cwd=folder(),id=crypto.randomUUID();
    try{
      const launch=choice.tracked?await activity.prepareClaude({projectId:p.id,paneId:id,cwd,nativeTeam:!!choice.nativeTeam}):{};
      if(project()?.id!==p.id)throw new Error('The active project changed. Open the agent again.');
      const terminal=vscode.window.createTerminal({...launch,name:choice.label+' · '+p.name,cwd,location:{viewColumn:vscode.ViewColumn.Active}});
      selectedAgent=recordTerminal(terminal,choice.label,true,id,p);terminal.show();
      if(choice.command)terminal.sendText(choice.command,true);
    }catch(error){activity.closePane(id);throw error;}
  }
  async function trackCommand(){
    const p=project(),cwd=folder();
    if(!vscode.workspace.isTrusted)throw new Error('Trust the project before running a shell command.');
    const command=await vscode.window.showInputBox({title:'Run and track in '+cwd,prompt:'Runs in a new shell. Output is visible in Agent work for this window. Avoid commands containing secrets.',ignoreFocusOut:true});
    if(!command?.trim())return;
    if(project()?.id!==p.id)throw new Error('Project changed. Run the command again in the intended project.');
    return runCommand({projectId:p.id,command,cwd});
  }
  async function runCommand({projectId,command,cwd,name}){
    const p=project();
    if(!p||!vscode.workspace.isTrusted||p.id!==projectId)throw new Error('Choose the trusted project before running this command.');
    const terminal=await paneManager.openCLI({cwd,name});
    const id=[...terminals].find(([,t])=>t===terminal)?.[0];
    for(let i=0;i<70&&!terminal.shellIntegration&&terminals.has(id);i++)await new Promise(r=>setTimeout(r,100));
    if(!vscode.workspace.isTrusted||!terminals.has(id)||project()?.id!==p.id)throw new Error('Terminal or project changed. Command was not sent.');
    const turnId=await tracker.start(terminal,p.id,id,command);
    return {paneId:id,turnId};
  }
  function closedTerminal(terminal){
    for(const [id,t] of terminals)if(t===terminal){
      terminals.delete(id);activity.closePane(id);
      const session=sessions.get(id);session.status='Terminal closed';session.exitCode=terminal.exitStatus?.code;
      refreshActivity();
    }
  }
  async function liveTerminal(id){
    const t=terminals.get(id);
    if(!t||!vscode.window.terminals.includes(t)||t.exitStatus!==undefined)return false;
    const pid=await Promise.race([t.processId,new Promise(r=>setTimeout(r,350))]);
    if(Number.isInteger(pid))try{process.kill(pid,0);}catch(error){
      if(error.code==='ESRCH'){closedTerminal(t);return false;}
    }
    return terminals.get(id)===t;
  }
  async function showSession(id){
    const s=sessions.get(id);
    if(s?.projectId&&project()?.id!==s.projectId)await projects.select(s.projectId);
    const terminal=terminals.get(id);
    if(!terminal||!await liveTerminal(id))throw new Error('This terminal has closed. Its saved activity is still available.');
    terminal.show();
    for(let n=0;n<50&&vscode.window.activeTerminal!==terminal;n++)await new Promise(r=>setTimeout(r,30));
    if(vscode.window.activeTerminal!==terminal||terminals.get(id)!==terminal)
      throw new Error('Could not focus the original terminal. Check Agent work and try again.');
    selectedAgent=id;remembered.set(s.projectId,{id});
  }
  function eventById(id){
    const event=activity.list().find(e=>e.id===id);
    if(!event)throw new Error('This activity has expired.');
    return event;
  }
  async function openAlert(id){
    const event=eventById(id);
    if(!projects.list().some(p=>p.id===event.projectId))throw new Error('Add the original project folder to reopen this alert.');
    if(project()?.id!==event.projectId)await projects.select(event.projectId);
    selectedEvent=id;selectedAgent=event.paneId;notice='';
    let opened=false;
    if(terminals.has(event.paneId)){
      try{await showSession(event.paneId);opened=true;}catch(error){
        if(await liveTerminal(event.paneId))throw error;
      }
    }
    if(!opened){notice='Original terminal closed. Showing its saved activity.';await inspect();}
    await activity.markRead(id);sendInspector();
  }
  async function inspect(position){
    const column=Number.isInteger(position)?position:undefined;
    if(inspector){inspector.reveal(column??inspector.viewColumn);sendInspector();return waitForPanel(inspector,column);}
    inspector=vscode.window.createWebviewPanel('ucli.inspector','Agent Work',column??vscode.ViewColumn.Beside,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.file(path.join(context.extensionPath,'media'))]});
    inspector.webview.html=html(inspector.webview,'inspector');
    inspector.webview.onDidReceiveMessage(async message=>{
      try{
        if(message.type==='ready')return sendInspector();
        if(message.projectId!==project()?.id)throw new Error('Project changed. Choose the action again.');
        switch(message.type){
          case 'showAgent':await showSession(message.id);break;
          case 'agent':await openAgent();break;
          case 'changes':await vscode.commands.executeCommand('workbench.view.scm');break;
          case 'artifact':await openArtifact();break;
          case 'track':await trackCommand();break;
          case 'read':await activity.markRead(message.id);break;
          case 'jump':await openAlert(message.id);break;
          case 'file':case 'diff':await evidence(project(),eventById(message.id),message.type==='diff');break;
        }
      }catch(error){report(error);}
    },null,context.subscriptions);
    inspector.onDidDispose(()=>{inspector=undefined;},null,context.subscriptions);
    return waitForPanel(inspector,column);
  }
  async function openArtifact(){
    const files=await vscode.window.showOpenDialog({canSelectMany:false,defaultUri:vscode.Uri.file(folder()),openLabel:'Open output or log'});
    if(files?.[0])await vscode.window.showTextDocument(files[0],{preview:false});
  }
  function registerBrowser(tab,p,url){
    const prior=[...browsers].find(([,b])=>b.tab===tab);
    if(prior&&prior[1].projectId!==p?.id)throw new Error('This browser belongs to a different project.');
    const id=prior?.[0]||crypto.randomUUID();
    browsers.set(id,{tab,projectId:p?.id,url:safeURL(url)});
    remembered.set(p?.id,{id});
    const parsed=new URL(url);
    if(p&&['localhost','127.0.0.1','[::1]'].includes(parsed.hostname)&&parsed.port)projects.notePort(p.id,Number(parsed.port));
  }
  function browserMove(tab){
    const pair=[...browsers].find(([,b])=>b.tab===tab);
    if(!pair||pair[1].projectId!==project()?.id)throw new Error('The Web pane is no longer available.');
    // A native move can emit a close followed by a replacement Tab object.
    return replacement=>{
      if([...browsers].some(([id,b])=>b.tab===replacement&&id!==pair[0]))throw new Error('Web pane changed.');
      browsers.set(pair[0],{...pair[1],tab:replacement});
    };
  }
  function inventory(){
    const panes=isolated?.list()||[];
    for(const [id,s] of sessions)if(terminals.has(id)&&s.owned)panes.push({id,kind:'cli',projectId:s.projectId,name:s.name,status:s.status});
    for(const [id,b] of browsers)panes.push({id,kind:'web',projectId:b.projectId});
    if(panel)for(const [projectId,id] of chatIDs)panes.push({id,kind:'agent',projectId});
    const roots=projects.list();
    return {current:project()?.id,projects:roots.map(p=>({...p,unread:activity.unread(p.id)})),
      panes:panes.filter(p=>roots.some(r=>r.id===p.projectId))};
  }
  function navigationInventory(){
    const tab=vscode.window.tabGroups.activeTabGroup.activeTab;
    const activePane=tab?.input instanceof vscode.TabInputWebview&&tab.input.viewType.endsWith('ucli.chat')?chatIDs.get(project()?.id):
      tab?.input instanceof vscode.TabInputTerminal?[...terminals].find(([,t])=>t===vscode.window.activeTerminal)?.[0]:
      isolated?.active()||[...browsers].find(([,b])=>b.tab===tab)?.[0];
    return {...inventory(),activePane:activePane||null};
  }
  async function controlAction({action,id,kind,projectId,text,requestId,token,index},valid=()=>true){
    if(layouts?.busy()&&['create','focus'].includes(action))throw new Error('Wait for layout recovery to finish.');
    if(!vscode.workspace.isTrusted)throw new Error('Trusted workspace required.');
    const list=inventory();
    if(action==='list')return list;
    if(action==='workspaces')return {api:1,current:list.current,projects:list.projects};
    if(action==='review'){
      if(!Object.hasOwn(reviews,kind))throw Error('Unknown review destination.');
      const owner=project();
      if(!id||owner?.id!==id)throw Error('Select this project in the IDE first.');
      const [label,command]=reviews[kind];
      const choice=await vscode.window.showInformationMessage('Open '+label+' for a local control request?',{
        modal:true,detail:[owner.path,label,'Only this screen is requested. Your choices and the screen contents stay in the IDE.'].join('\n\n')
      },'Open review');
      if(choice!=='Open review'||!valid()||project()?.id!==id||project()?.path!==owner.path||!vscode.workspace.isTrusted)
        throw Error('Review declined or expired.');
      // Dispatch locally. Do not wait on a picker result or return it to the caller.
      void vscode.commands.executeCommand(command).then(undefined,report);
      return {api:1,projectId:id,review:kind,dispatched:true};
    }
    if(action==='capabilities')return {api:1,operations,reviewSections:Object.keys(reviews),requiresReview:['review','tool','draft','output','page','click','fill','navigate'],
      disabled:{send:'Review and send from Agent',shellInput:'Use the project command preview',approvals:'Review requests in the original terminal'}};
    if(action==='tools')return {api:1,tools:desktop.list()};
    if(action==='tool')return desktop.run(id,valid,true);
    if(['connections','attempts','sessions','attention','workflows'].includes(action)){
      if(!id||project()?.id!==id)throw Error('Select this project in the IDE first.');
      const result={api:1,projectId:id};
      if(action==='connections')return {...result,...models.connectionStatus()};
      if(action==='attempts')return {...result,...models.attemptStatus()};
      if(action==='workflows')return {...result,workflows:workflows.overview()};
      if(action==='attention'){
        const {label,due,detail}=assistant.status(id);
        return {...result,label,due,detail,events:activity.list().filter(e=>e.projectId===id&&e.unread)
          .map(({id,paneId,at,state})=>({id,paneId,at,state}))};
      }
      return {...result,sessions:[...sessions.values()].filter(s=>s.projectId===id&&s.owned)
        .map(s=>({id:s.id,openedAt:s.openedAt,live:terminals.has(s.id),status:s.status}))};
    }
    if(action==='overview'){
      if(!id||project()?.id!==id)throw Error('Select this project in the IDE before inspecting its status.');
      const {label,due,detail}=assistant.status(id);
      return {api:1,projectId:id,attention:{label,due,detail},model:models.overview(),workflows:workflows.overview()};
    }
    if(['page','click','fill','navigate'].includes(action))return isolated.control({action,id,text,token,index},valid);
    if(action==='create'){
      if(projectId)await projects.select(projectId);
      folder();
      let created;
      if(kind==='cli'){
        const terminal=await paneManager.openCLI();
        created=[...terminals].find(([,t])=>t===terminal)?.[0];
      }else if(kind==='web'){
        const tab=await paneManager.openWeb();
        created=[...browsers].find(([,b])=>b.tab===tab)?.[0];
      }else if(kind==='agent'){await openChat();created=chatIDs.get(project()?.id);}
      const result=inventory().panes.find(p=>p.id===created);
      if(!result)throw new Error('Pane creation could not be confirmed. Check the workspace.');
      return result;
    }
    if(['events','output','draft'].includes(action)){
      const target=list.panes.find(p=>p.id===id),session=sessions.get(id);
      if(action==='events'&&(target||session?.owned)){
        const events=activity.list().filter(e=>e.paneId===id).map(({id,state,at,paneId,projectId})=>({id,state,at,paneId,projectId}));
        return {api:1,events,closed:!target};
      }
      const owner=project();
      if(!target||!owner||owner.id!==target.projectId)throw new Error('Choose a live pane in the active project.');
      if(action==='draft'&&target.kind==='agent'){
        const original=book().currentID,originalDraft=snapshot().draft;
        const yes=await vscode.window.showWarningMessage('Append text from local control to this Agent draft?',{modal:true,detail:[owner.path,original||'New draft',requestId,text].join('\n\n')},'Append');
        if(yes!=='Append'||!valid()||!panel||chatIDs.get(owner.id)!==id||project()?.id!==owner.id||original!==book().currentID||originalDraft!==snapshot().draft)
          throw new Error('Draft declined, changed or expired.');
        await appendDraft(text,owner.id);
        return {id,requestId,appended:true,submitted:false};
      }
      if(action==='output'&&target.kind==='cli'&&session?.owned){
        const event=activity.list().find(e=>e.paneId===id&&tracker.get(e.turnId));
        if(!event)throw new Error('No tracked output for this pane in this window.');
        const captured=tracker.get(event.turnId).output.slice(-16000);
        const yes=await vscode.window.showWarningMessage('Share this tracked output with the requesting local program?',{modal:true,detail:[owner.path,id,event.turnId,captured].join('\n\n')},'Share once');
        if(yes!=='Share once'||!await liveTerminal(id)||project()?.id!==owner.id||!valid())throw new Error('Output request declined or expired.');
        return {id,turnId:event.turnId,output:captured};
      }
      throw new Error('That operation is unavailable for this pane.');
    }
    const target=[...list.projects,...list.panes].find(p=>p.id===id);
    if(!target)throw new Error('Unknown or closed target.');
    if(action==='inspect')return target;
    if(action!=='focus')throw new Error('Unsupported control action.');
    if(!target.kind)await projects.select(id);
    else if(target.kind==='browser'){
      if(project()?.id!==target.projectId)await projects.select(target.projectId);
      await isolated.control({action,id},valid);
    }else if(target.kind==='cli')await showSession(id);
    else if(target.kind==='agent'){
      if(project()?.id!==target.projectId)await projects.select(target.projectId);
      if(!panel||id!==chatIDs.get(target.projectId))throw new Error('This Agent pane closed.');
      await openChat();
    }else{
      if(project()?.id!==target.projectId)await projects.select(target.projectId);
      const b=browsers.get(id);
      if(!b||!await paneManager.focusTab(b.tab))throw new Error('This browser tab is unavailable.');
    }
    return target;
  }
  nativeWork=createNativeWork(context,{activity,project,projects,sessions,terminals,showSession});
  const desktop=createDesktop(context,{project});
  const control=createControl(context,controlAction);
  const output=vscode.window.createOutputChannel('UCLI local control');
  context.subscriptions.push(output);
  async function startControl(){
    const answer=await vscode.window.showWarningMessage('Allow local control for this window?',{modal:true,detail:'Programs with the session file can list project paths, create and focus panes and read event states, provider names, attempt states, workflow dependencies and attention counts. Requests to open review screens, registered desktop tools, draft changes, tracked output and isolated browser operations each require separate confirmation.'},'Enable for this window');
    if(answer!=='Enable for this window')return;
    const info=await control.start();
    output.clear();output.appendLine('Local control enabled. Keep the session file private. Disable with UCLI: Disable Local CLI Control.');
    output.appendLine('node "'+info.cli+'" --session "'+info.descriptor+'" list');output.show();
  }
  async function stopControl(){desktop.stop();await control.stop();output.clear();output.appendLine('Local control disabled.');vscode.window.showInformationMessage('UCLI local control disabled.');}
  const visible=e=>assistant?.visible(e)??true;
  inbox=createInbox(context,{activity,projects,open:openAlert,visible});
  tracker=commandTracker(context,{activity,refresh:sendInspector});
  paneManager=createPanes(context,{folder,openChat,openAgent,html,recordTerminal,closedTerminal,project,registerBrowser,browserMove,
    selectProject:projects.select,addProject:projects.add,nextUnread:inbox.next,inboxCount:()=>activity.list().filter(e=>e.unread&&visible(e)).length,assistantStatus:()=>assistant?.status(),
    layoutStatus:()=>layouts?.status(),bindTerminal:(tab,term)=>layouts?.registerTerminal(tab,term)});
  layouts=createLayouts(context,{project,projects,panes:paneManager,openChat,inspect,browsers,sessions,terminals,liveTerminal,showSession});
  const launchers=createLaunchers(context,{project,run:runCommand});
  const navigation=createNavigation(context,{projects,inventory:navigationInventory,focus:id=>controlAction({action:'focus',id}),
    history:id=>book(id).conversations,
    openConversation:async(id,conversation)=>{
      await projects.select(id);
      if(project()?.id!==id)throw new Error('The selected project changed.');
      await loadConversation(conversation);
    }});
  const history=createHistory(context,{project,projects,appendDraft,snapshot,localHistory:id=>book(id).conversations,loadConversation,openAgent,activity,sessions,terminals,showSession});
  const refreshChat=()=>panel?.webview.postMessage({type:'state',state:snapshot()});
  models=createModels(context,{project,refresh(){refresh();voice.policyChanged();},refreshStream:refreshChat});
  assistant=createAssistant(context,{project,projects,activity,models,speakResult:request=>voice.speakResult(request),snapshot,browserProfiles:()=>isolated.profiles(),openAlert,openChat,appendDraft,refresh:refreshActivity,sessions,terminals,showSession});
  const workflows=createWorkflows(context,{project,projects,recordTerminal,draft:()=>snapshot().draft,conversation:()=>book().currentID,imported:id=>book().imports?.includes(id),appendDraft,openAlert,activity,launchers,refresh});
  const voice=createVoice(context,{project,projects,appendDraft,models,activity,snapshot,openAlert,saveReply:request=>assistant.saveVoiceReply(request)});
  isolated=createBrowser(context,{project,appendDraft,html,snapshot});
  const devices=createDevices(context,{project,projects,activity,appendDraft,refresh,snapshot,importTake:request=>voice.importTake(request),speakResult:request=>voice.speakResult(request)});
  const publish=createPublish(context,{project});
  const watch=createWatch(context,{project,projects,refresh:refreshActivity});
  const preview=createPreview(context,{project,appendDraft});
  const remote=createRemote(context,{project,recordTerminal,openWeb:paneManager.openWeb,appendDraft,draft:()=>snapshot().draft,conversation:()=>book().currentID,imported:id=>book().imports?.includes(id)});
  async function tools(){
    const rows=[];
    for(const [group,ids] of [["Attention and planning",["ucli.assistant","ucli.reminders","ucli.quiet","ucli.notes","ucli.schedules","ucli.watch","ucli.publishNote"]],["Agents and history",["ucli.model","ucli.planModel","ucli.resumeModel","ucli.nativeReview","ucli.nativeTeam","ucli.modelDiagnostics","ucli.connections","ucli.nativeConnections","ucli.attempts","ucli.stopModel","ucli.externalSessions","ucli.history"]],["Project tools",["ucli.showChanges","ucli.desktop","ucli.workflows","ucli.worktrees","ucli.handoff","ucli.browser","ucli.pickElement","ucli.voice","ucli.importVoice","ucli.voiceHotkeys","ucli.stopVoice"]],["Other devices",["ucli.devices","ucli.pairDevice","ucli.deviceInbox","ucli.revokeDevice","ucli.stopDevices","ucli.remote","ucli.transfer"]]]){
      rows.push({label:group,kind:vscode.QuickPickItemKind.Separator});
      for(const id of ids){
        const item=context.extension.packageJSON.contributes.commands.find(c=>c.command===id);
        rows.push({label:item.icon+' '+item.title.replace(/^UCLI: /,''),id});
      }
    }
    const choice=await vscode.window.showQuickPick(rows,{title:'UCLI tools · '+displayProject(),placeHolder:'Find a tool or choose a section'});
    if(choice)await vscode.commands.executeCommand(choice.id);
  }
  const commands={
    'ucli.tools':tools,
    'ucli.resumeModel':()=>models.resume(),
    'ucli.nativeReview':id=>nativeWork.review(id),
    'ucli.nativeTeam':()=>nativeWork.team(),
    'ucli.modelDiagnostics':()=>models.diagnostics(),
    'ucli.desktop':()=>desktop.show(),
    'ucli.revokeDesktop':()=>desktop.stop(),
    'ucli.browser':()=>isolated.open(),
    'ucli.voiceHotkeys':()=>voice.hotkeys(),
    'ucli.importVoice':()=>voice.importAudio(),
    'ucli.devices':()=>devices.home(),
    'ucli.pairDevice':()=>devices.pair(),
    'ucli.deviceInbox':()=>devices.review(),
    'ucli.revokeDevice':()=>devices.revoke(),
    'ucli.stopDevices':()=>devices.stop(),
    'ucli.assistant':()=>assistant.home(),
    'ucli.reminders':()=>assistant.reminders(),
    'ucli.quiet':()=>assistant.quiet(),
    'ucli.notes':()=>assistant.notes(),
    'ucli.watch':()=>watch.home(),
    'ucli.publishNote':publish,
    'ucli.schedules':()=>assistant.schedules(),
    'ucli.model':()=>models.pick(),
    'ucli.planModel':()=>models.plan(),
    'ucli.connections':()=>models.connections(),
    'ucli.nativeConnections':()=>nativeConnections(),
    'ucli.attempts':()=>models.attempts(),
    'ucli.stopModel':()=>models.stop(),
    'ucli.externalSessions':()=>history.home(),
    'ucli.history':()=>history.search(),
    'ucli.workflows':()=>workflows.home(),
    'ucli.worktrees':()=>workflows.worktrees(),
    'ucli.handoff':()=>workflows.handoff(),
    'ucli.pickElement':()=>preview(),
    'ucli.voice':()=>voice.home(),
    'ucli.stopVoice':()=>voice.stop(),
    'ucli.remote':()=>remote.connections(),
    'ucli.transfer':()=>remote.transfer(),
    'ucli.layouts':layouts.pick,'ucli.saveLayout':()=>layouts.save(),'ucli.savePreset':()=>layouts.save(true),
    'ucli.resumeLayout':layouts.resume,'ucli.projectCommands':launchers.pick,'ucli.addCommand':launchers.add,
    'ucli.nextProject':navigation.nextProject,'ucli.previousProject':navigation.previousProject,
    'ucli.nextPane':navigation.nextPane,'ucli.previousPane':navigation.previousPane,
    'ucli.pickPane':navigation.pickPane,'ucli.searchPrompts':navigation.search,
    'ucli.selectProject':id=>projects.select(typeof id==='string'?id:undefined),'ucli.addProject':projects.add,
    'ucli.openAlert':openAlert,'ucli.inbox':()=>vscode.commands.executeCommand('ucli.inboxView.focus'),
    'ucli.nextUnread':inbox.next,'ucli.startControl':startControl,'ucli.stopControl':stopControl,'ucli.trackCommand':trackCommand,
    'ucli.chat':openChat,'ucli.newChat':newChat,'ucli.openTask':loadConversation,'ucli.inspectTask':inspect,
    'ucli.workspace':paneManager.openWorkspace,'ucli.openCLI':()=>paneManager.openCLI(),'ucli.openWeb':url=>paneManager.openWeb(typeof url==='string'?url:''),'ucli.openPaneLayout':url=>paneManager.openLayout(typeof url==='string'?url:''),
    'ucli.openAgent':openAgent,'ucli.openAgentSession':showSession,'ucli.showChanges':()=>vscode.commands.executeCommand('workbench.view.scm'),
    'ucli.openArtifact':openArtifact,'ucli.refresh':refresh,'ucli.roadmap':roadmap,'ucli.addContext':addContext};
  for(const[name,handler]of Object.entries(commands))context.subscriptions.push(vscode.commands.registerCommand(name,(...args)=>Promise.resolve(handler(...args)).catch(report)));
  context.subscriptions.push(vscode.window.onDidCloseTerminal(closedTerminal));
  for(const terminal of vscode.window.terminals)recordTerminal(terminal,terminal.name,false);
  refresh();if(process.env.UCLI_IDE_OPEN_ROADMAP==='1')await roadmap();
  if(vscode.workspace.workspaceFolders){if(vscode.workspace.getConfiguration('ucli').get('openWorkspaceOnStartup',true))await paneManager.openWorkspace();else if(vscode.workspace.getConfiguration('ucli').get('openChatOnStartup',true))await openChat();}
  if(process.env.UCLI_IDE_OPEN_ROADMAP==='1')await vscode.commands.executeCommand('workbench.view.extension.ucli');
  // The disposable editor driver needs direct access to test the production adapters.
  // Ordinary windows expose no hook publisher, command runner or opt-in bypass.
  if(process.env.UCLI_IDE_QA_DIR)return {snapshot,savePrompt,newChat,loadConversation,openChat,
    importSpeech:voice.importFixture,liveSpeech:voice.liveFixture,refresh,recordTerminal,panes:paneManager,projects,activity,control,openAlert,tracker,layouts,launchers,navigation,navigationInventory};
  return {snapshot,savePrompt,newChat,loadConversation,openChat,refresh,recordTerminal,panes:paneManager};
}
module.exports={activate};
