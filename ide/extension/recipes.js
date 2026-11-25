'use strict';

const {randomUUID} = require('node:crypto');
const MAX_SAVED = 32, MAX_PANES = 64;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const controls = /[\x00-\x1f\x7f]/;

// Record a browser destination, never credentials, query parameters or fragments.
// A local dev route is useful on restore. Remote routes may embed private IDs.
function safeURL(value) {
  if (typeof value !== 'string' || value.length > 8192 || controls.test(value)) return 'about:blank';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'about:blank';
    const local = ['localhost', '[::1]'].includes(url.hostname) ||
      /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
    const result = url.origin + (local ? url.pathname : '/');
    return result.length <= 2048 ? result : 'about:blank';
  } catch { return 'about:blank'; }
}

function cleanName(value) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (!name || name.length > 80 || controls.test(value)) throw new Error('Use a layout name of 1–80 characters.');
  return name;
}

// Reject rooted paths, alternate streams, Windows aliases and traversal even if
// a saved layout came from a different OS. The opener also checks real paths.
function relativePath(value) {
  if (typeof value === 'string' && value.length <= 1024 && !controls.test(value)) {
    const parts = value.split(/[\\/]/);
    if (parts.every(part => part && !/[ .]$|[<>:"|?*]/.test(part) &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return parts.join('/');
  }
  throw new Error('Choose a path inside this project.');
}

function cleanPane(input, slots) {
  const pane = {kind:input?.kind};
  switch (pane.kind) {
    case 'file':
      pane.path = relativePath(input.path);
      if (input.line !== undefined) {
        if (!Number.isSafeInteger(input.line) || input.line < 1) throw new Error('Invalid file line.');
        pane.line = input.line;
      }
      break;
    case 'cli':
      pane.cwd = input.cwd === undefined || input.cwd === '.' ? '.' : relativePath(input.cwd);
      break;
    case 'web': pane.url = safeURL(input.url); break;
    case 'agent': case 'inspector': break;
    default: throw new Error('Unsupported pane in this layout.');
  }
  if (input.slot !== undefined) {
    if (typeof input.slot !== 'string' || !uuid.test(input.slot) || slots.has(input.slot.toLowerCase()))
      throw new Error('Each saved pane needs its own valid slot.');
    pane.slot = input.slot;
    slots.add(input.slot.toLowerCase());
  }
  return pane;
}

function index(value, count) {
  if (!Number.isInteger(value) || value < 0 || value >= Math.max(count, 1))
    throw new Error('Invalid active layout selection.');
  return value;
}

function cleanLayout(input) {
  if (!Array.isArray(input?.groups) || input.groups.length < 1 || input.groups.length > 9 ||
      ![0, 1].includes(input.orientation)) throw new Error('Use a flat layout with 1–9 editor groups.');
  const slots = new Set();
  let total = 0;
  const groups = Array.from(input.groups, group => {
    if (!Array.isArray(group?.panes) || !Number.isFinite(group.size) || group.size <= 0)
      throw new Error('Invalid editor group.');
    total += group.panes.length;
    if (total > MAX_PANES) throw new Error('A layout can include up to ' + MAX_PANES + ' panes.');
    return {size:group.size, active:index(group.active, group.panes.length),
      panes:Array.from(group.panes, pane => cleanPane(pane, slots))};
  });
  if (!total) throw new Error('Open at least one supported pane before saving.');
  return {orientation:input.orientation, activeGroup:index(input.activeGroup, groups.length), groups};
}

function createRecipes(context) {
  const store = context.workspaceState;
  const cache = new Map();
  let pending = Promise.resolve();
  function key(projectId) {
    if (typeof projectId !== 'string' || !/^[\w-]{1,128}$/.test(projectId))
      throw new Error('Select a local project before saving a layout.');
    return 'ucli.layouts.v1.' + projectId;
  }

  function read(projectId) {
    if (!projectId) return [];
    if (cache.has(projectId)) return cache.get(projectId);
    const rows = store.get(key(projectId), []);
    const clean = [];
    // Revalidate on restart. Never expose a damaged row or let it redirect
    // a valid layout to a different project.
    if (Array.isArray(rows)) for (const row of rows.slice(0, MAX_SAVED + 1)) {
      if (row?.projectId !== projectId || typeof row.id !== 'string' ||
          (row.id !== 'last' && !uuid.test(row.id)) || clean.some(r => r.id === row.id)) continue;
      try {
        const updatedAt = new Date(row.updatedAt).toISOString();
        if (updatedAt !== row.updatedAt) continue;
        clean.push({id:row.id, name:cleanName(row.name), projectId, updatedAt, layout:cleanLayout(row.layout)});
      } catch { /* Omit this invalid row. Other layouts remain available. */ }
    }
    cache.set(projectId, clean);
    return clean;
  }

  // Build the next version only after previous writes settle. The input was
  // already projected onto the safe schema before yielding to the queue.
  function change(projectId, transform) {
    const operation = pending.then(async () => {
      const storageKey = key(projectId);
      const {rows, entry} = transform(read(projectId));
      await store.update(storageKey, structuredClone(rows));
      cache.set(projectId, rows);
      return structuredClone(entry);
    });
    pending = operation.catch(() => {});
    return operation;
  }

  async function checkpoint(projectId, input) {
    const layout = cleanLayout(input);
    return change(projectId, current => {
      const entry = {id:'last', name:'Last workspace', projectId, updatedAt:new Date().toISOString(), layout};
      return {entry, rows:[entry, ...current.filter(r => r.id !== 'last')]};
    });
  }

  async function save(projectId, label, input, {replace = false} = {}) {
    const name = cleanName(label);
    const layout = cleanLayout(input);
    return change(projectId, current => {
      const named = current.filter(r => r.id !== 'last');
      const existing = named.find(r => r.name.toLowerCase() === name.toLowerCase());
      if (existing && replace !== true) {
        const error = new Error('A layout with this name already exists in this project.');
        error.code = 'EXISTS';
        throw error;
      }
      if (!existing && named.length >= MAX_SAVED)
        throw new Error('This project has 32 saved layouts. Remove one or replace an existing layout.');
      const entry = {id:existing?.id || randomUUID(), name, projectId, updatedAt:new Date().toISOString(), layout};
      return {entry, rows:[entry, ...current.filter(r => r !== existing)]};
    });
  }

  function remove(projectId, id) {
    return change(projectId, current => {
      const entry = current.find(r => r.id === id);
      if (!entry) throw new Error('This saved layout is no longer available in this project.');
      return {entry, rows:current.filter(r => r !== entry)};
    });
  }

  const get = (projectId, id) => structuredClone(read(projectId).find(r => r.id === id));
  return {
    list:projectId => structuredClone(read(projectId).filter(r => r.id !== 'last')),
    latest:projectId => get(projectId, 'last'), get, checkpoint, save, remove
  };
}

module.exports = {createRecipes, safeURL};
