'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const ui=vscode.window;
const port=v=>/^\d{1,5}$/.test(v)&&+v>=1&&+v<=65535;
const hostPattern=/^(?:[\w.-]+@)?[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/;
function createRemote(context,{project,recordTerminal,openWeb,appendDraft,draft,conversation,imported}){
  const active=new Map();
  context.subscriptions.push(ui.onDidCloseTerminal(t=>active.delete(t)));
  function ensure(p){
    if(!p||project()?.id!==p.id||!vscode.workspace.isTrusted)throw new Error('Choose a trusted local project.');
  }
  async function connect(tunnel){
    const p=project();ensure(p);
    const binary=process.platform==='win32'?path.join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe'):'/usr/bin/ssh';
    try{await fs.access(binary);}catch{throw new Error('The system OpenSSH client is unavailable.');}
    const host=await ui.showInputBox({title:'OpenSSH destination',prompt:'Host alias or user@host. Uses the system client and your SSH configuration.',
      validateInput:v=>hostPattern.test(v)&&!v.includes('..')?undefined:'Enter a host without flags or spaces.'});
    if(!host)return;
    const args=['-o','ForwardAgent=no','-o','ForwardX11=no','-o','ControlMaster=no','-o','ControlPath=none'];
    let url;
    if(tunnel){
      const remote=await ui.showInputBox({title:'Port on '+host,prompt:'Remote loopback port',value:'3000',validateInput:v=>port(v)?undefined:'Choose 1 to 65535.'});
      if(!remote)return;
      const local=await ui.showInputBox({title:'This computer',prompt:'Local loopback port',value:remote,validateInput:v=>port(v)&&+v>=1024?undefined:'Choose 1024 to 65535.'});
      if(!local)return;
      args.push('-N','-o','ExitOnForwardFailure=yes','-L','127.0.0.1:'+Number(local)+':127.0.0.1:'+Number(remote));
      url='http://127.0.0.1:'+Number(local)+'/';
    }
    args.push(host);
    const label=tunnel?'Open tunnel':'Open SSH';
    if(await ui.showWarningMessage(label+' to '+host+'?',{modal:true,detail:[p.path,binary+' '+args.join(' '),
      'Your SSH configuration and authentication apply. Verify host keys in the terminal. Closing this terminal ends this connection.'].join('\n\n')},label)!==label)return;
    ensure(p);
    const name=(tunnel?'Tunnel · ':'SSH · ')+host;
    const t=ui.createTerminal({name,cwd:p.path,shellPath:binary,shellArgs:args,location:{viewColumn:vscode.ViewColumn.Active}});
    const id=recordTerminal(t,name,true,crypto.randomUUID(),p);
    active.set(t,{name,url,id,projectId:p.id});t.show();
  }
  async function connections(){
    const p=project();ensure(p);
    const rows=[...active].filter(([,r])=>r.projectId===p.id).map(([t,r])=>({label:r.name,description:r.url||'Interactive terminal',detail:'Connection state unknown · '+r.id,t,r}));
    const choice=await ui.showQuickPick([...rows,{label:'$(terminal) Start SSH terminal…',create:true},{label:'$(ports-forward-icon) Forward a port…',create:true,tunnel:true}],
      {title:'Remote connections · '+p.name,placeHolder:'Terminal presence alone does not verify remote connectivity'});
    if(!choice)return;
    ensure(p);
    if(choice.create)return connect(choice.tunnel);
    const {t,r}=choice;
    const action=await ui.showQuickPick(['Show terminal',...(r.url?['Open loopback preview…']:[]),'Disconnect…'],{title:r.name});
    if(!action)return;
    ensure(p);
    if(active.get(t)!==r||!ui.terminals.includes(t)||t.exitStatus!==undefined)throw new Error('Connection terminal closed.');
    if(action==='Show terminal')return t.show();
    if(action==='Disconnect…'){
      if(await ui.showWarningMessage('Close this SSH process?',{modal:true,detail:r.name+'\n'+(r.url||r.id)},'Disconnect')==='Disconnect'&&active.get(t)===r)t.dispose();
    }else if(await ui.showWarningMessage('Open '+r.url+'?',{modal:true,detail:'Check the SSH terminal first. A different local service may own the port if forwarding failed.'},'Open preview')==='Open preview'){
      ensure(p);if(active.get(t)!==r||t.exitStatus!==undefined)throw new Error('Tunnel closed.');
      await openWeb(r.url);
    }
  }
  function handoff(value){
    if(value?.format!=='ucli-handoff'||value.version!==1||
      typeof value.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)||
      typeof value.project!=='string'||!value.project.trim()||value.project.length>512||/[\p{Cc}\p{Cf}]/u.test(value.project)||
      typeof value.created!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value.created)||
      !Number.isFinite(Date.parse(value.created))||typeof value.text!=='string'||!value.text.trim())
      throw new Error('Unsupported handoff. Choose a version 1 UCLI draft.');
    if(value.parentId!==undefined&&(!/^[a-f0-9-]{36}$/i.test(value.parentId)||typeof value.parentId!=='string'||
      !['reply','revise'].includes(value.mode)))throw new Error('Invalid original transfer reference.');
    return value;
  }
  let reviewing=false;
  async function transfer(){
    const p=project();ensure(p);
    const mode=await ui.showQuickPick(['Export current draft…','Import as an addition to this draft…'],{title:'Transfer context · local JSON file'});
    if(!mode)return;
    const options={filters:{'UCLI handoff':['json']}};
    if(mode.startsWith('Export')){
      ensure(p);
      const text=draft(),target=conversation();
      if(!text?.trim())throw new Error('Write an Agent draft before exporting.');
      const review=await ui.showWarningMessage('Export a plain-text copy of this draft?',{modal:true,detail:p.name+'\n\n'+text},'Choose new file');
      if(!review)return;
      const uri=await ui.showSaveDialog(options);
      if(!uri)return;
      ensure(p);
      if(text!==draft()||target!==conversation())throw new Error('Draft changed. Review the export again.');
      if(uri.scheme!=='file'||!uri.fsPath.endsWith('.json'))throw new Error('Choose a new local JSON file.');
      const value={format:'ucli-handoff',version:1,id:crypto.randomUUID(),created:new Date().toISOString(),project:p.name,text};
      const body=JSON.stringify(handoff(value),null,2);
      if(Buffer.byteLength(body)>256*1024)throw new Error('This handoff exceeds the 256 KiB file limit.');
      await fs.writeFile(uri.fsPath,body,{flag:'wx',mode:0o600});
      void ui.showInformationMessage('Draft exported. Keep the handoff file private.');
    }else{
      const [uri]=await ui.showOpenDialog({...options,canSelectMany:false})||[];
      if(!uri)return;
      if(uri.scheme!=='file'||!uri.fsPath.endsWith('.json'))throw new Error('Choose a local JSON file.');
      const stat=await fs.lstat(uri.fsPath);
      if(!stat.isFile()||stat.size>256*1024)throw new Error('Use a regular JSON file up to 256 KiB.');
      const value=handoff(JSON.parse(await fs.readFile(uri.fsPath,'utf8')));
      ensure(p);
      const before=draft(),target=conversation(),key='ucli.handoff.imports.'+p.id;
      const receipts=context.workspaceState.get(key,[]);
      if(imported(value.id)||receipts.includes(value.id))throw new Error('This handoff has already been reviewed for import. Check your draft first.');
      const action=await ui.showWarningMessage('Append this external text to '+p.name+'?',{modal:true,detail:[
        'Unverified source · '+value.project+' · '+value.created,
        value.project===p.name?'The existing draft stays intact.':'Different project name. Confirm the destination carefully.',
        value.parentId?'Claimed original transfer '+value.parentId+' · '+value.mode:'No original transfer ID',
        'Destination '+(target||'new draft')+' · Both versions will be kept.',p.path,value.text].join('\n\n')},'Append');
      if(action!=='Append')return;
      ensure(p);
      if(before!==draft()||target!==conversation())throw new Error('Draft changed. Review again.');
      if(Buffer.byteLength([before,value.text].filter(Boolean).join('\n\n'))>128*1024)throw new Error('Combined draft exceeds 128 KiB.');
      await appendDraft(value.text,p.id,value.id);
    }
  }
  return {connections,transfer:async()=>{
    if(reviewing)return;
    reviewing=true;
    try{await transfer();}finally{reviewing=false;}
  }};
}
module.exports={createRemote};
