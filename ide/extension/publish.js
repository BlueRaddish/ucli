'use strict';
const vscode=require('vscode');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const ui=vscode.window;
const hash=text=>createHash('sha256').update(text).digest('hex');

// Only publish a separately selected personal note. A saved private reply,
// repository command, hook or scheduled briefing cannot invoke this path.
function createPublish(context,{project}){
  let busy=false;
  const state=context.workspaceState;
  const notes=id=>state.get('ucli.assistant.v1',{}).items?.filter(i=>i.projectId===id&&i.kind==='note'&&!i.source?.paneId)||[];
  async function publish(){
    if(busy)return;
    busy=true;
    let temp;
    try{
      const p=project();
      const ensure=()=>{
        if(!p||project()?.id!==p.id||!vscode.workspace.isTrusted||vscode.env.remoteName)throw new Error('Choose a trusted local project.');
      };
      ensure();
      const list=notes(p.id);
      if(!list.length)throw new Error('Save a personal note in Assistant first.');
      const pick=await ui.showQuickPick(list.map(i=>({label:i.text.replaceAll('$(','\\$(').slice(0,120),description:new Date(i.updated).toLocaleString(),note:i})),
        {title:'Publish one note to PARA',placeHolder:'Private reply notes are excluded'});
      if(!pick)return;
      ensure();
      const home=os.homedir(),root=path.join(home,'para','1-Projects'),helper=path.join(home,'bin','para-write');
      const shell=process.platform==='win32'?path.join(process.env.ProgramFiles,'Git','bin','bash.exe'):'/bin/bash';
      const invoke=(...args)=>exec(shell,['--noprofile','--norc',helper,...args],{windowsHide:true,cwd:home,timeout:90000,maxBuffer:131072});
      try{await fs.access(helper);await fs.access(shell);await fs.access(root);}
      catch{throw new Error('This action requires the user’s para-write helper, Bash and mounted PARA project directory.');}
      const {note}=pick;
      const receiptKey='ucli.publication.'+hash(JSON.stringify([p.id,note.id,note.updated,note.text]));
      const prior=state.get(receiptKey);
      let hub=prior?.hub;
      if(!hub){
        const [link]=await ui.showOpenDialog({title:'Choose the owning PARA project README.md',defaultUri:vscode.Uri.file(root),canSelectMany:false,filters:{Markdown:['md']}});
        if(!link)return;
        if(link.scheme!=='file')throw new Error('Choose a local project hub.');
        hub=path.relative(root,link.fsPath).replaceAll('\\','/');
      }
      if(!/^[A-Za-z0-9][A-Za-z0-9_ .-]{0,90}\/README\.md$/.test(hub))throw new Error('Choose 1-Projects/<project>/README.md.');
      const date=new Date(note.updated).toISOString().slice(0,10);
      const dest=prior?.dest||'0-Inbox/ucli-'+date+'-'+randomUUID()+'.md';
      if(!/^0-Inbox\/ucli-\d{4}-\d\d-\d\d-[0-9a-f-]{36}\.md$/.test(dest))throw new Error('Invalid publication record.');
      const source=['---','type: inbox','date: '+date,'tags: []','---','','# UCLI note','','[[1-Projects/'+hub.slice(0,-3)+']]','',note.text,''].join('\n');
      temp=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-note-'));
      const raw=path.join(temp,'source.md'),prepared=path.join(temp,'prepared.md');
      await fs.writeFile(raw,source,{flag:'wx',mode:0o600});
      try{await invoke('--prepare',raw,dest,prepared);}
      catch{throw new Error('PARA rejected local preparation. Check the note and the installed helper. Nothing uploaded.');}
      const reviewed=await fs.readFile(prepared,'utf8'),digest=hash(reviewed);
      if(prior&&prior.digest!==digest)throw new Error('Prepared content changed. Check the original destination before editing the note.');
      const action=prior?'Verify only':'Publish once';
      if(await ui.showWarningMessage(action+' on Drive?',{modal:true,detail:dest+'\n\n'+reviewed},action)!==action)return;
      ensure();
      if(!notes(p.id).some(i=>i.id===note.id&&i.updated===note.updated&&i.text===note.text))throw new Error('This note changed. Review it again.');
      if(!prior){
        // Reserve before dispatch. A crash can leave the outcome unknown.
        await state.update(receiptKey,{dest,hub,digest,status:'unknown'});
        ensure();
      }
      try{
        if(!prior)await invoke(prepared,dest);
        await invoke('--check',dest,prepared);
      }catch{throw new Error('Drive result uncertain. Reopen this note to verify without re-uploading. Destination: '+dest);}
      await state.update(receiptKey,{dest,hub,digest,status:'verified',verified:new Date().toISOString()});
      void ui.showInformationMessage('Verified on Drive · '+dest);
    }finally{
      if(temp){
        for(const file of ['source.md','prepared.md'])await fs.unlink(path.join(temp,file)).catch(()=>{});
        await fs.rmdir(temp).catch(()=>{});
      }
      busy=false;
    }
  }
  return publish;
}
module.exports={createPublish};
