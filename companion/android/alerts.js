// This adapter wraps the standard dashboard only in the paired Android APK.
// Its private port carries fixed control words and a count, never inbox text,
// pairing material, audio, a project name, or an Android notification payload.
const Notification=(()=>{
  const byId=id=>document.getElementById(id);
  const board=byId('board'),button=byId('alerts'),connection=byId('connection');
  let port,grant,pending,approved=false,posted=false,fresh=false,unread=new Set();
  const paired=()=>!board.hidden&&connection.dataset.on==='yes';
  const enabled=()=>button.textContent==='Mute alerts';
  function post(value){
    try{
      if(!port)return false;
      port.postMessage(value);
      return true;
    }catch{return false;}
  }
  function finish(result){
    if(!pending)return;
    clearTimeout(pending.timer);
    button.disabled=false;
    approved=result==='granted'&&paired()&&enabled();
    pending.resolve(approved?'granted':'denied');
    pending=undefined;
  }
  function mute(){
    if(approved||posted||pending)post('mute');
    finish('denied');
    approved=posted=fresh=grant=false;
    unread.clear();
  }

  window.addEventListener('message',event=>{
    if(port||event.data!=='ucli-count-v1'||event.ports.length!==1||
       window!==window.top||location.protocol!=='http:'||location.hostname!=='127.0.0.1'||
       !['','null',location.origin].includes(event.origin))return;
    port=event.ports[0];
    port.onmessage=({data})=>{
      if(data==='granted'||data==='denied')finish(data);
      if(data==='unavailable'){
        approved=posted=false;
        if(paired()&&enabled())byId('notice').textContent='In-page alerts enabled. System notifications unavailable.';
      }
    };
  });
  // Only the trusted activation that also toggles the dashboard can ask
  // Android for permission. A fresh pairing must opt in again.
  button.addEventListener('click',event=>{
    if(!event.isTrusted||board.hidden||document.hidden||button.disabled){
      event.stopImmediatePropagation();return;
    }
    if(enabled())mute();
    else if(paired()){
      grant=true;
      setTimeout(()=>{grant=false;},0);
    }
  },true);

  // The dashboard renders after the worker returns the exact claim. An
  // ordinary sync must not re-post the count. Clear it conservatively on
  // any read/withdrawal, unless superseded by a fresh claim in this render.
  const changes=new MutationObserver(()=>{
    if(board.hidden||!enabled()){mute();return;}
    const next=new Set([...byId('entries').querySelectorAll('[data-key^="read-"]')].map(b=>b.dataset.key));
    const stale=!paired()||!next.size||byId('stamp').textContent.endsWith(' · Quiet hours')||
      (!fresh&&[...unread].some(id=>!next.has(id)));
    if(posted&&stale){post('clear');posted=false;}
    unread=next;
    fresh=false;
  });
  changes.observe(board,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  changes.observe(connection,{attributes:true,attributeFilter:['data-on']});
  window.addEventListener('pagehide',()=>{mute();port?.close();port=undefined;});

  return class CountOnly {
    static requestPermission(){
      if(!grant||!paired()||!enabled()||pending)return Promise.resolve('denied');
      grant=false;
      return new Promise(resolve=>{
        button.disabled=true;
        pending={resolve,timer:setTimeout(()=>{post('mute');finish('denied');},60000)};
        if(!post('enable'))finish('denied');
      });
    }
    constructor(_title,options){
      const match=/^([1-9][0-9]?|100) new updates?\.$/.exec(options.body);
      if(!approved||!enabled()||!paired()||!match||!post('count:'+match[1]))
        throw new Error('Android count notification unavailable');
      posted=fresh=true;
    }
  };
})();
