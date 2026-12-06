'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const ui=vscode.window;
const {createWorkspaces}=require('./remoteWorkspaces');
const {decode}=require('./remoteTransport');
const digest=text=>crypto.createHash('sha256').update(text).digest('hex');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function createRemote(context,{project,recordTerminal,openWeb,appendDraft,draft,conversation,imported}){
  function ensure(p){
    const current=project();
    if(!p?.id||current?.id!==p.id||current.path!==p.path||!vscode.workspace.isTrusted||vscode.env?.remoteName)
      throw new Error('Choose the original trusted local project.');
  }
  const connections=createWorkspaces(context,{vscode,project,ensure,recordTerminal,openWeb});
  function handoff(value){
    if(value?.format!=='ucli-handoff'||value.version!==1||
      typeof value.id!=='string'||!uuid.test(value.id)||
      typeof value.project!=='string'||!value.project.trim()||value.project.length>512||/[\p{Cc}\p{Cf}]/u.test(value.project)||
      typeof value.created!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value.created)||
      !Number.isFinite(Date.parse(value.created))||typeof value.text!=='string'||!value.text.trim())
      throw new Error('Unsupported handoff. Choose a version 1 UCLI draft.');
    if((value.parentId!==undefined||value.mode!==undefined)&&(!uuid.test(value.parentId)||typeof value.parentId!=='string'||value.parentId===value.id||
      !['reply','revise'].includes(value.mode)))throw new Error('Invalid original transfer reference.');
    if(decode(Buffer.from(value.text))!==value.text)throw new Error('Invalid UTF-8 handoff text.');
    value.id=value.id.toLowerCase();
    if(value.parentId){
      value.parentId=value.parentId.toLowerCase();
      if(value.parentId===value.id)throw new Error('Invalid original transfer reference.');
    }
    return value;
  }
  function local(uri,json=false){
    const file=uri?.fsPath;
    if(uri?.scheme!=='file'||uri.authority||!file||!path.isAbsolute(file)||/^[/\\]{2}/.test(file)||
       (json&&!file.endsWith('.json')))throw new Error('Select a regular local '+(json?'JSON ':'')+'file.');
    return file;
  }
  async function read(uri,p){
    const file=local(uri,!p),limit=p?128*1024:256*1024;
    let relative;
    if(p){
      ensure(p);
      relative=path.relative(p.path,file);
      if(!relative||path.isAbsolute(relative)||relative.split(path.sep).some(part=>part==='..'||/^\.git$/i.test(part)||part.includes(':'))||
         /[\p{Cc}\p{Cf}]/u.test(relative)||path.relative(path.join(await fs.realpath(p.path),relative),await fs.realpath(file))!=='')
        throw new Error('Choose a saved file in this project, outside Git metadata and symbolic links.');
    }
    const stat=await fs.lstat(file);
    if(!stat.isFile()||!stat.size||stat.size>limit)throw new Error('Select a regular, nonempty file up to '+(limit/1024)+' KiB.');
    const fh=await fs.open(file,'r');
    try{
      const opened=await fh.stat();
      if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size!==stat.size)throw new Error('File changed. Review again.');
      const bytes=Buffer.alloc(stat.size);
      const {bytesRead}=await fh.read(bytes,0,bytes.length,0);
      const end=await fh.stat();
      if(bytes.length!==bytesRead||end.mtimeMs!==stat.mtimeMs||end.size!==stat.size)throw new Error('File changed. Review again.');
      return {text:decode(bytes),relative};
    }finally{await fh.close();}
  }
  async function compare(p,localText,incoming,label){
    ensure(p);
    const left=await vscode.workspace.openTextDocument({language:'plaintext',content:localText});
    const right=await vscode.workspace.openTextDocument({language:'plaintext',content:incoming});
    ensure(p);
    await vscode.commands.executeCommand('vscode.diff',left.uri,right.uri,label+' · Local ↔ Incoming',{preview:false});
  }
  let reviewing=false;
  async function transfer(){
    const p=project();ensure(p);
    const modes=['Export current draft…','Import as an addition to this draft…','Export project file or patch…','Compare incoming version…','Return a reply or revision…'];
    const mode=await ui.showQuickPick(modes,{title:'Transfer context · local JSON file'});
    if(!mode)return;
    ensure(p);
    const options={filters:{'UCLI handoff':['json']}};
    const exportsKey='ucli.handoff.exports.v1.'+p.id;
    const records=context.workspaceState.get(exportsKey,[]);
    const target=conversation(),before=draft();
    function checkDraft(){
      ensure(p);
      if(before!==draft()||target!==conversation())throw new Error('Draft changed. Review again.');
    }
    const chooseFile=async()=>{
      const [uri]=await ui.showOpenDialog({canSelectMany:false,canSelectFiles:true,canSelectFolders:false,
        defaultUri:vscode.Uri.file(p.path),title:'Choose a saved project text file or patch'})||[];
      if(!uri)return;
      return {...await read(uri,p),uri};
    };
    let parentFile,returnMode;
    if(mode===modes[4]){
      const [source]=await ui.showOpenDialog({...options,title:'Choose the original handoff',canSelectMany:false})||[];
      if(!source)return;
      checkDraft();
      parentFile=handoff(JSON.parse((await read(source)).text));
      const choice=await ui.showQuickPick([
        {label:'Reply with current draft',mode:'reply'},
        {label:parentFile.artifact?'Revise with a saved project file':'Revise with current draft',mode:'revise'}
      ],{title:'Return to '+parentFile.project,placeHolder:'Check the original transfer ID before sharing'});
      if(!choice)return;
      returnMode=choice.mode;
      checkDraft();
    }
    if(mode===modes[0]||mode===modes[2]||parentFile){
      const asFile=mode===modes[2]||(parentFile?.artifact&&returnMode==='revise');
      const file=asFile?await chooseFile():undefined;
      if(asFile&&!file)return;
      const text=file?.text??before;
      if(!text?.trim())throw new Error('Provide nonempty text before exporting.');
      const value=handoff({format:'ucli-handoff',version:1,id:crypto.randomUUID(),created:new Date().toISOString(),project:p.name,text});
      if(parentFile)Object.assign(value,{parentId:parentFile.id,mode:returnMode});
      if(file)value.artifact={name:file.relative,sha256:digest(text)};
      const body=JSON.stringify(value,null,2);
      if(Buffer.byteLength(body)>256*1024)throw new Error('This handoff exceeds the 256 KiB file limit.');
      const review=await ui.showWarningMessage(file?'Export a plain-text project file?':'Export a plain-text copy of this draft?',{
        modal:true,detail:[p.name,file?.relative||'Agent draft',parentFile?returnMode+' · '+parentFile.project+' · '+parentFile.id:'New transfer','Keep this unencrypted file private. Review for secrets.',text].join('\n\n')},'Choose new file');
      if(review!=='Choose new file')return;
      const uri=await ui.showSaveDialog(options);
      if(!uri)return;
      if(file){
        if((await read(file.uri,p)).text!==text)throw new Error('File changed. Review again.');
      }else checkDraft();
      ensure(p);
      await fs.writeFile(local(uri,true),body,{flag:'wx',mode:0o600});
      const record={id:value.id,digest:digest(text),target:file?undefined:target,relative:file?.relative};
      try{await context.workspaceState.update(exportsKey,[record,...records].slice(0,128));}
      catch{throw new Error('File exported but comparison history could not be saved. Keep the original for review.');}
      void ui.showInformationMessage('Exported. Keep the handoff file private.');
      return;
    }
    const [uri]=await ui.showOpenDialog({...options,canSelectMany:false})||[];
    if(!uri)return;
    ensure(p);
    const value=handoff(JSON.parse((await read(uri)).text));
    checkDraft();
    const parent=value.parentId&&records.find(row=>row.id===value.parentId);
    const comparing=mode===modes[3];
    let current=before,relative,selectedFile;
    if(comparing&&(parent?.relative||value.artifact)){
      const file=await chooseFile();
      if(!file)return;
      if(parent?.relative&&parent.relative!==file.relative)throw new Error('Select the original exported project file.');
      current=file.text;relative=file.relative;selectedFile=file.uri;
    }
    checkDraft();
    const verdict=!parent?'Unknown base · inspect both versions':
      parent.relative&&!relative?'Returned file · use Compare incoming version to check for conflicts':
      !relative&&parent.target!==target?'Different conversation · preserve both versions':
      digest(current)===digest(value.text)?'Identical versions':
      digest(current)===parent.digest?'Local version unchanged since export':
      digest(value.text)===parent.digest?'Local edits since export · incoming text is the original':
      'Conflict · local and incoming text both changed since export';
    const receipts=context.workspaceState.get('ucli.handoff.imports.'+p.id,[]);
    if(!comparing&&(imported(value.id)||receipts.includes(value.id)))throw new Error('This handoff has already been reviewed for import. Check your draft first.');
    const button=comparing?'Compare':'Append';
    const action=await ui.showWarningMessage(comparing?'Compare two local copies?':'Append this external text to '+p.name+'?',{modal:true,detail:[
      verdict,'Unverified source · '+value.project+' · '+value.created,
      value.project===p.name?'The existing draft stays intact.':'Different project name. Confirm the destination carefully.',
      value.parentId?'Claimed original transfer '+value.parentId+' · '+value.mode:'No original transfer ID',
      comparing?'Opens untitled plaintext snapshots. Local backups may retain them.':'Destination '+(target||'new draft')+' · Both versions will be kept.',
      relative||p.path,value.text].join('\n\n')},button);
    if(action!==button)return;
    checkDraft();
    if(selectedFile&&(await read(selectedFile,p)).text!==current)throw new Error('File changed. Compare again.');
    checkDraft();
    if(comparing)return compare(p,current,value.text,verdict);
    if(Buffer.byteLength([before,value.text].filter(Boolean).join('\n\n'))>128*1024)throw new Error('Combined draft exceeds 128 KiB.');
    await appendDraft(value.text,p.id,value.id);
  }
  return {connections,transfer:async()=>{
    if(reviewing)return;
    reviewing=true;
    try{await transfer();}finally{reviewing=false;}
  }};
}
module.exports={createRemote};
