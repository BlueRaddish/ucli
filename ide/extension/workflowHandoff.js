'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {patchChoices}=require('./workflowTrees');
const {latest,item}=require('./workflowCore');
const {spec,describeInputs,problems,types}=require('./workflowPorts');
const limit=32*1024;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function safeText(text){
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text))
    throw new Error('Control characters in the selected text prevent a reliable preview.');
  if(Buffer.byteLength(text)>limit)throw new Error('Select less text. A reviewed handoff can contain up to 32 KiB.');
  return text;
}
async function projectFile(p,uri,ensure,cap=limit){
  ensure(p);
  const file=uri?.fsPath;
  if(uri?.scheme!=='file'||uri.authority||!file||!path.isAbsolute(file)||/^[/\\]{2}/.test(file)||/^[/\\]{2}/.test(p.path))
    throw new Error('Choose a local project file.');
  const rel=path.relative(p.path,file);
  if(!rel||path.isAbsolute(rel)||rel.split(path.sep).some(part=>part==='..'||/^\.git$/i.test(part)||part.includes(':')))
    throw new Error('Choose files inside the active project, outside Git metadata.');
  safeText(rel);
  const root=await fs.realpath(p.path);
  const resolved=await fs.realpath(file);
  if(path.relative(path.join(root,rel),resolved)!=='')throw new Error('Choose the original project file without symbolic links.');
  const original=await fs.lstat(file,{bigint:true});
  if(!original.isFile()||original.size>cap)throw new Error('Select a regular file up to '+(cap/1024)+' KiB.');
  const handle=await fs.open(file,'r');
  try{
    const current=await handle.stat({bigint:true});
    if(!current.isFile()||current.dev!==original.dev||current.ino!==original.ino||current.size!==original.size)
      throw new Error('File changed. Select it again.');
    const bytes=Buffer.alloc(Number(current.size));
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
    const end=await handle.stat({bigint:true});
    if(bytesRead!==bytes.length||end.size!==current.size||end.mtimeNs!==current.mtimeNs)
      throw new Error('File changed. Select it again.');
    ensure(p);
    return {rel,bytes};
  }finally{await handle.close();}
}
async function textFile(p,uri,ensure){
  const {rel,bytes}=await projectFile(p,uri,ensure);
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch{throw new Error('Select a UTF-8 text file.');}
  return safeText('File · '+rel+'\n'+text);
}
async function artifact(p,uri,ensure){
  const {rel,bytes}=await projectFile(p,uri,ensure,8*1024*1024);
  if(!bytes.length)throw new Error('The file is empty. Choose a completed artifact.');
  return safeText(rel+' · '+bytes.length+' bytes · SHA-256 '+sha(bytes));
}

