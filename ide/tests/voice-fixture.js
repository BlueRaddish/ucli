'use strict';
// In-memory editor and child process boundaries shared by the unit and Windows acceptance routes.
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const path=require('node:path');
const Module=require('node:module');

function fakeHost(config={}){
  const state=new Map(),calls=[],messages=[],children=[],drafts=[];
  const results={consent:undefined,choice:undefined};
  let owner=config.project||{name:'Demo',id:'project-1',path:'C:/test'},current=owner;
  const hooks={};
  const bind=name=>fn=>{hooks[name]=fn;return {dispose(){}};};
  const panel={visible:true,viewColumn:1,reveal(){this.visible=true;},dispose(){hooks.closed();},
    onDidChangeViewState:bind('visible'),onDidDispose:bind('closed'),webview:{
      asWebviewUri:s=>s,cspSource:'vscode-webview:',onDidReceiveMessage:bind('message'),
      postMessage:m=>{messages.push(m);return Promise.resolve(true);}
    }};
  const editor={window:{
    createWebviewPanel(){return panel;},onDidChangeWindowState:bind('focus'),
    state:{focused:true},
    showQuickPick:async options=>results.choice?.(options),
    showInputBox:async options=>results.input?.(options),
    showWarningMessage:async()=>results.consent,showInformationMessage:async(...args)=>results.review?results.review(...args):results.consent
  },workspace:{isTrusted:true},env:{},commands:{executeCommand:async name=>calls.push(name)},
  ViewColumn:{Active:1},Uri:{joinPath:(...parts)=>path.join(...parts)}};
  config.setup?.(editor);
  const load=Module._load;
  let createVoice;
  try{
    Module._load=function(name,...args){return name==='vscode'?editor:load.call(this,name,...args);};
    ({createVoice}=require('../extension/voice'));
  }finally{
    Module._load=load;delete require.cache[require.resolve('../extension/voice')];
  }
  const context={extensionUri:'extension',subscriptions:[],workspaceState:{
    get:(k,d)=>state.has(k)?state.get(k):d,update:async(k,v)=>state.set(k,v)
  }};
  const events=config.events||[{id:'alert1',projectId:'project-1',title:'Ready',source:'Test',unread:true,at:100}];
  const voice=createVoice(context,{project:()=>current,projects:{onChange:bind('project')},
    createSession:config.createSession,openSocket:config.openSocket,
    gestureClock:config.gestureClock,appendDraft:async (...args)=>drafts.push(args),models:config.models||{status:()=>({enabled:false})},
    openAlert:async id=>calls.push(id),snapshot:config.snapshot,saveReply:config.saveReply,
    activity:config.activity||{list:()=>events.map(e=>({...e}))},launch(kind){
      if(config.launch)return config.launch(kind);
      const child=new EventEmitter();
      Object.assign(child,{kind,stdin:new PassThrough(),stdout:new PassThrough(),
        kill(){child.killed=true;},line(text){child.stdout.write(text+'\n');},
        close(code=0){child.stdout.end();child.emit('close',code);}});
      children.push(child);return child;
    }});
  voice.home();
  const send=(type,extra={})=>hooks.message({type,...extra});
  return {hooks,results,send,state,voice,panel,calls,drafts,children,messages,events,editor,
    last:()=>messages.at(-1),switchProject(){current={...owner,id:'project-2'};hooks.project();},
    changeAlert(){events[0].turnId='a newer turn';},end(){panel.dispose();}};
}
function codeFixture(t,config={}){
  const uri={scheme:'file',fsPath:'C:/test/src/name.js'},applied=[];
  const selection={start:{line:0,character:4},end:{line:0,character:7}};
  const doc={version:3,uri,getText:()=> 'old',offsetAt:p=>p.character};
  const h=fakeHost({...config,setup:editor=>{
    editor.window.activeTextEditor={document:doc,selection,selections:[selection]};
    editor.workspace.getWorkspaceFolder=()=>({uri:{fsPath:'C:/test'}});
    editor.workspace.textDocuments=[doc];
    editor.WorkspaceEdit=class{replace(...change){this.change=change;}};
    editor.workspace.applyEdit=async edit=>{applied.push(edit.change);return true;};
  }});
  t.after(h.end);
  return {h,uri,applied,doc,selection};
}
const destination=(h,value)=>h.send('destination',{destination:value});

function gestureClock(){
  let now=0;
  const pending=new Map();
  function to(time){
    if(time<now)throw new Error('Test timestamps must be monotonic.');
    for(;;){
      const first=[...pending].sort((a,b)=>a[1]-b[1])[0];
      if(!first||first[1]>time)break;
      const [fn,due]=first;pending.delete(fn);now=due;fn();
    }
    now=time;
  }
  return {to,after:(fn,delay)=>{pending.set(fn,now+delay);return fn;},clear:fn=>pending.delete(fn)};
}
module.exports={fakeHost,codeFixture,destination,gestureClock};
