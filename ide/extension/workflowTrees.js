'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const run = require('node:util').promisify(require('node:child_process').execFile);
const same = (a,b) => path.relative(a,b) === '';
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const ref = name => 'refs/heads/ucli/' + name;
const target = (root,name) => path.join(path.dirname(root),path.basename(root)+'-ucli-'+name);

async function git(cwd,...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  try {
    const result = await run('git',['--no-optional-locks','-c','core.hooksPath=/dev/null',
      '-c','core.fsmonitor=false','-c','submodule.recurse=false',...args],
      {cwd,env,windowsHide:true,maxBuffer:1024*1024,timeout:30000});
    return result.stdout;
  } catch {
    throw new Error('Git could not confirm this operation. Check the worktree list, branch and folder before retrying.');
  }
}
async function list(root) {
  return (await git(root,'worktree','list','--porcelain','-z')).split('\0\0').filter(Boolean).map(block=>{
    const record = Object.create(null);
    for(const field of block.split('\0')){
      const i = field.indexOf(' ');
      record[i<0?field:field.slice(0,i)] = i<0?true:field.slice(i+1);
    }
    return record;
  }).filter(t=>t.worktree&&path.isAbsolute(t.worktree)&&!t.bare);
}
async function top(folder) {
  if(!path.isAbsolute(folder)||/^[/\\]{2}/.test(folder))throw new Error('Select a local Git repository root first.');
  const actual = await fs.realpath(folder);
  const root = (await git(actual,'rev-parse','--show-toplevel')).trimEnd();
  if(!same(root,actual)||same(actual,path.dirname(actual)))throw new Error('Select a local Git repository root first.');
  return actual;
}
async function commit(root,base='HEAD'){
  const oid = (await git(root,'rev-parse','--verify','--end-of-options',base+'^{commit}')).trim();
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid))throw new Error('Choose a local branch with a commit.');
  return oid;
}
async function available(folder){
  try{await fs.lstat(folder);}
  catch(error){if(error.code==='ENOENT')return;throw error;}
  throw new Error('This folder already exists. Choose another task name.');
}
async function fingerprint(folder){
  const real=await top(folder);
  if(!same(real,folder)||(await fs.lstat(folder)).isSymbolicLink())throw new Error('Worktree path changed.');
  const stat=await fs.stat(real,{bigint:true});
  return [stat.dev,stat.ino,stat.birthtimeNs].join('-');
}

