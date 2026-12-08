'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const vscode=require('vscode');
const ui=vscode.window;
const literal=s=>s.replaceAll('$(','\\$(').replace(/[\p{Cc}\p{Cf}]/gu,' ');

async function checked(root,file) {
  const canonical=await fs.realpath(file);
  const relative=path.relative(root,canonical);
  if(path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep)||!/\.(md|markdown)$/i.test(relative))
    throw new Error('Choose a Markdown file inside the original folder.');
  const stat=await fs.stat(canonical);
  if(!stat.isFile()||stat.size>512*1024)throw new Error('Choose a Markdown file up to 512 KiB.');
  return canonical;
}

async function browse(owner,attach){
  const choice=await ui.showOpenDialog({title:'Search one notes folder by filename',
    canSelectFolders:true,canSelectFiles:false,canSelectMany:false,openLabel:'Browse Markdown filenames'});
  if(!choice?.length)return;
  if(choice[0].scheme!=='file')throw new Error('Choose a local notes folder.');
  const root=await fs.realpath(choice[0].fsPath);
  const folders=[root],files=[];
  let visits=0;
  while(folders.length&&visits<3000&&files.length<600){
    const folder=folders.shift();
    if(await fs.realpath(folder).catch(()=>null)!==folder)continue;
    const dir=await fs.opendir(folder).catch(()=>null);
    if(!dir)continue;
    for await(const entry of dir){
      if(++visits>3000||files.length>=600)break;
      if(entry.isSymbolicLink()||entry.name.startsWith('.')||entry.name==='node_modules')continue;
      const file=path.join(folder,entry.name);
      if(entry.isDirectory())folders.push(file);
      else if(entry.isFile()&&/\.(md|markdown)$/i.test(entry.name))
        files.push({file,label:literal(entry.name),description:literal(path.relative(root,folder))});
    }
  }
  if(!files.length)throw new Error('No accessible Markdown files found. Try selecting a smaller folder.');
  const selected=await ui.showQuickPick(files.sort((a,b)=>a.label.localeCompare(b.label)),{
    title:literal(root)+' · '+files.length+' notes'+(visits>=3000||files.length>=600?' · Limited results':''),
    placeHolder:'Filter filenames or paths. Only the selected file is read.',matchOnDescription:true});
  if(!selected)return;
  const file=await checked(root,selected.file);
  const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const revision=doc.version;
  const mode=await ui.showQuickPick([{label:'Open original file',open:true},
    {label:'Find an excerpt to attach…',description:'Preview in '+literal(owner.name)}],
    {title:selected.label});
  if(!mode)return;
  if(mode.open)return ui.showTextDocument(doc,{preview:true});
  const excerpts=[];
  for(let i=0;i<doc.lineCount&&excerpts.length<3000;i++){
    const line=doc.lineAt(i).text.trim();
    if(line)excerpts.push({label:literal(line.slice(0,300)),description:'Line '+(i+1),line:i});
  }
  const excerpt=await ui.showQuickPick(excerpts,{title:'Find a line · '+selected.label,
    placeHolder:'Select the first line of an excerpt · Up to 3,000 nonempty lines'});
  if(!excerpt)return;
  const range=await ui.showQuickPick([1,3,8,20].map(n=>({label:n===1?'One line':'Up to '+n+' lines',n})),
    {title:'Choose excerpt length · Start at line '+(excerpt.line+1)});
  if(!range)return;
  if(doc.isClosed||doc.version!==revision||await checked(root,file)!==file)
    throw new Error('The original changed or closed. Select it again.');
  const end=Math.min(doc.lineCount,excerpt.line+range.n);
  const text=doc.getText(new vscode.Range(excerpt.line,0,end-1,doc.lineAt(end-1).text.length));
  if(text.length>4000)throw new Error('Choose a shorter excerpt of up to 4,000 characters.');
  await attach(path.relative(root,file)+' · lines '+(excerpt.line+1)+'–'+end+'\n'+text,owner.id,async()=>{
    if(doc.isClosed||doc.version!==revision||await checked(root,file)!==file)
      throw new Error('The original changed or closed. Select it again.');
  });
}
const memory=require('./memory');
async function search(owner,attach,project,{vault=path.join(require('node:os').homedir(),'para')}={}){
  const guard=()=>{
    const p=project();
    if(!p?.id||p.id!==owner.id||p.path!==owner.path||!vscode.workspace.isTrusted||vscode.env.remoteName)
      throw new Error('Search needs the original trusted local project.');
  };
  guard();
  const source=await ui.showQuickPick([
    {label:'Current project',detail:literal(owner.path),kind:'project'},
    {label:'Choose notes folder…',description:'Markdown, session notes and digests',kind:'folder'},
    {label:'Choose PARA project…',description:'One project folder and selected hub links',kind:'para'}
  ],{title:'Search memory',placeHolder:'Read matching notes locally. No persistent index.'});
  if(!source)return;
  guard();
  let folder=owner.path,base,hub;
  if(source.kind!=='project'){
    const para=source.kind==='para';
    const [uri]=await ui.showOpenDialog({canSelectMany:false,canSelectFolders:!para,canSelectFiles:para,
      title:para?'Choose one PARA project README.md':'Choose one notes folder',
      ...(para?{defaultUri:vscode.Uri.file(path.join(vault,'1-Projects')),filters:{Markdown:['md']}}:{})})||[];
    if(!uri)return;
    guard();
    if(uri.scheme!=='file'||uri.authority)throw new Error('Choose a local folder or project hub.');
    folder=uri.fsPath;
    if(para){
      base=await memory.rootOf(vault);
      const relative=path.relative(base,uri.fsPath).replaceAll('\\','/');
      if(!/^1-Projects\/[^/.][^/]*\/README\.md$/.test(relative))throw new Error('Choose 1-Projects/<project>/README.md.');
      hub=uri.fsPath;folder=path.dirname(hub);
    }
  }
  const root=await memory.rootOf(folder);
  const nested=path.relative(root,vault);
  const containsVault=!path.isAbsolute(nested)&&nested!=='..'&&!nested.startsWith('..'+path.sep);
  const area=path.relative(vault,root).toLowerCase();
  if(!hub&&(containsVault||['0-inbox','1-projects','2-areas','3-resources','4-archives'].includes(area)))
    throw new Error('Choose one project or notes subfolder instead of the whole vault or area.');
  guard();
  const filter=await ui.showQuickPick([
    {label:'All notes',description:'Project notes, digests and session memories'},
    {label:'Selected note files…',kind:'Files',description:'Choose up to 40 files inside this folder'},
    {label:'Session notes',kind:'Session'},{label:'Digests',kind:'Digest'},{label:'Project notes only',kind:'Note'},
    ...(hub?[{label:'Selected hub links…',kind:'Linked',description:'Only the linked files you choose'}]:[])
  ],{title:'Search scope',placeHolder:literal(root)});
  if(!filter)return;
  let selected;
  if(filter.kind==='Files'){
    guard();
    const chosen=await ui.showOpenDialog({title:'Choose note files inside this folder',defaultUri:vscode.Uri.file(root),
      canSelectMany:true,canSelectFolders:false,canSelectFiles:true,filters:{'Note files':['md','markdown','txt']}});
    if(!chosen?.length)return;
    if(chosen.length>40)throw new Error('Select up to 40 notes.');
    selected=chosen.map(uri=>{
      if(uri.scheme!=='file'||uri.authority)throw new Error('Choose local note files.');
      return {file:uri.fsPath,root,name:memory.relative(root,uri.fsPath)};
    });
  }
  if(filter.kind==='Linked'){
    guard();
    const readme=await memory.snapshot(base,hub);
    const links=memory.linked(base,hub,readme.text);
    if(!links.length)throw new Error('No supported local note links in this hub.');
    selected=await ui.showQuickPick(links.map(link=>({...link,label:literal(link.name)})),{
      title:'Choose linked notes · first 100 supported links',placeHolder:'Only selected destinations will be read',canPickMany:true});
    if(!selected?.length)return;
  }
  guard();
  const query=await ui.showInputBox({title:'Search note contents',prompt:'Literal text · reads up to 240 notes and 12 MiB locally',
    validateInput:v=>v.trim()&&v.length<=160?undefined:'Type 1–160 characters.'});
  if(!query)return;
  guard();
  const result=await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'Searching memory',cancellable:true},
    async(progress,token)=>{
      const stop=()=>token.isCancellationRequested;
      const list=selected?{files:selected,skipped:0}:await memory.enumerate(root,filter.kind,stop);
      const result=await memory.search(list.files,query,{guard,stop,progress:name=>progress.report({message:literal(name)})});
      if(stop()||result.cancelled)return;
      result.skipped+=list.skipped;result.limited||=list.limited;
      return result;
    });
  if(!result)return;
  guard();
  const summary=result.read+' files · '+result.skipped+' skipped'+(result.limited?' · Limited results':'');
  if(!result.hits.length)return void ui.showInformationMessage('No matching lines · '+summary);
  const hit=await ui.showQuickPick(result.hits.map(row=>({...row,label:literal(row.sample),
    description:row.kind+' · Line '+(row.line+1),detail:literal(row.name)})),{
    title:'Memory results · '+summary,placeHolder:'Choose a line to open or preview',matchOnDetail:true});
  if(!hit)return;
  guard();
  const mode=await ui.showQuickPick(['Open original file','Preview excerpt…'],{title:literal(hit.name)+' · Line '+(hit.line+1)});
  if(!mode)return;
  const verify=async()=>{
    guard();
    const doc=await memory.snapshot(hit.root,hit.file);
    guard();
    if(doc.digest!==hit.digest||vscode.workspace.textDocuments.some(d=>d.uri.scheme==='file'&&d.uri.fsPath===hit.file&&d.isDirty))
      throw new Error('The original changed. Save the file and search again.');
  };
  if(mode==='Open original file'){
    await verify();
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(hit.file));
    guard();
    return ui.showTextDocument(doc,{preview:true,selection:new vscode.Range(hit.line,0,hit.line,doc.lineAt(hit.line).text.length)});
  }
  const choice=await ui.showQuickPick([1,3,8,20].map(n=>({label:n===1?'One line':'Up to '+n+' lines',n})),
    {title:'Choose excerpt length · Start at line '+(hit.line+1)});
  if(!choice)return;
  guard();
  const part=await memory.excerpt(hit,choice.n);
  await verify();
  await attach(path.basename(hit.root)+'/'+part.name.replaceAll('\\','/')+' · lines '+(hit.line+1)+'–'+part.end+'\n'+part.text,owner.id,verify);
}
module.exports={browse,search};
