'use strict';
const {sourceLabels}=require('./assistant-store');

// The retained briefing is the only source of text. Validate its numbered
// rows against its saved coverage and refs before assigning any line links.
// Older or ambiguous snapshots remain readable as full briefings.
function offlineDigest(run){
  if(typeof run?.id!=='string'||!run.id||typeof run.text!=='string'||!Array.isArray(run.refs)||
    (run.instructions!==undefined&&typeof run.instructions!=='string')||
    !run.sources?.length||!Array.isArray(run.sources)||!Array.isArray(run.coverage)||
    run.coverage.length!==run.sources.length||new Set(run.sources).size!==run.sources.length)return;
  const lines=run.text.split('\n');
  if(!lines[0]||!lines[1]||lines[0].length>320||/[\r\u2028\u2029]/.test(run.text))return;
  const output=['Offline digest · '+lines[0],'Saved run · '+run.id];
  const entries=[];
  let line=2,index=0;
  if(run.instructions){
    for(const expected of ['', 'Instructions for review',...run.instructions.split('\n')])
      if(lines[line++]!==expected)return;
    output.push('Review instructions appear in the full briefing.');
  }
  const skipped=Object.keys(sourceLabels).filter(key=>!run.sources.includes(key));
  if(skipped.length)output.push('Not selected · '+skipped.map(key=>sourceLabels[key]).join(', '));
  for(const [i,coverage] of run.coverage.entries()){
    const {key,count,shown}=coverage||{};
    if(key!==run.sources[i]||!Object.hasOwn(sourceLabels,key)||!Number.isSafeInteger(count)||
      count<0||shown!==Math.min(count,8))return;
    const label=sourceLabels[key];
    if(lines[line++]!==''||lines[line++]!==label+' ('+count+')')return;
    const included=Math.min(shown,2);
    const status=[label,count?included+' of '+count+' shown':'No matching items'];
    if(shown>included)status.push((shown-included)+' omitted here');
    if(count>shown)status.push((count-shown)+' missing from saved briefing');
    const excerpts=[];
    let clipped=0,shortened=0;
    for(let n=1;n<=shown;n++){
      const raw=lines[line],prefix=n+'. ',ref=run.refs[index++];
      if(!raw?.startsWith(prefix)||!ref)return;
      if(key==='activity'?ref.kind!=='alert'||!ref.ref?.id:ref.kind!=='item'||!ref.id)return;
      const body=raw.slice(prefix.length);
      if(!body||body.length>241||body.length===241&&!body.endsWith('…'))return;
      if(body.length===241)clipped++;
      if(n<=included){
        const citation='['+label+' '+n+']';
        const excerpt=body.length>140?body.slice(0,140).replace(/[\uD800-\uDBFF]$/,'')+'…':body;
        if(excerpt!==body)shortened++;
        entries.push({citation,line,raw,excerpt,ref});
        excerpts.push(citation+' '+excerpt);
      }
      line++;
    }
    if(shortened)status.push(shortened+' shortened here');
    if(clipped)status.push(clipped+' shortened in saved briefing');
    if(count>shown&&lines[line++]!=='… and '+(count-shown)+' more')return;
    output.push('',status.join(' · '),...excerpts);
  }
  if(line!==lines.length||index!==run.refs.length)return;
  return {entries,text:output.join('\n')};
}
module.exports={offlineDigest};
