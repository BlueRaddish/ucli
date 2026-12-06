'use strict';

const path=require('node:path');

function captureTarget(editor,workspace,owner){
  const doc=editor?.document,range=editor?.selection;
  if(!range||editor.selections?.length!==1||doc.isClosed||doc.uri.scheme!=='file'||doc.uri.authority||
    workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath!==owner.path)return;
  const count=doc.offsetAt(range.end)-doc.offsetAt(range.start);
  if(count>4000)return;
  const location=path.relative(owner.path,doc.uri.fsPath)+' · '+(range.start.line+1)+':'+(range.start.character+1);
  return {doc,range,version:doc.version,projectId:owner.id,before:doc.getText(range),
    label:location+(count?' · Replace '+count+' characters':' · Insert')};
}

function validTarget(target,workspace,owner){
  if(!target||target.projectId!==owner.id)return false;
  const {doc,range,version,before}=target;
  return !doc.isClosed&&doc.version===version&&workspace.textDocuments.includes(doc)&&
    workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath===owner.path&&doc.getText(range)===before;
}

function searchTakes(history,query=''){
  const clean=s=>s.replace(/\s+/g,' ').trim();
  const needle=clean(query).toLowerCase();
  return history.flatMap((value,i)=>{
    const flat=clean(value),index=flat.toLowerCase().indexOf(needle);
    if(index<0)return [];
    const start=Math.max(0,index-40);
    return [{label:'Take '+(history.length-i),description:value.length+' characters',
      detail:((start?'…':'')+flat.slice(start,start+210)+(flat.length>start+210?'…':'')).replaceAll('$(','\\$('),value}];
  });
}

function cleanup(text){
  return text.trim().replace(/[ \t]+/g,' ').replace(/ +([,;?!])/g,'$1')
    .replace(/(^|[.!?]\s+)(?:um+|uh+)(?:,\s*|\s+)/gi,'$1')
    .replace(/(?:[ \t]*\r?\n){3,}/g,'\n\n');
}

function questionCurrent(events,ref,sameEvent){
  const latest=events.find(e=>e.projectId===ref.projectId&&e.paneId===ref.paneId&&e.state!=='log');
  return latest?.state==='waiting'&&latest.unread&&sameEvent(latest,ref);
}

module.exports={captureTarget,validTarget,searchTakes,cleanup,questionCurrent};
