'use strict';
// A portable proposal is never a grant. The target machine must register
// its own live document, review one run, then choose where to save counts.
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const lifetime=15*60*1000;
const schema='ucli-desktop/1';
const keys=['schema','id','project','operation','file','created','expires'];
function validate(r){
  if(!r||r.schema!==schema||Object.keys(r).length!==keys.length||
    typeof r.id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(r.id)||
    typeof r.project!=='string'||!/^project-[0-9a-f]{24}$/.test(r.project)||
    !['diagnostics','metadata','syntax'].includes(r.operation)||
    !Number.isSafeInteger(r.created)||r.created<=0||!Number.isSafeInteger(r.expires)||r.expires-r.created!==lifetime||
    typeof r.file!=='string'||r.file.length>300||
    !r.file.split('/').every(s=>s!=='.'&&s!=='..'&&/^[\p{L}\p{N}_. -]+$/u.test(s)&&s.trim()===s&&!s.endsWith('.')))
    throw Error('Invalid desktop proposal.');
  return r;
}
function pending(r,now=Date.now()){
  validate(r);
  return r.created<=now&&now<r.expires;
}
async function load(file){
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.size>4096)throw Error('Select a small local request file.');
  const raw=await fs.readFile(file,'utf8');
  if(Buffer.byteLength(raw)>4096)throw Error('Request too large.');
  return validate(JSON.parse(raw));
}
const write=(file,data)=>fs.writeFile(file,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
async function create(file,project,operation,name){
  const created=Date.now();
  const r=validate({schema,id:randomUUID(),project,operation,file:name,created,expires:created+lifetime});
  await write(file,r);
  return r;
}
function matches(r,g){
  return pending(r)&&r.project===g.p.id&&r.operation===g.kind&&
    path.relative(g.p.path,g.file).split(path.sep).join('/')===r.file;
}

function createConnector({context,ui,grants,project,run,validGrant}){
  let busy=false;
  return async function review(){
    if(busy)throw Error('Finish reviewing the current request first.');
    busy=true;
    try{
      const [source]=await ui.showOpenDialog({title:'Review a waiting desktop request',canSelectMany:false,filters:{Request:['json']}})||[];
      if(!source)return;
      if(source.scheme!=='file'||source.authority)throw Error('Choose a local request.');
      const r=await load(source.fsPath);
      if(!pending(r))throw Error('Request expired or created in the future.');
      const g=[...grants.values()].find(item=>matches(r,item));
      if(!g||project()?.id!==r.project)throw Error('Waiting for device · register the requested open file and operation in the original project first.');
      const key='ucli.desktop.reviewed.v1',state=context.workspaceState;
      const live=()=>validGrant(g)&&grants.get(g.id)===g&&matches(r,g);
      const fresh=()=>state.get(key,[]).filter(row=>row.expires>Date.now());
      const ensure=()=>{
        if(!live())throw Error('Request expired, revoked or changed.');
        if(fresh().some(row=>row.id===r.id))throw Error('Request already reviewed in this workspace. Check the original receipt.');
      };
      ensure();
      const detail=['Unverified request from a file',r.id,g.file,r.operation,'Expires '+new Date(r.expires).toLocaleString(),
        'Inspect the current file version. Nothing is returned until you save a separate response.'].join('\n\n');
      if(await ui.showWarningMessage('Review a waiting request?',{modal:true,detail},'Review')!=='Review')return;
      ensure();
      if(fresh().length>=128)throw Error('Wait for earlier requests to expire.');
      await state.update(key,[...fresh(),{id:r.id,expires:r.expires}]);
      if(!live())throw Error('Review target changed.');
      const result=await run(g.id,live,false);
      const receipt={schema:'ucli-desktop-result/1',id:r.id,project:r.project,operation:r.operation,file:r.file,
        version:result.version,at:Date.now(),value:result.value};
      if(await ui.showWarningMessage('Save this result for transfer?',{modal:true,detail:JSON.stringify(receipt,null,2)},'Save a copy')!=='Save a copy')return;
      const dest=await ui.showSaveDialog({title:'Save a new desktop receipt',filters:{Receipt:['json']}});
      if(!dest)return;
      if(!live()||result.version!==g.doc.version||dest.scheme!=='file'||dest.authority||!dest.fsPath.toLowerCase().endsWith('.json'))
        throw Error('Select a new local JSON file before the target changes or expires.');
      await write(dest.fsPath,receipt);
      return receipt.id;
    }finally{busy=false;}
  };
}
async function inspect(r,file){
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.size>4096)throw Error('Choose a small local receipt.');
  const result=JSON.parse(await fs.readFile(file,'utf8'));
  if(result?.schema!=='ucli-desktop-result/1'||!['id','project','operation','file'].every(k=>r[k]===result[k])||
    !Number.isSafeInteger(result.at)||result.at<r.created||result.at>=r.expires||!Number.isSafeInteger(result.version))
    throw Error('Receipt does not match this request.');
  return {id:r.id,state:'received · unverified copy',version:result.version,value:result.value};
}
async function main(args){
  const [op,file,project,kind,name]=args;
  const r=op==='request'&&args.length===5?await create(file,project,kind,name):
    op==='status'&&[2,3].includes(args.length)?await load(file):null;
  if(!r)throw Error('Use request FILE PROJECT_ID diagnostics|metadata|syntax RELATIVE_FILE or status FILE [RECEIPT].');
  if(op==='status'&&project)return console.log(JSON.stringify(await inspect(r,project)));
  console.log(JSON.stringify({id:r.id,expires:r.expires,state:pending(r)?'waiting for device':'expired'}));
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={createConnector,create,load,pending,matches,inspect};
