'use strict';
const MAX_MS=300000;
const MAX_WAV=64*1024*1024;
const LIMIT=32000;

// No key identities leave the native gesture helper. The editor and native
// surfaces share the same 300 ms hold and double/triple-tap arbitration.
function gesture(emit,{after=setTimeout,clear=clearTimeout}={}){
  let hold,tap,down=false,held=false,taps=0;
  function reset(){
    clear(hold);clear(tap);down=held=false;taps=0;
  }
  function handle(event){
    if(event==='invalid'){
      if(held)emit('cancel');
      else if(down||taps)emit('idle');
      reset();
    }else if(event==='down'&&!down){
      clear(tap);down=true;
      emit('pending');
      hold=after(()=>{
        if(!down)return;
        held=true;taps=0;emit('hold');
      },300);
    }else if(event==='up'&&down){
      clear(hold);down=false;
      if(held){reset();emit('release');return;}
      if(++taps===3){reset();emit('triple');return;}
      tap=after(()=>{
        const action=taps===2?'double':'idle';
        reset();emit(action);
      },300);
    }
  }
  return {handle,reset};
}
function encodePCM(pcm){
  if(!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%2||pcm.length>MAX_MS*32)
    throw new Error('Expected up to five minutes of mono 16 kHz PCM audio.');
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);
  header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);
  header.writeUInt32LE(pcm.length,40);
  return Buffer.concat([header,pcm]);
}
// Accept plain, uncompressed 16-bit PCM from a phone recorder. Drop metadata
// and mix down stereo before giving the recognition engine a new mono WAV.
function normalizeWav(buffer){
  const fail=()=>{throw new Error('Choose an uncompressed 16-bit PCM WAV, mono or stereo, 8–48 kHz, up to five minutes.');};
  if(!Buffer.isBuffer(buffer)||buffer.length<44||buffer.length>MAX_WAV||
     buffer.toString('ascii',0,4)!=='RIFF'||buffer.toString('ascii',8,12)!=='WAVE'||
     buffer.readUInt32LE(4)!==buffer.length-8)fail();
  let rate,channels,samples;
  for(let index=12;index<buffer.length;){
    if(index+8>buffer.length)fail();
    const tag=buffer.toString('ascii',index,index+4);
    const size=buffer.readUInt32LE(index+4),begin=index+8,end=begin+size;
    if(end+(size%2)>buffer.length)fail();
    if(tag==='fmt '){
      if(rate||size<16||buffer.readUInt16LE(begin)!==1||buffer.readUInt16LE(begin+14)!==16)fail();
      channels=buffer.readUInt16LE(begin+2);rate=buffer.readUInt32LE(begin+4);
      if(![1,2].includes(channels)||rate<8000||rate>48000||
         buffer.readUInt32LE(begin+8)!==rate*channels*2||buffer.readUInt16LE(begin+12)!==channels*2)fail();
    }else if(tag==='data'){
      if(!rate||samples||!size||size%(2*channels)||size>MAX_MS/1000*rate*channels*2)fail();
      samples=buffer.subarray(begin,end);
    }
    index=end+size%2;
  }
  if(!samples)fail();
  const frames=samples.length/(2*channels);
  const output=Buffer.alloc(2*Math.ceil(frames*16000/rate));
  const value=i=>channels===1?samples.readInt16LE(i*2):
    (samples.readInt16LE(i*4)+samples.readInt16LE(i*4+2))/2;
  for(let i=0;i<output.length/2;i++){
    const position=i*rate/16000;
    const a=Math.floor(position),b=Math.min(a+1,frames-1),w=position-a;
    output.writeInt16LE(Math.round(value(a)*(1-w)+value(b)*w),i*2);
  }
  return encodePCM(output);
}

function cleanWord(value) {
  return typeof value==='string'&&value.trim().length>0&&value.length<=80&&!/[\x00-\x1f\x7f]/.test(value);
}
function validRule(rule){return cleanWord(rule?.heard)&&cleanWord(rule?.term);}
function applyVocabulary(input,words){
  const map=new Map(words.filter(validRule).slice(0,100).map(w=>[w.heard.trim().toLowerCase(),w.term.trim()]));
  if(!map.size)return input;
  const alternatives=[...map.keys()].sort((a,b)=>b.length-a.length)
    .map(k=>k.replace(/[.*+?^$()|[\]\\]/g,'\\$&')).join('|');
  const pattern=new RegExp('(?<![\\p{L}\\p{N}_])(?:'+alternatives+')(?![\\p{L}\\p{N}_])','giu');
  return input.replace(pattern,word=>map.get(word.toLowerCase())??word);
}
function assistantAction(text){
  const key=text.trim().toLowerCase().replace(/[?.!]+$/,'').replace(/\s+/g,' ');
  return new Map([
    ['what needs me',['Review attention','ucli.assistant']],
    ['open reminders',['Open reminders','ucli.reminders']],
    ['open notes',['Open notes','ucli.notes']],
    ['show schedules',['Show schedules','ucli.schedules']],
    ['open inbox',['Open Inbox','ucli.inbox']],
    ['open agent',['Open Agent','ucli.chat']]
  ]).get(key);
}
module.exports={MAX_MS,MAX_WAV,LIMIT,gesture,normalizeWav,encodePCM,validRule,cleanWord,applyVocabulary,assistantAction};
