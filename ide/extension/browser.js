'use strict';
const path=require('node:path'),crypto=require('node:crypto');
const {start,address}=require('./browser-engine');
function createBrowser(context,{project,appendDraft,html,snapshot}){
  const vscode=require('vscode'),live=new Map(),opening=new Set();
  const {window,workspace}=vscode;
  context.subscriptions.push({dispose(){for(const p of live.values())p.engine.close();}});
  function list(){
    return [...live.values()].map(({id,projectId,name})=>({id,projectId,kind:'browser',name}));
  }
  async function open(){
    const owner=project();
    if(!owner||!workspace.isTrusted)throw Error('Open a trusted local project.');
    const profile=await window.showQuickPick(['Work','Personal'],{title:'Isolated browser · '+owner.name,placeHolder:'Cookies stay in this project profile. No browser data is imported.'});
    if(!profile)return;
    const key=crypto.createHash('sha256').update(owner.id+':'+profile).digest('hex');
    const previous=[...live.values()].find(p=>p.key===key);
    if(previous)return previous.panel.reveal();
    const url=await window.showInputBox({title:profile+' · open one site',prompt:'Use a full HTTP(S) address. Close this pane to change sites.',value:'http://localhost:3000/'});
    if(!url)return;
    const dest=address(url);
    if(opening.has(key)||[...live.values()].some(p=>p.key===key)||project()?.id!==owner.id||!workspace.isTrusted)
      throw Error('Project or profile changed. Choose again.');
    opening.add(key);
    const id=crypto.randomUUID(),name=profile+' · '+new URL(dest).host;
    let engine;
    try{
      const launched=Date.now();
      engine=await start(path.join(context.globalStorageUri.fsPath,'profiles',key),dest,()=>{
        const instance=live.get(id);
        live.delete(id);instance?.panel.dispose();
      });
      if(project()?.id!==owner.id||!workspace.isTrusted)throw Error('Project changed. Reopen the browser.');
      const panel=window.createWebviewPanel('ucli.browser',name,vscode.ViewColumn.Active,{enableScripts:true,
        localResourceRoots:[vscode.Uri.file(path.join(context.extensionPath,'media'))]});
      const p={id,projectId:owner.id,key,name,engine,panel,launched};
      live.set(id,p);
      panel.onDidDispose(()=>{live.delete(id);engine.close();});
      panel.webview.onDidReceiveMessage(async m=>{
        try{
          if(m.type==='close'){panel.dispose();return;}
          if(m.type==='ready'||m.type==='refresh')await run(p,'refresh');
          else if(['attach','navigate','click','fill'].includes(m.type))await run(p,m.type,m);
        }catch(e){panel.webview.postMessage({message:e.message});}
      });
      panel.webview.html=html(panel.webview,'browser');
    }catch(e){engine?.close();throw e;}finally{opening.delete(key);}
  }
  async function run(p,action,args={},valid=()=>true,external=false){
    const {id,engine,panel,projectId}=p;
    const alive=()=>valid()&&workspace.isTrusted&&project()?.id===projectId&&live.get(id)===p;
    if(!alive()||p.busy)throw Error('Choose an idle browser in the active project.');
    p.busy=true;
    const display=(message,view=p.view)=>panel.webview.postMessage({view,message,name:p.name});
    async function refresh(message){
      p.view=await engine.capture();
      if(!alive())throw Error('Project changed. Refresh the page.');
      await display(message);
    }
    try{
      if(action==='refresh'){await refresh('Snapshot updated');return;}
      const view=p.view;
      if(!view||args.token!==view.id||Date.now()-view.time>120000)throw Error('Snapshot expired. Refresh and retry.');
      const element=view.elements[args.index];
      const prompt=[p.name,view.url,element?JSON.stringify(element):''].filter(Boolean).join('\n');
      if(action==='attach'){
        if(!element)throw Error('Select a current element.');
        const before=snapshot();
        const answer=await window.showInformationMessage('Append this element as untrusted page text?',{modal:true,detail:prompt},'Append to draft');
        if(answer!=='Append to draft')return;
        const now=snapshot();
        if(!alive()||before.conversation?.id!==now.conversation?.id||before.draft!==now.draft)throw Error('Draft changed. Review again.');
        await appendDraft('Untrusted browser snapshot\n'+prompt,projectId);return;
      }
      if(action==='page'){
        if(!panel.visible)throw Error('Show this browser pane to review the capture first.');
        const answer=await window.showWarningMessage('Share this displayed snapshot with a local program?',{modal:true,
          detail:prompt+'\nCaptured '+new Date(view.time).toLocaleString()+'\nIncludes page URL, element labels, screenshot and console errors. These can contain private data.'},'Share once');
        if(answer!=='Share once'||!alive()||!panel.visible||Date.now()-view.time>120000)throw Error('Sharing declined or expired.');
        await display('Shared this snapshot once with local control.');
        return view;
      }
      let text=args.text;
      if(action==='navigate'){
        if(!external)text=await window.showInputBox({title:'Navigate on '+engine.origin,value:view.url});
        if(!text)return;
        text=address(text,engine.origin);
      }else{
        if(!['click','fill'].includes(action)||!element?.[action])throw Error('Unsupported element action.');
        if(action==='fill'&&!external){
          text=await window.showInputBox({prompt:'Plain text only. Never enter credentials or payment details.'});
          if(text===undefined)return;
        }
      }
      const yes=await window.showWarningMessage((external?'Local program requests ':'Review ')+action+' on '+engine.origin+'?',{modal:true,
        detail:prompt+'\n'+(text||'')+'\nThis action may submit data. Approval is valid once.'},'Allow once');
      if(yes!=='Allow once')throw Error('Action declined.');
      p.view=undefined;
      await engine.apply(view.id,action,args.index,text,alive);
      await new Promise(r=>setTimeout(r,250));
      try{await refresh(action+' dispatched · review the new capture before continuing');}
      catch{await display('Action dispatched. Result unknown. Refresh before retrying.',null);return {id,action,outcome:'uncertain'};}
      return {id,action,outcome:'dispatched'};
    }finally{p.busy=false;}
  }
  async function control(request,valid){
    const p=live.get(request.id);
    if(!p)throw Error('Browser closed.');
    if(request.action==='focus'){p.panel.reveal();return;}
    if(request.action==='page')request.token=p.view?.id;
    return run(p,request.action,request,valid,true);
  }
  function profiles(){
    return [...live.values()].map(p=>({
      id:p.id,pid:p.engine.pid,projectId:p.projectId,name:p.name,launched:p.launched,
      alive:()=>live.get(p.id)===p,focus(){if(live.get(p.id)===p)p.panel.reveal();}
    }));
  }
  return {open,list,control,profiles,active:()=>[...live.values()].find(p=>p.panel.active)?.id};
}
module.exports={createBrowser};
