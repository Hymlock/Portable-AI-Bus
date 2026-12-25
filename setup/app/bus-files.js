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

const isLink = (file) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink());
/** The full path of a listed file, or null if it would lead out of the bus's folder, also through a folder that was turned into a link. */
function inside(busDir, rel) {
  const base = path.resolve(busDir), full = path.resolve(base, rel), way = path.relative(base, full);
  if (!way || way.startsWith('..') || path.isAbsolute(way)) return null;
  for (let dir = full; dir.length > base.length; dir = path.dirname(dir)) if (isLink(dir)) return null;
  return full;
}
// During an update a file may have its old or its new content, so the list can hold both.
const listed = (list, rel) => [list?.files[rel] ?? []].flat();
const untouched = (list, rel, full) => fs.lstatSync(full, { throwIfNoEntry: false })?.isFile() && listed(list, rel).includes(hash(full));

/**
 * Puts the packed files into the bus's folder. sources: [[folder, 'prefix/']], keep: a prefix whose files stay as they are.
 * Everything is copied and compared first. Then the files change places, and if one of them can't, all of them go back.
 * A file that the user changed or put there is moved to "Kept files", never overwritten.
 */
function installBus(sources, busDir, version, keep = '') {
  const problem = folderProblem(busDir);
  if (problem) throw new Error(problem);
  if (isLink(busDir)) throw new Error('This folder is a link to another place. Choose the real folder.');
  const before = readList(busDir), names = sources.flatMap(([dir, prefix]) => walk(dir).map((rel) => [prefix + rel, path.join(dir, rel)]));
  const made = !fs.existsSync(busDir), next = {}, moved = [], kept = [];
  fs.mkdirSync(busDir, { recursive: true });
  const work = fs.mkdtempSync(path.join(busDir, 'setup-work-')), fresh = path.join(work, 'new'), old = path.join(work, 'old');
  const write = (files, v = version) => { const tmp = path.join(work, LIST); fs.writeFileSync(tmp, JSON.stringify({ product: 'portable-ai-bus', version: v, files }, null, 1)); fs.renameSync(tmp, path.join(busDir, LIST)); };
  const move = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); moved.push([from, to]); };
  try {
    for (const [rel, from] of names) {
      if (!inside(busDir, rel)) throw new Error(`${rel} would lead out of this folder, because a part of the way is a link.`);
      const to = path.join(fresh, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      next[rel] = hash(from);
      if (hash(to) !== next[rel]) throw new Error(`The copy of ${rel} is damaged.`);
    }
    if (before && keep) for (const rel of Object.keys(before.files)) if (rel.startsWith(keep) && !next[rel]) next[rel] = before.files[rel];
    // Written first, so that every file has an owner even if the computer goes off in the next moment.
    if (before) write(Object.fromEntries([...new Set([...Object.keys(before.files), ...Object.keys(next)])].map((rel) => [rel, [...new Set([...listed(before, rel), next[rel]].flat().filter(Boolean))]])));
    const stamp = path.join('Kept files', new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14));
    for (const rel of new Set([...Object.keys(before?.files ?? {}), ...names.map(([n]) => n)])) {
      if (keep && rel.startsWith(keep)) continue;
      const full = inside(busDir, rel);
      if (full && fs.lstatSync(full, { throwIfNoEntry: false })) {
        const mine = untouched(before, rel, full), same = !mine && next[rel] && fs.lstatSync(full).isFile() && hash(full) === next[rel];
        // A file of the user's that this version no longer has simply stays where it is.
        if (!mine && !next[rel]) continue;
        if (!mine && !same) { move(full, path.join(busDir, stamp, rel)); kept.push(rel); } else move(full, path.join(old, rel));
      }
      if (next[rel] && fs.existsSync(path.join(fresh, rel))) move(path.join(fresh, rel), path.join(busDir, rel));
    }
    write(next);
  } catch (error) {
    for (const [from, to] of moved.reverse()) { fs.mkdirSync(path.dirname(from), { recursive: true }); fs.renameSync(to, from); }
    if (before) write(before.files, before.version); else fs.rmSync(path.join(busDir, LIST), { force: true });
    fs.rmSync(work, { recursive: true, force: true });
    prune(busDir, made);
    if (error.code === 'ENOSPC') throw new Error('The drive is full. Nothing was changed.');
    if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw new Error('A file of the bus is still in use, or this folder may not be changed. Nothing was changed. Close the programs that use the bus and try again.');
    throw error;
  }
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* an old program file that is still open; it does no harm */ }
  prune(busDir, false);
  return { files: names.length, kept };
}
/** Takes away empty folders from the inside out. A folder with anything in it stays. */
function prune(dir, self = true) {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) prune(path.join(dir, entry.name));
  if (self) try { fs.rmdirSync(dir); } catch { /* not empty */ }
}
/** Removes the files on the list that nobody changed. Returns what stays. keep: a prefix that something else removes. */
function removeBus(busDir, keep = '') {
  const list = readList(busDir);
  if (!list || isLink(busDir)) throw new Error('This folder has no list of the bus\'s files, so nothing was removed.');
  const gone = [];
  try {
    for (const rel of Object.keys(list.files)) {
      const full = keep && rel.startsWith(keep) ? null : inside(busDir, rel);
      if (full && untouched(list, rel, full)) { fs.rmSync(full); gone.push(rel); }
    }
  } catch (error) {
    // The rest stays on the list, so the same button works again once the file is free.
    throw new Error(`${gone.length ? 'The bus is only partly removed' : 'Nothing was removed'}, because a file is still in use (${error.code}). Close the programs that use the bus and try again.`);
  }
  fs.rmSync(path.join(busDir, LIST), { force: true });
  for (const name of fs.readdirSync(busDir)) if (/^setup-work-\w{6}$/.test(name)) fs.rmSync(path.join(busDir, name), { recursive: true, force: true });
  prune(busDir);
  return { left: fs.existsSync(busDir) ? walk(busDir).filter((file) => !(keep && file.startsWith(keep))) : [] };
}
const busVersion = (busDir) => readList(busDir)?.version ?? null;

module.exports = { folderProblem, installBus, removeBus, busVersion, readList, walk, hash };
