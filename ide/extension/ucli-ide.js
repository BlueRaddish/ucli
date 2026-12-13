#!/usr/bin/env node
'use strict';

const {request, usage, operations, reviews} = require('./control');
const args = process.argv.slice(2);
if(args[0]==='complete' && args.length<=2){
  for(const name of operations)if(name.startsWith(args[1]||''))console.log(name);
} else if(args[0]==='complete' && args[1]==='review' && args.length===3){
  for(const name of Object.keys(reviews))if(name.startsWith(args[2]))console.log(name);
} else if (args.length === 1 && ['--help','-h'].includes(args[0])) {
  console.log(usage + '\nReview sections: '+Object.keys(reviews).join(', ')+
    '\nUse workspaces to find the active project ID. A review requires confirmation in that IDE window. It only requests a screen.'+
    '\nUse complete review <prefix> for section names.\nUse UCLI_IDE_SESSION instead of --session to target the same window repeatedly. Use complete [prefix] to list commands without connecting.');
} else {
  const file = args[0] === '--session' ? args.splice(0, 2)[1] : process.env.UCLI_IDE_SESSION;
  async function run() {
    if (args[0] !== 'watch') return console.log(JSON.stringify(await request(file,args),null,2));
    const seen=new Set();
    for (;;) {
      const result=await request(file,['events',...args.slice(1)]);
      for(const event of result.events.slice().reverse()){
        if(!seen.has(event.id))console.log(JSON.stringify(event));
        seen.add(event.id);
      }
      if(result.closed)return;
      if(seen.size>1000)for(const id of [...seen].slice(0,500))seen.delete(id);
      await new Promise(resolve=>setTimeout(resolve,1500));
    }
  }
  run().catch(error => {
    console.error('UCLI: ' + error.message);
    process.exitCode = 1;
  });
}
