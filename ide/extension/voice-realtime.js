'use strict';

// Keys and microphone bytes stay on the extension-host side of the panel.
// A connection authorizes neither capture nor an automatic follow-up.
const model='gpt-realtime-2.1';
const closed='Disconnected. Audio already sent may still be processed and billed.';
function createRealtimeVoice({ui,check,allowed,post,capture,openSocket,createSession}){
  let current,snapshot;
  function valid(s,focus=true){
    if(current!==s)return false;
    try{
      check(s.view);
      return s.view.visible&&(!focus||ui.state?.focused)&&allowed();
    }catch{return false;}
  }
  function publish(s,detail){
    if(s!==current)return;
    snapshot={...s.state,detail:detail||s.state.detail,capped:!!s.capped,awaitingMic:!!s.opening};
    post(snapshot.detail);
  }
  function end(s,detail,answer=''){
    if(!s||s!==current)return;
    current=undefined;
    clearInterval(s.guard);
    clearTimeout(s.timer);
    s.mic?.abort();
    s.connection?.close();
    snapshot={stage:'closed',turns:s.state.turns,detail,answer};
    post(detail);
  }
  function guard(s){
    if(valid(s))return true;
    end(s,closed);
    return false;
  }
  async function connect(view,project,input){
    if(current)return;
    if(process.platform!=='win32')return post('Realtime voice requires local Windows.');
    if(!allowed())return post('Direct paid requests are unavailable under the current project policy.');
    const s=current={view,input,project,state:{stage:'connecting',turns:0,answer:'',detail:'Review the paid connection. Microphone off.'}};
    publish(s);
    try{
      const detail=[project.path,'OpenAI Realtime · '+model+' · api.openai.com',
        'Separate API billing on the key you provide. This does not use a ChatGPT subscription. Input and output usage can incur charges. Exact cost unknown.',
        'Up to 3 minutes, 3 turns, 15 seconds of audio per turn and 256 output tokens per reply. No tools. Text replies only.',
        'The microphone stays off until a separate review for each turn. No local transcript, note, draft or saved audio is shared. The provider can use earlier audio and replies in this session.',
        'Use a personal API key you trust on this PC. UCLI does not save the key. Disconnect or hide Voice to close the session.'].join('\n\n');
      if(await ui.showWarningMessage('Connect to paid Realtime voice?',{modal:true,detail},'Continue to key')!=='Continue to key')
        return end(s,'Connection cancelled. Microphone off.');
      if(!guard(s))return;
      let key=await ui.showInputBox({title:'OpenAI API key · this session only',password:true,ignoreFocusOut:false,
        prompt:'Enter to connect to the paid API. Esc cancels. Never paste a ChatGPT login or browser session.',
        validateInput:v=>/^sk-[A-Za-z0-9_-]{16,500}$/.test(v)?undefined:'Enter a valid OpenAI API key.'});
      if(!key||!/^sk-[A-Za-z0-9_-]{16,500}$/.test(key))return end(s,'Connection cancelled. Microphone off.');
      if(!guard(s))return;
      s.connection=createSession({key,openSocket,onState:state=>{
        if(!guard(s))return;
        if(state.stage==='closed')return end(s,state.detail||closed,state.answer);
        s.state=state;
        publish(s);
      }});
      key=undefined;
      s.guard=setInterval(()=>guard(s),250);
      s.connection.start();
    }catch{end(s,'Could not connect. No automatic retry. Check the project policy and API access.');}
  }
  function finish(s=current){
    if(!s||s.state.stage!=='recording'||s.finishing||!guard(s))return;
    s.finishing=true;
    clearTimeout(s.timer);
    if(s.mic){
      s.mic.stop();
      return publish(s,'Finishing audio input…');
    }
    if(s.capped)commit(s);
    else end(s,closed);
  }
  function commit(s){
    if(!guard(s))return;
    s.capped=s.finishing=false;
    try{s.connection.finish();}catch{end(s,closed);}
  }
  function limit(s){
    if(!guard(s)||!s.mic||s.capped||s.finishing)return;
    s.capped=true;
    s.mic.stop();
    publish(s,'Audio limit reached. Finish the turn to request a reply or disconnect.');
  }
  async function record(){
    const s=current;
    if(!s||s.state.stage!=='ready'||s.state.turns>=3||s.opening||s.mic||!guard(s))return;
    s.opening=true;
    publish(s,'Review the microphone and billing before starting.');
    try{
      const detail=[s.project.path,s.input.label+' · '+model,
        'Stream microphone audio directly to OpenAI for up to 15 seconds. Anyone nearby may be heard. This is a separately billed API request.',
        'Finish turn requests a text reply using this session’s context. Disconnect stops future audio. Previously sent audio may still be processed and billed.'].join('\n\n');
      const yes=await ui.showWarningMessage('Send live microphone audio to OpenAI?',{modal:true,detail},'Stream audio');
      if(!guard(s))return;
      if(yes!=='Stream audio'){
        s.opening=false;
        return publish(s,'Microphone off. No new audio sent.');
      }
      publish(s,'Opening the selected microphone…');
      s.mic=capture(s.input,{
        ready(){
          if(!guard(s)||!s.opening)return;
          s.opening=false;
          s.connection.begin();
          if(current===s)s.timer=setTimeout(()=>limit(s),15000);
        },
        audio(bytes){
          if(!guard(s)||s.capped||s.finishing||s.state.stage!=='recording')return;
          if(!s.connection.audio(bytes))limit(s);
        },
        done(code){
          if(!guard(s))return;
          s.mic=undefined;
          clearTimeout(s.timer);
          if(code!==0||(!s.capped&&!s.finishing))return end(s,'Capture interrupted. '+closed);
          if(s.finishing)commit(s);
          else publish(s,'Microphone off. Finish the turn to request a reply or disconnect.');
        }
      });
    }catch{end(s,'Microphone unavailable. '+closed);}
  }
  return {active:()=>!!current,state:()=>snapshot,connect,record,finish,
    disconnect:()=>end(current,closed),reset(){end(current,closed);snapshot=undefined;}};
}
module.exports={createRealtimeVoice};
