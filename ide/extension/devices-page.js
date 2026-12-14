'use strict';
// Static dashboard assets. No project data, invitation or token appears in
// this response. All incoming text is rendered through textContent.
const html=`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>UCLI · Project inbox</title>
<link rel="stylesheet" href="/mobile.css">
<script src="/mobile.js" defer></script>
</head>
<body>
<main>
<header><strong class="brand">UCLI <span>/</span> Devices</strong><span id="connection">Local link</span></header>
<p id="notice" role="status" aria-live="polite"></p>
<section id="connect">
  <span class="overline">Project inbox</span>
  <h1>Connect a device</h1>
  <p>In UCLI, open Devices and choose Pair. Use only your own local connection or a private loopback forward.</p>
  <form id="pair">
    <label for="label">Device name</label><input id="label" maxlength="48" placeholder="My phone" autocomplete="off" required>
    <label for="code">10-digit pairing code</label><input id="code" type="password" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" autocomplete="off" required>
    <button class="primary" type="submit">Request access</button>
  </form>
  <div id="check" hidden>
    <p>Match these characters with the editor before approving.</p>
    <strong id="fingerprint"></strong>
    <button id="back">Use another code</button>
  </div>
  <p class="hint">This tab holds the connection in memory. Reloading or closing it ends access here. Revoke the device in UCLI to disconnect it immediately.</p>
</section>
<section id="board" hidden>
  <div class="heading">
    <div><span class="overline" id="device"></span><h1 id="project"></h1></div>
    <button id="refresh">Sync now</button>
  </div>
  <div id="stamp" class="hint"></div>
  <div id="outbox" hidden><strong id="pending"></strong><p id="problem"></p>
    <button id="retry">Retry this request</button>
    <button id="drop">Stop retrying</button>
  </div>
  <section id="wav" hidden aria-labelledby="wavTitle">
    <span class="overline">Voice · One recording</span>
    <h2 id="wavTitle">Send to desktop Voice</h2>
    <p id="wavScope" class="hint"></p>
    <p id="wavStatus" role="status"></p>
    <div id="wavReview" hidden>
      <p id="wavDetails"></p>
      <p class="hint">Send only this recording through your private connection. The editor must approve local transcription. No model request will run.</p>
      <div class="actions">
        <button id="wavCancel">Cancel</button>
        <button id="wavSend" class="primary">Send once</button>
      </div>
    </div>
    <button id="wavPick">Choose exported WAV</button>
  </section>
  <nav aria-label="View">
    <button id="inboxTab" aria-pressed="true">Inbox</button>
    <button id="jobsTab" aria-pressed="false">Schedules</button>
    <button id="logTab" aria-pressed="false">Requests</button>
  </nav>
  <div id="inbox">
    <div class="bar"><h2 id="heading">Updates</h2><button id="alerts">Enable alerts</button></div>
    <div id="entries"></div>
  </div>
  <div id="jobs" hidden>
    <div class="bar"><h2>Device schedules</h2><button id="request">New reminder</button></div>
    <div id="schedules"></div>
  </div>
  <div id="log" hidden>
    <h2>Sent from this tab</h2>
    <div id="history"></div>
  </div>
  <footer><p class="hint">Read status is shared with paired devices. Replies and schedule changes wait for approval in the editor.</p>
    <button id="disconnect">Disconnect this tab</button>
  </footer>
</section>
</main>
<dialog id="compose">
<form id="send">
  <span class="overline" id="purpose"></span><h2 id="target"></h2>
  <p id="context"></p>
  <label id="timeLabel" for="time">When on this device<input id="time" type="datetime-local"></label>
  <label for="text">Message</label><textarea id="text" rows="5" maxlength="2048" required></textarea>
  <p class="hint" id="note">No model or command will run. Your editor must approve this request.</p>
  <div class="actions"><button type="button" id="cancel">Cancel</button><button class="primary" type="submit">Send for review</button></div>
</form>
</dialog>
</body></html>`;

