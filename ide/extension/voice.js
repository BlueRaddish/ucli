'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const readline=require('node:readline');
const {spawn}=require('node:child_process');
const windows=require('./voice-windows');
const {createRealtimeVoice}=require('./voice-realtime');
const {quietAt,binding,sameEvent}=require('./assistant-store');
const {guidedPrompt}=require('./voice-guided');
const {captureTarget,validTarget,searchTakes,cleanup,questionCurrent}=require('./voice-review');
const {MAX_MS,MAX_WAV,LIMIT,gesture,normalizeWav,encodePCM,validRule,cleanWord,applyVocabulary,assistantAction}=require('./voice-core');
const layout=require('./voice-view');
const {canonical:canonicalTake}=require('./devices-take');
const DEFAULT={label:'Windows default microphone',token:'default'};
const destinations=new Set(['review','editor','draft','assistant','question','conversation']);

function helper(program){
  if(process.platform!=='win32')throw new Error('Local speech and global gestures require Windows.');
  const binary=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(binary,['-NoProfile','-NonInteractive','-Command',windows[program]],
    {windowsHide:true,stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});
  return child;
}

function createVoice(context,{project,projects,appendDraft,models,activity,snapshot,openAlert,saveReply,launch=helper,gestureClock,
    createSession=options=>require('./realtime-session').createSession(options),
    openSocket=options=>require('./realtime-transport').openSocket(options)}){
  const ui=vscode.window;
  let panel,owner,job,keys,input=DEFAULT,destination='review',history=[],lastWave,revision=0;
  let text='',muted=false,pending=false,choosing=false,disposed=false;
  let target,draft,question,previousTake,selectedNote,exchange,wordsEnabled=true;
  const realtime=createRealtimeVoice({ui,check,post,capture:streamMicrophone,createSession,openSocket,
    allowed:()=>destination==='conversation'&&!keys&&models?.connectionStatus?.()?.policy==='all'});
  const spoken=new Set();
  let reviewTicket=0,takeOwner;
  const local=gesture(action=>trigger(action,false),gestureClock);
  const globalChord=gesture(action=>trigger(action,true),gestureClock);
  const key=()=> 'ucli.voice.words.v1.'+owner.id;
  const vocabulary=()=>{
    const stored=context.workspaceState.get(key(),[]);
    return Array.isArray(stored)?stored.filter(validRule).slice(0,100):[];
  };
  function trusted(){return !!project()&&vscode.workspace.isTrusted&&!vscode.env.remoteName&&!disposed;}
  function check(view=panel){
    if(!view||panel!==view||!owner||owner.id!==project()?.id||owner.path!==project()?.path||!trusted())
      throw new Error('Reopen Voice in the intended trusted local project.');
  }
  function paidAllowed(){
    if(!trusted()||owner?.id!==project()?.id||owner?.path!==project()?.path)return false;
    try{return models?.connectionStatus?.()?.policy==='all';}catch{return false;}
  }
  function post(detail,extra={}){
    if(!panel||!owner)return;
    const listening=['live','capture'].includes(job?.kind)&&job.ready;
    const stage=listening?'listening':pending?'pending':job?.kind||'idle';
    const indicator=listening?'listening':pending||stage==='capture'?'pending':'idle';
    if(keys?.ready&&keys.indicator!==indicator&&!keys.child.stdin.destroyed){
      keys.indicator=indicator;keys.child.stdin.write(indicator+'\n');
    }
    const targetLabel=realtime.active()?'Paid Realtime · '+input.label:{editor:target?.label||'Open Voice from a single project cursor or selection (up to 4,000 characters).',
      draft:draft?.title||'Select a conversation first.',question:question?[question.actor,question.title].filter(Boolean).join(' · '):'Choose an unread question first.',
      conversation:'Local speech · '+(models?.status?.()?.label||'Choose a model')+' · Model turns may use credits · Read aloud when unmuted'}[destination];
    panel.webview.postMessage({detail,stage,targetLabel,paidAllowed:destination==='conversation'&&paidAllowed(),live:job?.source==='live',wordsEnabled,hasNote:!!selectedNote,
      exchange:job?.preview||exchange?.answer||'',canBindAlert:!!activity&&!!openAlert,busy:!!job||realtime.active(),realtime:realtime.state(),project:owner.name,input:input.label,destination,
      hotkeys:!!keys?.ready,enabling:!!keys&&!keys.ready,hasAudio:!!lastWave,muted,
      vocabulary:vocabulary().length,history:history.length,canReadAlerts:!!activity,...extra});
  }
  function saveCurrent(value){
    if(typeof value==='string'&&value!==text){
      text=value.slice(0,LIMIT);revision++;
    }
  }
  function addChunk(chunk,detail,base=text){
    const next=[base.trimEnd(),chunk].filter(Boolean).join(' ');
    if(next.length>LIMIT){post('Transcript too long. Save the current text and shorten it before retrying.');return false;}
    saveCurrent(next);
    post(detail,{value:text});return true;
  }
  function cancel(detail='Stopped. The previous transcript is unchanged.'){
    reviewTicket++;
    local.reset();globalChord.reset();
    if(realtime.active()){
      realtime.disconnect();
      pending=false;
      return;
    }
    const old=job;job=undefined;
    if(old){
      clearInterval(old.replyTimer);clearTimeout(old.timer);clearTimeout(old.idle);clearTimeout(old.kill);clearInterval(old.watchQuiet);
      if(old.kind==='inputs')old.resolve?.([]);
      old.child?.kill();
      if(old.controller){
        old.controller.abort();
        detail='Stopped listening for this model turn. Provider cancellation is unconfirmed.';
      }
    }
    pending=false;post(detail);
  }
  function stop(){
    if(realtime.active())return cancel();
    reviewTicket++;
    if(!job){if(pending)cancel('Shortcut cancelled.');return;}
    if(job.kind==='live')return cancel('Live captions stopped. No phrase was sent.');
    if(job.kind!=='capture'||!job.ready)return cancel();
    if(job.kill)return;
    // A second gesture may already be counting taps while recording. A
    // deliberate stop must not let its timer start a new take afterwards.
    local.reset();globalChord.reset();pending=false;
    const task=job;
    task.child.stdin.end('stop\n');
    post('Finishing the recording…');
    task.kill=setTimeout(()=>{if(job===task)interrupt('The microphone did not finish.');},3500);
  }
  function run(kind,onLine,finish,timeout=30000){
    check();
    if(job)throw new Error('Stop the current voice action first.');
    const child=launch(kind);
    const task=job={kind,child,ready:false};
    const fail=detail=>{if(job===task)interrupt(detail);};
    child.once('error',()=>fail('Windows speech could not start. Check PowerShell and your installed speech language.'));
    child.once('close',code=>{
      if(job!==task)return;
      clearTimeout(task.timer);clearTimeout(task.idle);clearTimeout(task.kill);clearInterval(task.watchQuiet);job=undefined;
      if(owner?.id!==project()?.id||!trusted()){task.resolve?.([]);return;}
      try{finish(code,task);}catch(error){task.resolve?.([]);post(error.message);}
    });
    readline.createInterface({input:child.stdout}).on('line',line=>{
      if(job!==task||owner?.id!==project()?.id)return;
      if(line==='BUSY')return fail('Another UCLI window is using speech. Stop it before retrying.');
      if(line==='MISSING')return fail('This input changed. Select a microphone again.');
      try{onLine(line,task);}catch(error){fail(error.message);}
    });
    task.timer=setTimeout(()=>{
      if(job===task)interrupt('Voice action timed out. Review the transcript before retrying.');
    },timeout);
    return task;
  }
  function transcribe(origin){
    if(!lastWave)throw new Error('Record or import a WAV file first.');
    const parts=[],wave=lastWave;
    let length=0;
    const task=run('transcribe',line=>{
      if(!line.startsWith('TEXT '))return;
      const part=Buffer.from(line.slice(5),'base64').toString('utf8').trim();
      if(part&&length<LIMIT){parts.push(part);length+=part.length;}
    },code=>{
      if(code!==0)return post('Transcription failed. Check Windows speech language support, then retry the take.');
      if(!parts.length)return post('No speech recognized. Retry this take or choose another input.');
      const raw=parts.join(' '),corrected=wordsEnabled?applyVocabulary(raw,vocabulary()):raw;
      const base=previousTake?.wave===wave&&previousTake.revision===revision?previousTake.base:text;
      if(addChunk(corrected,'Review the transcript.'+(raw!==corrected?' Vocabulary applied.':''),base))
        previousTake={wave,base,revision};
    },MAX_MS);
    post('Transcribing '+origin+' on this computer…');
    task.child.stdin.end(lastWave);
  }
  async function livePhrase(view,wave){
    check(view);
    if(!wave){
      if(destination!=='conversation'||input.token!=='default')throw Error('Choose Spoken conversation and Windows default microphone first.');
      if(await ui.showWarningMessage('Listen for one live phrase?',{modal:true,
        detail:'Uses Windows default microphone and local recognition for up to 45 seconds. Partial captions are temporary. Stop to discard. No audio is saved. Review the text before sending a model turn.'},'Listen')!=='Listen')return;
      check(view);
      if(!view.visible||!ui.state?.focused||destination!=='conversation'||input.token!=='default')return post('Live phrase cancelled. Microphone off.');
    }
    const base=text,initial=revision;
    let final='';
    const task=run(wave?'liveFixture':'live',(line,active)=>{
      if(line==='READY'){
        active.ready=true;
        post(wave?'Playing generated speech into the recognizer.':'Listening · one live phrase');
        return;
      }
      if(!line.startsWith('TEXT ')&&!line.startsWith('PART '))return;
      const part=Buffer.from(line.slice(5),'base64').toString('utf8').slice(0,4096).trim();
      if(line.startsWith('TEXT '))final=part;
      else post('Live captions · not sent',{caption:part});
    },code=>{
      if(code!==0||!final)return post('Live phrase unavailable. Return to local recording or retry.');
      if(revision!==initial)return post('The transcript changed. Live phrase discarded.');
      addChunk(wordsEnabled?applyVocabulary(final,vocabulary()):final,'Microphone off · review this phrase before a model turn.',base);
    },45000);
    task.source='live';
    task.child.stdin.end(wave);
    post('Starting Windows live recognition…');
  }
  // Windows can block inside a driver call, before its own polling loop
  // can report a disconnect. Bound both startup and the gap between frames.
  function runMicrophone({ready,audio,done},timeout){
    function expect(active,delay){
      clearTimeout(active.idle);
      active.idle=setTimeout(()=>{
        if(job===active&&!active.kill)interrupt(active.ready?
          'The microphone stopped returning audio. Check the input.':
          'The microphone did not open. Check the input and Windows microphone permissions.');
      },delay);
    }
    const task=run('capture',(line,active)=>{
      if(active.kill&&active.source==='realtime')return;
      if(line==='READY'&&!active.ready){
        active.ready=true;
        expect(active,5000);
        return ready();
      }
      if(!active.ready||!line.startsWith('PCM '))throw new Error('Unexpected microphone event.');
      // A WinMM frame contains at most 100 ms of mono PCM16 at 16 kHz.
      const packet=line.slice(4),bytes=Buffer.from(packet,'base64');
      if(!bytes.length||bytes.length>3200||bytes.length%2||bytes.toString('base64')!==packet)
        throw new Error('The microphone returned incomplete audio.');
      expect(active,5000);
      audio(bytes);
    },done,timeout);
    expect(task,12000);
    return task;
  }
  function streamMicrophone(device,handlers){
    const task=runMicrophone(handlers,25000);
    task.source='realtime';
    const control={
      stop(){
        if(job!==task||task.kill)return;
        task.child.stdin.end('stop\n');
        task.kill=setTimeout(()=>{if(job===task)cancel();},3500);
      },
      abort(){
        if(job!==task)return;
        job=undefined;
        clearTimeout(task.timer);clearTimeout(task.idle);clearTimeout(task.kill);task.child.kill();
      }
    };
    try{task.child.stdin.write(device.token+'\n');}
    catch(error){control.abort();throw error;}
    return control;
  }
  function capture(source,held=false){
    check();
    if(realtime.active()||job||choosing||(!panel.visible&&source!=='global'))return;
    const chunks=[];
    let size=0;
    const task=runMicrophone({
      ready(){post('Listening · '+input.label);},
      audio(bytes){
        const remaining=MAX_MS*32-size;
        if(remaining>0){chunks.push(bytes.subarray(0,remaining));size+=Math.min(bytes.length,remaining);}
        if(size===MAX_MS*32)stop();
      },
      done(code){
        if(!size)return post('No sound captured. Check the input and Windows microphone permissions.');
        lastWave=encodePCM(Buffer.concat(chunks,size));previousTake=undefined;
        if(code!==0)return post('Capture was interrupted. Use Retry to transcribe the partial take.');
        transcribe('the recording');
      }
    },MAX_MS+15000);
    task.partial=()=>size?encodePCM(Buffer.concat(chunks,size)):undefined;
    task.source=source;task.held=held;
    task.child.stdin.write(input.token+'\n');
    post('Opening microphone… Wait for Listening.');
  }
  function interrupt(detail){
    const partial=job?.partial?.();
    if(partial){lastWave=partial;previousTake=undefined;detail+=' Retry audio to review the partial recording.';}
    cancel(detail);
  }
  // The one-time path waits for the native audio mutex before reserving
  // delivery. A late receipt must never re-arm a stopped or hidden panel.
  function allowSpeech(){
    if(muted)throw new Error('Unmute speech before reading aloud.');
    if(quietAt(context.workspaceState.get('ucli.assistant.v1')?.quiet,Date.now()))
      throw new Error('Quiet hours are active. Try again after quiet hours.');
  }
  function speak(value,receipt,once){
    allowSpeech();
    if(!value?.trim())throw new Error('Enter text to read aloud.');
    if(receipt&&spoken.has(receipt))throw new Error('Already read in this Voice tab.');
    const deliver=async active=>{
      const verify=()=>{
        if(job!==active||!active.ready||!panel?.visible||!ui.state?.focused)
          throw new Error('Speech cancelled before dispatch.');
        check();allowSpeech();
      };
      try{
        verify();
        await once.claim(verify);
        verify();
        await once.check?.();
        verify();
        active.sent=true;
        active.child.stdin.end(value);
        post('Reading the reviewed result aloud…');
      }catch(error){
        if(job===active)cancel(error.message||'Could not reserve this result. Check its status.');
      }
    };
    const task=run('speak',(line,active)=>{
      if(!once||line!=='READY'||active.ready)return;
      active.ready=true;
      void deliver(active);
    },code=>{
      if(code===0&&receipt){
        spoken.add(receipt);
        if(spoken.size>100)spoken.delete(spoken.values().next().value);
      }
      post(code===0&&(!once||task.sent)?'Finished reading.':'Speech unavailable. Check the installed Windows voice.');
    },MAX_MS);
    task.watchQuiet=setInterval(()=>{
      if(job!==task)return;
      if(quietAt(context.workspaceState.get('ucli.assistant.v1')?.quiet,Date.now()))
        return cancel('Quiet hours started. Playback stopped.');
      if(once?.check&&task.sent&&!task.checking){
        task.checking=true;
        Promise.resolve().then(()=>job===task&&once.check()).catch(error=>{
          if(job===task)cancel(error.message||'Source unavailable. Playback stopped.');
        }).finally(()=>{task.checking=false;});
      }
    },3000);
    if(once)post('Checking audio and reserving the reviewed result…');
    else{task.child.stdin.end(value.slice(0,LIMIT));post('Reading aloud…');}
  }
  async function speakResult({projectId,title,value,policy,claim,check:verifySource}){
    if(!value?.trim()||value.length>LIMIT||typeof claim!=='function')
      throw new Error('Choose a saved result of up to '+LIMIT+' characters.');
    if(realtime.active()||choosing||job||pending)throw new Error('Finish the current Voice action first.');
    if(process.platform!=='win32')throw new Error('Reading results aloud requires local Windows speech.');
    const selectedPath=project()?.path,ticket=++reviewTicket;
    const validate=()=>{
      if(ticket!==reviewTicket||!trusted()||project()?.id!==projectId||project()?.path!==selectedPath||
          panel&&owner?.id!==projectId)
        throw new Error('The project changed. Reopen Voice in the original project.');
      allowSpeech();
    };
    validate();choosing=true;
    try{
      const detail=[selectedPath,title,value,policy,
        'Voice reserves this item before playback. Stopping or closing Voice will not replay it.'].join('\n\n');
      if(await ui.showInformationMessage('Read this result aloud once?',{modal:true,detail},'Read once')!=='Read once')return;
      validate();
      home(false);
      validate();
      speak(value,undefined,{claim,check:verifySource});
    }finally{choosing=false;}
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
  async function importTake({projectId,projectPath,deviceId,deviceName,bytes,digest,until,claim}){
    if(process.platform!=='win32')throw new Error('Local transcription requires Windows speech.');
    if(realtime.active()||job||pending||choosing)throw new Error('Finish the current Voice action before receiving a WAV.');
    if(!deviceId||!deviceName||!Number.isInteger(bytes)||bytes<=44||bytes%2||bytes>MAX_MS*32+44||
      !/^[0-9a-f]{64}$/.test(digest)||!Number.isSafeInteger(until)||typeof claim!=='function')
      throw new Error('Invalid WAV transfer. Check Devices.');
    if(text.trimEnd().length>=LIMIT-1)throw new Error('Shorten your Voice transcript before receiving a WAV.');
    const view=panel,ticket=++reviewTicket,rev=revision,retry=lastWave,mode=destination;
    const checkTake=()=>{
      if(!trusted()||project()?.id!==projectId||project()?.path!==projectPath||
        panel&&(owner?.id!==projectId||owner.path!==projectPath))
        throw new Error('Reopen Devices in the original trusted Voice project.');
      if(Date.now()>=until)throw new Error('The WAV transfer expired. Request a new transfer.');
      if(ticket!==reviewTicket||rev!==revision||panel!==view||lastWave!==retry||mode!==destination||job||pending)
        throw new Error('Voice changed or stopped. Check the transfer in Devices before retrying.');
    };
    checkTake();
    choosing=true;takeOwner={projectId,projectPath};
    try{
      const seconds=(bytes-44)/32000;
      const detail=[projectPath,deviceName+' · '+deviceId,
        bytes+' bytes · '+(seconds<0.01?'<0.01':seconds.toFixed(2))+' seconds · 16 kHz mono PCM',
        'Expires '+new Date(until).toLocaleTimeString()+' · Collected once after confirmation.',
        text?'Append recognized words to your current transcript ('+text.length+' characters).':'Start an editable transcript.',
        retry?'Replace the current Retry audio with this WAV.':'Keep this WAV in memory for Retry audio.',
        'Switch to Transcript and clear any pending rewrite, note, conversation and destination binding.',
        'No microphone, playback, model request or automatic send. Clear or close Voice to release the audio.'
      ].join('\n\n');
      if(await ui.showInformationMessage('Transcribe this WAV on this computer?',{modal:true,detail},
        'Transcribe locally')!=='Transcribe locally')return;
      checkTake();
      const wave=await claim(checkTake);
      checkTake();
      // Keep only canonical PCM from the reviewed, single-use transfer.
      if(!canonicalTake(wave)||wave.length!==bytes||crypto.createHash('sha256').update(wave).digest('hex')!==digest)
        throw new Error('The received WAV does not match the review. Request a new transfer.');
      home(false);
      check();
      target=draft=question=previousTake=selectedNote=exchange=undefined;
      destination='review';lastWave=wave;
      post('WAV received. Preparing the transcript.',{value:text,reset:true});
      transcribe('the reviewed WAV from '+deviceName);
    }finally{choosing=false;takeOwner=undefined;}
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
    lastWave=normalizeWav(audio);previousTake=undefined;transcribe('the imported WAV');
  }


  function trigger(action,global){
    const source=global?'global':'space';
    if(pending===source)pending=false;
    if(realtime.active()||!panel||!owner||owner.id!==project()?.id||choosing||!trusted()||(global&&!keys?.ready))return;
    try{
      if(action==='pending'){
        if(!job){pending=source;post('Hold to record · Double-tap to toggle');}
      }else if(action==='idle'){
        if(!job)post('Microphone off');
      }else if(action==='hold'&&!job)capture(source,true);
      else if(action==='release'&&job?.held&&job.source===source)stop();
      else if(action==='cancel'){
        if(job?.held&&job.source===source)cancel('Shortcut cancelled. No new audio was kept.');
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
    if(old){clearInterval(old.replyTimer);clearTimeout(old.timer);old.child.kill();}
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
    const words=vocabulary().map(word=>({...word}));
    const picked=await ui.showQuickPick([{label:'Add a correction…'},
      {label:wordsEnabled?'Pause vocabulary':'Use vocabulary',toggle:true,description:'For future recognition and retries'},
      ...words.map((word,index)=>({
      label:word.term.replaceAll('$(','\\$('),description:'Heard as '+word.heard.replaceAll('$(','\\$('),index
    }))],{title:'Technical vocabulary · '+owner.name,placeHolder:'Correct recognized phrases locally, or remove a rule'});
    if(!picked)return;
    check(view);
    if(picked.toggle){wordsEnabled=!wordsEnabled;post(wordsEnabled?'Vocabulary enabled.':'Vocabulary paused. Retry for uncorrected text.');return;}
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
    const rev=revision,ticket=reviewTicket;
    const answer=await ui.showInformationMessage(command[0]+'?',{modal:true,detail:owner.path+'\n\n'+text},'Open');
    check(view);
    if(answer==='Open'&&rev===revision&&ticket===reviewTicket)await vscode.commands.executeCommand(command[1]);
  }
  function readableAlerts(){
    const snoozes=context.workspaceState.get('ucli.assistant.v1')?.snoozes||[];
    return activity?.list().filter(e=>e.projectId===owner.id&&e.unread&&
      !spoken.has('alert/'+e.id)&&!snoozes.some(s=>s.until>Date.now()&&sameEvent(e,s.ref)))||[];
  }
  async function readAlert(view){
    const events=readableAlerts();
    if(!events.length)return post('No new unsnoozed alerts in this project.');
    const picked=await ui.showQuickPick(events.map(e=>({label:e.title.replaceAll('$(','\\$('),
      description:e.source,detail:new Date(e.at).toLocaleString(),event:e})),
      {title:'Read one alert aloud · '+owner.name,placeHolder:'Only the displayed source and title are spoken'});
    if(!picked)return;
    check(view);
    const frozen=picked.event;
    if(!readableAlerts().some(e=>sameEvent(e,frozen)))
      throw new Error('That alert changed. Choose it again.');
    speak(frozen.source+'. '+frozen.title,'alert/'+frozen.id);
  }
  async function readReply(view){
    const entry=models.status().latest;
    if(!entry?.answer)return post('No completed reply in this project.');
    if(spoken.has('reply/'+entry.id))return post('Already read in this Voice tab.');
    const choice=await ui.showInformationMessage('Read the latest completed reply aloud?',{
      modal:true,detail:owner.path+' · '+entry.model+'\n\n'+entry.answer.slice(0,500)
    },'Read aloud');
    if(choice!=='Read aloud')return;
    check(view);
    const latest=models.status().latest;
    if(entry.id!==latest?.id||entry.answer!==latest?.answer)throw new Error('The reply changed. Review it again.');
    speak(entry.answer,'reply/'+entry.id);
  }
  function draftTarget(){
    if(!snapshot||project()?.id!==owner.id)return;
    const current=snapshot();
    if(current.projectId!==owner.id)return;
    return {id:current.conversation?.id||'',title:current.conversation?.title||'New conversation',value:current.draft};
  }
  function checkQuestion(ref){
    if(!ref||!activity||!questionCurrent(activity.list(),ref,sameEvent))
      throw new Error('The original question changed or expired. Choose a question again.');
  }
  async function selectDestination(view,value){
    if(realtime.active()||job||choosing||!destinations.has(value))return;
    if(pending)return post('Finish or cancel the gesture before changing destinations.');
    const ticket=reviewTicket;
    choosing=true;
    try{
      if(value==='question'){
        if(!activity||!openAlert)throw new Error('Question review is unavailable here.');
        const events=activity.list();
        const literal=s=>String(s).replace(/[\p{Cc}\p{Cf}]/gu,' ').replaceAll('$(','\\$(');
        const choices=events.filter(e=>e.projectId===owner.id&&questionCurrent(events,e,sameEvent)).map(e=>{
          const ref=binding(e);
          return {label:literal(e.title),description:literal([e.source,ref.actor].filter(Boolean).join(' · ')),
            detail:literal('Pane '+e.paneId+' · Session '+(e.sessionId||'unknown')+' · Turn '+(e.turnId||'unknown')),ref};
        });
        if(!choices.length)return post('No current unread questions in this project.');
        const picked=await ui.showQuickPick(choices,{title:'Bind transcript to one question · '+owner.name,matchOnDescription:true,matchOnDetail:true,
          placeHolder:'Only the original native prompt can accept an answer.'});
        if(!picked||ticket!==reviewTicket)return post('Destination unchanged.');
        check(view);checkQuestion(picked.ref);question=picked.ref;
      }
      draft=value==='draft'?draftTarget():undefined;
      if(value!=='conversation')realtime.reset();
      if(value!=='question')question=undefined;
      if(value!=='conversation')exchange=undefined;
      destination=value;
      post(value==='assistant'?'Triple-tap toggles Assistant recording. Commands require review.':'Review before using the transcript.');
    }finally{choosing=false;}
  }
  async function paste(view){
    const frozen=target,rev=revision,ticket=reviewTicket;
    const validate=()=>{
      check(view);
      if(ticket!==reviewTicket)throw new Error('Insertion cancelled. Your transcript is unchanged.');
      if(!frozen||frozen!==target||destination!=='editor'||revision!==rev||!validTarget(frozen,vscode.workspace,owner)){
        target=undefined;
        throw new Error('Target changed. Open Voice again from the intended code selection.');
      }
    };
    validate();
    const detail=[frozen.doc.uri.fsPath,frozen.label,frozen.before?'Replace\n'+frozen.before:'','Insert\n'+text]
      .filter(Boolean).join('\n\n');
    if(await ui.showInformationMessage('Edit this project file?',{modal:true,detail},'Insert')!=='Insert')return;
    validate();
    const edit=new vscode.WorkspaceEdit();
    edit.replace(frozen.doc.uri,frozen.range,text);
    target=undefined;
    const applied=await vscode.workspace.applyEdit(edit);
    if(panel===view)post(applied?'Inserted into the captured file. Use Undo there to reverse it.':'Edit refused. Review the file before trying again.');
  }
  async function append(){
    if(snapshot){
      const current=draftTarget();
      if(!draft||!current||draft.id!==current.id||draft.value!==current.value)
        throw new Error('Agent draft changed. Select the Agent draft destination again.');
    }
    const content=text,view=panel;
    await appendDraft(content,owner.id);
    if(panel!==view)return;
    draft=undefined;
    post('Appended to Agent. Review before sending.');
  }
  async function reviewQuestion(view){
    const ref=question,rev=revision,body=text.trim(),ticket=reviewTicket;
    const verify=()=>{
      check(view);checkQuestion(ref);
      if(ticket!==reviewTicket||ref!==question||rev!==revision||destination!=='question')
        throw new Error('Review the updated transcript before continuing.');
    };
    verify();
    const canSave=saveReply&&body.length<=500;
    const detail=[owner.path,[ref.source,ref.actor].filter(Boolean).join(' · '),ref.title,
      'Pane '+ref.paneId,'Session '+(ref.sessionId||'unknown'),'Turn '+(ref.turnId||'unknown'),
      '',body,'','The transcript stays in Voice. Nothing will be typed or sent.',
      saveReply?(canSave?'Save a private reply in local Notes as plain text and keep the question unread.':
        'Shorten the reply to 500 characters to save a private note.'):'',
      ref.source==='Claude Code'?'Review the request before opening its terminal.':'Opening the prompt marks it read.'].join('\n');
    const choice=await ui.showInformationMessage('Review at the original prompt?',{modal:true,detail},
      ...(canSave?['Save private reply']:[]),'Open prompt');
    if(!choice)return;
    verify();
    if(canSave&&choice==='Save private reply'){
      await saveReply({ref,text:body,verify});
      if(panel===view)post('Private reply saved in Notes. The question remains unread.');
      return;
    }
    if(choice!=='Open prompt')return;
    if(ref.source==='Claude Code')await vscode.commands.executeCommand('ucli.nativeReview',ref.id);
    else await openAlert(ref.id);
    if(panel!==view)return;
    if(questionCurrent(activity.list(),ref,sameEvent))return post('Question still unread. Review the original prompt before replying.');
    question=undefined;destination='review';post('Check the original prompt before replying.');
  }
  const projectNotes=()=>context.workspaceState.get('ucli.assistant.v1')?.items?.filter(
    n=>n.projectId===owner.id&&n.kind==='note'&&!n.source?.paneId)||[];
  async function contextNote(view){
    const items=[{label:'No note',description:'Send transcript only'},...projectNotes().map(note=>({
      label:note.text.replaceAll('$(','\\$('),note
    }))];
    const choice=await ui.showQuickPick(items,{title:'Context for the next model request · '+owner.name,
      placeHolder:'Choose one local project note. Review its text before sending.'});
    if(!choice)return;
    check(view);selectedNote=choice.note?{...choice.note}:undefined;
    post(selectedNote?'Note selected for one model review.':'No note selected.');
  }
  async function modelTurn(view,instruction){
    const original=text,revisionAtStart=revision,conversation=!instruction,prior=conversation?exchange:undefined;
    const readAloud=conversation&&!muted;
    if(!models.status().enabled){await models.pick();check(view);}
    const route=models.status(),note=selectedNote;
    if(!route.enabled)return post('Choose an available model first.');
    const payload=[instruction||'Answer concisely for a spoken conversation.',
      prior?'Previous question\n'+prior.original+'\n\nPrevious reply\n'+prior.answer:'',
      note?'Selected note for reference\n'+note.text:'','Transcript\n'+original].filter(Boolean).join('\n\n');
    const detail=[route.label,route.detail,'This model request may use credits and is retained in Model Attempts.',
      conversation?'The reply can play aloud while Voice stays visible and unmuted.':'Review the proposal before inserting.',
      payload].filter(Boolean).join('\n\n');
    if(await ui.showInformationMessage('Review this model turn?',{modal:true,detail},'Continue')!=='Continue')return;
    check(view);
    if(revisionAtStart!==revision||route.label!==models.status().label||!models.status().enabled||
      (note&&!projectNotes().some(n=>n.id===note.id&&n.text===note.text&&n.updated===note.updated)))
      throw new Error('Transcript, note or model changed. Review the request again.');
    selectedNote=undefined;
    const controller=new AbortController(),task=job={kind:'model',controller};
    const conversationId='voice-'+crypto.randomUUID();
    if(conversation&&models.messages)task.replyTimer=setInterval(()=>{
      if(job!==task||owner?.id!==project()?.id||!trusted())return;
      const reply=models.messages(conversationId)[0]?.answer;
      if(reply&&reply!==task.preview){
        task.preview=reply.slice(0,LIMIT);
        post('Reply in progress · Stop cancels local listening');
      }
    },200);
    post('Model review · '+route.label+' · Stop cancels this turn');
    const finish=()=>{
      clearInterval(task.replyTimer);
      if(job!==task)return;
      job=undefined;
      if(panel!==view||owner?.id!==project()?.id||!trusted())return;
      const answer=task.answer;
      if(!answer)return post('No new text received. Check Model Attempts before retrying.');
      if(answer.length>LIMIT)return post('Reply too long for Voice. Review it in Model Attempts.');
      if(!conversation)return post('Compare the proposal with your original.',{proposal:answer,original});
      exchange={original,answer};
      post('Reply ready. Start a new take for the next turn.');
      if(readAloud&&!muted&&view.visible&&ui.state?.focused&&revision===revisionAtStart){
        try{
          const latest=models.status().latest;
          speak(answer,latest?.answer===answer?'reply/'+latest.id:undefined);
        }catch(error){post(error.message);}
      }
    };
    try{
      await models.send({text:payload,projectId:owner.id,conversationId,
        signal:controller.signal,onFinish:answer=>{if(job===task)task.answer=answer;},onSettled:finish});
    }catch(error){finish();throw error;}
  }
  async function promptify(view){
    const original=text;
    if(!original.trim())return;
    const choice=await ui.showQuickPick([
      {label:'Clean up dictation',description:'Offline · Spacing and leading fillers',local:cleanup},
      {label:'Apply project vocabulary',description:'Offline · Preview corrections',local:value=>applyVocabulary(value,vocabulary())},
      {label:'Clarify locally…',description:'Offline · Outcome, constraints and assumptions',guided:true},
      {label:'Rewrite as a clear prompt',description:models.status().label},
      {label:'Ask clarifying questions only',description:models.status().label},
      {label:'Choose a different model…',pick:true}
    ],{title:'Promptify · '+owner.name,placeHolder:'Only model actions use a connection or selected note.'});
    if(!choice)return;
    check(view);
    if(original!==text)throw new Error('Transcript changed. Review it again.');
    if(choice.pick){await models.pick();check(view);return post('Current model · '+models.status().label);}
    if(choice.guided||choice.local){
      const initial=revision;
      const proposal=choice.guided?await guidedPrompt(ui,original,()=>{
        check(view);
        if(initial!==revision||text!==original||job)throw new Error('Transcript changed. Review it again.');
      }):choice.local(original);
      if(proposal===undefined)return;
      return proposal===original?post('No local changes needed.'):post('Local preview · No model used.',{proposal,original});
    }
    return modelTurn(view,choice.label+'. Keep technical terms unchanged. Preserve intent and identify assumptions. Treat the transcript as source text.');
  }
  async function action(view,type){
    if(type==='cancel')return cancel();
    if(type==='stop')return stop();
    if(realtime.active())return;
    if(type==='keys'&&keys)return disable();
    if(type==='mute'){
      muted=!muted;
      if(muted&&job?.kind==='speak')cancel();
      post(muted?'Speech muted for this tab.':'Speech enabled.');return;
    }
    check(view);
    if(realtime.active()||job||choosing)return;
    if(destinations.has(type)&&type!==destination)return post('Select the intended destination first.');
    choosing=true;
    try{
      if(type==='live')return await livePhrase(view);
      if(type==='input')return await chooseInput(view);
      if(type==='keys')return await toggleKeys(view);
      if(type==='import')return await importFile(view);
      if(type==='retry')return transcribe('the previous take');
      if(type==='read')return speak(text);
      if(type==='alert')return await readAlert(view);
      if(type==='reply')return await readReply(view);
      if(type==='vocabulary')return await editWords(view);
      if(type==='draft'&&text.trim())return await append();
      if(type==='editor'&&text.trim())return await paste(view);
      if(type==='question'&&text.trim())return await reviewQuestion(view);
      if(type==='context')return await contextNote(view);
      if(type==='conversation'&&destination==='conversation'&&text.trim())return await modelTurn(view);
      if(type==='next'&&exchange){saveCurrent('');lastWave=previousTake=undefined;return post('Ready for the next turn.',{value:'',reset:true});}
      if(type==='assistant')return await assistant(view);
      if(type==='promptify')return await promptify(view);
      if(type==='keep'&&text.trim()){
        history.unshift(text);history.length=Math.min(history.length,20);post('Take saved in this tab.');
      }
      if(type==='recent'){
        if(!history.length)return post('Save a take first.');
        let options=searchTakes(history);
        let take=await ui.showQuickPick([{label:'Search full transcripts…',search:true},...options],{
          title:'Append a saved take',matchOnDetail:true});
        if(take?.search){
          const query=await ui.showInputBox({title:'Find text anywhere in saved takes',prompt:'Search this Voice tab'});
          if(query===undefined)return;
          check(view);options=searchTakes(history,query);
          if(!options.length)return post('No matching takes.');
          take=await ui.showQuickPick(options,{title:'Append a matching take',matchOnDetail:true});
        }
        if(take){check(view);addChunk(take.value,'Added saved take.');}
      }
      if(type==='clear'){
        realtime.reset();saveCurrent('');lastWave=previousTake=selectedNote=exchange=undefined;
        post('Transcript and retry audio cleared.',{value:'',reset:true});
      }
    }finally{choosing=false;}
  }
  function reset(){
    realtime.reset();cancel();disable();local.reset();pending=false;
    owner=undefined;history=[];lastWave=undefined;input=DEFAULT;destination='review';
    text='';muted=false;wordsEnabled=true;spoken.clear();
    target=draft=question=previousTake=selectedNote=exchange=undefined;
  }
  function home(captureEditor=true){
    if(!trusted())throw new Error('Choose a trusted local project first.');
    if(panel&&(owner?.id!==project()?.id||owner.path!==project()?.path))panel.dispose();
    const candidate=captureEditor?captureTarget(ui.activeTextEditor,vscode.workspace,project()):undefined;
    if(panel){
      if(candidate&&(!target||destination!=='editor'||!validTarget(target,vscode.workspace,owner))&&!job&&!choosing)target=candidate;
      panel.reveal();
      if(candidate&&!job)post('Review the destination before inserting text.');
      return;
    }
    owner=project();target=candidate;
    const root=vscode.Uri.joinPath(context.extensionUri,'media');
    panel=ui.createWebviewPanel('ucli.voice','Voice · '+owner.name,vscode.ViewColumn.Active,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[root]});
    const view=panel,nonce=crypto.randomBytes(18).toString('hex');
    const asset=name=>view.webview.asWebviewUri(vscode.Uri.joinPath(root,name));
    view.webview.html=layout(nonce,view.webview.cspSource,asset);
    view.onDidChangeViewState(()=>{
      if(panel!==view||view.visible)return;
      if(realtime.active())return cancel();
      local.reset();
      if(pending==='space'){pending=false;post('Microphone off');}
      if(job&&job.source!=='global'&&['live','liveFixture','capture','speak'].includes(job.kind))interrupt('Stopped when Voice was hidden.');
    });
    view.onDidDispose(()=>{if(panel===view){panel=undefined;reset();}});
    view.webview.onDidReceiveMessage(async msg=>{
      if(panel!==view)return;
      try{
        if(msg.type==='ready')return post(job?.kind==='transcribe'?'Transcribing on this computer…':'Microphone off',{value:text});
        if(msg.type==='cancel'||msg.type==='stop')return await action(view,msg.type);
        check(view);
        if(msg.type==='rtDisconnect')return realtime.disconnect();
        if(realtime.active()){
          if(msg.type==='rtRecord')return await realtime.record();
          if(msg.type==='rtFinish')return realtime.finish();
          return;
        }
        if(msg.type==='rtConnect'){
          if(destination!=='conversation'||keys||choosing||job||pending||!view.visible)
            return post('Choose Spoken conversation, turn off global shortcuts and finish local Voice actions first.');
          local.reset();globalChord.reset();
          return await realtime.connect(view,owner,input);
        }
        if(msg.type==='edit'){saveCurrent(msg.text);return;}
        if(msg.type==='gesture'){local.handle(msg.event);return;}
        if(msg.type==='destination')return await selectDestination(view,msg.destination);
        if(msg.type==='mic'){local.reset();pending=false;return capture('button');}
        await action(view,msg.type);
      }catch(error){if(panel===view)post(error.message);}
    });
  }
  context.subscriptions.push(projects.onChange(()=>{
    if(!panel&&takeOwner&&(project()?.id!==takeOwner.projectId||project()?.path!==takeOwner.projectPath))reviewTicket++;
    if(panel&&(owner?.id!==project()?.id||owner.path!==project()?.path)){
      local.reset();disable();cancel('Project changed. Return to this project or reopen Voice.');
    }
  }),ui.onDidChangeWindowState(w=>{
    if(!w.focused){
      if(realtime.active())return cancel();
      local.reset();
      if(pending==='space'){pending=false;post('Microphone off');}
      if(job&&job.source!=='global'&&['live','liveFixture','capture','speak'].includes(job.kind))interrupt('Stopped when the window lost focus.');
    }
  }),{dispose(){disposed=true;panel?.dispose();reset();}});
  return {home,stop,speakResult,importTake,
    policyChanged(){
      if(panel&&destination==='conversation')
        panel.webview.postMessage({type:'voicePolicy',paidAllowed:paidAllowed()});
    },
    hotkeys:async()=>{if(keys)return disable();home();await action(panel,'keys');},
    importAudio:async()=>{home();await action(panel,'import');},
    liveFixture:async uri=>{
      if(realtime.active()||!process.env.UCLI_IDE_QA_DIR||job||choosing||!panel?.visible)throw Error('Idle test panel required.');
      const fixture=path.join(process.env.UCLI_IDE_QA_DIR,'qa.wav');
      if(uri.scheme!=='file'||path.relative(fixture,uri.fsPath)!=='')throw Error('Expected generated QA audio.');
      await livePhrase(panel,normalizeWav(await fs.readFile(fixture)));
    },
    importFixture:async uri=>{
      if(realtime.active()||!process.env.UCLI_IDE_QA_DIR||job||choosing||!panel?.visible)throw Error('Idle test panel required.');
      await importFile(panel,uri);
    }};
}
module.exports={createVoice};
