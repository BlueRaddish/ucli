'use strict';
const vscode=require('vscode');
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const literal=s=>String(s??'').replace(/[\s\x00-\x1f\x7f]+/gu,' ').replaceAll('$(','\\$(').slice(0,300);
const safeId=s=>typeof s==='string'&&/^[a-z0-9._:-]{1,160}$/i.test(s);
function decode(source,stat){
  const sessions=[];
  const date=(s,otherwise)=>Number.isFinite(Date.parse(s))?new Date(s).toISOString():otherwise;
  const fallback=stat.mtime.toISOString();
  if(source.trimStart().startsWith('{')){
    let parsed;
    try{parsed=JSON.parse(source);}catch{}
    if(Array.isArray(parsed?.sessions)){
      for(const item of parsed.sessions.slice(0,500)){
        if(!safeId(item?.session_id)||typeof item.directory!=='string')continue;
        sessions.push({agent:literal(item.kind||item.agent),id:item.session_id,folder:item.directory,
          owner:literal(item.profile||parsed.host||'cly'),at:date(item.updated||item.started,date(parsed.created,fallback)),messages:[]});
      }
      return sessions;
    }
  }
  let agent,folder,id,at;
  const messages=[];
  for(const line of source.split(/\r?\n/)){
    if(!line.trim())continue;
    let row;
    try{row=JSON.parse(line);}catch{throw new Error('Invalid JSONL. Choose a complete transcript.');}
    if(!row||typeof row!=='object')continue;
    if(row.type==='session_meta'||row.type==='response_item'){
      const p=row.payload||{};
      if(agent&&agent!=='Codex')throw new Error('Mixed session types.');
      agent='Codex';
      if(row.type==='session_meta'){
        const sid=p.id||p.session_id;
        if(id&&id!==sid)throw new Error('Mixed session identifiers.');
        if(id&&folder!==p.cwd)throw new Error('Transcript spans multiple folders.');
        id=sid;folder=p.cwd;
      }else if(p.type==='message')add(p.role,p.content,row.timestamp);
    }else if(['assistant','user'].includes(row.type)&&row.sessionId){
      if(agent&&agent!=='Claude Code'||id&&id!==row.sessionId)throw new Error('Mixed session identifiers.');
      agent='Claude Code';id=row.sessionId;folder=folder||row.cwd;
      if(row.cwd&&folder!==row.cwd)throw new Error('Transcript spans multiple folders.');
      if(!row.isMeta&&!row.isSidechain)add(row.type,row.message?.content,row.timestamp);
    }
  }
  function add(role,content,stamp){
    if(!['user','assistant'].includes(role))return;
    const text=typeof content==='string'?content:Array.isArray(content)?content.filter(c=>['text','input_text','output_text'].includes(c?.type)&&typeof c.text==='string').map(c=>c.text).join('\n'):'';
    if(text.trim()){at=date(stamp,fallback);messages.push({role,text,at});}
  }
  if(agent&&safeId(id)&&typeof folder==='string'&&messages.length)sessions.push({agent,folder,id,at:at||fallback,owner:'Native export',messages});
  return sessions;
}
function searchSessions(rows,query){
  const words=query.match(/(?:[^\s"]*"[^"]*"|[^\s"]+)/g)||[];
  const terms=words.map(word=>{
    const match=/^(agent|project|date|text|owner|id|origin):(.+)$/i.exec(word);
    return {key:match?.[1].toLowerCase(),value:(match?.[2]||word).replace(/^"|"$/g,'').toLowerCase()};
  });
  const matches=[];
  for(const r of rows){
    const fields={project:r.folder,agent:r.agent,date:r.at,owner:r.owner,id:r.id,origin:r.local?'saved':r.file};
    const lookup=Object.values(fields).join(' ').toLowerCase();
    const remaining=terms.filter(({key,value})=>!(key?key!=='text'&&String(fields[key]).toLowerCase().includes(value):lookup.includes(value)));
    if(remaining.some(t=>t.key&&!['text','date'].includes(t.key)))continue;
    const hit=r.messages.find(m=>remaining.every(({key,value})=>{
      if(key==='date')return String(m.at).toLowerCase().includes(value);
      return (key==='text'?m.text:m.at+' '+m.text).toLowerCase().includes(value);
    })&&terms.every(t=>t.key!=='date'||String(m.at).toLowerCase().includes(t.value)));
    if(!hit&&(remaining.length||(r.messages.length&&terms.some(t=>t.key==='date'))))continue;
    matches.push({r,hit});
    if(matches.length===150)break;
  }
  return matches;
}
function createHistory(context,{project,projects,appendDraft,snapshot,localHistory,loadConversation,openAgent,activity,sessions,terminals,showSession}){
  const ui=vscode.window,sources=new Map(),documents=new Map(),scheme='ucli-transcript';
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(scheme,{provideTextDocumentContent:uri=>documents.get(uri.path)||'This temporary transcript has been cleared.'}),
    vscode.workspace.onDidCloseTextDocument(doc=>{if(doc.uri.scheme===scheme)documents.delete(doc.uri.path);}),
    {dispose(){sources.clear();documents.clear();}});
  const check=p=>{if(!p||project()?.id!==p.id||!vscode.workspace.isTrusted)throw new Error('Select the original trusted project first.');};
  async function add(selectedFiles){
    const p=project();check(p);
    const files=selectedFiles||await ui.showOpenDialog({title:'Choose cly snapshots or native Codex / Claude Code transcripts',canSelectMany:true,filters:{Sessions:['json','jsonl']}});
    if(!files?.length)return;
    const retained=[...sources].filter(([file])=>!files.some(f=>f.fsPath===file));
    if(files.length>12||retained.length+files.length>24)throw new Error('Choose up to 12 files at once and 24 per window.');
    const plans=[];let total=0;
    for(const file of files){
      if(file.scheme!=='file')throw new Error('Local files only.');
      const stat=await fs.lstat(file.fsPath);
      if(!stat.isFile()||stat.size>16*1024*1024||!/\.(json|jsonl)$/i.test(file.fsPath))throw new Error('Choose regular JSON or JSONL files up to 16 MiB.');
      total+=stat.size;
      plans.push({file:file.fsPath,stat});
    }
    if(total+retained.reduce((s,[,f])=>s+f.size,0)>32*1024*1024)throw new Error('Clear unused sources before adding more than 32 MiB.');
    const answer=await ui.showWarningMessage('Index selected session files for this window?',{modal:true,
      detail:[p.path,'Only matching project folders. Reads session identifiers, user / assistant text and timestamps. Sensitive text may be present. No tool output, automatic refresh or provider connection.',...plans.map(row=>row.file+' ('+row.stat.size+' bytes)')].join('\n\n')},'Index selected');
    if(answer!=='Index selected')return;
    const root=await fs.realpath(p.path),next=[];
    for(const {file,stat} of plans){
      const handle=await fs.open(file,'r');
      try{
        const now=await handle.stat();
        if(!now.isFile()||now.dev!==stat.dev||now.ino!==stat.ino||now.size!==stat.size||now.mtimeMs!==stat.mtimeMs)throw new Error('Source changed. Review it again.');
        const buf=Buffer.alloc(stat.size+1);
        const n=await handle.read(buf,0,buf.length,0);
        if(n.bytesRead!==stat.size)throw new Error('Incomplete source. Choose a stable export.');
        const rows=decode(buf.subarray(0,stat.size).toString('utf8').replace(/^\uFEFF/,''),stat)
          .filter(row=>path.isAbsolute(row.folder)&&path.relative(p.path,row.folder)==='');
        const after=await handle.stat();
        if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||path.relative(root,await fs.realpath(p.path))!=='')throw new Error('File or project changed while indexing.');
        if(rows.length)next.push([file,{rows,projectId:p.id,size:stat.size}]);
      }finally{await handle.close();}
    }
    check(p);
    for(const {file} of plans)sources.delete(file);
    if(!next.length)throw new Error('No supported sessions matched this project folder.');
    for(const pair of next)sources.set(...pair);
    return search();
  }
  function list(){
    const all=[];
    for(const [file,entry] of sources){
      if(!projects.list().some(p=>p.id===entry.projectId))continue;
      for(const row of entry.rows)all.push({...row,file,projectId:entry.projectId});
    }
    for(const p of projects.list())for(const c of localHistory(p.id)){
      all.push({local:true,projectId:p.id,owner:p.name,folder:p.path,id:c.id,agent:'UCLI',at:c.updated,
        messages:c.messages.map(m=>({text:m.text,at:m.savedAt||c.updated,role:m.role||'user'}))});
    }
    return all.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
  }
  function matchLive(r){
    if(!['claude','claude code'].includes(r.agent.toLowerCase()))return;
    const lastByPane=new Map();
    for(const e of activity.list()){
      if(e.source==='Claude Code'&&e.projectId===r.projectId&&!lastByPane.has(e.paneId))lastByPane.set(e.paneId,e);
    }
    const matches=[...lastByPane.values()].filter(e=>e.sessionId===r.id&&terminals.has(e.paneId)&&
      sessions.get(e.paneId)?.owned&&sessions.get(e.paneId).projectId===r.projectId);
    return matches.length===1?matches[0].paneId:undefined;
  }
  async function search(){
    const rows=list();
    const query=await ui.showInputBox({title:'Search session history',prompt:'Search saved UCLI prompts and '+sources.size+' selected files · names, date, folder, agent or text',placeHolder:'agent:Codex project:app date:2026-12 text:"search phrase"'});
    if(query===undefined)return;
    const picks=searchSessions(rows,query).map(({r,hit})=>({
      label:literal(r.agent+' · '+(hit?.text||r.id)),description:(r.local?'Saved prompt':'Read only')+' · '+(hit?.at||r.at||'').slice(0,16),
      detail:literal(r.folder+' · '+r.owner+' · '+r.id),r,hit}));
    if(!picks.length){void ui.showInformationMessage('No matches. Add an export from External Sessions to search native history.');return;}
    const selected=await ui.showQuickPick(picks,{title:'Session history · up to 150 matches',matchOnDetail:true});
    if(!selected)return;
    const {r,hit}=selected;
    if(r.local){await projects.select(r.projectId);if(project()?.id===r.projectId)await loadConversation(r.id);return;}
    const p=projects.list().find(p=>p.id===r.projectId);
    if(!p||!sources.get(r.file)?.rows.some(row=>row.messages===r.messages))throw new Error('That source is no longer available.');
    await projects.select(p.id);check(p);
    const header=[r.agent+' · '+r.id,'Source label · '+r.owner,r.folder,r.file,r.at,'Read only · account and live process unverified'].join('\n');
    const live=matchLive(r);
    const action=await ui.showQuickPick([...(live?[{label:'Show matching live Claude terminal',description:'Session ID matches · verify the account in the terminal',id:'live'}]:[]),...(r.messages.length?[{label:'Open read-only transcript',id:'view'},{label:'Review matching message for handoff',id:'draft'}]:[]),
      {label:'Open fresh native terminal…',description:'No history or text sent',id:'new'},{label:'View source details',id:'info'}],
      {title:'Exact resume unavailable · no verified account binding',placeHolder:literal(r.agent+' · '+r.id)});
    if(!action)return;
    check(p);
    if(!sources.get(r.file)?.rows.some(row=>row.messages===r.messages))throw new Error('Index changed. Search again.');
    if(action.id==='live'){
      if(!live||matchLive(r)!==live)throw new Error('The original session has changed. Search again.');
      return showSession(live);
    }
    if(action.id==='new')return openAgent();
    if(action.id==='draft'){
      const text=(hit||r.messages.at(-1)).text;
      const before=snapshot();
      const edit=await ui.showInputBox({title:'Review handoff to '+p.name+' · draft only',value:text.slice(0,8000),prompt:'First 8,000 characters. Remove sensitive details before attaching.'});
      if(edit?.trim()){
        check(p);
        const now=snapshot();
        if(before.draft!==now.draft||before.conversation?.id!==now.conversation?.id||
           !sources.get(r.file)?.rows.some(row=>row.messages===r.messages))throw new Error('Source or draft changed. Review the handoff again.');
        await appendDraft(edit,p.id);
      }
      return;
    }
    const uri=vscode.Uri.from({scheme,path:'/'+crypto.randomUUID()+'.txt'});
    let body=header,focus=0;
    if(action.id==='view')for(const m of r.messages){
      if(m===hit)focus=body.split('\n').length+1;
      body+='\n\n'+m.at+' · '+m.role+'\n'+m.text;
    }
    documents.set(uri.path,body);
    const editor=await ui.showTextDocument(await vscode.workspace.openTextDocument(uri),{preview:true});
    editor.revealRange(new vscode.Range(focus,0,focus,0),vscode.TextEditorRevealType.AtTop);
  }
  async function home(){
    const doc=vscode.window.activeTextEditor?.document;
    const active=doc?.uri.scheme==='file'&&!doc.isDirty&&/\.(jsonl|json)$/i.test(doc.uri.fsPath)?doc.uri:undefined;
    const choice=await ui.showQuickPick([...(active?[{label:'Review active session file…',description:literal(path.basename(active.fsPath)),run:()=>add([active])}]:[]),
      {label:'Search saved and selected sessions',run:search},{label:'Add session files…',description:'cly JSON, Codex or Claude Code JSONL',run:add},
      ...[...sources].map(([file,entry])=>({
        label:'Remove '+literal(path.basename(file)),detail:literal(file),description:entry.rows.length+' read-only sessions',run:()=>sources.delete(file)})),
      {label:'Clear external index',description:sources.size+' files · open tabs stay visible',run:()=>sources.clear()}],
      {title:'External Sessions · read only for this window'});
    return choice?.run();
  }
  return {home,search,add};
}
module.exports={createHistory,decode,searchSessions};