function createTrees(context,ensure,vscode=require('vscode')){
  const ui=vscode.window;
  const state=context.workspaceState;
  return async function worktrees(p){
    ensure(p);
    const root=await top(p.path), key='ucli.workflowTrees.v1.'+p.id;
    const saved=state.get(key,[]);
    const trees=await list(root);
    const items=trees.filter(t=>!same(t.worktree,root)).map(t=>({
      label:t.branch?.replace(/^refs\/heads\//,'')||'Detached HEAD',detail:t.worktree,
      description:[t.HEAD?.slice(0,10),t.locked&&'locked',t.prunable&&'missing'].filter(Boolean).join(' · '),tree:t
    }));
    const pick=await ui.showQuickPick([{label:'$(add) New task worktree…',detail:'Create a sibling checkout at a committed revision'},...items],
      {title:'Worktrees · '+p.name,placeHolder:root,matchOnDetail:true});
    if(!pick)return;
    ensure(p);
    const confirm=async (title,detail,button)=>{
      const yes=await ui.showWarningMessage(title,{modal:true,detail},button);
      ensure(p);
      if(!same(await top(p.path),root))throw new Error('Project root changed.');
      return yes===button;
    };
    const attach=async(folder,oid)=>{
      if(!await confirm('Add this worktree to the active workspace?',
        [folder,oid,'Review the checkout before trusting it. Changing workspace folders can reload the window.'].join('\n\n'),'Add worktree'))return;
      ensure(p);
      if(!same(await top(folder),folder)||await commit(folder)!==oid||
        !(await list(root)).some(t=>same(t.worktree,folder)&&t.HEAD===oid&&!t.prunable))
        throw new Error('The checkout changed. Select it again.');
      ensure(p);
      const roots=vscode.workspace.workspaceFolders||[];
      if(roots.some(f=>f.uri.scheme==='file'&&same(f.uri.fsPath,folder)))throw new Error('Worktree already open.');
      if(!vscode.workspace.updateWorkspaceFolders(roots.length,0,{uri:vscode.Uri.file(folder)}))
        throw new Error('Unable to add this checkout. Use Add Folder to Workspace.');
    };
    if(!pick.tree){
      const name=await ui.showInputBox({title:'New task worktree',prompt:'Task name for the branch and sibling folder',placeHolder:'review-search',
        validateInput:v=>slug.test(v)?undefined:'Use 1–48 lower-case letters, numbers or hyphens. Start with a letter or number.'});
      if(!name||!slug.test(name))return;
      const branches=(await git(root,'for-each-ref','--format=%(refname)','refs/heads')).trim().split('\n').filter(Boolean);
      const base=await ui.showQuickPick(['HEAD',...branches],{title:'Choose a committed base',placeHolder:'Uncommitted changes stay in the original checkout'});
      if(!base)return;
      const oid=await commit(root,base),dest=target(root,name),branch='ucli/'+name;
      await available(dest);
      if(!await confirm('Create '+branch+'?', [root,base+' · '+oid,dest,'Git will check out committed files into a new folder.'].join('\n\n'),'Create worktree'))return;
      await available(dest);
      ensure(p);
      await git(root,'worktree','add','-b',branch,'--',dest,oid);
      const found=(await list(root)).find(t=>same(t.worktree,dest)&&t.branch===ref(name)&&t.HEAD===oid);
      if(!found)throw new Error('Git returned without a matching checkout. Review the worktrees before retrying.');
      const identity=await fingerprint(dest);
      await state.update(key,[...saved.filter(s=>s.name!==name),{name,identity,base:oid}]);
      const open=await ui.showInformationMessage('Created '+branch+' in '+dest,'Open in new window','Add to workspace');
      if(open==='Add to workspace')return attach(dest,oid);
      if(open==='Open in new window'){
        ensure(p);
        if(await fingerprint(dest)!==identity)throw new Error('Worktree changed.');
        await vscode.commands.executeCommand('vscode.openFolder',vscode.Uri.file(dest),true);
      }
      return;
    }
    const t=pick.tree,folder=path.resolve(t.worktree);
    if(t.prunable)throw new Error('This worktree is unavailable. Inspect Git before pruning anything.');
    const owned=saved.find(s=>typeof s?.name==='string'&&slug.test(s.name)&&ref(s.name)===t.branch&&same(folder,target(root,s.name)));
    const options=['Review committed changes','Open in new window'];
    if(owned&&!t.locked)options.push('Remove clean, merged worktree…');
    options.push('Add to workspace');
    const what=await ui.showQuickPick(options,{title:pick.label,placeHolder:folder});
    if(!what)return;
    const validate=async ()=>{
      ensure(p);
      const current=(await list(root)).find(x=>same(x.worktree,folder));
      if(!current||current.HEAD!==t.HEAD||current.branch!==t.branch||!same(await top(folder),folder)||await commit(folder)!==t.HEAD)
        throw new Error('The checkout changed. Select it again.');
      return current;
    };
    await validate();
    ensure(p);
    if(what==='Add to workspace')return attach(folder,t.HEAD);
    if(what===options[1])return vscode.commands.executeCommand('vscode.openFolder',vscode.Uri.file(folder),true);
    if(what===options[0]){
      const base=owned?.base||await commit(root);
      const patch=await git(root,'diff','--no-ext-diff','--no-textconv',base+'...'+t.HEAD,'--');
      ensure(p);
      const doc=await vscode.workspace.openTextDocument({language:'diff',content:
        '# '+folder+'\n# Committed changes from the common ancestor of '+base+' and '+t.HEAD+'\n\n'+(patch||'# No committed changes')});
      return ui.showTextDocument(doc,{preview:true});
    }
    if(!owned||what!==options[2])return;
    const safeRemoval=async ()=>{
      const current=await validate();
      if(current.locked||current.prunable||await fingerprint(folder)!==owned.identity||
         vscode.workspace.workspaceFolders?.some(f=>f.uri.scheme==='file'&&same(f.uri.fsPath,folder))||
         (await git(folder,'status','--porcelain=v1','--ignored','--untracked-files=all','--ignore-submodules=none')).length)
        throw new Error('Keep this checkout. It changed, is open, or has local, ignored or untracked files.');
      if((await git(folder,'ls-files','-v','-z')).split('\0').some(line=>/^[a-zS] /.test(line)))
        throw new Error('Keep this checkout. Git may hide local edits for some tracked files.');
      const head=await commit(root);
      if((await git(root,'merge-base',head,t.HEAD)).trim()!==t.HEAD)
        throw new Error('Review and merge this branch into the current HEAD before removing its checkout.');
      return head;
    };
    const head=await safeRemoval();
    if(!await confirm('Remove this checkout and its files?', [folder,pick.label+' · '+t.HEAD,'Merged into '+head,
      'Close any other windows using it. Git keeps the branch.'].join('\n\n'),'Remove checkout'))return;
    if(await safeRemoval()!==head)throw new Error('Base changed. Review again.');
    ensure(p);
    await git(root,'worktree','remove','--',folder);
    await state.update(key,saved.filter(s=>s!==owned));
    void ui.showInformationMessage('Removed '+folder+'. The branch was kept.');
  };
}
// Handoffs contain committed text changes only. Pin both object IDs before
// showing a choice so neither the branch nor its comparison base can drift.
async function patchChoices(p,ensure){
  ensure(p);
  const root=await top(p.path),base=await commit(root);
  const trees=await list(root);
  ensure(p);
  return trees.filter(t=>!t.prunable&&!same(t.worktree,root)&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(t.HEAD))
    .map(t=>({
      label:(t.branch?.replace(/^refs\/heads\//,'')||'Detached HEAD').replaceAll('$(','\\$('),
      description:base.slice(0,10)+'...'+t.HEAD.slice(0,10),detail:t.worktree,
      async read(){
        ensure(p);
        const valid=(await list(root)).some(row=>!row.prunable&&row.HEAD===t.HEAD&&row.branch===t.branch&&same(row.worktree,t.worktree));
        if(!valid||!same(await top(p.path),root)||await commit(root)!==base)throw new Error('A worktree changed. Select the patches again.');
        const patch=await git(root,'diff','--no-color','--no-ext-diff','--no-textconv','--no-renames',base+'...'+t.HEAD,'--');
        ensure(p);
        if(!patch.trim())throw new Error('No committed difference for '+t.worktree+'. Commit the intended changes or select files.');
        if(/^Binary files .* differ$/m.test(patch)||patch.includes('\uFFFD'))throw new Error('Choose a text-only patch in UTF-8.');
        return 'Committed patch · '+(t.branch||'Detached HEAD')+'\n'+base+'...'+t.HEAD+'\n'+patch;
      }
    }));
}
module.exports={createTrees,patchChoices};
