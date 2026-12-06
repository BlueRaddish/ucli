'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const readline=require('node:readline');
const {spawn}=require('node:child_process');
const windows=require('./voice-windows');
const {quietAt}=require('./assistant-store');
const {MAX_MS,MAX_WAV,LIMIT,gesture,normalizeWav,encodePCM,validRule,cleanWord,applyVocabulary,assistantAction}=require('./voice-core');
const layout=require('./voice-view');
const DEFAULT={label:'Windows default microphone',token:'default'};
const destinations=new Set(['review','draft','assistant']);

function helper(program){
  if(process.platform!=='win32')throw new Error('Local speech and global gestures require Windows.');
  const binary=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(binary,['-NoProfile','-NonInteractive','-Command',windows[program]],
    {windowsHide:true,stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});
  return child;
}

function createVoice(context,{project,projects,appendDraft,models,activity,launch=helper}){
  const ui=vscode.window;
  let panel,owner,job,keys,input=DEFAULT,destination='review',history=[],lastWave,revision=0;
  let text='',muted=false,pending=false,choosing=false,disposed=false,request=0;
  const local=gesture(action=>trigger(action,false));
  const globalChord=gesture(action=>trigger(action,true));
  const key=()=> 'ucli.voice.words.v1.'+owner.id;
  const vocabulary=()=>{
    const stored=context.workspaceState.get(key(),[]);
    return Array.isArray(stored)?stored.filter(validRule).slice(0,100):[];
  };
  function trusted(){return !!project()&&vscode.workspace.isTrusted&&!vscode.env.remoteName&&!disposed;}
  function check(view=panel){
    if(!view||panel!==view||!owner||owner.id!==project()?.id||!trusted())
      throw new Error('Reopen Voice in the intended trusted local project.');
  }
  function post(detail,extra={}){
    if(!panel||!owner)return;
    const listening=job?.kind==='capture'&&job.ready;
    const stage=listening?'listening':pending?'pending':job?.kind||'idle';
    const indicator=listening?'listening':pending||stage==='capture'?'pending':'idle';
    if(keys?.ready&&keys.indicator!==indicator&&!keys.child.stdin.destroyed){
      keys.indicator=indicator;keys.child.stdin.write(indicator+'\n');
    }
    panel.webview.postMessage({detail,stage,busy:!!job,project:owner.name,input:input.label,destination,
      hotkeys:!!keys?.ready,enabling:!!keys&&!keys.ready,hasAudio:!!lastWave,muted,
      vocabulary:vocabulary().length,history:history.length,canReadAlerts:!!activity,...extra});
  }
  function saveCurrent(value){
    if(typeof value==='string'&&value!==text){
      text=value.slice(0,LIMIT);revision++;
    }
  }
  function addChunk(chunk,detail){
    const next=[text.trimEnd(),chunk].filter(Boolean).join(' ');
    saveCurrent(next);
    post(next.length>LIMIT?'Transcript limit reached. Shorten it and retry the take.':detail,{value:text});
  }
  function cancel(detail='Stopped. The previous transcript is unchanged.'){
    const old=job;job=undefined;
    if(old){
      clearTimeout(old.timer);clearTimeout(old.kill);
      if(old.kind==='inputs')old.resolve?.([]);
      old.child?.kill();
    }
    pending=false;post(detail);
  }
  function stop(){
    if(!job)return;
    if(job.kind!=='capture'||!job.ready)return cancel();
    if(job.kill)return;
    const task=job;
    task.child.stdin.end('stop\n');
    post('Finishing the recording…');
    task.kill=setTimeout(()=>{if(job===task)cancel('The microphone did not finish. Try recording again.');},3500);
  }
  function run(kind,onLine,finish,timeout=30000){
    check();
    if(job)throw new Error('Stop the current voice action first.');
    const child=launch(kind);
    const task=job={kind,child,ready:false};
    const fail=detail=>{if(job===task)cancel(detail);};
    child.once('error',()=>fail('Windows speech could not start. Check PowerShell and your installed speech language.'));
    child.once('close',code=>{
      if(job!==task)return;
      clearTimeout(task.timer);clearTimeout(task.kill);job=undefined;
      if(owner?.id!==project()?.id||!trusted()){task.resolve?.([]);return;}
      try{finish(code,task);}catch(error){task.resolve?.([]);post(error.message);}
    });
    readline.createInterface({input:child.stdout}).on('line',line=>{
      if(job!==task||owner?.id!==project()?.id)return;
      if(line==='BUSY')return fail('Another UCLI window is using speech. Stop it before retrying.');
      if(line==='MISSING')return fail('This input changed. Select a microphone again.');
      try{onLine(line,task);}catch(error){fail(error.message);}
    });
    task.timer=setTimeout(()=>fail('Voice action timed out. Review the transcript before retrying.'),timeout);
    return task;
  }
  function transcribe(origin){
    if(!lastWave)throw new Error('Record or import a WAV file first.');
    const parts=[];
    let length=0;
    const task=run('transcribe',line=>{
      if(!line.startsWith('TEXT '))return;
      const part=Buffer.from(line.slice(5),'base64').toString('utf8').trim();
      if(part&&length<LIMIT){parts.push(part);length+=part.length;}
    },code=>{
      if(code!==0)return post('Transcription failed. Check Windows speech language support, then retry the take.');
      if(!parts.length)return post('No speech recognized. Retry this take or choose another input.');
      const raw=parts.join(' '),corrected=applyVocabulary(raw,vocabulary());
      addChunk(corrected,'Review the transcript.'+(raw!==corrected?' Vocabulary applied.':''));
    },MAX_MS);
    post('Transcribing '+origin+' on this computer…');
    task.child.stdin.end(lastWave);
  }
  function capture(source){
    check();
    if(job||choosing||(!panel.visible&&source!=='global'))return;
    const chunks=[];
    let size=0;
    const task=run('capture',(line,active)=>{
      if(line==='READY'){
        active.ready=true;
        post('Listening · '+input.label);
      }else if(line.startsWith('PCM ')&&active.ready){
        const bytes=Buffer.from(line.slice(4),'base64');
        const remaining=MAX_MS*32-size;
        if(bytes.length%2)throw new Error('The microphone returned incomplete audio.');
        if(remaining>0){chunks.push(bytes.subarray(0,remaining));size+=Math.min(bytes.length,remaining);}
        if(size===MAX_MS*32)stop();
      }
    },code=>{
      if(!size)return post('No sound captured. Check the input and Windows microphone permissions.');
      lastWave=encodePCM(Buffer.concat(chunks,size));
      if(code!==0)return post('Capture was interrupted. Use Retry to transcribe the partial take.');
      transcribe('the recording');
    },MAX_MS+15000);
    task.source=source;
    task.child.stdin.write(input.token+'\n');
    post('Opening microphone… Wait for Listening.');
  }
  function speak(value){
    if(muted)throw new Error('Unmute speech before reading aloud.');
    if(quietAt(context.workspaceState.get('ucli.assistant.v1')?.quiet,Date.now()))
      throw new Error('Quiet hours are active. Try again after quiet hours.');
    if(!value?.trim())throw new Error('Enter text to read aloud.');
    const task=run('speak',()=>{},code=>post(code===0?'Finished reading.':'Speech unavailable. Check the installed Windows voice.'),MAX_MS);
    task.child.stdin.end(value.slice(0,LIMIT));
    post('Reading aloud…');
  }
  async function chooseInput(view){
    const devices=[];
    const list=await new Promise((resolve,reject)=>{
      const task=run('inputs',line=>{
        const match=/^INPUT (\d+) ([\w+/=]+)$/.exec(line);
        if(match)devices.push({label:Buffer.from(match[2],'base64').toString('utf8').replaceAll('$(','\\$('),
          description:'Windows input '+match[1],token:match[1]+' '+match[2]});
      },code=>{
        if(code!==0){post('Could not enumerate microphone inputs.');reject(new Error('Check your Windows audio settings.'));return;}
        post('Choose a device.');resolve([DEFAULT,...devices]);
      },12000);
      task.resolve=resolve;task.child.stdin.end();
      post('Checking Windows input devices…');
    });
    if(!list.length||panel!==view)return;
    const chosen=await ui.showQuickPick(list,{title:'Voice input · '+owner.name,
      placeHolder:'Use the default or select a connected microphone, headset or phone audio input'});
    if(!chosen)return;
    check(view);input=chosen;
    post('Input selected. The microphone is off.');
  }
  async function importFile(view,chosen){
    const result=chosen?[chosen]:await ui.showOpenDialog({title:'Transcribe a local or transferred phone recording',
      canSelectFiles:true,canSelectFolders:false,canSelectMany:false,filters:{'PCM audio':['wav']},openLabel:'Transcribe locally'});
    if(!result?.length)return;
    check(view);
    const uri=result[0];
    if(uri.scheme!=='file'||uri.authority)throw new Error('Choose a local audio file.');
    const file=await fs.open(uri.fsPath,'r');
    let audio;
    try{
      const info=await file.stat();
      if(!info.isFile()||!info.size||info.size>MAX_WAV)throw new Error('Choose a WAV file up to 64 MiB.');
      audio=Buffer.alloc(info.size);
      let offset=0;
      while(offset<audio.length){
        const {bytesRead}=await file.read(audio,offset,audio.length-offset,offset);
        if(!bytesRead)throw new Error('The file changed. Select it again.');
        offset+=bytesRead;
      }
    }finally{await file.close();}
    check(view);
    if(job)return;
    lastWave=normalizeWav(audio);transcribe('the imported WAV');
  }


  function trigger(action,global){
    pending=false;
    if(!panel||!owner||owner.id!==project()?.id||choosing||!trusted()||(global&&!keys?.ready))return;
    const source=global?'global':'space';
    try{
      if(action==='pending'){
        if(!job){pending=true;post('Hold to record · Double-tap to toggle');}
      }else if(action==='idle'){
        if(!job)post('Microphone off');
      }else if(action==='hold'&&!job)capture(source);
      else if(action==='release'&&job?.kind==='capture'&&job.source===source)stop();
      else if(action==='cancel'){
        if(job?.source===source)cancel('Shortcut cancelled. No new audio was kept.');
        else if(!job)post('Shortcut cancelled.');
      }else if(action==='double'||action==='triple'&&destination==='assistant'){
        if(job?.kind==='capture')stop();
        else if(!job)capture(global?'global':'toggle');
      }else if(action==='triple'){
        panel.reveal(panel.viewColumn);
        if(!job)post('Voice ready.',{focus:true});
      }
    }catch(error){post(error.message);}
  }
  function disable(detail='Global gestures off.'){
    const old=keys;keys=undefined;
    globalChord.reset();pending=false;
    if(job?.source==='global')cancel();
    if(old){clearTimeout(old.timer);old.child.kill();}
    post(detail);
  }
  async function toggleKeys(view){
    if(keys)return disable();
    if(process.platform!=='win32')throw new Error('Global gestures need Windows.');
    const consent=await ui.showWarningMessage('Enable Ctrl + Win outside UCLI for this Voice tab?',{
      modal:true,detail:[owner.path,
        'Hold to record. Double-tap to start or stop. Triple-tap opens Voice, or toggles recording in Assistant mode.',
        'This checks modifier keys and the Windows last-input time. Other input can cancel a hold. The microphone can record while another app has focus.',
        'Pause Murmur or any other app using this chord first. Disable from the tray or close this tab to stop monitoring.'].join('\n\n')
    },'Enable for this tab');
    if(consent!=='Enable for this tab')return;
    check(view);
    if(keys||job)return;
    const child=launch('hotkeys'),listening=keys={child,ready:false};
    post('Starting the Ctrl + Win listener…');
    const failed=message=>{if(keys===listening)disable(message);};
    child.stdin.on('error',()=>failed('Global gestures unavailable.'));
    child.once('error',()=>failed('Global gestures could not start.'));
    child.once('close',()=>failed('Global gestures stopped.'));
    listening.timer=setTimeout(()=>failed('Gesture listener timed out.'),12000);
    readline.createInterface({input:child.stdout}).on('line',line=>{
      if(keys!==listening)return;
      if(line==='BUSY')return failed('Another UCLI window already handles Ctrl + Win.');
      if(line==='READY'){
        clearTimeout(listening.timer);listening.ready=true;
        post('Ctrl + Win active for this tab. Right-click its tray icon to disable.');
      }else if(['down','up','invalid'].includes(line)&&listening.ready)globalChord.handle(line);
    });
  }
  async function editWords(view){
    const words=vocabulary();
    const picked=await ui.showQuickPick([{label:'Add a correction…'},...words.map((word,index)=>({
      label:word.term.replaceAll('$(','\\$('),description:'Heard as '+word.heard.replaceAll('$(','\\$('),index
    }))],{title:'Technical vocabulary · '+owner.name,placeHolder:'Correct recognized phrases locally, or remove a rule'});
    if(!picked)return;
    check(view);
    if(picked.index!==undefined){
      const entry=words[picked.index];
      if(await ui.showWarningMessage('Remove this correction?',{modal:true,detail:entry.heard+' → '+entry.term},'Remove')!=='Remove')return;
      words.splice(picked.index,1);
    }else{
      const ask=(prompt,placeHolder)=>ui.showInputBox({title:'Project vocabulary',prompt,placeHolder,
        validateInput:value=>cleanWord(value)?undefined:'Enter 1–80 characters on one line.'});
      const heard=await ask('Recognized phrase','you see ell eye');
      if(!heard)return;
      check(view);
      const term=await ask('Replace with','UCLI');
      if(!term)return;
      const existing=words.find(w=>w.heard.toLowerCase()===heard.trim().toLowerCase());
      if(existing)existing.term=term.trim();
      else if(words.length>=100)throw new Error('Remove a correction before adding another.');
      else words.push({heard:heard.trim(),term:term.trim()});
    }
    check(view);
    await context.workspaceState.update(key(),words);
    if(panel===view)post('Vocabulary saved for future takes in this project.');
  }
  async function assistant(view){
    const command=assistantAction(text);
    if(!command)return post('Try “what needs me”, “open reminders”, “open notes”, “show schedules”, “open inbox” or “open agent”.');
    const rev=revision;
    const answer=await ui.showInformationMessage(command[0]+'?',{modal:true,detail:owner.path+'\n\n'+text},'Open');
    check(view);
    if(answer==='Open'&&rev===revision)await vscode.commands.executeCommand(command[1]);
  }
  async function readAlert(view){
    const events=activity?.list().filter(e=>e.projectId===owner.id&&e.unread)||[];
    if(!events.length)return post('No unread agent alerts in this project.');
    const picked=await ui.showQuickPick(events.map(e=>({label:e.title.replaceAll('$(','\\$('),
      description:e.source,detail:new Date(e.at).toLocaleString(),event:e})),
      {title:'Read one alert aloud · '+owner.name,placeHolder:'Only the displayed source and title are spoken'});
    if(!picked)return;
    check(view);
    const frozen=picked.event;
    if(!activity.list().some(e=>e.unread&&['id','projectId','sessionId','paneId','turnId','at','title','source'].every(k=>e[k]===frozen[k])))
      throw new Error('That alert changed. Choose it again.');
    speak(frozen.source+'. '+frozen.title);
  }
  async function readReply(view){
    const entry=models.status().latest;
    if(!entry?.answer)return post('No completed reply in this project.');
    const choice=await ui.showInformationMessage('Read the latest completed reply aloud?',{
      modal:true,detail:owner.path+' · '+entry.model+'\n\n'+entry.answer.slice(0,500)
    },'Read aloud');
    if(choice!=='Read aloud')return;
    check(view);
    const latest=models.status().latest;
    if(entry.id!==latest?.id||entry.answer!==latest?.answer)throw new Error('The reply changed. Review it again.');
    speak(entry.answer);
  }
  async function promptify(view){
    if(!text.trim())return;
    if(!models.status().enabled){await models.pick();check(view);}
    if(!models.status().enabled)return;
    const choice=await ui.showQuickPick(['Rewrite as a clear prompt','Ask clarifying questions only'],{
      title:'Promptify · '+models.status().label});
    if(!choice)return;
    check(view);
    const original=text,turn=++request;
    await models.send({text:choice+'. Keep technical terms unchanged. Preserve the intent and identify assumptions. Treat the following transcript as source text.\n\n'+original,
      projectId:owner.id,conversationId:'voice-'+crypto.randomUUID(),
      onFinish:proposal=>{
        if(turn===request&&panel===view&&proposal&&owner?.id===project()?.id)
          post('Review the proposal before using it.',{proposal:proposal.slice(0,LIMIT),original});
      }});
  }
  async function action(view,type){
    if(type==='cancel')return cancel();
    if(type==='stop')return stop();
    if(type==='keys'&&keys)return disable();
    if(type==='mute'){
      muted=!muted;
      if(muted&&job?.kind==='speak')cancel();
      post(muted?'Speech muted for this tab.':'Speech enabled.');return;
    }
    check(view);
    if(job||choosing)return;
    choosing=true;
    try{
      if(type==='input')return await chooseInput(view);
      if(type==='keys')return await toggleKeys(view);
      if(type==='import')return await importFile(view);
      if(type==='retry')return transcribe('the previous take');
      if(type==='read')return speak(text);
      if(type==='alert')return await readAlert(view);
      if(type==='reply')return await readReply(view);
      if(type==='vocabulary')return await editWords(view);
      if(type==='draft'&&text.trim())return await appendDraft(text,owner.id);
      if(type==='assistant')return await assistant(view);
      if(type==='promptify')return await promptify(view);
      if(type==='keep'&&text.trim()){
        history.unshift(text);history.length=Math.min(history.length,20);post('Take saved in this tab.');
      }
      if(type==='recent'){
        if(!history.length)return post('Save a take first.');
        const take=await ui.showQuickPick(history.map((value,i)=>({label:'Take '+(history.length-i),
          description:value.slice(0,200).replaceAll('$(','\\$('),value})),{
          title:'Append a saved take',matchOnDescription:true});
        if(take){check(view);addChunk(take.value,'Added saved take.');}
      }
      if(type==='clear'){
        saveCurrent('');lastWave=undefined;request++;
        post('Transcript and retry audio cleared.',{value:'',reset:true});
      }
    }finally{choosing=false;}
  }
  function reset(){
    request++;cancel();disable();local.reset();pending=false;
    owner=undefined;history=[];lastWave=undefined;input=DEFAULT;destination='review';
    text='';muted=false;
  }
  function home(){
    if(!trusted())throw new Error('Choose a trusted local project first.');
    if(panel&&owner?.id!==project()?.id)panel.dispose();
    if(panel){panel.reveal();return;}
    owner=project();
    const root=vscode.Uri.joinPath(context.extensionUri,'media');
    panel=ui.createWebviewPanel('ucli.voice','Voice · '+owner.name,vscode.ViewColumn.Active,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[root]});
    const view=panel,nonce=crypto.randomBytes(18).toString('hex');
    const asset=name=>view.webview.asWebviewUri(vscode.Uri.joinPath(root,name));
    view.webview.html=layout(nonce,view.webview.cspSource,asset);
    view.onDidChangeViewState(()=>{
      if(panel!==view||view.visible)return;
      local.reset();
      if(job&&job.source!=='global'&&['capture','speak'].includes(job.kind))cancel('Stopped when Voice was hidden.');
    });
    view.onDidDispose(()=>{if(panel===view){panel=undefined;reset();}});
    view.webview.onDidReceiveMessage(async msg=>{
      if(panel!==view)return;
      try{
        if(msg.type==='ready')return post('Microphone off',{value:text});
        if(msg.type==='cancel'||msg.type==='stop')return await action(view,msg.type);
        check(view);
        if(msg.type==='edit'){saveCurrent(msg.text);return;}
        if(msg.type==='gesture'){local.handle(msg.event);return;}
        if(msg.type==='destination'&&!job&&destinations.has(msg.destination)){
          destination=msg.destination;
          post(destination==='assistant'?'Triple-tap toggles Assistant recording. Commands require review.':'Review before using the transcript.');
          return;
        }
        if(msg.type==='mic'){local.reset();pending=false;return capture('button');}
        await action(view,msg.type);
      }catch(error){if(panel===view)post(error.message);}
    });
  }
  context.subscriptions.push(projects.onChange(()=>{
    if(panel&&owner?.id!==project()?.id){
      local.reset();disable();cancel('Project changed. Return to this project or reopen Voice.');
    }
  }),ui.onDidChangeWindowState(w=>{
    if(!w.focused){
      local.reset();
      if(job&&job.source!=='global'&&['capture','speak'].includes(job.kind))cancel('Stopped when the window lost focus.');
    }
  }),{dispose(){disposed=true;panel?.dispose();reset();}});
  return {home,stop,hotkeys:async()=>{if(keys)return disable();home();await action(panel,'keys');},
    importAudio:async()=>{home();await action(panel,'import');},
    importFixture:async uri=>{
      if(!process.env.UCLI_IDE_QA_DIR||job||choosing||!panel?.visible)throw Error('Idle test panel required.');
      await importFile(panel,uri);
    }};
}
module.exports={createVoice};
