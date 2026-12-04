'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const models=require('../extension/models-ollama');
test('local catalog, effort, stream, rejected tools and interruptions against a disposable server',async t=>{
  const route={name:'fixture',limit:8,effort:'low'};
  const messages=[{role:'user',content:'hello'}];
  let mode='ok',requestBody;
  const item={name:route.name,digest:'f'.repeat(64),size:500};
  const row=(content,done=false)=>({model:route.name,done,message:{role:'assistant',content}});
  const server=http.createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const routes={'/api/version':{version:'1.0.0'},'/api/status':{cloud:{disabled:mode!=='cloud'}},
      '/api/tags':{models:[item,{...item,name:'other-cloud'},{...item,name:'hidden',remote_host:'test'}]},
      '/api/show':{capabilities:['completion'],thinking:{values:['low','bad effort']}}};
    if(req.url!=='/api/chat')return res.end(JSON.stringify(routes[req.url]));
    requestBody=JSON.parse(body);
    const first=JSON.stringify(row('A'));
    res.write(first.slice(0,12));res.write(first.slice(12)+'\n');
    if(mode==='abort')return;
    if(mode==='partial')return res.end();
    if(mode==='tool')return res.end(JSON.stringify({...row('B'),message:{role:'assistant',content:'ignored',tool_calls:[{}]}}));
    res.end(JSON.stringify({...row('B',true),eval_count:2,prompt_eval_count:1,done_reason:'stop'}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const original=http.request;
  t.mock.method(http,'request',(options,callback)=>{
    assert.equal(options.host,'127.0.0.1');assert.equal(options.port,11434);
    return original({...options,port:server.address().port},callback);
  });
  const {items,excluded}=await models.catalog();
  assert.deepEqual(items,[item]);assert.equal(excluded,2);
  assert.deepEqual((await models.inspect(item)).efforts,['low']);
  mode='cloud';await assert.rejects(models.catalog(),/cloud disabled/);
  let output;
  async function chat(next){
    mode=next;output='';
    const controller=new AbortController();
    return models.stream(route,messages,controller.signal,piece=>{
      output+=piece;
      if(mode==='abort')controller.abort();
    });
  }
  assert.deepEqual(await chat('ok'),{input:1,output:2,reason:'stop'});
  assert.equal(output,'AB');assert.deepEqual(requestBody.messages,messages);
  assert.equal(requestBody.options.num_predict,8);assert.equal(requestBody.think,'low');
  await assert.rejects(chat('tool'),/No tools/);assert.equal(output,'A');
  await assert.rejects(chat('partial'),/before a final response/);
  await assert.rejects(chat('abort'));assert.equal(output,'A');
});
