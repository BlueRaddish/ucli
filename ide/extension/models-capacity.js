'use strict';

// One advisory slot per Codex account in this local editor profile. A process
// exit tells us the local owner is gone. It says nothing about remote work.
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');

const HELD = 'Reserved by another UCLI turn';
const STALE = 'Recheck usage after the last UCLI turn';
const UNAVAILABLE = 'Unable to verify UCLI capacity';
const noop = ()=>{};

function stat(file) {
  try { return fs.lstatSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function check(value) {
  if (!value) throw new Error(UNAVAILABLE);
}

function localFolder(folder) {
  check(stat(folder)?.isDirectory());
  check(path.relative(folder,fs.realpathSync(folder)) === '');
}

function paths(root,route,create) {
  check(typeof root === 'string' && path.isAbsolute(root) &&
    !/^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(root) && !root.split(/[\\/]/).includes('..') &&
    !root.slice(path.parse(root).root.length).includes(':'));
  check(typeof route.digest === 'string' && /^[0-9a-f]{64}$/i.test(route.digest));
  const base = path.resolve(root);
  check(base !== path.parse(base).root);
  const dir = path.join(base,'codex-capacity-v1');
  for (const folder of [base,dir]) {
    if (!stat(folder)) {
      // Check before recursive creation so a missing storage folder below a
      // redirected parent can't cause a write outside the editor profile.
      let parent = path.dirname(folder);
      while (!stat(parent)) {
        check(parent !== path.dirname(parent));
        parent = path.dirname(parent);
      }
      localFolder(parent);
      if (!create) return;
      fs.mkdirSync(folder,{recursive:true,mode:0o700});
    }
    localFolder(folder);
  }
  const pool = path.join(dir,route.digest.toLowerCase());
  return {dir,slot:pool+'.lock',last:pool+'.last'};
}

function regular(info) {
  check(info?.isFile() && info.nlink === 1 && info.size <= 4096);
}

function previous(last) {
  const info = stat(last);
  if (!info) return;
  regular(info);
  const data = fs.readFileSync(last,'utf8');
  check(/^(?:[1-9]\d{12}\n)+$/.test(data));
  return Math.max(...data.trim().split('\n').map(Number));
}

function removeEmpty(slot) {
  try { fs.rmdirSync(slot); }
  catch (error) {
    // Another host may already have removed or replaced the empty directory.
    if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code)) throw error;
  }
}

function finish(files,marker) {
  const {slot,last} = files;
  localFolder(slot);
  const owner = stat(marker);
  regular(owner);
  if (owner.size) previous(marker); // a previous release may have been interrupted
  const prior = previous(last);
  // Open only the exact existing nonce. Multiple crash observers may append
  // stamps. Only one can move that file, and none can remove a successor.
  const fd = fs.openSync(marker,fs.constants.O_APPEND | fs.constants.O_WRONLY |
    (fs.constants.O_NOFOLLOW || 0));
  try {
    regular(fs.fstatSync(fd));
    const stamp = Math.max(prior || 0,Date.now())+'\n';
    check(fs.writeSync(fd,stamp) === stamp.length);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(marker,last);
  removeEmpty(slot);
}

function reading(route,last) {
  const time = previous(last);
  if (time && (!Number.isSafeInteger(route.checkedAt) || route.checkedAt <= time || route.checkedAt > Date.now()))
    return STALE;
  return '';
}

function inspect(files,route) {
  const {slot,last} = files;
  const folder = stat(slot);
  if (folder) {
    check(folder.isDirectory());
    const entries = fs.readdirSync(slot);
    if (entries.length) {
      const match = /^([1-9]\d{0,9})-[a-f0-9]{32}$/.exec(entries[0]);
      check(entries.length === 1 && match && Number(match[1]) <= 2147483647);
      const marker = path.join(slot,entries[0]);
      regular(stat(marker));
      try { process.kill(Number(match[1]),0); }
      catch (error) {
        if (error.code !== 'ESRCH') return HELD;
        finish(files,marker);
        return STALE;
      }
      return HELD;
    }
    // An owner exited between publishing its release and removing the shell.
    check(previous(last));
    removeEmpty(slot);
  }
  return reading(route,last);
}

function acquire(files,route) {
  const {dir,slot,last} = files;
  const owner = process.pid+'-'+randomBytes(16).toString('hex');
  const pending = path.join(dir,owner+'.pending');
  const marker = path.join(slot,owner);
  fs.mkdirSync(pending,{mode:0o700});
  try {
    fs.writeFileSync(path.join(pending,owner),'',{flag:'wx',mode:0o600});
    // Rename can replace an empty directory on POSIX, never an occupied one.
    fs.renameSync(pending,slot);
  } catch (error) {
    fs.rmSync(path.join(pending,owner),{force:true});
    fs.rmdirSync(pending);
    if (['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(error.code) && stat(slot)) throw new Error(HELD);
    throw error;
  }
  // A different host could have acquired AND released since inspect().
  try {
    if (reading(route,last)) throw new Error(STALE);
  } catch (error) {
    fs.unlinkSync(marker);
    removeEmpty(slot);
    throw error;
  }
  let done = false;
  return ()=>{
    if (done) return;
    try { finish(files,marker); done = true; }
    catch { throw new Error(UNAVAILABLE); }
  };
}

function createCapacity(root) {
  function reason(route) {
    if (route?.provider !== 'codex') return '';
    try {
      const files = paths(root,route,false);
      return files ? inspect(files,route) : '';
    } catch { return UNAVAILABLE; }
  }
  function reserve(route) {
    if (route?.provider !== 'codex') return noop;
    try {
      const files = paths(root,route,true);
      const issue = inspect(files,route);
      if (issue) throw new Error(issue);
      return acquire(files,route);
    } catch (error) {
      throw new Error([HELD,STALE].includes(error.message) ? error.message : UNAVAILABLE);
    }
  }
  return {reserve,reason};
}

module.exports = {createCapacity,HELD,STALE,UNAVAILABLE};
