'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {resolveNotePath}=require('./memory');
const {createHash,randomUUID}=require('node:crypto');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const hash=text=>createHash('sha256').update(text).digest('hex');
const literal=s=>s.replaceAll('$(','\\$(').replace(/[\p{Cc}\p{Cf}]/gu,' ');
const revision=(p,note)=>hash(JSON.stringify([p.id,
  note.source?.type==='file'?['file',note.source.file,note.source.line]:['note',note.id],note.text]));
const legacy=(p,note)=>'ucli.publication.'+hash(JSON.stringify([p.id,note.id,note.updated,note.text]));
const eligible=(i,id)=>i.projectId===id&&i.kind==='note'&&!i.source?.paneId&&
  (!i.source||i.source.type==='file')&&typeof i.text==='string'&&i.text.trim();
function helper(home){
  const script=path.join(home,'bin','para-write');
  const shell=process.platform==='win32'?path.join(process.env.ProgramFiles,'Git','bin','bash.exe'):'/bin/bash';
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(BASH_ENV|ENV|CDPATH|BASH_FUNC_.+)$/i.test(k)));
  env.HOME=home;
  if(process.platform==='win32')env.USERPROFILE=home;
  return (...args)=>exec(shell,['--noprofile','--norc',script,...args],{
    windowsHide:true,cwd:home,timeout:90000,maxBuffer:131072,env});
}
async function lookup(file){
  try{
    const st=await fs.lstat(file);
    if(!st.isFile()||st.size>4096)throw new Error('Invalid local receipt.');
    return JSON.parse(await fs.readFile(file,'utf8'));
  }catch(error){
    if(error.code==='ENOENT')return;
    throw new Error('Local reservation unreadable. Check prior publication before retrying.');
  }
}
function destinationInfo(record){
  if(!record||!/^[A-Za-z0-9][A-Za-z0-9_ .-]{0,90}\/README\.md$/.test(record.hub)||
    !/^[a-f0-9]{64}$/.test(record.digest)||typeof record.dest!=='string')
    throw new Error('Invalid publication record. Review the original destination.');
  const folder=record.hub.split('/')[0],prefix='1-Projects/'+folder+'/sessions/';
  const worklog=record.dest.startsWith(prefix);
  const match=worklog?/^(\d{4}-\d\d-\d\d)-ucli-[0-9a-f-]{36}\.md$/.exec(record.dest.slice(prefix.length)):
    /^0-Inbox\/ucli-(\d{4}-\d\d-\d\d)-[0-9a-f-]{36}\.md$/.exec(record.dest);
  if(!match)throw new Error('Invalid publication record. Review the original destination.');
  return {worklog,date:match[1]};
}
function createPublish(context,{project},{vscode=require('vscode'),home=os.homedir(),invoke=helper(home)}={}){
  let busy=false;
  const state=context.workspaceState,ui=vscode.window;
  const notes=id=>state.get('ucli.assistant.v1',{}).items?.filter(i=>eligible(i,id))||[];
  return async function publish(){
    if(busy)return;
    busy=true;
    let temp;
    try{
      const p=project();
      const ensure=()=>{
        const current=project();
        if(!p?.id||current?.id!==p.id||current.path!==p.path||!vscode.workspace.isTrusted||vscode.env.remoteName)
          throw new Error('Choose the original trusted local project.');
      };
      ensure();
      const prefix='ucli.publication.v2.'+hash(p.id)+'.';
      const list=notes(p.id);
      const rows=list.map(note=>{
        const key=prefix+revision(p,note),receipt=state.get(key)||state.get(legacy(p,note));
        return {label:literal(note.text.slice(0,120)),description:receipt?(receipt.status==='verified'?'Verified · check again':'Unverified · check only'):new Date(note.updated).toLocaleString(),
          detail:receipt?.dest,key,note};
      });
      // An unresolved receipt remains checkable if its source changed or
      // disappeared. Pending bytes are local and never used for a new upload.
      for(const key of state.keys()){
        if(!key.startsWith(prefix)||rows.some(row=>row.key===key))continue;
        const prior=state.get(key);
        if(prior?.pending)rows.push({label:'Verify previous submission…',description:'Original note changed or removed',detail:prior.dest,key});
      }
      if(!rows.length)throw new Error('Save a personal note in Assistant first.');
      const pick=await ui.showQuickPick(rows,{title:'Publish one note to PARA',placeHolder:'Private replies excluded · Unverified entries can only be checked'});
      if(!pick)return;
      ensure();
      const {note,key}=pick;
      if(!key.startsWith(prefix)||!/^[a-f0-9]{64}$/.test(key.slice(prefix.length)))throw new Error('Invalid receipt key.');
      if(context.globalStorageUri?.scheme!=='file')throw new Error('A local editor profile is required for publication.');
      const directory=path.join(context.globalStorageUri.fsPath,'publication-v2'),lock=path.join(directory,hash(key)+'.json');
      const reservation=await lookup(lock);
      const prior=state.get(key)||(note&&state.get(legacy(p,note)))||reservation;
      const previous=prior?destinationInfo(prior):undefined;
      if(!prior&&!note)throw new Error('Missing original receipt.');
      if(reservation&&(reservation.dest!==prior.dest||reservation.digest!==prior.digest))
        throw new Error('Publication records disagree. Check the original destination.');
      const root=path.join(home,'para','1-Projects');
      let hub=prior?.hub;
      if(!hub){
        const [link]=await ui.showOpenDialog({title:'Choose the owning PARA project README.md',defaultUri:vscode.Uri.file(root),canSelectMany:false,filters:{Markdown:['md']}})||[];
        if(!link)return;
        if(link.scheme!=='file'||link.authority)throw new Error('Choose a local project hub.');
        hub=path.relative(root,link.fsPath).replaceAll('\\','/');
      }
      if(!/^[A-Za-z0-9][A-Za-z0-9_ .-]{0,90}\/README\.md$/.test(hub))throw new Error('Choose 1-Projects/<project>/README.md.');
      const ensureHub=async()=>{
        const selected=path.join(root,hub);
        if(path.relative(selected,await resolveNotePath(selected))!==''||!(await fs.lstat(selected)).isFile())
          throw new Error('Choose an existing PARA project README without symbolic links.');
      };
      if(!prior)await ensureHub();
      let worklog=previous?.worklog;
      if(!previous){
        const choice=await ui.showQuickPick([
          {label:'Inbox note',description:'Capture for later filing',worklog:false},
          {label:'Project worklog',description:hub.split('/')[0]+' · Record decisions, results and next actions',worklog:true}
        ],{title:'Choose one PARA destination',placeHolder:'The same source revision can be published only once'});
        if(!choice)return;
        ensure();
        worklog=choice.worklog;
      }
      const date=previous?.date||new Date(note.updated).toISOString().slice(0,10);
      const dest=prior?.dest||(worklog?'1-Projects/'+hub.split('/')[0]+'/sessions/'+date+'-ucli-'+randomUUID()+'.md':
        '0-Inbox/ucli-'+date+'-'+randomUUID()+'.md');
      const description=worklog?'project worklog':'Inbox note';
      temp=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-note-'));
      const raw=path.join(temp,'source.md'),prepared=path.join(temp,'prepared.md');
      if(prior?.pending){
        await fs.writeFile(prepared,prior.pending,{flag:'wx',mode:0o600});
      }else{
        const source=['---',...(worklog?['type: worklog','date: '+date,'project: '+JSON.stringify(hub.split('/')[0]),
          'tags:','  - worklog']:['type: inbox','date: '+date]),'---','',worklog?'# UCLI worklog':'# UCLI note','','[[1-Projects/'+hub.slice(0,-3)+']]','',note.text,''].join('\n');
        await fs.writeFile(raw,source,{flag:'wx',mode:0o600});
        try{await invoke('--prepare',raw,dest,prepared);}
        catch{throw new Error('PARA rejected local preparation. Check the note, validator and installed helper. Nothing uploaded.');}
      }
      const bytes=await fs.readFile(prepared),reviewed=bytes.toString('utf8'),digest=hash(bytes);
      if(!bytes.length||bytes.length>65536||!Buffer.from(reviewed).equals(bytes)||
        !reviewed.includes('[[1-Projects/'+hub.slice(0,-3)+']]')||
        (note&&!reviewed.replaceAll('\r\n','\n').includes(note.text.replaceAll('\r\n','\n'))))
        throw new Error('Prepared content does not cover this note and project. Nothing uploaded.');
      if(prior&&prior.digest!==digest)throw new Error('Prepared content changed. Check the original destination before editing the note.');
      const action=prior?'Verify only':'Publish once';
      const detail=[dest,reviewed,prior?'Read back the original submission. No new upload.':
        'One '+description+' only. The project hub stays untouched. The approved text is kept locally until verification succeeds.'].join('\n\n');
      ensure();
      if(await ui.showWarningMessage(action+' on Drive?',{modal:true,detail},action)!==action)return;
      const recheck=async()=>{
        ensure();
        if(!prior){
          await ensureHub();
          if(!notes(p.id).some(i=>i.id===note.id&&i.updated===note.updated&&revision(p,i)===revision(p,note)))
            throw new Error('This note changed. Review it again.');
        }
        if(hash(await fs.readFile(prepared))!==digest)throw new Error('Prepared note changed. Review the original destination.');
        ensure();
      };
      await recheck();
      const record={dest,hub,digest};
      if(!prior){
        // Reserve one destination across windows before dispatch. Exclusive
        // create also prevents concurrent editor windows from racing uploads.
        await fs.mkdir(directory,{recursive:true,mode:0o700});
        try{await fs.writeFile(lock,JSON.stringify(record),{flag:'wx',mode:0o600});}
        catch{throw new Error('Could not reserve this source. Reopen the note to check for another submission.');}
        await state.update(key,{...record,status:'unknown',pending:reviewed});
        await recheck();
        // Even a timeout can have completed remotely. Only a comparison
        // against the approved bytes can settle the result.
        try{await invoke(prepared,dest);}catch{/* verify independently below */}
      }
      try{
        await recheck();
        const result=await invoke('--check',dest,prepared);
        if(result.stdout.trim()!=='match: '+dest+' ('+bytes.length+' bytes)'||hash(await fs.readFile(prepared))!==digest)
          throw new Error('No matching readback receipt.');
      }catch(error){
        const reason=String(error.stderr||'');
        const message=reason.includes('DIFFERS:')?'Drive content differs.':reason.includes('not on Drive:')?'Drive coverage missing or unavailable.':'Drive result uncertain.';
        await state.update(key,{...record,status:'unknown',pending:reviewed});
        throw new Error(message+' Reopen to verify without re-uploading. '+dest);
      }
      await state.update(key,{...record,status:'verified',verified:new Date().toISOString()});
      void ui.showInformationMessage('Verified '+description+' on Drive · '+dest+' · Project hub unchanged.');
    }finally{
      if(temp){
        for(const file of ['source.md','prepared.md'])await fs.unlink(path.join(temp,file)).catch(()=>{});
        await fs.rmdir(temp).catch(()=>{});
      }
      busy=false;
    }
  };
}
module.exports={createPublish,helper};
