#!/usr/bin/env node
'use strict';

const {request, usage} = require('./control');
const args = process.argv.slice(2);
if (args.length === 1 && ['--help','-h'].includes(args[0])) {
  console.log(usage + '\nUse UCLI_IDE_SESSION instead of --session to target the same window repeatedly.');
} else {
  const file = args[0] === '--session' ? args.splice(0, 2)[1] : process.env.UCLI_IDE_SESSION;
  request(file, args).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    console.error('UCLI: ' + error.message);
    process.exitCode = 1;
  });
}
