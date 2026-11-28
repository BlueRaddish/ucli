'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const vscode=require('vscode');
const ui=vscode.window;
const literal=s=>s.replaceAll('$(','\\$(').replace(/[\x00-\x1f]/g,' ');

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
  await attach(path.relative(root,file)+' · lines '+(excerpt.line+1)+'–'+end+'\n'+text,owner.id);
}
module.exports={browse};
