'use strict';
const {randomUUID}=require('node:crypto');
const transport=require('./remoteTransport');
const {parseStatus,related,parseReceipt,verifyResult}=require('./workerStatus');
function createWorkspaces(context,{vscode,project,ensure,recordTerminal,openWeb,ssh=transport}){
  const ui=vscode.window;
  const sessions=new Map(),tunnels=new Map(),reads=new Set(),history=new Map(),copies=new Map();
  let copyNumber=0;
  const key=p=>'ucli.remote.hosts.v1.'+p.id;
  const hosts=p=>context.workspaceState.get(key(p),[]).filter(ssh.validHost).slice(0,24);
  const scope=p=>JSON.stringify([p.id,p.path]);
  const origin=p=>({id:p.id,path:p.path});
  const same=(p,q)=>p.id===q.id&&p.path===q.path;
  function stamp(p,host,action){
    if(disposed)return;
    const recent=history.get(scope(p))||new Map();
    recent.delete(host);
    recent.set(host,new Date().toLocaleString()+' · '+action);
    if(recent.size>48)recent.delete(recent.keys().next().value);
    history.set(scope(p),recent);
  }
  let disposed=false,busy=false;
  function check(p){
    ensure(p);
    if(disposed||vscode.env?.remoteName)throw new Error('Open a trusted local project before connecting.');
  }
  function endTunnel(tab){
    const row=tunnels.get(tab);
    if(!row)return;
    row.stream.close();tunnels.delete(tab);
    if(history.get(scope(row.p))?.has(row.host))stamp(row.p,row.host,'Loopback listener closed');
  }
  // Untitled names can be reused. Never reopen a URI or hold a second text
  // buffer. Losing this exact document also ends its in-memory association.
  function live(doc){
    return !doc.isClosed&&doc.isUntitled&&doc.languageId==='plaintext';
  }
  if(vscode.workspace.onDidCloseTextDocument)context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument(doc=>copies.delete(doc)));
  context.subscriptions.push(ui.onDidCloseTerminal(t=>{
    const row=sessions.get(t);
    if(row&&history.get(scope(row.p))?.has(row.host)){
      const code=t.exitStatus?.code;
      const label=Number.isInteger(code)?'Terminal exited with code '+code:'Terminal closed';
      stamp(row.p,row.host,label+' · remote task status unknown');
    }
    sessions.delete(t);
  }));
  if(ui.tabGroups?.onDidChangeTabs)context.subscriptions.push(ui.tabGroups.onDidChangeTabs(event=>{
    for(const tab of event.closed)endTunnel(tab);
  }));
  context.subscriptions.push({dispose(){
    disposed=true;
    copies.clear();history.clear();sessions.clear();
    for(const tab of tunnels.keys())endTunnel(tab);
    for(const controller of reads)controller.abort();
  }});
  async function approval(p,host,button,description){
    check(p);
    const detail=[p.path,host,ssh.binary,description,
      'Direct OpenSSH on port 22. SSH configuration files are disabled. The system client uses local credentials and known hosts.'].join('\n\n');
    const answer=await ui.showWarningMessage(button+' · '+host+'?',{modal:true,detail},button);
    check(p);
    return answer===button;
  }
  async function terminal(p,host,agent=false){
    const args=ssh.argsFor(host,'terminal');
    const name=(agent?'SSH agent · ':'SSH · ')+host;
    if(!await approval(p,host,'Open SSH',[
      args.join(' '),'Verify the server fingerprint in the terminal. This opens an interactive shell.',
      agent?'Run or resume your own agent inside the shell. No task is submitted automatically.':'No previous job is restarted.'
    ].join('\n\n')))return;
    let t;
    try{
      t=ui.createTerminal({name,cwd:p.path,shellPath:ssh.binary,shellArgs:args,
        location:{viewColumn:vscode.ViewColumn.Active},isTransient:true});
    }catch(error){stamp(p,host,'SSH terminal could not open');throw error;}
    const id=recordTerminal(t,name,true,randomUUID(),p);
    sessions.set(t,{name,id,p:origin(p),host,agent});
    stamp(p,host,'Terminal opened · remote state unknown');
    t.show();
  }
  async function snapshot(p,host){
    const file=await ui.showInputBox({title:'Read a remote file · '+host,prompt:'Absolute remote path to a UTF-8 file or agent log up to 128 KiB',
      validateInput:v=>ssh.validPath(v)?undefined:'Use an absolute file path without dot segments.'});
    if(!file)return;
    if(!ssh.validPath(file))throw new Error('Invalid remote path.');
    if(!await approval(p,host,'Read snapshot',file+'\n\nSFTP will fetch a plaintext copy into a local unsaved editor. Local backups may retain it. Nothing is written back.'))return;
    const controller=new AbortController();reads.add(controller);
    let failure='SFTP read failed';
    try{
      const content=await ssh.readText(host,file,{signal:controller.signal});
      const readAt=new Date().toLocaleString();
      failure='SFTP read succeeded · local copy unavailable';
      check(p);
      const doc=await vscode.workspace.openTextDocument({language:'plaintext',content});
      check(p);
      if(!live(doc))throw Error('Local plaintext copy unavailable.');
      await ui.showTextDocument(doc,{preview:false});
      check(p);
      if(!live(doc))throw Error('Local plaintext copy closed.');
      copies.set(doc,{p:origin(p),host,file,readAt,number:++copyNumber});
      stamp(p,host,'SFTP read succeeded');
      void ui.showInformationMessage('Local copy · '+host+' · '+file+' · Save As keeps a local file.');
    }catch(error){
      stamp(p,host,failure);
      throw error;
    }finally{reads.delete(controller);}
  }
  async function worker(p,host){
    const file=await ui.showInputBox({title:'Worker status · '+host,prompt:'Absolute path to the worker status.json report',
      validateInput:v=>ssh.validPath(v)&&v.endsWith('/status.json')?undefined:'Use an absolute path ending in /status.json.'});
    if(!file)return;
    if(!ssh.validPath(file)||!file.endsWith('/status.json'))throw Error('Invalid worker path.');
    const get=async name=>{
      const controller=new AbortController();reads.add(controller);
      try{
        check(p);
        const data=await ssh.readText(host,name,{signal:controller.signal});
        check(p);return data;
      }finally{reads.delete(controller);}
    };
    let expected;
    for(;;){
      if(!await approval(p,host,'Read worker status',file+'\n\nRead one report only. No job starts.'))return;
      let report;
      try{report=parseStatus(await get(file),expected);}
      catch(error){
        stamp(p,host,'Worker status unavailable · check the original host before retrying');
        throw error;
      }
      expected=report.id;
      stamp(p,host,'Worker report · '+report.status);
      const actions=['Refresh'];
      if(report.receipt)actions.push('Review receipt');
      if(report.receipt&&report.result)actions.push('Review result');
      const answer=await ui.showInformationMessage('Worker · '+host,{modal:true,detail:report.detail},...actions);
      if(!answer)return;
      check(p);
      if(answer==='Refresh')continue;
      if(!['Review receipt','Review result'].includes(answer)||!report.receipt)return;
      const output=answer==='Review result';
      const receiptPath=related(file,report.receipt);
      if(!ssh.validPath(receiptPath))throw Error('Use a valid absolute file path.');
      if(!await approval(p,host,'Read worker receipt',receiptPath+'\n\nCheck the receipt for this job and occurrence. No result text is read.'))return;
      try{
        const receipt=parseReceipt(await get(receiptPath),report);
        if(!output){
          stamp(p,host,'Worker receipt matches report');
          return await ui.showInformationMessage('Worker receipt · '+host,{modal:true,detail:receiptPath+'\n\n'+receipt.detail});
        }
        const next=related(file,report.result);
        if(!ssh.validPath(next))throw Error('Use a valid absolute file path.');
        if(!await approval(p,host,'Read worker output',[next,receipt.detail,
          'Compare the file with the receipt from this host. Both are untrusted. No changes will be applied.'].join('\n\n')))return;
        const text=await get(next);
        verifyResult(text,receipt);
        stamp(p,host,'Worker output matches receipt · '+receipt.state);
        const label=receipt.state==='finished'?'Result':'Partial output · '+receipt.state;
        await ui.showInformationMessage(label+' matches worker receipt · '+host,{modal:true,detail:next+'\n\n'+text});
      }catch(error){stamp(p,host,'Worker output unconfirmed · check original host');throw error;}
      return;
    }
  }
  async function tunnel(p,host){
    const remote=await ui.showInputBox({title:'Port on '+host,prompt:'Remote development server on loopback',value:'3000',
      validateInput:v=>ssh.validPort(v)?undefined:'Choose 1 to 65535.'});
    if(!remote)return;
    const local=await ui.showInputBox({title:'This computer',prompt:'Local loopback port',value:Number(remote)<1024?'8080':remote,
      validateInput:v=>ssh.validPort(v,1024)?undefined:'Choose 1024 to 65535.'});
    if(!local)return;
    if(!ssh.validPort(local,1024)||!ssh.validPort(remote))throw new Error('Invalid forwarding ports.');
    const route='127.0.0.1:'+Number(local)+' → '+host+' → 127.0.0.1:'+Number(remote);
    if(!await approval(p,host,'Open tunnel',[route,'Opens an HTTP browser preview. Other local processes can use this port while the tab is open.',
      'Each connection starts a direct SSH stream. Closing the preview stops forwarding. Use a trusted development server.'].join('\n\n')))return;
    let stream,failed=false;
    try{
      stream=await ssh.forward(host,remote,local,{ensure:()=>check(p),notify:message=>{
        failed=true;
        stamp(p,host,'SSH forwarding failed');
        void ui.showWarningMessage(message);
      }});
      check(p);
      const tab=await openWeb(stream.url);
      check(p);
      if(stream.closed||!tab||!ui.tabGroups.all.some(group=>group.tabs.includes(tab)))throw new Error('Preview closed before forwarding completed.');
      tunnels.set(tab,{stream,p:origin(p),host,route});
      if(!failed)stamp(p,host,'Loopback listener opened · remote readiness unknown');
    }catch(error){
      stamp(p,host,stream?'Preview unavailable · listener closed':'Loopback listener failed');
      stream?.close();throw error;
    }
  }
  async function action(p,choice){
    const host=choice.host;
    if(choice.kind==='remove'){
      if(await ui.showWarningMessage('Forget '+host+'?',{modal:true,detail:'Open terminals, previews and local copies remain listed until closed.'},'Forget')!=='Forget')return;
      check(p);
      await context.workspaceState.update(key(p),hosts(p).filter(h=>h!==host));
      history.get(scope(p))?.delete(host);
      return;
    }
    if(choice.kind==='save'){
      if(hosts(p).length>=24)throw new Error('Forget an unused host first.');
      if(await ui.showWarningMessage('Remember this direct host?',{modal:true,detail:host+'\n\nStores the destination in workspace state. No connection starts.'},'Remember')!=='Remember')return;
      check(p);
      return context.workspaceState.update(key(p),[host,...hosts(p).filter(h=>h!==host)]);
    }
    if(choice.kind==='copy'){
      const {doc,row}=choice;
      if(copies.get(doc)!==row||!live(doc)||!same(row.p,p)||row.host!==host)
        throw Error('Local copy closed or unavailable.');
      await ui.showTextDocument(doc,{preview:false});
      check(p);
      if(copies.get(doc)!==row||!live(doc))throw Error('Local copy closed or unavailable.');
      return;
    }
    if(choice.t){
      const {t,row}=choice;
      const what=await ui.showQuickPick(['Show terminal','Disconnect…'],{title:row.name});
      if(!what)return;
      check(p);
      if(sessions.get(t)!==row||!ui.terminals.includes(t)||t.exitStatus!==undefined)throw new Error('Connection terminal closed.');
      if(what==='Show terminal')return t.show();
      if(what==='Disconnect…'&&await ui.showWarningMessage('Close this SSH process?',{modal:true,detail:row.name+'\nRemote jobs may keep running.'},'Disconnect')==='Disconnect'){
        check(p);if(sessions.get(t)===row)t.dispose();
      }
      return;
    }
    if(choice.tab){
      if(await ui.showWarningMessage('Stop forwarding?',{modal:true,detail:choice.row.route+'\nThe browser tab stays open.'},'Disconnect')==='Disconnect'){
        check(p);if(tunnels.get(choice.tab)===choice.row)endTunnel(choice.tab);
      }
      return;
    }
    try{await ssh.available();}
    catch(error){stamp(p,host,'System OpenSSH unavailable');throw error;}
    check(p);
    if(choice.kind==='terminal'||choice.kind==='agent')return terminal(p,host,choice.kind==='agent');
    if(choice.kind==='snapshot')return snapshot(p,host);
    if(choice.kind==='worker')return worker(p,host);
    if(choice.kind==='tunnel')return tunnel(p,host);
  }
  async function menu(p){
    const known=hosts(p);
    const recent=history.get(scope(p))||new Map();
    const active=[...sessions].filter(([,r])=>same(r.p,p)).map(([t,row])=>({t,row,label:row.name,host:row.host,
      description:row.agent?'Agent terminal · progress unknown':'Terminal open · connection unverified',detail:row.id}));
    for(const [doc,row] of copies){
      if(!live(doc)){copies.delete(doc);continue;}
      if(same(row.p,p))active.push({kind:'copy',doc,row,host:row.host,
        label:'Local copy #'+row.number+' · '+row.host,description:'Read '+row.readAt,
        detail:row.file.replaceAll('$(','\\$(')});
    }
    for(const [tab,row] of tunnels){
      if(row.stream.closed){tunnels.delete(tab);continue;}
      if(same(row.p,p))active.push({tab,row,label:row.route,host:row.host,description:row.stream.state,detail:'Select to stop forwarding'});
    }
    const start=[
      {label:'$(terminal) Start SSH terminal…',kind:'terminal'},
      {label:'$(ports-forward-icon) Forward a port…',kind:'tunnel'},
      {label:'$(remote) Open SSH workspace…',kind:'workspace',detail:'Use a direct host for terminals, files and agent logs'}
    ];
    const openHosts=new Set(active.map(row=>row.host));
    const destinations=[...new Set([...known,...openHosts,...[...recent.keys()].reverse()])].map(host=>({
      label:host,description:known.includes(host)?'Saved workspace':openHosts.has(host)?'Open items':'Recent host',
      detail:recent.get(host)||'No connection verified in this window',host,kind:'workspace'
    }));
    let choice=await ui.showQuickPick([...start,...destinations,...active],{title:'Remote connections · '+p.name,
      matchOnDetail:true,placeHolder:'Direct hosts only. Past activity does not verify a live connection.'});
    if(!choice)return;
    check(p);
    const host=choice.host||await ui.showInputBox({title:'OpenSSH destination',prompt:'Direct hostname or user@host. SSH aliases and profile commands are disabled.',
      validateInput:v=>ssh.validHost(v)?undefined:'Enter a host without flags or spaces.'});
    if(!host)return;
    if(!ssh.validHost(host))throw new Error('Invalid destination.');
    check(p);
    if(choice.kind==='workspace'){
      const items=active.filter(row=>row.host===host);
      choice=await ui.showQuickPick([...items,
        {label:'Open interactive SSH…',kind:'terminal',detail:'New shell only. Resume previous work manually.'},
        {label:'Open agent terminal…',kind:'agent',detail:'Run a native agent yourself on this host'},
        {label:'Inspect worker…',kind:'worker',detail:'Check status, result and delivery receipt over SFTP'},
        {label:'Read file or agent log…',kind:'snapshot',description:'SFTP · local text copy'},
        {label:'Forward a port…',kind:'tunnel',description:'Browser preview'},
        known.includes(host)?{label:'Forget workspace…',kind:'remove'}:{label:'Remember workspace…',kind:'save'}
      ],{title:host+' · '+p.name,matchOnDetail:true,placeHolder:recent.get(host)||'No connection verified in this window'});
      if(!choice)return;
    }
    check(p);
    return action(p,{...choice,host});
  }
  return async function connections(){
    if(busy)return;
    busy=true;
    try{const p=project();check(p);await menu(p);}finally{busy=false;}
  };
}
module.exports={createWorkspaces};
