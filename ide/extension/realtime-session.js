'use strict';

const {randomUUID}=require('node:crypto');

// GA Realtime WebSocket events, not transcription sessions.
// https://developers.openai.com/api/docs/guides/realtime-conversations
const MODEL='gpt-realtime-2.1',TOKENS=256,TURNS=3,SESSION_MS=180000;
const TURN_MS=15000,MAX_SAMPLES=16000*TURN_MS/1000,MIN_SAMPLES=1600;
const id=s=>typeof s==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(s);
const textPart=part=>part?.type==='text'||part?.type==='output_text';
const empty=a=>Array.isArray(a)&&a.length===0;
const single=a=>Array.isArray(a)&&a.length===1;
const textOnly=o=>single(o?.output_modalities)&&o.output_modalities[0]==='text'&&o.max_output_tokens===TOKENS;
const limits=()=>({output_modalities:['text'],max_output_tokens:TOKENS,tools:[],tool_choice:'none'});
const validSession=s=>s?.type==='realtime'&&s.model===MODEL&&id(s.id)&&s.tracing==null;
const validSettings=s=>textOnly(s)&&empty(s.tools)&&s.tool_choice==='none'&&
  s.audio?.input?.format?.type==='audio/pcm'&&s.audio.input.format.rate===24000&&
  s.audio.input.turn_detection===null&&s.audio.input.transcription==null;
const config=()=>({type:'realtime',...limits(),tracing:null,reasoning:{effort:'minimal'},
  instructions:'Answer briefly in plain text. Do not transcribe input or take actions.',
  audio:{input:{format:{type:'audio/pcm',rate:24000},turn_detection:null,transcription:null}}});
const disconnected='Disconnected. Audio already sent may still be processed and billed.';
const invalid='Unexpected Realtime event. '+disconnected;
const failed='Connection interrupted. '+disconnected;

// Integer phase preserves one continuous 3:2 sample grid across arbitrary
// native packet boundaries. Interpolate between successive PCM16 samples,
// holding the last value only at explicit finish. Send 50 ms at a time.
function resampler(append){
  const packet=Buffer.alloc(2400);
  let count=0,used=0,previous=0;
  function flush(){
    const audio=packet.toString('base64',0,used);
    packet.fill(0);used=0;
    return append(audio);
  }
  function sample(value){
    packet.writeInt16LE(value,used);used+=2;
    return used<packet.length||flush();
  }
  function push(input){
    const bytes=Math.min(input.length,(MAX_SAMPLES-count)*2);
    for(let i=0;i<bytes;i+=2){
      const x=input.readInt16LE(i);
      const index=count++;
      if(index%2){
        if(!sample(Math.round((previous+2*x)/3)))return false;
      }else{
        if(index&&!sample(Math.round((2*previous+x)/3)))return false;
        if(!sample(x))return false;
      }
      previous=x;
    }
    return count<MAX_SAMPLES;
  }
  return {push,enough:()=>count>=MIN_SAMPLES,finish:()=>sample(previous)&&(!used||flush()),
    clear(){packet.fill(0);count=used=previous=0;}};
}