const style=`
:root{--bg:#f5f7fa;--paper:#fff;--ink:#172734;--muted:#536577;--line:#cbd6e0;--accent:#005cae;--on:#fff;--tint:#e3f0ff;--warning:#963d13}
@media(prefers-color-scheme:dark){:root{--bg:#13181e;--paper:#1d242d;--ink:#edf5ff;--muted:#b3c0d0;--line:#3d4b5c;--accent:#8ac2ff;--on:#0d1c2d;--tint:#263954;--warning:#ffbc93}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:760px;margin:auto;padding:max(14px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(32px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
header,.heading,.bar,.actions,footer,.meta{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px}
header{padding:6px 0 16px;border-bottom:1px solid var(--line)}
.brand{letter-spacing:.03em}.brand span{color:var(--muted);padding:0 4px}
#connection,#stamp,.hint,.meta{font-size:13px;color:var(--muted)}
#connection[data-on=yes]{color:var(--accent)}
#connect{max-width:445px;margin:clamp(38px,9vh,100px) auto 24px}
.overline{font-size:12px;font-weight:650;letter-spacing:.1em;text-transform:uppercase;color:var(--accent)}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(25px,4vw,36px);line-height:1.2;letter-spacing:-.035em;margin:4px 0}
h2{font-size:18px;font-weight:620}
h3{font-size:17px;margin:8px 0 4px}
p{margin:10px 0;white-space:pre-wrap;unicode-bidi:plaintext}
label{display:block;font-size:14px;margin:18px 0 5px;font-weight:550}
button,input,textarea{background:var(--paper);color:var(--ink);border:1px solid var(--line);border-radius:9px;padding:10px 14px;font:inherit;min-height:44px;max-width:100%}
button{cursor:pointer;font-size:14px;font-weight:550}
button:disabled{opacity:.55;cursor:default}
.primary{background:var(--accent);color:var(--on);border-color:transparent}
input,textarea{display:block;width:100%;min-width:0}
textarea{resize:vertical}
#pair button{margin:20px 0 12px;width:100%}
#code,#fingerprint{font-family:ui-monospace,monospace;letter-spacing:.1em}
#fingerprint{display:block;font-size:24px;margin:18px 0}
.heading{margin:24px 0 8px}
nav{display:flex;gap:2px;border-bottom:1px solid var(--line);margin:20px 0}
nav button{border:none;border-radius:0;background:none;color:var(--muted);flex:auto;padding-inline:4px}
nav button[aria-pressed=true]{color:var(--accent);box-shadow:inset 0 -3px var(--accent)}
.bar{margin-bottom:12px}
article,#outbox,#wav{border-radius:12px;border:1px solid var(--line);background:var(--paper);padding:18px;margin:12px 0}
article[data-unread=yes]{border-inline-start:4px solid var(--accent)}
.meta strong{color:var(--accent)}
.actions{margin-top:14px;justify-content:flex-end}
footer{margin-top:24px;border-top:1px solid var(--line);padding-top:12px}
footer p{flex:1 1 240px}
#notice:not(:empty){padding:12px;background:var(--tint);color:var(--ink);border-radius:10px}
#notice[data-error=yes],#problem{color:var(--warning)}
dialog{width:min(480px,92vw);max-height:90vh;overflow:auto;color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:20px}
dialog::backdrop{background:#09131e99}
#wav h2{margin-top:4px}
#wav .actions{margin-top:10px}
#context{max-height:15vh;overflow:auto;font-size:14px;color:var(--muted)}
#time{margin-top:6px}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
@media(max-width:370px){article{padding:12px}.actions button{flex:1}nav button{font-size:13px}}
`;

