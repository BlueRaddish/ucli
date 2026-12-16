'use strict';
const {sourceLabels}=require('./assistant-store');

// A section is a small corpus of saved rows. BM25 uses only local term
// counts. Equal scores retain the original section order and citations.
const words=value=>value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)||[];
function validTopic(value){
  return typeof value==='string'&&value.length<=120&&!/[\p{C}\u2028\u2029]/u.test(value)&&words(value).length>0;
}
function ranked(rows,topic){
  if(!rows.length)return [];
  const docs=rows.map(row=>words(row.body)),terms=[...new Set(words(topic))];
  const avg=docs.reduce((sum,doc)=>sum+doc.length,0)/docs.length||1;
  const idf=terms.map(term=>{
    const n=docs.filter(doc=>doc.includes(term)).length;
    return Math.log(1+(docs.length-n+.5)/(n+.5));
  });
  const score=doc=>terms.reduce((sum,term,i)=>{
    const tf=doc.filter(word=>word===term).length;
    return sum+idf[i]*tf*2.2/(tf+1.2*(.25+.75*doc.length/avg));
  },0);
  return rows.map((row,i)=>({row,score:score(docs[i])})).filter(item=>item.score>0)
    .sort((a,b)=>b.score-a.score||a.row.line-b.row.line).slice(0,2).map(item=>item.row);
}

// The retained briefing is the only source of text. Validate its numbered
// rows against its saved coverage and refs before assigning any line links.
// Older or ambiguous snapshots remain readable as full briefings.
function offlineDigest(run,topic){
  const focused=topic!==undefined;
  if(focused&&!validTopic(topic))return;
  if(typeof run?.id!=='string'||!run.id||typeof run.text!=='string'||!Array.isArray(run.refs)||
    (run.instructions!==undefined&&typeof run.instructions!=='string')||
    !run.sources?.length||!Array.isArray(run.sources)||!Array.isArray(run.coverage)||
    run.coverage.length!==run.sources.length||new Set(run.sources).size!==run.sources.length)return;
  const lines=run.text.split('\n');
  if(!lines[0]||!lines[1]||lines[0].length>320||/[\r\u2028\u2029]/.test(run.text))return;
  const output=['Offline digest · '+lines[0],'Saved run · '+run.id];
  if(focused)output.push('Local BM25 · Topic · '+topic);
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
    const rows=[];
    let clipped=0,shortened=0;
    for(let n=1;n<=shown;n++){
      const raw=lines[line],prefix=n+'. ',ref=run.refs[index++];
      if(!raw?.startsWith(prefix)||!ref)return;
      if(key==='activity'?ref.kind!=='alert'||!ref.ref?.id:ref.kind!=='item'||!ref.id)return;
      const body=raw.slice(prefix.length);
      if(!body||body.length>241||body.length===241&&!body.endsWith('…'))return;
      if(body.length===241)clipped++;
      rows.push({citation:'['+label+' '+n+']',line,raw,body,ref});
      line++;
    }
    const selected=focused?ranked(rows,topic):rows.slice(0,2);
    const included=selected.length;
    const status=[label,count?included+' of '+count+' shown':'No matching items'];
    if(focused&&shown&&!included)status.push('No topic matches in the saved entries');
    if(shown>included)status.push((shown-included)+' omitted here');
    if(count>shown)status.push((count-shown)+' missing from saved briefing');
    const excerpts=[];
    for(const {citation,line,raw,body,ref} of selected){
      // Keep even late matches visible in the topic view.
      const excerpt=!focused&&body.length>140?body.slice(0,140).replace(/[\uD800-\uDBFF]$/,'')+'…':body;
      if(excerpt!==body)shortened++;
      entries.push({citation,line,raw,excerpt,ref});
      excerpts.push(citation+' '+excerpt);
    }
    if(shortened)status.push(shortened+' shortened here');
    if(clipped)status.push(clipped+' shortened in saved briefing');
    if(count>shown&&lines[line++]!=='… and '+(count-shown)+' more')return;
    output.push('',status.join(' · '),...excerpts);
  }
  if(line!==lines.length||index!==run.refs.length)return;
  return {entries,text:output.join('\n'),...(focused?{topic}:{})};
}
module.exports={offlineDigest,validTopic};
