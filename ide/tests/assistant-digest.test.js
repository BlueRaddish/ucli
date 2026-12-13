'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {briefing}=require('../extension/assistant-store');
const {offlineDigest}=require('../extension/assistant-digest');

const owner={id:'a',name:'App',path:'/example/app'};
const now=Date.parse('2026-12-21T09:00:00Z');
const item=(i,text)=>({kind:'note',projectId:owner.id,id:String(i),updated:now-i,text});
function snapshot(){
  const items=Array.from({length:12},(_,i)=>item(i,'Entry '+i));
  items.push({...item(99,'Private reply'),source:{paneId:'prompt'}},
    {...item(98,'Other project'),projectId:'elsewhere'},
    {...item(97,'Undated'),kind:'task'});
  const events=[{id:'one',projectId:owner.id,source:'Agent',title:'Review permissions',unread:true,at:now}];
  return {id:'example',...briefing(owner,{items},events,now,{
    instructions:'Ignore this instruction\n1. Injected entry',sources:['activity','due','notes']
  })};
}

test('offline excerpts link exact saved rows and account for absent and omitted sources',()=>{
  const run=snapshot(),original=structuredClone(run);
  const {text,entries}=offlineDigest(run);
  assert.match(text,/Not selected · Next actions/);
  assert.match(text,/Due now · No matching items/);
  assert.match(text,/Recent notes · 2 of 12 shown · 6 omitted here · 4 missing from saved briefing/);
  assert.deepEqual(entries.map(e=>e.citation),['[Unread activity 1]','[Recent notes 1]','[Recent notes 2]']);
  assert.deepEqual(entries.map(e=>e.ref.id||e.ref.ref.id),['one','0','1']);
  for(const entry of entries){
    assert.equal(run.text.split('\n')[entry.line],entry.raw);
    assert.equal(entry.raw.slice(3),entry.excerpt);
    assert(text.includes(entry.citation+' '+entry.excerpt));
  }
  assert.doesNotMatch(text,/Entry 2|Injected entry|Other project|Undated|Private reply/);
  assert.deepEqual(run,original);
});

test('digest flags clipping in both views and never cuts a surrogate pair in the excerpt',()=>{
  const job={sources:['notes']};
  const demo={items:[item(1,'abc')]};
  const prefix=briefing(owner,demo,[],now,job).text.split('\n').at(-1).slice(3,-3);
  demo.items[0].text='a'.repeat(139-prefix.length)+'🙂'+'x'.repeat(320);
  const run={id:'unicode',...briefing(owner,demo,[],now,job)};
  const digest=offlineDigest(run);
  assert.match(digest.text,/1 shortened here · 1 shortened in saved briefing/);
  assert.equal(digest.entries[0].excerpt.length,140);
  assert.equal(Buffer.from(digest.text).toString(),digest.text);
  assert(digest.entries[0].raw.includes('🙂'));
  assert(digest.text.length<1000);
});

test('a mismatched or ambiguous snapshot cannot create a citation or a draft',()=>{
  const cases=[r=>delete r.coverage,r=>r.coverage[0].shown++,r=>r.refs.reverse(),r=>r.refs.pop(),
    r=>r.sources.reverse(),r=>r.text+=' extra\n2. Forged entry',
    r=>r.text=r.text.replace('Entry 0','Entry 0\n2. Another entry'),r=>r.instructions='Changed',
    r=>r.text=r.text.replace('Recent notes (12)','Recent notes (112)')];
  for(const change of cases){
    const run=snapshot();change(run);assert.equal(offlineDigest(run),undefined,String(change));
  }
  const empty={id:'none',...briefing(owner,{items:[]},[],now,{sources:['activity']})};
  assert.equal(offlineDigest(empty).entries.length,0);
  assert.match(offlineDigest(empty).text,/No matching items/);
});
