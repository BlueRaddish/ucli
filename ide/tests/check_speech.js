'use strict';
// Optional Windows integration. No speaker output or microphone access.
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {normalizeWav}=require('../extension/voice-core');
const {transcribe}=require('../extension/voice-windows');
function powershell(program,input){
  const result=spawnSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',program],
    {input,windowsHide:true,maxBuffer:2048*1024,timeout:40000});
  if(result.error)throw result.error;
  assert.equal(result.status,0,result.stderr.toString().slice(0,450));
  return result.stdout;
}
const raw=powershell(String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$s=[System.Speech.Synthesis.SpeechSynthesizer]::new()
$stream=[IO.MemoryStream]::new()
try {
  $s.SetOutputToWaveStream($stream)
  $s.Rate=-1
  $s.Speak('Good morning. This is a test. Open the project and review the results.')
  $s.SetOutputToNull()
  $stream.Position=0
  $stream.CopyTo([Console]::OpenStandardOutput())
} finally { $s.Dispose();$stream.Dispose() }
`);
const wave=normalizeWav(raw);
const results=powershell(transcribe,wave).toString('utf8').split(/\r?\n/).filter(line=>line.startsWith('TEXT '))
  .map(line=>Buffer.from(line.slice(5),'base64').toString('utf8')).join(' ');
console.log('Windows offline recognition from generated speech:',results);
assert.match(results,/morning|project|results|test/i);
if(process.argv.includes('--fixture')){
  const folder=path.resolve(__dirname,'../../.build/ide');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'generated-qa-speech.wav'),wave);
}
if(process.argv.includes('--acceptance')){
  const live=powershell(require('../extension/voice-windows').liveFixture,wave).toString('utf8').trim().split(/\r?\n/);
  assert.equal(live[0],'READY');
  assert(live.some(line=>line.startsWith('PART ')));
  assert(live.at(-1).startsWith('TEXT '));
  const phrase=Buffer.from(live.at(-1).slice(5),'base64').toString('utf8');
  assert.match(phrase,/morning|test/i);
  console.log('PASS · Windows live captions and final phrase from generated audio');
  require('./voice-windows-check').verify({powershell,wave,transcribe}).catch(error=>{
    console.error(error);process.exitCode=1;
  });
}
