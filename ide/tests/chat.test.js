'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

// Load the production functions without mounting a browser or an Agent session.
const context={
  document:{body:{dataset:{view:'inspector'}},getElementById:()=>null},
  window:{addEventListener(){}},acquireVsCodeApi:()=>({postMessage(){}})
};
vm.runInNewContext(fs.readFileSync(require.resolve('../extension/media/chat.js'),'utf8'),context);
const parts=value=>structuredClone(context.replyParts(value));

test('chat only recognizes whole-line fences and preserves original code line endings',()=>{
  const value='Inline ``` is text.\r\n   ````c++ info\r\nx="```";\r\n```\r\n````\r\nDone';
  assert.deepEqual(parts(value),[
    {text:'Inline ``` is text.\r\n'},
    {text:'x="```";\r\n```\r\n',language:'c++',closed:true},
    {text:'Done'}
  ]);
  assert.deepEqual(parts('~~~python\nprint(1)\n~~~~\n```\n\n````'),
    [{text:'print(1)\n',language:'python',closed:true},{text:'\n',language:'Code',closed:true}]);
});

test('streamed fences include incomplete code with safe, bounded language labels',()=>{
  const source='```<img src=x>\n<b>literal</b>\n';
  assert.deepEqual(parts(source),[{language:'Code',text:'<b>literal</b>\n',closed:false}]);
  assert.deepEqual(parts(source+"``"),[{language:'Code',text:"<b>literal</b>\n``",closed:false}]);
  assert.deepEqual(parts(source+"```"),[{language:'Code',text:'<b>literal</b>\n',closed:true}]);
  assert.deepEqual(parts('```' + 'a'.repeat(25000)),[{language:'Code',text:'',closed:false}]);
  assert.equal(parts('`'.repeat(160000)+'js\u2028end')[0].language,'js');
  const flood='~~~\na\n~~~\n'.repeat(5000)+'tail';
  assert.ok(parts(flood).length<=130);
  assert.ok(parts(flood).at(-1).text.endsWith('tail'));
});

test('chat distinguishes unfinished, interrupted, empty and final answers',()=>{
  const status=(state,answer='text')=>context.replyStatus({state,answer});
  assert.match(status('running'),/so far/);
  assert.match(status('stop requested'),/unconfirmed/);
  for(const state of ['failed','unknown','interrupted'])assert.match(status(state),/Partial.*Review/);
  assert.match(status('finished',''),/No text/);
  assert.match(status('not sent',''),/not sent/);
  assert.equal(status('finished'),'');
});