function createSession({key,openSocket,onState}){
  let phase='idle',turns=0,answer='',socket,encoder,sessionTimer,waitTimer,started,recorded;
  let sessionId,conversationId,tag,inputId,responseId,outputId,preceding=null,textDone=false;
  const events=new Set(),usedIds=new Set();
  const stop=detail=>{
    if(phase==='closed')return false;
    phase='closed';clearTimeout(sessionTimer);clearTimeout(waitTimer);
    const transport=socket;
    key=socket=sessionId=conversationId=tag=inputId=responseId=outputId=preceding=undefined;
    encoder?.clear();encoder=undefined;answer='';events.clear();usedIds.clear();
    try{transport?.close();}catch{}
    try{onState({stage:'closed',turns,answer,detail});}catch{}
    return false;
  };
  function publish(stage,detail){
    try{onState({stage,turns,answer,detail});}catch{return stop(failed);}
    return phase!=='closed';
  }
  function alive(){
    if(phase==='closed'||phase==='idle')return false;
    const elapsed=Date.now()-started;
    return elapsed>=0&&elapsed<SESSION_MS||stop('Session time limit reached. '+disconnected);
  }
  function wait(ms){
    clearTimeout(waitTimer);
    if(ms)waitTimer=setTimeout(()=>stop('Realtime acknowledgement timed out. '+disconnected),ms);
  }
  function send(obj){
    if(!alive())return false;
    try{if(socket?.send(obj)===true)return phase!=='closed';}catch{}
    return stop(failed);
  }
  function bindOutput(value){
    if(!id(value)||value===inputId||value===responseId||usedIds.has(value)||outputId&&value!==outputId)return false;
    outputId=value;
    return true;
  }
  function assistant(item,complete){
    if(item?.type!=='message'||item.role!=='assistant'||!bindOutput(item.id))return false;
    return complete?item.status==='completed'&&single(item.content)&&item.content[0]?.type==='output_text'&&
      item.content[0].text===answer:empty(item.content);
  }
  function validResponse(r){
    return id(r?.id)&&id(r.conversation_id)&&(!conversationId||conversationId===r.conversation_id)&&
      r.metadata?.ucli_turn===tag&&textOnly(r)&&(!r.tools||empty(r.tools))&&(!r.tool_choice||r.tool_choice==='none');
  }
  function conversationItem(event){
    const item=event.item,complete=event.type==='conversation.item.done';
    if(item?.role==='user'){
      if(!['committing','requesting','responding'].includes(phase)||item.type!=='message'||
        !id(item.id)||usedIds.has(item.id)||inputId&&inputId!==item.id||
        !single(item.content)||item.content[0]?.type!=='input_audio'||item.content[0].transcript!=null)return false;
      inputId=item.id;
      return true;
    }
    return phase==='responding'&&assistant(item,complete);
  }
  function handle(e){
    if(!id(e?.event_id)||events.has(e.event_id)||events.size>=4096||phase==='creating'&&e.type!=='session.created')return false;
    events.add(e.event_id);
    switch(e.type){
      case 'error':return stop('Realtime request failed. '+disconnected);
      case 'session.created':
        if(phase!=='creating'||!validSession(e.session))return false;
        sessionId=e.session.id;phase='configuring';
        return send({type:'session.update',session:config()});
      case 'session.updated':
        if(phase!=='configuring'||!validSession(e.session)||e.session.id!==sessionId||!validSettings(e.session))return false;
        phase='ready';wait(0);
        return publish('ready','Connected for text replies. Microphone off.');
      case 'conversation.created':
        if(conversationId||!sessionId||!id(e.conversation?.id))return false;
        conversationId=e.conversation.id;
        return true;
      case 'rate_limits.updated':return Array.isArray(e.rate_limits);
      case 'conversation.item.added':
      case 'conversation.item.done':return conversationItem(e);
      case 'input_audio_buffer.committed':
        // Only finish() can arm this single request. Do not let an unrelated
        // or repeated server notification initiate another paid response.
        if(phase!=='committing'||!id(e.item_id)||usedIds.has(e.item_id)||
          inputId&&inputId!==e.item_id||e.previous_item_id!==undefined&&e.previous_item_id!==preceding)return false;
        inputId=e.item_id;phase='requesting';tag=randomUUID();wait(45000);
        return send({type:'response.create',response:{...limits(),metadata:{ucli_turn:tag}}});
      case 'response.created':{
        const r=e.response;
        if(phase!=='requesting'||!validResponse(r)||r.status!=='in_progress'||!empty(r.output)||
          usedIds.has(r.id)||r.id===inputId)return false;
        responseId=r.id;conversationId=r.conversation_id;phase='responding';
        return publish('replying','Receiving a text reply. Microphone off.');
      }
      case 'response.done':{
        const r=e.response;
        if(phase!=='responding'||!validResponse(r)||r.id!==responseId||r.status!=='completed'||
          !answer.trim()||!single(r.output)||!assistant(r.output[0],true))return false;
        usedIds.add(inputId);usedIds.add(outputId);usedIds.add(responseId);preceding=outputId;
        phase='ready';wait(0);
        return publish('ready',turns===TURNS?'Three turns complete. Disconnect to return to local input.':
          'Reply complete. Microphone off.');
      }
    }
    if(phase!=='responding'||e.response_id!==responseId||e.output_index!==0)return false;
    if(e.type==='response.output_item.added')return !answer&&assistant(e.item,false);
    if(e.type==='response.output_item.done')return !!answer&&assistant(e.item,true);
    if(e.content_index!==0||!bindOutput(e.item_id))return false;
    switch(e.type){
      case 'response.content_part.added':return !answer&&textPart(e.part)&&e.part.text==='';
      case 'response.content_part.done':return !!answer&&textPart(e.part)&&e.part.text===answer;
      case 'response.output_text.delta':
        if(textDone||typeof e.delta!=='string'||!e.delta||answer.length+e.delta.length>8192)return false;
        answer+=e.delta;
        return publish('replying','Receiving a text reply. Microphone off.');
      case 'response.output_text.done':
        if(textDone||!answer||e.text!==answer)return false;
        textDone=true;return true;
      default:return false;
    }
  }
  function onMessage(event){
    if(!alive())return;
    try{if(handle(event))return;}catch{}
    stop(invalid);
  }
  function start(){
    if(phase!=='idle')return false;
    if(typeof key!=='string'||!/^[!-~]{1,1024}$/.test(key))return stop(failed);
    started=Date.now();phase='creating';
    sessionTimer=setTimeout(()=>stop('Session time limit reached. '+disconnected),SESSION_MS);
    wait(20000);
    if(!publish('connecting','Connecting for text replies. Microphone off.'))return false;
    try{
      const transport=openSocket({key,onMessage,onClose:()=>stop(failed)});
      key=undefined;
      if(phase==='closed'){transport?.close();return false;}
      socket=transport;
      if(typeof socket?.send!=='function'||typeof socket.close!=='function')return stop(failed);
      return true;
    }catch{return stop(failed);}
  }
  function begin(){
    if(!alive()||phase!=='ready'||turns>=TURNS)return false;
    turns++;answer='';tag=inputId=responseId=outputId=undefined;textDone=false;
    recorded=Date.now();phase='recording';
    encoder=resampler(audio=>send({type:'input_audio_buffer.append',audio}));
    return publish('recording','Streaming microphone audio. Finish the turn to request a reply.');
  }
  function audio(buffer){
    if(!alive()||phase!=='recording')return false;
    if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length%2)return stop('Invalid microphone packet. '+disconnected);
    const elapsed=Date.now()-recorded;
    if(elapsed<0)return stop(failed);
    return elapsed<TURN_MS&&encoder.push(buffer);
  }
  function finish(){
    if(!alive()||phase!=='recording')return false;
    if(!encoder.enough())return stop('Audio was too short for a turn. '+disconnected);
    if(!encoder.finish())return false;
    encoder.clear();encoder=undefined;
    phase='committing';wait(10000);
    if(!publish('waiting','Waiting for the reviewed turn. Microphone off.'))return false;
    return send({type:'input_audio_buffer.commit'});
  }
  return {start,begin,audio,finish,close:()=>stop(disconnected)};
}
module.exports={createSession};
