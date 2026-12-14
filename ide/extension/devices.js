'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {configure,heartbeat,owner,HOUR,DAY,voiceFingerprint,receiveTake}=require('./devices-worker');
const {localTime,parseTime,quietAt,sameEvent}=require('./assistant-store');
const {createProfile}=require('./devices-profile');
const {createRouting,reference}=require('./devices-routing');
const ui=vscode.window;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const label=s=>String(s).replace(/[\p{Cc}\p{Cf}]/gu,' ').replaceAll('$(','\\$(');
const say=msg=>{void ui.showInformationMessage(msg);};
const title=p=>'Devices · '+p.name;
function reviewUpdate({context,p,info,row,activity,ensure,call,routing,speakResult}){
  const {id}=row,fingerprint=voiceFingerprint(row);
  let receipt;
  const source=()=>{
    ensure(p);
    const event=row.sourceKey&&activity.list().find(e=>e.projectId===p.id&&reference(e)===row.sourceKey);
    if(row.linkRead&&!event?.unread)throw new Error('The linked alert is no longer unread.');
    if(event&&context.workspaceState.get('ucli.assistant.v1')?.snoozes?.some(s=>s.until>Date.now()&&sameEvent(event,s.ref)))
      throw new Error('This shared alert is snoozed.');
  };
  source();
  return speakResult({projectId:p.id,title:'Shared update · '+localTime(row.at),value:row.title+'\n\n'+row.body,
    policy:'Reserves the alert and marks it read on every paired tab before playback.'+
      (row.linkRead?' The linked editor alert will also be marked read.':''),
    async claim(verify){
      source();verify();
      receipt=await call(p,info,'claimVoice',{id,fingerprint});
      ensure(p);
      if(!receipt?.claim)throw new Error('Unknown speech reservation. Check Shared inbox.');
      if(row.linkRead)await routing.syncRead(p,info,{routing:1,entries:[{...row,read:true}]});
    },
    async check(){
      ensure(p);
      const result=await call(p,info,'voiceStatus',{id,fingerprint,claim:receipt.claim});
      ensure(p);
      if(!result?.ok)throw new Error('Shared speech reservation unavailable.');
    }});
}
function createDevices(context,{project,activity,appendDraft,snapshot,speakResult,importTake,refresh=()=>{}}){
  const storage=context.storageUri;
  let busy=false,view;
  function ensure(p){
    if(!p||!/^project-[a-f0-9]{24}$/.test(p.id)||project()?.id!==p.id||project().path!==p.path||
       !vscode.workspace.isTrusted||vscode.env.remoteName||storage?.scheme!=='file'||storage.authority||storage.fsPath.startsWith('\\\\'))
      throw new Error('Choose the intended trusted local project in a saved workspace.');
  }
  function root(p){ensure(p);return path.join(storage.fsPath,'devices-v1',p.id);}
  function call(p,info,action,args={}){
    return owner(root(p),p.id,info.lease,{...args,action});
  }
  async function confirm(p,message,details,ok){
    ensure(p);
    const result=await ui.showWarningMessage(message,{modal:true,detail:details.join('\n\n')},ok);
    ensure(p);
    return result===ok;
  }
  const profile=createProfile(context,{vscode,ensure,confirm});
  const routing=createRouting({ui,activity,context,ensure,confirm,call,profile,draft});
  async function settings(p,info,data){
    return profile.menu(p,data?.devices,info?()=>call(p,info,'status'):undefined);
  }
  async function start(p){
    const [uri]=await ui.showOpenDialog({canSelectFiles:true,canSelectFolders:false,canSelectMany:false,
      title:'Choose the installed Node.js 20.10 or newer executable',openLabel:'Review local worker'});
    if(!uri)return;
    if(uri.scheme!=='file'||uri.authority)throw new Error('Choose a local Node executable.');
    const node=await fs.realpath(uri.fsPath),folder=root(p),script=path.join(__dirname,'devices-worker.js');
    if(path.basename(node).toLowerCase()!==(process.platform==='win32'?'node.exe':'node')||
       !path.isAbsolute(node)||node.startsWith('\\\\')||script.startsWith('\\\\'))
      throw new Error('Choose an installed local Node executable you trust.');
    if(!await confirm(p,'Start a 24-hour device service?',[
      p.path,'A separate process will listen on 127.0.0.1, including after you close the editor. Use Devices to stop it.',
      'Only approved browser tabs may see previously shared updates and device schedules or request changes. Existing schedules resume. No source folder, shell or model access is provided by the service.',
      'Messages and receipts stay in plain text in this profile. Keep the folder private.',folder,node,script],'Start service'))return;
    const cfg=await configure(folder,p.id,p.name);
    const prior=await heartbeat(folder,p.id);
    if(prior?.online)throw new Error('Already running. Reopen Devices.');
    ensure(p);
    const env={};
    for(const k of ['SystemRoot','WINDIR','TEMP','TMP','LANG','TZ'])if(process.env[k])env[k]=process.env[k];
    const lease=randomUUID();
    const child=spawn(node,[script,folder,p.id,lease],{env,windowsHide:true,cwd:folder,detached:true,shell:false,stdio:'ignore'});
    await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('spawn',()=>{child.unref();resolve();});
    });
    for(let i=0;i<40;i++){
      await wait(150);
      const state=await heartbeat(folder,p.id);
      if(state?.online&&state.lease===lease&&state.pid===child.pid&&state.port===cfg.port){
        if(project()?.id!==p.id||!vscode.workspace.isTrusted){
          await owner(folder,p.id,lease,{action:'stop'});
          return;
        }
        return state;
      }
      if(child.exitCode!==null)break;
    }
    throw new Error('No matching worker receipt. Check the Node version and local port '+cfg.port+' before retrying. Reopen Devices to inspect status.');
  }
  async function stop(p,info){
    if(!await confirm(p,'Stop the device service?',[p.path,'All paired tabs will lose access. Stored updates, requests and schedules remain. Missed reminders will catch up on restart.'],'Stop service'))return;
    await call(p,info,'stop');
    for(let i=0;i<20;i++){
      const now=await heartbeat(root(p),p.id);
      if(now?.lease===info.lease&&!now.running){view=undefined;say('Device service stopped.');return;}
      await wait(150);
    }
    throw new Error('Stop requested. No matching exit receipt yet. Check Devices.');
  }
  async function approve(p,info,data){
    const row=data.waiting;
    if(!row)throw new Error('No pending device. Submit the code in the browser before reviewing.');
    const ok=await confirm(p,'Pair “'+label(row.name)+'”?',[
      'Check these characters on the requesting device · '+row.check,
      p.path,data.entries.length+' shared updates · '+data.jobs.length+' device schedules',
      'This tab can see existing and future shared content, mark it read, and submit replies, reminders and schedule changes. Requests require editor review. Access ends on revocation or service exit.'],'Pair this tab');
    await call(p,info,ok?'approve':'decline',{id:row.id});
    say(ok?'Device paired. Only reviewed updates will be shared.':'Pairing declined.');
  }
  async function pair(p,info,data){
    if(data.waiting)return approve(p,info,data);
    const {pin,until}=await call(p,info,'invite');
    const url='http://127.0.0.1:'+info.port+'/';
    const next=await ui.showInformationMessage('Open '+url+' on the device',{modal:true,detail:[
      'Pairing code · '+pin,'Expires '+new Date(until).toLocaleTimeString()+' · Use once.',
      'Use this computer or a trusted private forward to the same loopback port. Never expose the port to your network.',
      'Enter the code in the browser, then choose Review request. You can also return to Devices later.'].join('\n\n')},'Review request');
    if(next==='Review request')return approve(p,info,await call(p,info,'status'));
  }
  async function revoke(p,info,data){
    if(!data.devices.length)return say('No paired devices.');
    const choice=await ui.showQuickPick(data.devices.map(d=>({label:label(d.name),id:d.id,description:d.id.slice(0,8),
      detail:['Approved '+localTime(d.at),d.last?'Last contact '+localTime(d.last):'No sync yet',profile.ownerLabel(p,d.id)].filter(Boolean).join(' · ')})),
      {title:'Revoke a tab · '+p.name});
    if(!choice)return;
    if(!await confirm(p,'Revoke “'+choice.label+'”?',[choice.id,'Future requests will be rejected. Previously viewed or copied content cannot be withdrawn.'],'Revoke'))return;
    await call(p,info,'revoke',{id:choice.id});
    say('Device access revoked.');
  }
  function takeLabel(data){
    if(data.wav!==1)return 'Restart the service to enable WAV transfers';
    const take=data.take;
    if(!take)return 'One paired tab · Two minutes';
    const device=data.devices.find(d=>d.id===take.deviceId);
    const status={open:'Waiting',receiving:'Receiving',ready:'Ready'}[take.state];
    return status+' · '+(device?label(device.name):'Device unavailable');
  }
  async function receive(p,info,data){
    if(data.wav!==1||!importTake||!receiveTake)throw new Error('Restart the device service on this build for WAV transfers.');
    if(!data.take){
      if(!data.devices.length)return say('Pair a tab before receiving a WAV.');
      const choice=await ui.showQuickPick(data.devices.map(device=>({
        label:label(device.name),description:device.id,detail:'Approved '+localTime(device.at),device
      })),{title:'Receive one WAV · '+p.name,placeHolder:'Choose the exact approved tab',matchOnDescription:true});
      if(!choice)return;
      const {device}=choice;
      if(!await confirm(p,'Allow one WAV from this tab?',[
        p.path,choice.label+' · '+device.id,
        'Only this tab can transfer one mono 16 kHz, 16-bit PCM WAV up to five minutes. The invitation expires in two minutes.',
        'Audio stays in memory. Return to Devices to review or discard it. Nothing is transcribed automatically.'
      ],'Allow for 2 minutes'))return;
      const offer=await call(p,info,'offerTake',{deviceId:device.id});
      ensure(p);
      if(offer?.deviceId!==device.id||offer.state!=='open')throw new Error('Check the current transfer in Devices.');
      return say('Waiting for '+choice.label+' until '+new Date(offer.until).toLocaleTimeString()+
        '. Send one WAV on that tab, then return to Devices → Receive one WAV.');
    }
    const {id,deviceId}=data.take;
    const device=data.devices.find(d=>d.id===deviceId);
    const verify=current=>{
      ensure(p);
      if(!device||current.wav!==1||current.take?.id!==id||current.take.deviceId!==deviceId||
        current.take.until<=Date.now()||!current.devices.some(d=>d.id===deviceId&&d.name===device.name))
        throw new Error('This transfer changed or expired. Reopen Devices.');
    };
    for(;;){
      verify(data);
      const take=data.take;
      const choices=[{label:'Refresh status',action:'refresh'},{label:'Discard transfer',action:'discard'}];
      if(take.state==='ready')choices.unshift({label:'Review in Voice…',action:'review',
        description:take.bytes+' bytes',detail:'Review the transcript and retry audio before local transcription.'});
      const picked=await ui.showQuickPick(choices,{title:takeLabel(data)+' · '+p.name,
        placeHolder:device.id+' · Expires '+new Date(take.until).toLocaleTimeString()});
      if(!picked)return;
      verify(data);
      if(picked.action==='discard'){
        if(await confirm(p,'Discard this WAV transfer?',[p.path,label(device.name)+' · '+deviceId,
          'Ends this invitation and releases any received audio from memory.'],'Discard')){
          await call(p,info,'cancelTake',{id});say('WAV transfer discarded.');
        }
        return;
      }
      if(picked.action==='refresh'){data=await call(p,info,'status');continue;}
      if(picked.action!=='review'||take.state!=='ready')return;
      return importTake({projectId:p.id,projectPath:p.path,deviceId,deviceName:label(device.name),
        bytes:take.bytes,digest:take.digest,until:take.until,
        async claim(check){
          const current=await call(p,info,'status');
          verify(current);
          if(current.take.state!=='ready'||current.take.digest!==take.digest||
            current.take.bytes!==take.bytes||current.take.until!==take.until)
            throw new Error('The WAV changed. Review the current transfer in Devices.');
          check();
          const receipt=await call(p,info,'collectTake',{id,deviceId,digest:take.digest});
          ensure(p);check();
          const audio=await receiveTake(receipt,take);
          ensure(p);check();
          return audio;
        }});
    }
  }
  async function publish(p,info,data){
    if(data.routing!==1)throw new Error('Restart this device service to use reviewed delivery routes.');
    const events=activity.list().filter(e=>e.projectId===p.id).slice(0,50);
    const menu=[{label:'Write a short update…',type:'write'}];
    if(snapshot?.().draft?.trim()&&snapshot().draft.length<=4096)
      menu.push({label:'Share a copy of the current draft…',type:'draft'});
    menu.push(...events.map(event=>({label:label(event.title),description:label(event.source),detail:localTime(event.at),event})));
    const selected=await ui.showQuickPick(menu,{title:'Share an update · '+p.name,placeHolder:'Review the full text before sharing'});
    if(!selected)return;
    ensure(p);
    let headline,body,draftTarget;
    if(selected.type==='write'){
      headline=await ui.showInputBox({title:'Update title',validateInput:s=>s.trim()&&s.length<=180?undefined:'Enter 1–180 characters.'});
      if(!headline)return;
      body=await ui.showInputBox({title:'Update text',prompt:'Visible to every paired tab. Keep credentials out.',
        validateInput:s=>s.trim()&&s.length<=4096?undefined:'Enter 1–4,096 characters.'});
      if(!body)return;
    }else if(selected.type==='draft'){
      headline='Agent draft';body=snapshot().draft;draftTarget=draft();
    }else{
      const e=selected.event;
      headline=e.title.slice(0,180);
      body=[e.source+' · '+e.state,localTime(e.at),e.detail].filter(Boolean).join('\n');
    }
    return routing.publish(p,info,data,{headline,body,event:selected.event,draftTarget});
  }
  async function updates(p,info,data){
    const entries=data.entries.slice();
    if(profile.current().unreadFirst)entries.sort((a,b)=>Number(a.read)-Number(b.read));
    const choice=await ui.showQuickPick(entries.map(row=>({label:label(row.title),description:row.read?'Read':'Unread',
      detail:[localTime(row.at),row.linkRead?'Linked read state':'',row.voiceReceipt?'Voice reserved':row.delivery==='inbox'?'Silent':row.delivery==='desktop'?'Desktop alert reserved':''].filter(Boolean).join(' · '),row})),
      {title:'Shared updates · '+p.name,placeHolder:'Inspect a shared copy or remove it from future syncs'});
    if(!choice)return;
    const {row}=choice;
    const canSpeak=speakResult&&data.voice===1&&!row.read&&row.alertAt===undefined&&
      data.quiet!=='mute'&&!quietAt(data.quiet,Date.now());
    const answer=await ui.showInformationMessage(label(row.title),{modal:true,detail:row.body},
      ...(canSpeak?['Review in Voice…']:[]),
      ...(row.read?[]:['Mark read on all devices']),'Remove update');
    if(!answer)return;
    ensure(p);
    if(answer==='Review in Voice…'&&canSpeak)
      return reviewUpdate({context,p,info,row,activity,ensure,call,routing,speakResult});
    if(answer==='Mark read on all devices'){
      await call(p,info,'markRead',{id:row.id});
      if(row.linkRead)await routing.syncRead(p,info,{routing:1,entries:[{...row,read:true}]});
      return;
    }
    if(answer==='Remove update'&&await confirm(p,'Remove this shared copy?',[row.title,row.body,'Previously seen copies and any summary text on other devices cannot be erased.'],'Remove update'))
      await call(p,info,'withdraw',{id:row.id});
  }
  async function schedules(p,info,data){
    const rows=data.jobs.map(job=>({label:label(job.text),description:job.paused?'Paused':job.due?localTime(job.due):'Complete',
      detail:[job.kind,job.every?'Every '+job.every/HOUR+' h':'Once',job.last?'Last recorded '+localTime(job.last.at):'No receipt'].join(' · '),job}));
    const picked=await ui.showQuickPick([{label:'New reminder…',kindName:'reminder'},{label:'New inbox summary…',kindName:'digest'},...rows],
      {title:'Device schedules · '+p.name,placeHolder:'Local worker · Expires '+localTime(info.until)});
    if(!picked)return;
    if(picked.job){
      const job=picked.job;
      const actions=[{label:'Remove schedule',action:'remove'}];
      if(job.due)actions.unshift({label:job.paused?'Resume':'Pause',action:job.paused?'resume':'pause'});
      const choice=await ui.showQuickPick(actions,{title:label(job.text)});
      if(!choice||!await confirm(p,choice.label+'?',[job.text,p.path,'Previous deliveries stay in the shared inbox.'],choice.label))return;
      await call(p,info,choice.action,{id:job.id});
      return;
    }
    const kind=picked.kindName;
    const text=await ui.showInputBox({title:'Message for paired tabs',value:kind==='digest'?'Unread project updates':'',
      validateInput:s=>s.trim()&&s.length<=480?undefined:'Enter 1–480 characters.'});
    if(!text)return;
    const date=await ui.showInputBox({title:'First delivery · local time',value:localTime(Date.now()+3600000),
      prompt:'YYYY-MM-DD HH:MM · within 30 days',validateInput:s=>{
        const ms=parseTime(s);
        return ms>Date.now()&&ms<=Date.now()+30*DAY?undefined:'Choose a time within 30 days.';
      }});
    if(!date)return;
    const cycle=await ui.showQuickPick([{label:'Once',every:0},{label:'Every hour',every:HOUR},{label:'Every 24 hours',every:DAY}],
      {title:'Delivery interval',placeHolder:'Starts only while the worker runs. A restart combines missed intervals.'});
    if(!cycle)return;
    if(!await confirm(p,'Schedule this shared message?',[p.path,text,date+' · '+cycle.label,
      kind==='digest'?'Adds the number and titles of unread shared updates. No model request.':'Publishes a reminder to every paired tab.',
      'Worker stops at '+localTime(info.until)+'. Restart it to resume.'],'Schedule'))return;
    await call(p,info,'create',{kind,text,due:parseTime(date),every:cycle.every});
    say('Device schedule saved.');
  }
  function draft(){
    const current=snapshot();
    return JSON.stringify([current.conversation?.id||null,current.draft,current.projectId]);
  }
  async function review(p,info,data){
    const rows=data.requests.filter(r=>r.state==='pending'||r.state==='claimed');
    if(!rows.length)return say('No phone requests waiting.');
    const picked=await ui.showQuickPick(rows.map(r=>({label:label(r.name)+' · '+(r.kind==='reminder'?'Reminder':label(r.title)),
      description:r.state==='claimed'?'Check outcome':localTime(r.at),detail:[profile.ownerLabel(p,r.device),label(r.text)].filter(Boolean).join(' · '),row:r})),
      {title:'Device requests · '+p.name,matchOnDetail:true});
    if(!picked)return;
    ensure(p);
    const r=picked.row,msg=[p.path,label(r.name)+' · '+localTime(r.at)+' · '+r.id];
    const entry=data.entries.find(e=>e.id===r.target);
    const prior=draft();
    if(r.kind==='reply')msg.push(entry?entry.title+'\n'+entry.body:'Original update removed.');
    else if(r.kind==='change')msg.push(r.title+' · '+r.target+' · Next occurrence '+localTime(r.due),
      r.operation==='resume'?'Missed work may be delivered on resume.':'Pausing affects all linked devices.');
    else msg.push('One-time reminder · '+localTime(r.due));
    msg.push(r.text);
    const actions=['Dismiss request'];
    if(r.state==='claimed')msg.push('An earlier append has no final receipt. Check the draft first. It cannot be automatically retried.');
    else if(r.kind==='reminder'&&r.due>Date.now())actions.unshift('Schedule reminder');
    else if(r.kind==='change'){
      if(data.jobs.some(j=>j.id===r.target&&j.due===r.due&&(j.revision||0)===r.revision))actions.unshift(r.title);
      else msg.push('The schedule has changed. Dismiss and request a new review.');
    }else if(r.kind==='reply'&&entry){
      msg.push('This external text will be added to the current Agent draft. It will never be executed or sent automatically.');
      actions.unshift('Append to draft');
    }
    const answer=await ui.showWarningMessage('Review external request',{modal:true,detail:msg.join('\n\n')},...actions);
    if(!answer)return;
    ensure(p);
    if(answer==='Dismiss request')return call(p,info,'dismiss',{id:r.id});
    if(answer==='Schedule reminder'||(r.kind==='change'&&answer===r.title))return call(p,info,'accept',{id:r.id});
    if(answer!=='Append to draft'||prior!==draft())throw new Error('The destination draft changed. Review again.');
    const {claim}=await call(p,info,'claim',{id:r.id});
    try{
      ensure(p);
      if(prior!==draft())throw new Error();
      await appendDraft(r.text,p.id);
      await call(p,info,'finish',{id:r.id,claim});
    }catch{throw new Error('Append outcome uncertain. Check your draft before dismissing the claimed request.');}
  }
  async function quiet(p,info,data){
    const rule=context.workspaceState.get('ucli.assistant.v1')?.quiet||null;
    const answer=await ui.showQuickPick([...(rule?[{label:'Copy Assistant hours · '+rule.start+'–'+rule.end,value:rule}]:[]),
      {label:'Mute all device notifications',value:'mute'},{label:'No quiet hours',value:null}],
      {title:'Device quiet hours',placeHolder:'Hours use the worker clock. Inbox updates remain available.'});
    if(!answer)return;
    await call(p,info,'quiet',{value:answer.value});
  }
  const commands={settings,pair,stop,revoke,review,receive,publish,updates,schedules,quiet};
  function status(){
    if(!view||project()?.id!==view.id||view.until<Date.now())return {label:'Devices',detail:'Check local worker status'};
    return {label:'Devices · '+view.count,detail:'Last checked '+localTime(view.checked)+' · '+view.pending+' pending requests'};
  }
  async function menu(which){
    if(busy)return;
    busy=true;
    try{
      const p=project();
      let info=await heartbeat(root(p),p.id);
      if(!info?.online){
        view=undefined;
        if(which==='stop'||which==='revoke')throw new Error('No current heartbeat. Check Devices before assuming the service stopped.');
        const picked=await ui.showQuickPick([{label:'Start local device service…',description:'24 hours',
          detail:'Loopback only · Continues while editor is closed · Explicit pairing required'},
          {label:'Identity and settings…',id:'settings',description:'Optional GitHub label · Delivery preferences'}],
          {title:title(p),placeHolder:info?.running?'Heartbeat unavailable. Check the previous worker.':'Currently off'});
        if(!picked)return;
        if(picked.id==='settings')return settings(p);
        info=await start(p);
        if(!info)return;
      }
      const data=await call(p,info,'status');
      const pending=data.requests.filter(r=>['pending','claimed'].includes(r.state)).length;
      view={id:p.id,count:data.devices.length,pending,until:info.until,checked:Date.now()};
      if(!which){
        ensure(p);
        try{await routing.syncRead(p,info,data);}
        catch{
          ensure(p);
          ui.setStatusBarMessage('Read receipts pending. Check the device inbox before retrying.',5000);
        }
        const rows=[
          ['pair',data.waiting?'Review pairing request…':'Pair a device…',data.waiting?label(data.waiting.name):'http://127.0.0.1:'+info.port+'/'],
          ['review','Review device requests…',pending+' waiting'],
          ['publish','Share an update…','Preview one message, draft or event'],
          ['updates','Shared inbox…',data.entries.length+' updates'],
          ...(importTake&&process.platform==='win32'?[['receive','Receive one WAV…',takeLabel(data)]]:[]),
          ['schedules','Device schedules…',data.jobs.length+' jobs'],
          ['quiet','Notification rules…',data.quiet==='mute'?'Muted':data.quiet?data.quiet.start+'–'+data.quiet.end:'No quiet hours'],
          ['settings','Identity and settings…','Optional GitHub label · Delivery preferences'],
          ['revoke','Revoke a device…',data.devices.length+' paired'],
          ['stop','Stop device service…','PID '+info.pid+' · Expires '+localTime(info.until)]
        ];
        const picked=await ui.showQuickPick(rows.map(([id,label,description])=>({id,label,description})),
          {title:title(p),placeHolder:p.path+' · Local only · Expires '+localTime(info.until)});
        if(!picked)return;
        which=picked.id;
      }
      ensure(p);
      await commands[which](p,info,data);
    }finally{busy=false;refresh();}
  }
  return {home:()=>menu(),pair:()=>menu('pair'),review:()=>menu('review'),stop:()=>menu('stop'),revoke:()=>menu('revoke'),status};
}
module.exports={createDevices,reviewUpdate};
