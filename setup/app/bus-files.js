'use strict';
// The bus's own program folder. Everything that setup puts there is on one list, and only what is on that list is ever removed.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const LIST = 'setup-files.json';
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out); else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}
function readList(busDir) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(busDir, LIST), 'utf8'));
    return list?.product === 'portable-ai-bus' && list.files ? list : null;
  } catch { return null; }
}

/** Why the bus can't go into this folder, or '' if it can. Changes nothing. */
function folderProblem(busDir) {
  const text = String(busDir ?? '').trim();
  if (!/^[a-z]:\\[^\\]/i.test(text) || /[<>"|?*\0]/.test(text) || text.slice(2).includes(':')) return 'Type a folder on a drive of this computer, for example C:\\Portable AI Bus.';
  if (/[. ](\\|$)/.test(text.replace(/\\+$/, '')) || /\\(con|prn|aux|nul|com\d|lpt\d)(\.|\\|$)/i.test(text)) return 'Windows can\'t use this folder name. Choose another one.';
  if (text.length > 120) return 'This folder\'s path is too long. Choose a shorter one.';
  if (!fs.existsSync(text.slice(0, 3))) return `There is no drive ${text.slice(0, 2)} on this computer.`;
  const windows = path.resolve(process.env.SystemRoot ?? 'C:\\Windows').toLowerCase(), full = path.resolve(text).toLowerCase();
  if (full === windows || full.startsWith(windows + '\\')) return 'This folder belongs to Windows. Choose another one.';
  const stat = fs.statSync(text, { throwIfNoEntry: false });
  if (!stat) return '';
  if (!stat.isDirectory()) return 'This is a file, not a folder. Choose another one.';
  if (readList(text)) return '';
  if (fs.existsSync(path.join(text, '.git'))) return 'This folder is a Git project. Choose an empty folder for the bus itself.';
  return fs.readdirSync(text).length ? 'This folder already holds other files. Choose an empty or new folder.' : '';
}

/** Copies the packed bus into its folder. All new files first get other names, so that a full disk leaves the old version whole. */
function installBus(payload, busDir, version) {
  const problem = folderProblem(busDir);
  if (problem) throw new Error(problem);
  const names = walk(payload), before = readList(busDir), ready = [], list = {};
  const write = (files) => fs.writeFileSync(path.join(busDir, LIST), JSON.stringify({ product: 'portable-ai-bus', version, files }, null, 1));
  try {
    for (const rel of names) {
      const to = path.join(busDir, rel), tmp = `${to}.setup-new`;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      ready.push([tmp, to]);
      fs.copyFileSync(path.join(payload, rel), tmp);
      list[rel] = hash(path.join(payload, rel));
      if (hash(tmp) !== list[rel]) throw new Error(`The copy of ${rel} is damaged.`);
    }
    // The list first: whatever happens from here on, every file has an owner.
    write({ ...(before?.files ?? {}), ...list });
  } catch (error) {
    for (const [tmp] of ready) fs.rmSync(tmp, { force: true });
    if (!before) prune(busDir);
    throw error.code === 'ENOSPC' ? new Error('The drive is full. Nothing was changed.') : error;
  }
  for (const [tmp, to] of ready) fs.renameSync(tmp, to);
  for (const rel of Object.keys(before?.files ?? {})) if (!list[rel]) removeOne(busDir, rel);
  write(list);
  return { files: names.length };
}

function removeOne(busDir, rel) {
  const base = path.resolve(busDir), full = path.resolve(base, rel), inside = path.relative(base, full);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return;
  // A folder that was turned into a link leads somewhere else, so nothing behind it is touched.
  for (let dir = path.dirname(full); dir.length > base.length; dir = path.dirname(dir)) if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  fs.rmSync(full, { force: true });
}
/** Takes away empty folders from the inside out. A folder with anything in it stays. */
function prune(dir) {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) prune(path.join(dir, entry.name));
  try { fs.rmdirSync(dir); } catch { /* not empty */ }
}
/** Removes what is on the list. Returns what was left because somebody else put it there. */
function removeBus(busDir) {
  const list = readList(busDir);
  if (!list) throw new Error('This folder has no list of the bus\'s files, so nothing was removed.');
  for (const rel of Object.keys(list.files)) removeOne(busDir, rel);
  fs.rmSync(path.join(busDir, LIST), { force: true });
  prune(busDir);
  return { left: fs.existsSync(busDir) ? walk(busDir).filter((file) => !file.startsWith('Setup/')) : [] };
}
const busVersion = (busDir) => readList(busDir)?.version ?? null;

module.exports = { folderProblem, installBus, removeBus, busVersion, readList, walk, hash };