function mobile(){
  'use strict';
  const $=id=>document.getElementById(id);
  const when=ms=>new Date(ms).toLocaleString();
  const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  const el=(tag,text,cls)=>{
    const n=document.createElement(tag);
    if(text!==undefined)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  };
  const action=(text,fn,id)=>{
    const b=el('button',text);
    b.type='button';b.addEventListener('click',fn);b.dataset.key=id;
    return b;
  };
  function notice(text,error=false){
    $('notice').textContent=text;
    $('notice').dataset.error=error?'yes':'no';
  }
  function connection(text,on=false){
    $('connection').textContent=text;$('connection').dataset.on=on?'yes':'no';
  }
  let secret,paired=false,poll,busy=false,signature='',active,queued,notifying=false;
  let messages=[],schedule=[],seen=new Set();
  async function api(body,key=secret){
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),7000);
    try{
      const result=await fetch('/device',{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',
        signal:abort.signal,headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
        body:JSON.stringify(body)});
      if(key!==secret)throw new Error('Session changed');
      if(!result.ok)throw Object.assign(new Error('Request unavailable'),{status:result.status});
      return await result.json();
    }finally{clearTimeout(timer);}
  }
  // One active desktop invitation. Keep its bytes out of the text request
  // queue and discard them when this tab, grant or invitation changes.
  let take;
  function discardAudio(t){
    t.bytes?.fill(0);
    t.bytes=undefined;
    $('wavDetails').textContent='';
    $('wavReview').hidden=true;
  }
  function forgetTake(){
    if(!take)return;
    clearTimeout(take.timer);
    take.controller?.abort();
    take.picker.remove();
    discardAudio(take);
    take=undefined;
    $('wav').hidden=true;
    $('wavScope').textContent=$('wavStatus').textContent='';
  }
  function wavStatus(text,canPick=false){
    $('wavStatus').textContent=text;
    $('wavPick').hidden=!canPick;
  }
  function openTake(t){
    return t&&t===take&&secret&&paired&&!t.attempted&&t.state==='open'&&Date.now()<t.deadline;
  }
  function canonicalWav(bytes){
    if(bytes.length<46||bytes.length>9600044||bytes.length%2)return false;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    const word=offset=>view.getUint32(offset,true);
    const short=offset=>view.getUint16(offset,true);
    return word(0)===0x46464952&&word(4)===bytes.length-8&&word(8)===0x45564157&&
      word(12)===0x20746d66&&word(16)===16&&short(20)===1&&short(22)===1&&
      word(24)===16000&&word(28)===32000&&short(32)===2&&short(34)===16&&
      word(36)===0x61746164&&word(40)===bytes.length-44;
  }
  async function chooseWav(t){
    if(!openTake(t)||t.reading||t.bytes)return;
    const file=t.picker.files[0];
    t.picker.value='';
    if(!file)return;
    t.reading=true;
    wavStatus('Checking the WAV on this device…');
    let bytes;
    try{
      if(file.size<46||file.size>9600044)throw new Error();
      bytes=new Uint8Array(await file.slice(0,9600045).arrayBuffer());
      if(!openTake(t))return;
      if(file.size!==bytes.length||!canonicalWav(bytes))throw new Error();
      const seconds=((bytes.length-44)/32000).toFixed(2);
      $('wavDetails').textContent=seconds+' seconds · '+bytes.length+' bytes · 16 kHz mono';
      t.bytes=bytes;
      wavStatus('Review this recording before sending.');
      $('wavReview').hidden=false;
      $('wavCancel').focus();
    }catch{
      if(openTake(t))wavStatus('Choose a WAV exported by UCLI Recorder, up to five minutes.',true);
    }finally{
      if(bytes&&t.bytes!==bytes)bytes.fill(0);
      t.reading=false;
    }
  }
  function showTake(data){
    const offer=data.take;
    if(!offer||offer.until<=data.at){forgetTake();return;}
    if(!take||take.id!==offer.id||take.deviceId!==offer.deviceId){
      forgetTake();
      // Each picker belongs to just one grant, even across delayed OS callbacks.
      const picker=el('input');
      picker.type='file';picker.accept='audio/wav,audio/x-wav';picker.hidden=true;picker.autocomplete='off';
      $('wav').append(picker);
      const t=take={id:offer.id,deviceId:offer.deviceId,picker,deadline:Date.now()+offer.until-data.at};
      picker.onchange=()=>void chooseWav(t);
      t.timer=setTimeout(()=>{
        if(t===take){forgetTake();notice('Voice invitation expired. Check the editor before trying again.');}
      },offer.until-data.at);
      $('wavScope').textContent=data.project+' · Until '+when(t.deadline);
      $('wav').hidden=false;
      wavStatus('Select one WAV exported from UCLI Recorder.',true);
    }
    take.state=offer.state;
    if(take.state==='ready'||take.state==='receiving'){
      discardAudio(take);
      take.attempted=true;
      wavStatus(take.state==='ready'?'Recording received. Review it in the editor.':'Desktop is receiving this take…');
    }
  }
  $('wavPick').onclick=event=>{
    if(event.isTrusted&&openTake(take)&&!take.reading&&!take.bytes)take.picker.click();
  };
  $('wavCancel').onclick=()=>{
    if(!openTake(take))return;
    discardAudio(take);
    wavStatus('Selection cleared. Nothing sent.',true);
    $('wavPick').focus();
  };
  $('wavSend').onclick=async event=>{
    const t=take;
    if(!event.isTrusted||!openTake(t)||!t.bytes)return;
    t.attempted=true;
    const controller=t.controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),30000);
    wavStatus('Sending once. Check the editor if the connection drops.');
    $('wavReview').hidden=true;
    try{
      const result=await fetch('/device',{method:'POST',cache:'no-store',redirect:'error',
        credentials:'omit',signal:controller.signal,headers:{'Content-Type':'audio/wav',
          'Authorization':'Bearer '+secret,'X-UCLI-Take':t.id},body:t.bytes});
      if(t!==take)return;
      if(result.status===401){clear('Access expired. Request a new code.');return;}
      if(!result.ok||(await result.json()).ok!==true)throw new Error();
      if(t===take)wavStatus('Recording received. Review it in the editor.');
    }catch{
      if(t===take&&t.state!=='ready')wavStatus('Delivery unconfirmed. Check the editor before requesting another invitation.');
    }finally{
      clearTimeout(timer);
      if(t===take)discardAudio(t);
    }
  };
  function clear(reason){
    forgetTake();
    clearTimeout(poll);paired=false;secret=undefined;queued=undefined;active=undefined;signature='';
    messages=[];schedule=[];notifying=false;seen.clear();busy=false;
    $('compose').close();$('send').reset();$('pair').reset();
    $('board').hidden=true;$('connect').hidden=false;$('check').hidden=true;$('pair').hidden=false;
    $('outbox').hidden=true;$('alerts').textContent='Enable alerts';
    for(const id of ['project','entries','schedules','history','target','context','device','fingerprint','stamp','pending','problem'])$(id).replaceChildren();
    connection('Disconnected');notice(reason,true);
  }
  function timer(){
    clearTimeout(poll);
    if(secret)poll=setTimeout(sync,paired?9000:2000);
  }
  function failure(e){
    if(e.status===401){clear('Access expired or was revoked. Request a new code.');return;}
    if(e.status){
      notice('Request declined. Check the target and request details in UCLI.',true);
      if(queued)$('problem').textContent='Request declined. Refresh and check the original update.';
    }else{
      connection('Offline');
      notice('Connection unavailable. Waiting to reconnect.',true);
      if(queued)$('problem').textContent='No receipt yet. Keep this page open. Retry sends the same request ID.';
    }
  }
  function waiting(value){
    $('pair').hidden=true;$('check').hidden=false;
    $('fingerprint').textContent=value.check;
    $('code').value='';
    connection('Awaiting approval');notice('');
  }
  async function alerts(data){
    const unread=data.entries.filter(row=>!row.read&&!seen.has(row.id));
    if(!paired||!notifying){
      seen=new Set(data.entries.map(row=>row.id));return;
    }
    if(data.quiet)return;
    if(unread.length){
      const result=await api({action:'claimAlerts',ids:unread.map(row=>row.id)});
      if(result.quiet||!notifying)return;
      const count=result.ids.length;
      if(!count){seen=new Set(data.entries.map(row=>row.id));return;}
      const text=count+' new '+(count===1?'update':'updates')+'.';
      notice(text);
      try{
        const toast=new Notification('UCLI · Project inbox',{body:text,tag:'ucli-device-inbox'});
        toast.onclick=()=>{window.focus();toast.close();};
      }catch{
        notice(text+' System banners unavailable. In-page alerts are on.');
      }
    }
    seen=new Set(data.entries.map(row=>row.id));
  }
  function compose(row){
    if(queued){notice('Resolve the queued request before sending another.',true);return;}
    active=row;
    $('purpose').textContent=row?'Reply for review':'Reminder request';
    $('target').textContent=row?.title||'Choose a time';
    $('context').textContent=row?row.body:'The editor must approve a new one-time reminder within 30 days.';
    $('timeLabel').hidden=!!row;$('time').required=!row;
    $('text').maxLength=row?2048:480;
    $('text').value='';$('time').value='';
    $('compose').showModal();
    $(row?'text':'time').focus();
  }
  function render(data){
    paired=true;
    $('connect').hidden=true;$('board').hidden=false;
    $('project').textContent=data.project;$('device').textContent=data.name;
    $('stamp').textContent='Last sync · '+when(data.at)+(data.quiet?' · Quiet hours':'');
    connection('Connected',true);
    showTake(data);
    const next=JSON.stringify([data.entries,data.jobs,data.requests]);
    if(next===signature)return;
    signature=next;messages=data.entries;schedule=data.jobs;
    const focused=document.activeElement?.dataset.key;
    $('entries').replaceChildren();$('schedules').replaceChildren();$('history').replaceChildren();
    $('heading').textContent=messages.filter(m=>!m.read).length+' unread';
    if(!messages.length)$('entries').append(el('p','No updates shared yet. In UCLI Devices, choose Share an update.','hint'));
    for(const row of messages){
      const box=el('article'),meta=el('div',undefined,'meta'),actions=el('div',undefined,'actions');
      box.dataset.unread=row.read?'no':'yes';
      meta.append(el('strong',row.read?'Read':'Unread'),el('span',when(row.at)));
      box.append(meta,el('h3',row.title),el('p',row.body));
      if(row.occurrence){
        const c=row.occurrence;
        box.append(el('p','Due '+when(c.due)+(c.skipped?' · '+c.skipped+' earlier occurrences combined':''),'hint'));
      }
      if(!row.read)actions.append(action('Mark read',async()=>{
        try{await api({action:'read',target:row.id});await sync();}catch(e){failure(e);}
      },'read-'+row.id));
      actions.append(action('Reply',()=>compose(row),'reply-'+row.id));
      box.append(actions);$('entries').append(box);
    }
    if(!schedule.length)$('schedules').append(el('p','No device schedules. Request one for the editor to review.','hint'));
    for(const row of schedule){
      const box=el('article');
      const label=row.kind==='digest'?'Summary':'Reminder';
      box.append(el('div',label+(row.every?' · Every '+row.every/3600000+' h':' · Once'),'meta'),
        el('h3',row.text),el('p',row.paused?'Paused':row.due?'Next · '+when(row.due):'Completed'));
      if(row.last)box.append(el('p','Last delivered to inbox · '+when(row.last.at),'hint'));
      if(row.due){
        const operation=row.paused?'resume':'pause';
        const pending=data.requests.some(r=>r.kind==='change'&&r.target===row.id&&r.state==='pending');
        if(pending)box.append(el('p','Change waiting for editor review','hint'));
        else box.append(action(row.paused?'Request resume':'Request pause',()=>{
          if(queued){notice('Resolve the queued request first.',true);return;}
          if(!confirm('Ask the editor to '+operation+' “'+row.text+'” for all paired devices?'))return;
          queued={action:'change',id:crypto.randomUUID(),target:row.id,due:row.due,revision:row.revision,operation};
          $('outbox').hidden=false;$('problem').textContent='';void dispatch();
        },operation+'-'+row.id));
      }
      $('schedules').append(box);
    }
    if(!data.requests.length)$('history').append(el('p','No replies or reminder requests yet.','hint'));
    for(const row of data.requests){
      const box=el('article');
      const statuses={pending:'Waiting for editor review',claimed:'Check outcome in editor',applied:'Added to Agent draft',
        dismissed:'Dismissed',closed:'Closed after review',scheduled:'Scheduled',paused:'Paused',resumed:'Resumed'};
      const title=messages.find(m=>m.id===row.target)?.title;
      const detail=row.kind==='change'?(row.operation==='resume'?'Resume':'Pause')+' · '+
        (schedule.find(s=>s.id===row.target)?.text||'Earlier schedule'):row.kind==='reply'?'Reply · '+(title||'Earlier update'):'Reminder';
      box.append(el('div',when(row.at),'meta'),el('h3',detail),
        el('p',statuses[row.state]||'Unknown outcome'));
      $('history').append(box);
    }
    if(focused)[...document.querySelectorAll('button[data-key]')].find(b=>b.dataset.key===focused)?.focus({preventScroll:true});
  }
  async function sync(){
    if(!secret||busy)return;
    const key=secret;
    busy=true;
    try{
      const data=await api({action:'sync'});
      if(key!==secret)return;
      if(data.pending)waiting(data);
      else{
        if($('connection').textContent==='Offline')notice('Reconnected.');
        try{await alerts(data);}catch(e){
          if(e.status===401)throw e;
          if(key===secret)notice('Shared alert status unavailable. Check the inbox.',true);
        }
        if(key!==secret)return;
        render(data);
        if(queued&&data.requests.some(r=>r.id===queued.id)){
          queued=undefined;$('outbox').hidden=true;notice('Request received in UCLI.');
        }
      }
    }catch(e){if(secret===key)failure(e);}
    finally{if(secret===key){busy=false;timer();}}
  }
  async function dispatch(){
    if(!queued||$('retry').disabled)return;
    const key=secret,request=queued;
    $('retry').disabled=true;$('drop').disabled=true;$('pending').textContent='Sending for review…';
    try{
      const result=await api(request);
      if(key!==secret||result.id!==request.id)return;
      queued=undefined;$('outbox').hidden=true;notice('Request received. Review it in the editor.');
      await sync();
    }catch(e){if(key===secret){$('pending').textContent='Delivery unconfirmed';failure(e);
      $('outbox').scrollIntoView({block:'nearest'});}}
    finally{$('retry').disabled=false;$('drop').disabled=false;}
  }
  $('pair').onsubmit=async e=>{
    e.preventDefault();
    if(secret)return;
    secret=hex(crypto.getRandomValues(new Uint8Array(32)));
    const key=secret;
    try{
      const result=await api({action:'pair',pin:$('code').value,name:$('label').value.trim()});
      if(secret===key){waiting(result);timer();}
    }catch{
      if(secret===key)clear('Pairing failed. Check the local address and request a fresh code.');
    }
  };
  $('back').onclick=()=>clear('Request a fresh code in the editor.');
  $('send').onsubmit=e=>{
    e.preventDefault();
    if(queued||!secret)return;
    const text=$('text').value.trim();
    if(!text){$('text').focus();return;}
    const due=Date.parse($('time').value);
    if(!active&&(!Number.isFinite(due)||due<=Date.now()||due>Date.now()+2592000000)){
      $('time').setCustomValidity('Choose a time in the next 30 days.');$('time').reportValidity();return;
    }
    queued={action:active?'reply':'reminder',id:crypto.randomUUID(),text,...(active?{target:active.id}:{due})};
    $('compose').close();$('outbox').hidden=false;$('problem').textContent='';
    void dispatch();
  };
  $('time').oninput=()=>$('time').setCustomValidity('');
  $('cancel').onclick=()=>$('compose').close();
  $('retry').onclick=dispatch;
  $('drop').onclick=()=>{
    if(!confirm('Stop retrying? A copy may already have reached UCLI. Check Requests first.'))return;
    queued=undefined;$('outbox').hidden=true;notice('Stopped retrying. Review Requests before sending another.');
  };
  $('request').onclick=()=>compose();
  $('refresh').onclick=sync;
  $('disconnect').onclick=async()=>{
    if(!confirm('Close this tab’s connection and clear unsent messages?'))return;
    try{await api({action:'forget'});clear('Disconnected.');}
    catch{clear('Cleared this tab. Check the device list in UCLI and revoke the link there.');}
  };
  $('alerts').onclick=async()=>{
    notifying=!notifying;
    $('alerts').textContent=notifying?'Mute alerts':'Enable alerts';
    if(!notifying){notice('Alerts muted.');return;}
    let allowed=false;
    try{allowed=await Notification.requestPermission()==='granted';}catch{}
    notice(allowed?'Alerts enabled while this page is open.':'In-page alerts enabled. System notifications unavailable.');
  };
  for(const id of ['inbox','jobs','log'])$(id+'Tab').onclick=()=>{
    for(const v of ['inbox','jobs','log']){$(v).hidden=id!==v;$(v+'Tab').setAttribute('aria-pressed',String(id===v));}
  };
  window.addEventListener('online',sync);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void sync();});
}
const script='('+mobile.toString()+')();';
module.exports={html,script,style};
