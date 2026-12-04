'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const crypto=require('node:crypto');
function installed(){
  return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file=>fs.existsSync(file));
}
function address(input,origin){
  const url=new URL(input);
  if(!/^https?:$/.test(url.protocol)||url.username||url.password||url.href.length>2000||
    (origin&&url.origin!==origin))throw new Error('Use an HTTP(S) address on the selected origin without embedded credentials.');
  return url.href;
}
// This is the only script run on page content. Keep object references in an
// isolated world so a replacement node cannot inherit another element's grant.
function pageOperation(action,index,text,href){
  const describe=node=>{
    const tag=node.localName;
    const label=(node.getAttribute('aria-label')||node.getAttribute('placeholder')||
      (tag==='input'||tag==='textarea'?'':node.innerText)||'').trim().replace(/\s+/g,' ').slice(0,120);
    const link=tag==='a'&&node.origin===location.origin?node.href:'';
    const click=(tag==='button'||!!link)&&!node.disabled;
    const fill=(tag==='textarea'||(tag==='input'&&['text','search'].includes(node.type)))&&
      !node.disabled&&!node.readOnly&&!node.autocomplete&&!/password|secret|token|credit.card|otp|pin code/i.test(node.name+' '+label);
    return {tag,label,link:link?node.pathname:'',click,fill};
  };
  if(action==='scan'){
    const nodes=[...document.querySelectorAll('h1,h2,h3,a,button,input,textarea')].filter(n=>
      n.type!=='password'&&n.type!=='hidden'&&n.getClientRects().length&&getComputedStyle(n).visibility==='visible').slice(0,65);
    globalThis.picks=nodes.map(node=>({node,description:describe(node),target:node.href}));
    return {url:location.href,title:document.title.slice(0,160),elements:globalThis.picks.map(e=>e.description)};
  }
  const entry=globalThis.picks?.[index];
  if(!entry||location.href!==href||!entry.node.isConnected||!entry.node.getClientRects().length||
    JSON.stringify(describe(entry.node))!==JSON.stringify(entry.description)||entry.target!==entry.node.href||
    !entry.description[action])throw Error('Target changed');
  if(action==='click')entry.node.click();
  if(action==='fill'){
    entry.node.value=text;
    entry.node.dispatchEvent(new Event('input',{bubbles:true}));
    entry.node.dispatchEvent(new Event('change',{bubbles:true}));
  }
  return true;
}
async function start(folder,initial,onExit=()=>{}){
  const url=address(initial),origin=new URL(url).origin,exe=installed();
  if(!exe)throw new Error('Install Microsoft Edge or Chrome in Program Files to use isolated browsing.');
  if(!path.isAbsolute(folder))throw Error('Absolute profile path required.');
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const child=cp.spawn(exe,['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking',
    '--disable-extensions','--disable-sync','--disable-component-update','--remote-debugging-pipe',
    '--user-data-dir='+folder,'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
  const waiting=new Map(),errors=[];
  let seq=0,buffer=Buffer.alloc(0),sessionId,closed=false,stopping=false,current;
  function ended(){
    if(closed)return;
    closed=true;
    for(const req of waiting.values())req.reject(Error('Browser closed. Check the page before retrying.'));
    waiting.clear();onExit();
  }
  const exited=new Promise(resolve=>{
    child.once('close',()=>{ended();resolve();});
  });
  child.on('error',ended);child.on('exit',ended);
  child.stdio[3].on('error',ended);child.stdio[4].on('error',ended);
  const send=(method,params={},session=sessionId)=>new Promise((resolve,reject)=>{
    if(closed||stopping&&method!=='Browser.close')return reject(Error('Browser unavailable.'));
    const id=++seq;
    const timer=setTimeout(()=>{waiting.delete(id);reject(Error('Browser timed out. Check the page before retrying.'));},12000);
    waiting.set(id,{method,resolve:r=>{clearTimeout(timer);resolve(r);},reject:e=>{clearTimeout(timer);reject(e);}});
    child.stdio[3].write(JSON.stringify({id,method,params,sessionId:session||undefined})+'\0');
  });
  child.stdio[4].on('data',chunk=>{
    buffer=Buffer.concat([buffer,chunk]);
    if(buffer.length>8*1024*1024){child.kill();ended();return;}
    let i;
    while((i=buffer.indexOf(0))!==-1){
      let event;
      try{event=JSON.parse(buffer.subarray(0,i).toString());}catch{child.kill();ended();return;}
      buffer=buffer.subarray(i+1);
      const req=waiting.get(event.id);
      if(req){
        waiting.delete(event.id);
        if(event.error)req.reject(Error('Browser rejected '+req.method+'. Refresh the page before retrying.'));
        else req.resolve(event.result);
      }else if(sessionId&&event.sessionId===sessionId){
        const p=event.params;
        if(event.method==='Fetch.requestPaused'){
          let allow=false;
          try{allow=!!address(p.request.url,origin);}catch{}
          const requestId=p.requestId;
          (allow?send('Fetch.continueRequest',{requestId}):send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'})).catch(()=>{});
        }
        if(event.method==='Page.frameNavigated'&&!p.frame.parentId){current=undefined;errors.length=0;}
        if(event.method==='Runtime.exceptionThrown')errors.push(p.exceptionDetails.text);
        if(event.method==='Runtime.consoleAPICalled'&&p.type==='error')
          errors.push(p.args.filter(arg=>arg.type==='string').map(arg=>arg.value).join(' ').slice(0,180));
        if(errors.length>5)errors.shift();
      }
    }
  });
  function close(){
    if(stopping)return exited;
    stopping=true;current=undefined;
    if(!closed)send('Browser.close',{},null).catch(()=>{});
    const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();},8000);
    timer.unref();
    return exited;
  }
  async function frame(){return (await send('Page.getFrameTree')).frameTree.frame;}
  async function navigate(to){
    current=undefined;
    const result=await send('Page.navigate',{url:address(to,origin)});
    if(result.errorText)throw Error('Navigation failed or left the selected origin. Reopen the page.');
    for(let i=0;i<60;i++){
      const f=await frame();
      if(f.url!=='about:blank'&&(!result.loaderId||f.loaderId===result.loaderId)&&
        (await send('Runtime.evaluate',{expression:'document.readyState'})).result.value!=='loading')return;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error('Page still loading. Try refreshing the snapshot.');
  }
  async function evaluate(contextId,...args){
    const result=await send('Runtime.evaluate',{contextId,returnByValue:true,
      expression:'('+pageOperation.toString()+')(...'+JSON.stringify(args)+')'});
    if(result.exceptionDetails)throw Error('The page or element changed. Refresh and review again.');
    return result.result.value;
  }
  async function capture(){
    current=undefined;
    const f=await frame();
    address(f.url,origin);
    const {executionContextId}=await send('Page.createIsolatedWorld',{frameId:f.id,worldName:'UCLI review'});
    const info=await evaluate(executionContextId,'scan');
    address(info.url,origin);
    const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:65});
    const after=await frame();
    if(after.loaderId!==f.loaderId||after.url!==f.url||stopping)throw Error('Page changed during capture. Refresh.');
    const view={...info,errors:[...errors],image:data.length<=680000?data:'',id:crypto.randomUUID(),time:Date.now()};
    current={view,executionContextId,loader:f.loaderId};
    return view;
  }
  async function apply(id,action,index,text,valid=()=>true){
    const f=await frame(),entry=current;
    if(!valid()||!entry||entry.view.id!==id||entry.loader!==f.loaderId||Date.now()-entry.view.time>120000||
        !['click','fill','navigate'].includes(action))throw Error('Review expired. Refresh the page.');
    current=undefined;
    if(action==='navigate')return navigate(text);
    if(!Number.isInteger(index)||!entry.view.elements[index]?.[action]||
        (action==='fill'&&(typeof text!=='string'||text.length>512)))throw Error('Unsupported element or action.');
    await evaluate(entry.executionContextId,action,index,text,entry.view.url);
  }
  try{
    const {targetInfos}=await send('Target.getTargets');
    const targetId=targetInfos.find(t=>t.type==='page'&&t.url==='about:blank')?.targetId;
    if(!targetId)throw Error('New browser profile unavailable. Close the other pane for this profile.');
    ({sessionId}=await send('Target.attachToTarget',{targetId,flatten:true}));
    await send('Browser.setDownloadBehavior',{behavior:'deny'},null);
    await send('Page.enable');await send('Runtime.enable');
    await send('Fetch.enable',{patterns:[{resourceType:'Document',requestStage:'Request'}]});
    await send('Emulation.setDeviceMetricsOverride',{width:1152,height:720,deviceScaleFactor:1,mobile:false});
    await navigate(url);
    return {capture,apply,close,origin,pid:child.pid};
  }catch(error){await close();throw error;}
}
module.exports={start,address,installed};
