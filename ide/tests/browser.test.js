'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const http=require('node:http'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {start,installed,address}=require('../extension/browser-engine');
const {parse}=require('../extension/control');
test('browser target rejects credentials, cross-origin destinations and arbitrary evaluation',()=>{
  for(const url of ['file:///tmp/test','https://me:secret@example.org','javascript:alert(1)','https://elsewhere.example'])
    assert.throws(()=>address(url,'https://example.org'));
  assert.throws(()=>parse(['evaluate','pane','run()']));
});
test('two fresh browser profiles, bounded capture and single-use element review',{skip:!installed(),timeout:55000},async t=>{
  const server=http.createServer((req,res)=>{
    res.writeHead(200,{'content-type':'text/html'});
    res.end('<title>Fixture</title><h1>Start</h1><input placeholder="Query"><button onclick="document.cookie=\'a=b\';document.querySelector(\'h1\').textContent=document.querySelector(\'input\').value">Apply</button><input type="password" value="secret"><script>console.error("demo");if(document.cookie)document.title="Cookie"</script>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ucli-browser-')),url='http://127.0.0.1:'+server.address().port;
  const engines=[],exits=[];
  t.after(async()=>{
    for(const engine of engines)engine.close();
    await Promise.race([Promise.all(exits),new Promise(r=>setTimeout(r,2500).unref())]);
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    for(let retry=0;;retry++){
      await new Promise(r=>setTimeout(r,500));
      try{await fs.promises.rm(root,{recursive:true,force:true});break;}
      catch(e){if(retry>=10||!['EPERM','EBUSY','ENOTEMPTY'].includes(e.code))throw e;}
    }
  });
  async function open(name){
    let exit;
    exits.push(new Promise(r=>{exit=r;}));
    const engine=await start(path.join(root,name),url,exit);
    engines.push(engine);return engine;
  }
  const first=await open('work');
  let shot=await first.capture();
  assert.ok(shot.image.length>200);assert.deepEqual(shot.errors,['demo']);
  assert.equal(shot.elements.length,3);
  await assert.rejects(first.apply(shot.id,'click',2,'',()=>false),/expired/);
  await first.apply(shot.id,'fill',1,'New title');
  await assert.rejects(first.apply(shot.id,'click',2),/expired/);
  shot=await first.capture();
  assert.ok(!JSON.stringify(shot.elements).includes('New title'));
  await first.apply(shot.id,'click',2);
  assert.equal((await first.capture()).elements[0].label,'New title');
  await first.apply((await first.capture()).id,'navigate',0,url+'/next');
  assert.equal((await first.capture()).title,'Cookie');
  const second=await open('personal');
  assert.equal((await second.capture()).title,'Fixture');
});

test('control only admits narrow reviewed browser requests',()=>{
  const token='01234567-0123-0123-0123-012345678901';
  assert.deepEqual(parse(['page','pane']),{action:'page',id:'pane'});
  assert.equal(parse(['fill','pane',token,'2','abc']).text,'abc');
  assert.throws(()=>parse(['click','pane',token,'99']));
  assert.throws(()=>parse(['click','pane','missing','2']));
  assert.throws(()=>parse(['fill','pane',token,'1','x'.repeat(513)]));
});
