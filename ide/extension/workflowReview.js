'use strict';
// A review group coordinates independent terminals. The CLI remains responsible
// for account identity, permissions, prompts and its own session lifecycle.
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const run=promisify(require('node:child_process').execFile);
const {reviewLaunchers:names}=require('./workflowCore');
const {describeInputs,problems,spec,types}=require('./workflowPorts');
const clean=text=>text.replaceAll('$(','\\$(');
const same=(a,b)=>path.relative(a,b)==='';
async function inspectFolder(p){
  if(!path.isAbsolute(p.path)||/^[/\\]{2}/.test(p.path))throw new Error('Choose a local project folder.');
  const real=await fs.realpath(p.path);
  const st=await fs.stat(real,{bigint:true});
  if(!st.isDirectory())throw new Error('Project root is unavailable.');
  const result={id:p.id,path:p.path,real,identity:[st.dev,st.ino,st.birthtimeNs].join('-')};
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
  env.GIT_TERMINAL_PROMPT='0';env.GIT_NO_LAZY_FETCH='1';
  try{
    const {stdout}=await run('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',real,
      'rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir','HEAD'],
      {windowsHide:true,env,timeout:4000,maxBuffer:16384});
    const [top,common,head,...extra]=stdout.trimEnd().split(/\r?\n/);
    if(!extra.length&&path.isAbsolute(top)&&path.isAbsolute(common)&&same(top,real)&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)){
      result.repo=await fs.realpath(common);result.head=head;
    }
  }catch{/* A plain folder supports only a review in that exact folder. */}
  return result;
}
async function inspectBinary(file,provider,roots){
  const real=await fs.realpath(file);
  const filename=provider+(process.platform==='win32'?'.exe':'');
  if(!path.isAbsolute(real)||/^[/\\]{2}/.test(real)||path.basename(real).toLowerCase()!==filename||
    roots.some(p=>{
      const rel=path.relative(p.real,real);
      return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
    }))throw new Error('Choose an installed '+filename+' executable outside the active project and target checkout.');
  const st=await fs.stat(real,{bigint:true});
  if(!st.isFile())throw new Error('Choose a local executable.');
  if(process.platform!=='win32')await fs.access(real,1);
  return {path:real,identity:[st.dev,st.ino,st.mtimeNs,st.size].join('-')};
}
function related(workspace,target){
  if(workspace.id===target.id)return workspace.path===target.path&&workspace.identity===target.identity;
  return !!(workspace.repo&&target.repo&&same(workspace.repo,target.repo)&&!same(workspace.real,target.real));
}
function reviews({ui,workspace,env,location,projects,ensure,recordTerminal,context,inspect=inspectFolder,binary=inspectBinary}){
  const terminals=new Map();
  context.subscriptions.push(ui.onDidCloseTerminal(terminal=>{
    for(const [id,row] of terminals)if(row.terminal===terminal)terminals.delete(id);
  }));
  function check(p,owner){
    ensure(p);
    if(env.remoteName||!workspace.isTrusted||!projects.list().some(x=>x.id===owner.id&&x.path===owner.path))
      throw new Error('The trusted local review target changed. Reopen this step.');
  }
  async function prepare(p,plan,step){
    check(p,p);
    if(step.kind!=='native'||problems(plan,step).length)throw new Error('This step does not permit a native review.');
    const inputs=describeInputs(plan,step);
    const source=await inspect(p);
    const options=[{label:'Current project',description:source.head?.slice(0,10),detail:source.real,owner:p,folder:source}];
    if(source.repo)for(const candidate of projects.list()){
      if(candidate.id===p.id)continue;
      check(p,candidate);
      let folder;
      try{folder=await inspect(candidate);}catch{continue;}
      if(related(source,folder))options.push({label:clean(candidate.name),description:folder.head.slice(0,10),detail:folder.real,owner:candidate,folder});
    }
    const target=options.length===1?options[0]:await ui.showQuickPick(options,{title:'Review checkout · '+step.name,
      placeHolder:'Choose the active project or an open linked Git worktree',matchOnDetail:true});
    if(!target)return;
    const {owner,folder}=target;
    check(p,owner);
    const choice=await ui.showQuickPick(Object.entries(names).filter(([id])=>!step.launcher||step.launcher===id).map(([id,label])=>({
      id,label,description:id==='shell'?'Launch your CLI manually':'Choose an installed executable'
    })),{title:'Review terminal · '+step.name,placeHolder:'Independent local sessions. No native team coordinator or automatic prompt.'});
    if(!choice)return;
    const provider=choice.id;
    if(!Object.hasOwn(names,provider)||(step.launcher&&provider!==step.launcher))throw new Error('Unsupported review launcher.');
    let selected;
    if(provider!=='shell'){
      const [uri]=await ui.showOpenDialog({title:'Select a trusted '+names[provider]+' binary',openLabel:'Review executable',
        canSelectMany:false,canSelectFiles:true,canSelectFolders:false})||[];
      if(!uri)return;
      if(uri.scheme!=='file'||uri.authority)throw new Error('Choose an installed local executable.');
      selected=await binary(uri.fsPath,provider,[source,folder]);
    }
    const paneId=randomUUID();
    const label=step.name.slice(0,60)+' · '+names[provider]+' · '+paneId.slice(0,8);
    const detail=['Local workflow · '+plan.name,'Review · '+step.name,step.check,...inputs,
      'Expected output · '+spec(step).output.name+' · '+types[spec(step).output.type],'Plan owner · '+source.real,
      'Terminal folder · '+folder.real,folder.head?'Git HEAD · '+folder.head:'No Git identity established',
      selected?.path||'Default terminal profile',
      'The launcher can use its own credentials, configuration and tools. This is not a sandbox. Check permissions before submitting work. UCLI sends no prompt.'].join('\n\n');
    check(p,owner);
    if(await ui.showWarningMessage('Open an independent review terminal?',{modal:true,detail},'Open terminal')!=='Open terminal')return;
    let used=false;
    return {
      description:{paneId,reviewOwner:owner.id,folder:folder.real,head:folder.head,provider:names[provider],terminalName:label},
      async launch(){
        if(used)throw new Error("Approval already used.");
        used=true;
        check(p,owner);
        const [a,b]=await Promise.all([inspect(p),inspect(owner)]);
        if(!related(a,b)||JSON.stringify(a)!==JSON.stringify(source)||JSON.stringify(b)!==JSON.stringify(folder))
          throw new Error('Checkout changed after confirmation.');
        if(selected&&JSON.stringify(await binary(selected.path,provider,[a,b]))!==JSON.stringify(selected))
          throw new Error('Agent executable changed. Review again.');
        check(p,owner);
        const terminal=ui.createTerminal({name:label,cwd:folder.real,location,
          ...(selected?{shellPath:selected.path,shellArgs:[]}:{})});
        terminals.set(paneId,{terminal,parent:p.id,owner});
        recordTerminal?.(terminal,label,true,paneId,owner);
        terminal.show(true);
      }
    };
  }
  function live(p,a){
    const row=terminals.get(a?.paneId);
    return !!(row&&row.parent===p.id&&row.owner.id===a.reviewOwner&&ui.terminals.includes(row.terminal)&&
      row.terminal.exitStatus===undefined&&projects.list().some(x=>x.id===row.owner.id&&x.path===row.owner.path));
  }
  function focus(p,a){
    if(!live(p,a))throw new Error('The original review terminal is unavailable. Inspect the recorded assignment.');
    const row=terminals.get(a.paneId);check(p,row.owner);
    row.terminal.show();
  }
  return {prepare,live,focus};
}
module.exports={reviews,related};
