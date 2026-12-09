'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');

const kinds={
  diagnostics:'Editor diagnostics',
  syntax:'JavaScript syntax check',
  metadata:'Saved file details'
};
const literal=s=>s.replaceAll('$(','\\$(').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ');
const limit=10*60*1000;
const node=process.platform==='win32'?path.join(process.env.ProgramFiles,'nodejs','node.exe'):'/usr/bin/node';

// The input travels over stdin. No workspace executable, parser plugin,
// NODE_OPTIONS or repository config is passed to the child.
function syntax(text,module,signal,exec=node){
  if(Buffer.byteLength(text)>256*1024)throw Error('Choose a JavaScript file up to 256 KiB.');
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=spawn(exec,['--check','--input-type='+(module?'module':'commonjs')],{
      cwd:path.dirname(exec),env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{},
      stdio:['pipe','ignore','pipe'],windowsHide:true,shell:false,signal,timeout:8000});
    let diagnostic='',inputFailed=false;
    child.stderr.on('data',data=>{if(diagnostic.length<4096)diagnostic+=data.toString().slice(0,4096);});
    child.stdin.on('error',()=>{inputFailed=true;});
    child.on('error',()=>reject(Error('Syntax check stopped or Node.js unavailable.')));
    child.on('close',(code,reason)=>{
      if(signal.aborted||reason||inputFailed)return reject(Error('Syntax check interrupted.'));
      if(code===0)return resolve({syntax:'valid'});
      const match=diagnostic.match(/^\[stdin\]:(\d+)/);
      if(code===1&&match&&diagnostic.includes('SyntaxError:'))return resolve({syntax:'invalid',line:Number(match[1])});
      reject(Error('Syntax result unavailable.'));
    });
    child.stdin.end(text);
  });
}
function createDesktop(context,{project},vscode=require('vscode')){
  const {window:ui,workspace}=vscode;
  const grants=new Map(),log=[];
  let active;
  function available(p,doc){
    return !!(p&&workspace.isTrusted&&!vscode.env.remoteName&&project()?.id===p.id&&project()?.path===p.path&&
      doc&&!doc.isClosed&&doc.uri.scheme==='file'&&workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath===p.path);
  }
  const description=row=>literal(row.file)+' · '+kinds[row.kind];
  function revoke(id){
    if(active?.id===id)active.controller.abort();
    grants.delete(id);
  }
  function prune(){
    for(const [id,g] of grants)if(g.expires<=Date.now()||!available(g.p,g.doc))revoke(id);
  }
  function list(){
    prune();
    return [...grants.values()].map(({id,p,kind,expires})=>({id,projectId:p.id,kind,expires}));
  }
  function stop(){
    for(const id of grants.keys())revoke(id);
  }
  context.subscriptions.push({dispose:stop},workspace.onDidCloseTextDocument(prune));
  async function bind(){
    const p=project();
    if(!p||!workspace.isTrusted||vscode.env.remoteName)throw Error('Select a trusted local project.');
    const documents=workspace.textDocuments.filter(doc=>available(p,doc));
    if(!documents.length)throw Error('Open a project file first.');
    const row=await ui.showQuickPick(documents.map(doc=>({label:literal(path.relative(p.path,doc.uri.fsPath)),doc})),
      {title:'Choose an open project file',placeHolder:'Closing the document ends access'});
    if(!row)return;
    const {doc}=row;
    const file=doc.uri.fsPath;
    const kind=await ui.showQuickPick([
      {label:kinds.diagnostics,id:'diagnostics',detail:'Counts only, from the current editor cache'},
      {label:kinds.metadata,id:'metadata',detail:'Size and last modified time of the saved local file'},
      ...(/\.[cm]?js$/i.test(file)?[{label:kinds.syntax,id:'syntax',detail:node+' --check · stdin, no execution · '+(/\.mjs$/i.test(file)?'ES module':'CommonJS')}]:[])
    ],{title:'Register a desktop tool',placeHolder:'Read only · every run requires review'});
    if(!kind)return;
    if(!available(p,doc))throw Error('Original file unavailable.');
    if(kind.id==='syntax')await fs.access(node).catch(()=>{throw Error('Install Node.js at '+node+' for syntax checks.');});
    if(await ui.showWarningMessage('Register this read-only tool for ten minutes?',{modal:true,detail:[
      kind.label,file,kind.detail,'When local control is enabled, programs with its session file can request this action. Review each run before sharing any result.'
    ].join('\n\n')},'Register')!=='Register')return;
    prune();
    if(!available(p,doc)||grants.size>=16)throw Error('Target changed or registration limit reached.');
    for(const existing of grants.values())if(existing.doc===doc&&existing.kind===kind.id)revoke(existing.id);
    const id=randomUUID();
    grants.set(id,{id,doc,file,p,kind:kind.id,expires:Date.now()+limit});
    return id;
  }
  async function run(id,valid=()=>true,external=false){
    prune();
    const g=grants.get(id);
    if(!g||!valid())throw Error('Register this desktop tool again in the active project.');
    if(active)throw Error('Another desktop tool is awaiting review or running.');
    const {doc,file,kind,p}=g;
    const version=doc.version,controller=new AbortController();
    active={id,controller};
    const record={id,kind,file,at:new Date(),state:'Awaiting review',projectId:p.id,external};
    log.unshift(record);log.splice(50);
    const current=()=>!controller.signal.aborted&&valid()&&available(p,doc)&&doc.version===version&&
      file===doc.uri.fsPath&&grants.get(id)===g&&Date.now()<g.expires;
    const timer=setInterval(()=>{if(!current())controller.abort();},200);
    try{
      const detail=[kinds[kind],file,'Document version '+version,
        kind==='syntax'?node+' --check via stdin · '+(/\.mjs$/i.test(file)?'ES module':'CommonJS'):
        kind==='metadata'?'Saved file size and modification time':'Counts of current editor diagnostics',
        external?'The requesting local program receives this one result.':'Show the result in this editor.'].join('\n\n');
      if(await ui.showWarningMessage('Run a desktop tool once?',{modal:true,detail},'Run once')!=='Run once'){
        record.state='Declined';throw Error('Desktop tool declined.');
      }
      if(!current())throw Error('Desktop tool target changed or expired.');
      record.state='Approved';
      let value;
      if(kind==='diagnostics'){
        const items=vscode.languages.getDiagnostics(doc.uri);
        value={errors:items.filter(i=>i.severity===0).length,warnings:items.filter(i=>i.severity===1).length,total:items.length};
      }else if(kind==='metadata'){
        const root=await fs.realpath(p.path),real=await fs.realpath(file),rel=path.relative(root,real);
        if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('File is outside this project.');
        const stat=await fs.stat(real);
        if(!stat.isFile())throw Error('The saved file is unavailable.');
        value={bytes:stat.size,modified:stat.mtime.toISOString()};
      }else if(kind==='syntax')value=await syntax(doc.getText(),/\.mjs$/i.test(file),controller.signal);
      else throw Error('Unsupported desktop action.');
      if(!current())throw Error('Desktop result discarded.');
      record.state=external?'Approved · result ready, receipt unknown':'Approved · completed';
      record.value=value;
      return {api:1,id,kind,version,value};
    }catch(error){
      if(record.state!=='Declined')record.state=controller.signal.aborted?'Stopped · result withheld':'Result unavailable';
      if(controller.signal.aborted||external&&record.state!=='Declined')throw Error('Desktop tool unavailable. Review the tool log in UCLI.');
      throw error;
    }finally{clearInterval(timer);active=undefined;}
  }
  const review=require('./desktopRequest').createConnector({context,ui,grants,project,run,
    validGrant:g=>available(g.p,g.doc)&&g.expires>Date.now()});
  async function show(){
    prune();
    const rows=[{label:'Register a tool…',action:bind},
      {label:'Review a waiting request…',description:'Local JSON file · 15-minute expiry',action:review}];
    if(grants.size)rows.push({label:'Stop and revoke all tools',action:stop});
    for(const g of grants.values()){
      rows.push({label:description(g),description:'Until '+new Date(g.expires).toLocaleTimeString(),action:async()=>{
        const choice=await ui.showQuickPick(['Run once','Stop and revoke'],{title:description(g)});
        if(choice==='Stop and revoke')return revoke(g.id);
        if(choice==='Run once'){
          const {value}=await run(g.id);
          await ui.showInformationMessage(kinds[g.kind],{modal:true,detail:JSON.stringify(value,null,2)});
        }
      }});
    }
    const visible=log.filter(r=>r.projectId===project()?.id);
    if(visible.length)rows.push({kind:vscode.QuickPickItemKind.Separator,label:'This window · latest 50 decisions'});
    for(const r of visible)rows.push({label:r.state,description:r.at.toLocaleTimeString(),detail:description(r),
      action:()=>ui.showInformationMessage(r.state,{modal:true,detail:[r.file,kinds[r.kind],r.id,
        r.external?'Local control':'Editor',JSON.stringify(r.value||{},null,2)].join('\n\n')})});
    const result=await ui.showQuickPick(rows,{title:'Desktop tools',placeHolder:'Read only · choose one open file and review every use'});
    return result?.action?.();
  }
  return {show,list,stop,run};
}
module.exports={createDesktop,syntax};