function createHandoff({vscode,ensure,appendDraft,draft,conversation,imported,ask}){
  const ui=vscode.window;
  const fileOptions=p=>({defaultUri:vscode.Uri.file(p.path),canSelectFolders:false,canSelectFiles:true});
  async function evidence(p){
    ensure(p);
    const [uri]=await ui.showOpenDialog({...fileOptions(p),title:'Verify a saved project file',canSelectMany:false})||[];
    if(!uri)return;
    const receipt=await artifact(p,uri,ensure);
    const choice=await ui.showWarningMessage('Does this saved file satisfy the requirement?',{modal:true,
      detail:receipt+'\n\nThis checks content identity and size only. Verify the result before accepting.'},'Record file evidence');
    ensure(p);
    if(choice!=='Record file evidence')return;
    if(await artifact(p,uri,ensure)!==receipt)throw new Error('File changed during confirmation. Verify it again.');
    return receipt;
  }
  async function prepare(p,plan,s,attempt,checkpoint){
    ensure(p);
    if(vscode.env.remoteName)throw new Error('Use a local project for file handoffs.');
    const destination=conversation(),before=draft();
    const parts=['Project · '+p.name];
    if(s){
      const config=spec(s);
      if(s.kind!=='handoff'||problems(plan,s).length)throw new Error('Review the handoff tools and input types.');
      if(config.conversation&&destination!==config.conversation)throw new Error('Open the pinned Agent conversation before preparing this delivery.');
      parts.push('Workflow · '+plan.name,'Task · '+s.name,'Verification · '+s.check);
      if(s.spec)parts.push('Expected output · '+config.output.name+' · '+types[config.output.type],...describeInputs(plan,s));
      for(const id of s.after){
        if(config.inputs.some(i=>i.from===id))continue;
        const dep=item(plan,id);
        parts.push(dep.name+' · '+latest(dep).proof);
      }
    }else{
      const goal=await ask('Prepare a handoff','Describe the next action or question','',1000);
      if(!goal)return false;
      parts.push(goal);
    }
    const editor=ui.activeTextEditor;
    const sources=[
      {label:'Saved project files…',id:'files',detail:'Select up to eight UTF-8 files, including .patch or .diff files'},
      {label:'Committed worktree patches…',id:'patches',detail:'Select one or more linked checkouts. Uncommitted edits are excluded.'},
      {label:'Decision or open question…',id:'note',detail:'Add a short note for the next reviewer'}
    ];
    if((!s||spec(s).tools.includes('selection'))&&editor&&!editor.selection.isEmpty&&editor.document.uri.scheme==='file'&&
       vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath===p.path)
      sources.unshift({label:'Current selection',id:'selection',detail:vscode.workspace.asRelativePath(editor.document.uri,false),
        text:editor.document.getText(editor.selection)});
    const permitted=s?sources.filter(option=>spec(s).tools.includes(option.id)):sources;
    const chosen=permitted.length?await ui.showQuickPick(permitted,{canPickMany:true,title:'Handoff scope',
      placeHolder:'Select additions or press Enter for instructions only'}):[];
    if(!chosen)return false;
    for(const source of chosen){
      ensure(p);
      if(!permitted.some(option=>option.id===source.id))throw new Error('This addition is not permitted by the workflow.');
      if(source.id==='selection')parts.push(source.detail+'\n'+source.text);
      if(source.id==='note'){
        const note=await ask('Decision or open question','What does the recipient need to know?','',1000);
        if(!note)return false;
        parts.push('Note · '+note);
      }
      if(source.id==='files'){
        const files=await ui.showOpenDialog({...fileOptions(p),title:'Select saved text files',canSelectMany:true});
        if(!files?.length)return false;
        if(files.length>8)throw new Error('Choose up to eight files.');
        for(const file of files)parts.push(await textFile(p,file,ensure));
      }
      if(source.id==='patches'){
        const choices=await patchChoices(p,ensure);
        if(!choices.length)throw new Error('No linked checkouts available. Select saved patch files instead.');
        const selected=await ui.showQuickPick(choices,{canPickMany:true,title:'Committed changes from the common ancestor',matchOnDetail:true});
        if(!selected?.length)return false;
        for(const choice of selected){
          parts.push(await choice.read());
          safeText(parts.join('\n\n'));
        }
      }
    }
    const text=safeText(parts.join('\n\n'));
    const digest=sha(text),receipt=s&&sha('workflow:'+s.id+':'+digest);
    const check=()=>{
      ensure(p);
      if(destination!==conversation()||before!==draft())throw new Error('Destination changed. Review the handoff again.');
    };
    check();
    if(s&&(imported(receipt)||s.attempts.some(a=>a!==attempt&&a.delivery===receipt&&a.appended))){
      const reuse=await ui.showWarningMessage('This task already appended this exact text. Review the prior result?',{
        modal:true,detail:'Check the original draft or delivery before recording evidence. No additional copy will be appended.'},'Reuse receipt');
      check();
      if(reuse!=='Reuse receipt')return false;
      Object.assign(attempt,{delivery:receipt,appended:true,reused:true});
      return true;
    }
    const ok=await ui.showInformationMessage('Append this handoff to the current Agent draft?',{
      modal:true,detail:['Local project · '+p.path,'Destination · '+(destination||'new draft'),
        'Review account and model separately in Agent before sending. Existing draft text will stay in place.',
        'Added text · '+Buffer.byteLength(text)+' bytes',text].join('\n\n')},'Append to draft');
    if(ok!=='Append to draft')return false;
    check();
    if(s){
      attempt.delivery=receipt;
      await checkpoint();
      check();
    }
    await appendDraft(text,p.id,receipt);
    if(s)attempt.appended=true;
    return true;
  }
  return {prepare,evidence};
}
module.exports={createHandoff,textFile,artifact};
