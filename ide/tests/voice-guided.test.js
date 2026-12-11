'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {guidedPrompt}=require('../extension/voice-guided');
const {LIMIT}=require('../extension/voice-core');
const ready=()=>{};
const ask=(...answers)=>({showInputBox(options){
  assert.equal(options.validateInput('a'.repeat(1000)),undefined);
  assert.ok(options.validateInput('a'.repeat(1001)));
  return answers.shift();
}});

test('guided Promptify uses only the selected transcript and explicit answers',async()=>{
  assert.equal(await guidedPrompt(ask('  a diff  ',' ','check <root>'),'Um, fix /path',ready),
    'fix /path\n\nOutcome\na diff\n\nAssumptions to verify\ncheck <root>');
  assert.equal(await guidedPrompt(ask('a diff',undefined),'first',ready),undefined);
});
test('guided Promptify rejects a changed target and oversized proposals',async()=>{
  let changed=false;
  await assert.rejects(guidedPrompt({showInputBox(){changed=true;return 'new';}},'old',()=>{
    if(changed)throw new Error('replaced');
  }),/replaced/);
  await assert.rejects(guidedPrompt(ask('extra','',''),'x'.repeat(LIMIT),ready),/too long/);
});
