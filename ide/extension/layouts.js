'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRecipes, safeURL} = require('./recipes');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const editorGroups = () => [...vscode.window.tabGroups.all].sort((a,b) => a.viewColumn-b.viewColumn);
const flat = layout => layout.groups.flatMap(g => g.panes);
const labels = {agent:'Agent',inspector:'Agent work',cli:'Shell',web:'Web',file:'File'};
function describe(layout) {
  const all = flat(layout);
  return Object.keys(labels).map(k=>{
    const count=all.filter(p=>p.kind===k).length;
    return count ? labels[k]+' × '+count : '';
  }).filter(Boolean).join('  ·  ');
}
function relative(root,file){
  const name=path.relative(root,file);
  if(name==='..'||name.startsWith('..'+path.sep)||path.isAbsolute(name)||name.includes(':'))return undefined;
  return name.split(path.sep).join('/')||'.';
}
async function resolveMember(root,name,folder){
  if(!name||path.isAbsolute(name))throw new Error('Missing project path');
  const full=path.resolve(root,name);
  if(!relative(root,full))throw new Error('Outside project');
  const real=await fs.realpath(full);
  if(!relative(await fs.realpath(root),real))throw new Error('Outside project');
  const stat=await fs.stat(real);
  if(folder?!stat.isDirectory():!stat.isFile())throw new Error('Wrong file type');
  return full;
}
function createLayouts(context,{project,projects,panes,openChat,inspect,browsers,sessions,terminals,liveTerminal,showSession}){
  const store=createRecipes(context);
  const previous=new Map(), terminalTabs=new Map(), slots=new Map();
  let timer, generation=0, restoring=false, stopped=false;
  for(const p of projects.list()){
    const last=store.latest(p.id);
    if(last)previous.set(p.id,last);
  }
  function ensure(id){
    if(!id||project()?.id!==id)throw new Error('Project changed. Choose a layout in the current folder.');
  }
  function last(id){return previous.get(id)||store.latest(id);}
  function status(){
    const id=project()?.id,record=last(id);
    return {saved:store.list(id).length,restoring,
      resume:record?{summary:describe(record.layout),updatedAt:record.updatedAt,previous:previous.has(id)}:null};
  }
  function registerTerminal(tab,terminal){
    const id=[...terminals].find(([,t])=>t===terminal)?.[0];
    if(tab?.input instanceof vscode.TabInputTerminal&&sessions.get(id)?.owned)terminalTabs.set(tab,id);
  }
  function activeTerminal(){
    const tab=vscode.window.tabGroups.activeTabGroup.activeTab;
    if(!(tab?.input instanceof vscode.TabInputTerminal))return;
    const pair=[...terminals].find(([,term])=>term===vscode.window.activeTerminal);
    if(!terminalTabs.has(tab)&&pair&&pair[1].name===tab.label)registerTerminal(tab,pair[1]);
  }
  function terminalSlot(id){return slots.get(id)||id;}
  function paneFor(tab,p){
    const input=tab.input;
    if(input instanceof vscode.TabInputText&&input.uri.scheme==='file'){
      if(vscode.workspace.getWorkspaceFolder(input.uri)?.uri.fsPath!==p.path)return;
      const file=relative(p.path,input.uri.fsPath);
      if(!file)return;
      const editor=vscode.window.visibleTextEditors.find(e=>e.document.uri.toString()===input.uri.toString());
      return {kind:'file',path:file,line:(editor?.selection.active.line||0)+1};
    }
    if(input instanceof vscode.TabInputWebview){
      if(input.viewType.endsWith('ucli.chat'))return {kind:'agent'};
      if(input.viewType.endsWith('ucli.inspector'))return {kind:'inspector'};
    }
    const browser=[...browsers].find(([,entry])=>entry.tab===tab&&entry.projectId===p.id);
    if(browser)return {kind:'web',url:safeURL(browser[1].url),slot:terminalSlot(browser[0])};
    const id=terminalTabs.get(tab),terminal=terminals.get(id);
    if(terminal&&sessions.get(id)?.projectId===p.id){
      const cwd=terminal.shellIntegration?.cwd?.fsPath||terminal.creationOptions.cwd;
      const dir=relative(p.path,typeof cwd==='string'?cwd:cwd?.fsPath||p.path);
      if(dir)return {kind:'cli',slot:terminalSlot(id),cwd:dir};
    }
  }
  async function capture(){
    const p=project();ensure(p?.id);
    const geometry=await vscode.commands.executeCommand('vscode.getEditorLayout');
    const groups=editorGroups(), active=vscode.window.tabGroups.activeTabGroup;
    const result={orientation:geometry?.orientation===1?1:0,groups:[],activeGroup:0};
    const seen=new Set();
    for(const [index,g] of groups.entries()){
      const group={panes:[],active:0,size:geometry?.groups?.[index]?.size||1/groups.length};
      for(const tab of g.tabs){
        const item=paneFor(tab,p);
        if(!item||item.slot&&seen.has(item.slot))continue;
        if(item.slot)seen.add(item.slot);
        if(item.kind==='file'||item.kind==='cli'){
          try{await resolveMember(p.path,item.path||item.cwd,item.kind==='cli');}catch{continue;}
        }
        if(g.activeTab===tab)group.active=group.panes.length;
        group.panes.push(item);
      }
      if(g===active)result.activeGroup=result.groups.length;
      result.groups.push(group);
    }
    ensure(p.id);
    if(!result.groups[result.activeGroup]?.panes.length)result.activeGroup=Math.max(0,result.groups.findIndex(g=>g.panes.length));
    return result;
  }
  async function checkpoint(seq=generation){
    const p=project();
    if(!p||restoring||stopped||panes.snapshot().layoutBusy)return;
    const layout=await capture();
    if(!flat(layout).length||stopped||restoring||seq!==generation||project()?.id!==p.id)return;
    const prior=store.latest(p.id);
    if(prior&&JSON.stringify(prior.layout)===JSON.stringify(layout))return prior;
    const saved=await store.checkpoint(p.id,layout);
    panes.refresh();return saved;
  }
  function schedule(){
    clearTimeout(timer);const seq=++generation;
    if(restoring||stopped)return;
    timer=setTimeout(()=>{
      activeTerminal();
      checkpoint(seq).catch(error=>{if(seq===generation&&!stopped)panes.error(error);});
    },600);
  }
  async function save(single=false){
    const p=project();ensure(p?.id);
    let layout=await capture();
    if(!flat(layout).length)throw new Error('Open a project file or UCLI pane before saving a layout.');
    if(single){
      const chosen=await vscode.window.showQuickPick(flat(layout).map((item,index)=>({
        label:labels[item.kind],description:item.path||item.url||item.cwd||p.name,
        detail:'Pane '+(index+1),item
      })),{title:'Save a Pane Preset',placeHolder:'Choose one pane to reopen in the current group'});
      if(!chosen)return;
      layout={orientation:0,activeGroup:0,groups:[{size:1,active:0,panes:[chosen.item]}]};
    }
    const name=await vscode.window.showInputBox({title:single?'Save Pane Preset':'Save Project Layout',
      prompt:describe(layout),placeHolder:'Build and preview',validateInput:v=>!v.trim()||v.trim().length>80?'Enter 1–80 characters.':undefined});
    if(!name)return;
    ensure(p.id);
    const duplicate=store.list(p.id).find(e=>e.name.toLowerCase()===name.trim().toLowerCase());
    if(duplicate&&await vscode.window.showWarningMessage('Replace “'+duplicate.name+'” in '+p.name+'?',{modal:true},'Replace')!=='Replace')return;
    ensure(p.id);
    const saved=await store.save(p.id,name,layout,{replace:!!duplicate});
    panes.refresh();vscode.window.setStatusBarMessage('UCLI saved “'+saved.name+'”',4000);
    return saved;
  }
  function liveId(item,projectId){
    if(!item.slot)return;
    const pool=item.kind==='cli'?terminals:browsers;
    return [...pool.keys()].find(id=>terminalSlot(id)===item.slot&&
      (item.kind==='cli'?sessions:browsers).get(id)?.projectId===projectId);
  }
  async function focusGroup(column){
    const name=['First','Second','Third','Fourth','Fifth','Sixth','Seventh','Eighth','Ninth'][column-1];
    if(!name)throw new Error('Unsupported editor group.');
    await vscode.commands.executeCommand('workbench.action.focus'+name+'EditorGroup');
    for(let i=0;i<50&&vscode.window.tabGroups.activeTabGroup.viewColumn!==column;i++)await wait(20);
    if(vscode.window.tabGroups.activeTabGroup.viewColumn!==column)throw new Error('Editor group unavailable.');
  }
  async function show(item,column,p,fresh){
    ensure(p.id);
    if(item.kind==='agent')return openChat(column);
    if(item.kind==='inspector')return inspect(column);
    if(item.kind==='file'){
      const file=await resolveMember(p.path,item.path,false);
      const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      const line=Math.max(0,Math.min(doc.lineCount-1,(item.line||1)-1));
      ensure(p.id);
      return vscode.window.showTextDocument(doc,{preview:false,viewColumn:column,selection:new vscode.Range(line,0,line,0)});
    }
    const id=liveId(item,p.id);
    if(item.kind==='cli'){
      if(id&&await liveTerminal(id)){
        await showSession(id);
        return;
      }
      if(!fresh)throw new Error('Disconnected shell in '+item.cwd);
      const cwd=await resolveMember(p.path,item.cwd,true);ensure(p.id);
      const terminal=await panes.openCLI({cwd,viewColumn:column});
      const next=[...terminals].find(([,t])=>t===terminal)?.[0];
      if(next&&item.slot)slots.set(next,item.slot);
      return;
    }
    if(item.kind==='web'){
      if(id&&browsers.has(id)){
        if(!await panes.focusTab(browsers.get(id).tab))throw new Error('Existing browser unavailable.');
        return;
      }
      await focusGroup(column);ensure(p.id);
      const tab=await panes.openWeb(safeURL(item.url));
      const next=[...browsers].find(([,b])=>b.tab===tab)?.[0];
      if(next&&item.slot)slots.set(next,item.slot);
    }
  }
  async function apply(record,{fresh=false}={}){
    if(!record)throw new Error('This layout is no longer available.');
    if(restoring||panes.snapshot().layoutBusy)throw new Error('A layout is already opening.');
    ensure(record.projectId);
    const p=project(),layout=record.layout,skipped=[];
    const single=layout.groups.length===1&&flat(layout).length===1;
    const column=vscode.window.tabGroups.activeTabGroup.viewColumn;
    restoring=true;++generation;clearTimeout(timer);panes.refresh();
    let opened=0;
    try{
      if(!single){
        const sum=layout.groups.reduce((total,g)=>total+g.size,0);
        await vscode.commands.executeCommand('vscode.setEditorLayout',{orientation:layout.orientation,
          groups:layout.groups.map(g=>({size:g.size/sum}))});
      }
      // Activate each selected tab last, then finish with the saved focus group.
      const order=(items,selected)=>items.map((item,index)=>({item,index}))
        .sort((a,b)=>Number(a.index===selected)-Number(b.index===selected));
      for(const {item:group,index} of order(layout.groups,layout.activeGroup)){
        for(const {item} of order(group.panes,group.active)){
          ensure(p.id);
          try{
            await show(item,single?column:index+1,p,fresh);
            opened++;
          }catch(error){
            skipped.push(item.kind==='file'?item.path+' unavailable':error.message);
          }
        }
      }
      if(record.id==='last'&&!skipped.length)previous.delete(p.id);
      const summary='Opened '+opened+' of '+flat(layout).length+' panes.';
      if(skipped.length)vscode.window.showWarningMessage(summary+' '+skipped.slice(0,3).join(' · '));
      else vscode.window.setStatusBarMessage('UCLI · '+summary,5000);
      return {opened,skipped};
    }finally{
      restoring=false;panes.refresh();
      if(!skipped.length)schedule();
    }
  }
  async function preview(record){
    if(!record)throw new Error('No previous layout for this project yet.');
    ensure(record.projectId);
    const all=flat(record.layout),disconnected=[];
    for(const item of all.filter(i=>i.kind==='cli')){
      if(!await liveTerminal(liveId(item,record.projectId)))disconnected.push(item);
    }
    const lines=all.map(i=>labels[i.kind]+(i.path?' · '+i.path:i.url?' · '+i.url:i.cwd?' · '+i.cwd:'')+
      (disconnected.includes(i)?' (disconnected)':''));
    const options=disconnected.length?['Restore views','Restore with fresh shells']:['Restore'];
    const detail=[project().path,lines.join('\n'),disconnected.length?
      'Restore views skips disconnected shells. Fresh shells start empty. Commands and agent sessions will not restart.':
      'Live panes will be reused. Missing browser panes open the listed addresses.'].join('\n\n');
    const action=await vscode.window.showInformationMessage('Open “'+record.name+'”?',{modal:true,detail},...options);
    if(!options.includes(action))return;
    return apply(record,{fresh:action==='Restore with fresh shells'});
  }
  async function pick(){
    const id=project()?.id;ensure(id);
    const items=store.list(id).map(r=>({label:r.name,description:describe(r.layout),record:r,
      buttons:[{iconPath:new vscode.ThemeIcon('trash'),tooltip:'Delete saved layout'}]}));
    const prior=last(id);
    if(prior)items.unshift({label:previous.has(id)?'Previous session':'Latest workspace',record:prior,description:describe(prior.layout)});
    items.push({label:'$(save) Save current layout…',type:'save'},{label:'$(add) Save one pane…',type:'pane'});
    const picker=vscode.window.createQuickPick();
    picker.title='Layouts · '+project().name;
    picker.placeholder='Choose a layout to review, or save the panes you have open';
    picker.items=items;picker.matchOnDescription=true;
    const choice=await new Promise(resolve=>{
      let settled=false;
      function finish(value){if(settled)return;settled=true;picker.dispose();resolve(value);}
      picker.onDidTriggerItemButton(e=>finish({remove:e.item.record}));
      picker.onDidHide(()=>finish());
      picker.onDidAccept(()=>finish(picker.selectedItems[0]||picker.activeItems[0]));
      picker.show();
    });
    if(!choice)return;
    ensure(id);
    if(choice.remove){
      const yes=await vscode.window.showWarningMessage('Delete “'+choice.remove.name+'”?',{modal:true,detail:'Open panes will stay open.'},'Delete');
      if(yes==='Delete'){ensure(id);await store.remove(id,choice.remove.id);panes.refresh();}
      return;
    }
    if(choice.type)return save(choice.type==='pane');
    return preview(choice.record);
  }
  context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(e=>{
    for(const tab of e.closed)terminalTabs.delete(tab);
    schedule();
  }),vscode.window.tabGroups.onDidChangeTabGroups(schedule),
    vscode.window.onDidChangeActiveTerminal(schedule),
    vscode.window.onDidChangeTextEditorSelection(e=>{if(e.kind)schedule();}),
    {dispose(){stopped=true;clearTimeout(timer);}});
  return {store,capture,save,apply,checkpoint,pick,status,registerTerminal,schedule,
    resume:()=>preview(last(project()?.id)),last:()=>last(project()?.id),busy:()=>restoring};
}
module.exports={createLayouts};
