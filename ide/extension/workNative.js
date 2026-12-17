'use strict';
const {randomBytes}=require('node:crypto');
const fields=require('./workNativeFields');
const source='Claude Code';
const literal=s=>String(s).replaceAll('$(','\\$(').replace(/[\p{Cc}\p{Cf}]/gu,' ');
const escaped=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const binding=e=>JSON.stringify([e.id,e.projectId,e.paneId,e.sessionId,e.turnId,e.at,e.state,e.source,e.native,e.file]);
function subject(e){
  const m=e.native;
  if(m?.agentId)return 'id:'+m.agentId;
  if(m?.member)return JSON.stringify(['member',m.team,m.member]);
  return 'session';
}
function actor(e){
  const m=e.native;
  return [m?.member,m?.agentType,m?.agentId].filter(Boolean).join(' · ')||'Session';
}
function current(events,event){
  const index=events.findIndex(e=>e.id===event.id);
  if(index<0||binding(events[index])!==binding(event)||!event.sessionId||event.source!==source)return false;
  const newer=events.slice(0,index).filter(e=>e.paneId===event.paneId&&e.projectId===event.projectId&&e.source===source);
  return !newer.some(e=>e.sessionId!==event.sessionId||
    (e.turnId&&event.turnId&&e.turnId!==event.turnId)||
    ['running','failed','ended','result'].includes(e.state)||
    (subject(e)===subject(event)&&(e.state==='waiting'||e.native?.kind==='memberStop'||e.state==='log'&&event.state==='waiting')));
}
function group(events,projectId){
  const sessions=new Map();
  for(const e of events){
    if(e.projectId!==projectId||e.source!==source||!e.sessionId||!e.native)continue;
    const m=fields.clean(e.native);
    if(!m)continue;
    const key=JSON.stringify([e.paneId,e.sessionId]);
    if(!sessions.has(key))sessions.set(key,{pane:e.paneId,session:e.sessionId,members:new Map()});
    const members=sessions.get(key).members;
    const id=subject(e);
    if(!members.has(id))members.set(id,{name:actor(e),latest:e,tasks:new Map(),attention:undefined});
    const row=members.get(id);
    if(m.member&&m.agentId&&!row.name.includes(m.member))row.name=actor(e);
    if(m.team&&!row.team)row.team=m.team;
    if(m.taskId&&['taskCreated','taskCompleted'].includes(m.kind)&&!row.tasks.has(m.taskId))row.tasks.set(m.taskId,m.kind);
    if(!row.request&&e.state==='waiting')row.request=e;
    if(!row.attention&&e.state==='waiting'&&current(events,e))row.attention=e;
  }
  return [...sessions.values()];
}
function details(event,project,open,observed=[]){
  const meta=event.native;
  return [
    'Project · '+project.path,
    'Claude Code · '+actor(event),
    'Account · check in the native terminal',
    'Session · '+(event.sessionId||'Unknown'),
    'Turn · '+(event.turnId||'Unknown'),
    'Task · '+(meta?.taskId||'Unknown'),
    ...(observed.length?['Other task reports for this member · '+observed.join(', ')+' · Confirm assignment in Claude Code']:[]),
    'Tool · '+(meta?.tool||'Unknown'),
    'Argument names · '+(meta?.fields?.join(', ')||'Unavailable'),
    'Project file · '+(event.file||'Unknown or outside this project'),
    'Reported permission mode · '+(meta?.mode||'Unknown'),
    new Date(event.at).toLocaleString(),
    open?'Check the exact arguments, account, scope and current prompt in Claude Code. Only the native terminal can receive your decision.':
      'Historical observation. A newer event arrived or the original terminal is unavailable. No decision can be sent.'
  ].join('\n\n');
}
function createNativeWork(context,{activity,project,projects,sessions,terminals,showSession,vscode=require('vscode')}){
  const ui=vscode.window;
  let panel,last='',owner;
  const list=()=>activity.list();
  const requireProject=p=>{
    if(!p||project()?.id!==p.id||project()?.path!==p.path||!vscode.workspace.isTrusted)
      throw new Error('Select the original trusted project to inspect this native event.');
  };
  function live(e,t){
    const s=sessions.get(e.paneId);
    return !!t&&s?.id===e.paneId&&s.projectId===e.projectId&&s.owned===true&&terminals.get(e.paneId)===t&&
      ui.terminals.includes(t)&&t.exitStatus===undefined;
  }
  async function review(id){
    const p=project();requireProject(p);
    const events=list().filter(e=>e.source===source&&e.projectId===p.id);
    let event,terminal;
    if(id!==undefined){
      event=events.find(e=>e.id===id);
      terminal=event&&terminals.get(event.paneId);
    }
    else{
      const rows=events.filter(e=>e.state==='waiting').map(e=>({label:literal(e.title),description:literal(actor(e)),
        detail:literal([new Date(e.at).toLocaleString(),e.sessionId||'Unknown session',e.turnId||'Unknown turn'].join(' · ')),event:e,terminal:terminals.get(e.paneId)}));
      if(!rows.length)return void ui.showInformationMessage('No Claude Code requests recorded for this project.');
      const chosen=await ui.showQuickPick(rows,{title:'Review native requests · '+p.name,matchOnDetail:true,
        placeHolder:'Inspect the original request. UCLI never approves, denies or sends an answer.'});
      if(!chosen)return;
      ({event,terminal}=chosen);
    }
    if(!event||(!event.native&&event.state!=='waiting'))throw new Error('This native event expired or belongs to another project.');
    requireProject(p);
    const observed=event.native?.agentId?[...new Set(events.filter(e=>e.paneId===event.paneId&&e.sessionId===event.sessionId&&
      e.native?.agentId===event.native.agentId&&e.native.taskId&&e.native.taskId!==event.native.taskId).map(e=>e.native.taskId))].slice(0,8):[];
    const canOpen=()=>live(event,terminal)&&current(list(),event);
    const open=canOpen(),button='Show original terminal';
    const choice=await ui.showInformationMessage(event.title,{modal:true,detail:details(event,p,open,observed)},...(open?[button]:[]));
    if(!open||choice!==button)return;
    requireProject(p);
    if(!canOpen())throw new Error('The original request changed. Review the latest event.');
    await showSession(event.paneId);
    requireProject(p);
    if(!canOpen()||ui.activeTerminal!==terminal)throw new Error('Could not confirm the original request. It remains unread.');
    if(event.unread)await activity.markRead(event.id);
  }
  function refresh(){
    if(!panel)return;
    const p=project();
    if(!p||owner.id!==p.id||p.path!==owner.path||!vscode.workspace.isTrusted){
      if(last!=='closed'){
        panel.webview.html='<body>Project changed. Reopen Native Team Activity in the intended project.</body>';last='closed';
      }
      return;
    }
    const events=list(),rows=group(events,p.id);
    const reports=activity.taskOwners?.(p.id)||[];
    const cards=rows.map(row=>{
      const assignments=require('./workAssignments').owners(row,reports,events);
      const owners=assignments.map(a=>'<li>Task '+escaped(a.taskId)+' · Last owner · '+
        escaped(a.member?.name||'Unknown')+' · '+escaped(new Date(a.at).toLocaleTimeString())+'</li>').join('');
      const items=[...row.members.values()].map(member=>{
        const e=member.attention||member.latest;
        const observed=fields.describe(e.native);
        const present=live(e,terminals.get(e.paneId))&&current(events,e);
        const previous=member.request&&member.request!==e?'<button data-event="'+escaped(member.request.id)+
          '">Previous request · '+escaped(member.request.native.tool||'Input')+'</button>':'';
        const tasks=[...member.tasks].map(([id,kind])=>'<li>Task '+escaped(id)+' · '+(kind==='taskCompleted'?'completion reported':'creation reported')+'</li>').join('');
        return '<article><h3>'+escaped(member.name)+'</h3>'+
          (member.team?'<p>'+escaped(member.team)+'</p>':'')+
          '<p class="'+(member.attention&&present?'waiting':'')+'">'+escaped(observed.title)+'</p>'+
          '<p>'+escaped(new Date(e.at).toLocaleString())+' · '+(present?'Terminal open':'Historical')+'</p>'+
          '<p>Turn · '+escaped(e.turnId||'Unknown')+'</p>'+
          (tasks?'<ul>'+tasks+'</ul>':'')+
          '<button data-event="'+escaped(e.id)+'">'+(member.attention&&present?'Review request':'Inspect event')+'</button>'+previous+'</article>';
      }).join('');
      return '<section><h2>Session · '+escaped(row.session)+'</h2><p>Pane · '+escaped(row.pane)+'</p>'+
        (owners?'<ul class="owners">'+owners+'</ul>':'')+'<div>'+items+'</div></section>';
    }).join('');
    const signature=JSON.stringify([p.id,cards]);
    if(last===signature)return;
    last=signature;
    const nonce=randomBytes(16).toString('hex');
    panel.webview.html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-'+nonce+'\'; style-src \'nonce-'+nonce+'\'">'+
      '<style nonce="'+nonce+'">'+
      'body{max-width:1100px;margin:0 auto;padding:24px;overflow-wrap:anywhere;line-height:1.55}h1{font-size:22px}h2{font-size:15px;margin:24px 0 0}h3{font-size:15px;margin:0}p{margin:6px 0;color:var(--vscode-descriptionForeground)}'+
      'div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:12px}article{padding:16px;background:var(--vscode-sideBar-background);border:1px solid var(--vscode-panel-border)}'+
      'button{padding:6px 10px;margin-top:12px;border:1px solid transparent;background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer}button+button{margin-left:6px}.owners{padding:10px 18px;list-style-position:inside;background:var(--vscode-textBlockQuote-background);border-left:3px solid var(--vscode-textBlockQuote-border)}button:hover{background:var(--vscode-button-hoverBackground)}button:focus-visible{outline:2px solid var(--vscode-focusBorder)}.waiting{color:var(--vscode-editorWarning-foreground)}</style></head>'+
      '<body data-view="native-team"><h1>Native team activity</h1><p>'+escaped(p.path)+'</p>'+
      '<p>Task creation identifies the reporter. Last owner shows a confirmed owner update observed in this window. Check current assignments and access in Claude Code.</p>'+
      (cards||'<h2>No native observations yet</h2><p>Open an agent terminal and choose Claude Code with team activity. Use the native CLI to start or resume work.</p>')+
      '<script nonce="'+nonce+'">const api=acquireVsCodeApi();document.addEventListener("click",e=>{const id=e.target.dataset.event;if(id)api.postMessage({id})})</script></body></html>';
  }
  function team(){
    const p=project();requireProject(p);
    owner=p;
    if(panel){panel.reveal();refresh();return;}
    panel=ui.createWebviewPanel('ucli.nativeTeam','Native Team Activity',vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[]});
    panel.webview.onDidReceiveMessage(m=>{
      if(typeof m?.id!=='string'||owner.id!==project()?.id)return;
      review(m.id).catch(error=>ui.showWarningMessage(error.message));
    });
    panel.onDidDispose(()=>{panel=undefined;last='';});
    panel.onDidChangeViewState(refresh);
    refresh();
  }
  context.subscriptions.push(projects.onChange(refresh),{dispose(){panel?.dispose();}});
  return {review,team,refresh};
}
module.exports={createNativeWork,current,group,details};
