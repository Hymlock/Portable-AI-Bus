'use strict';
// The bus's own program folder. Everything that setup puts there is on one list, and only what is on that list is ever removed.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

const LIST = 'setup-files.json';
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out); else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}
// The list is kept twice, so that a power cut in the wrong moment can't take it away.
const COPY = 'setup-files.copy.json';
function readList(busDir) {
  for (const name of [LIST, COPY]) {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(busDir, name), 'utf8'));
      if (list?.product === 'portable-ai-bus' && list.files && typeof list.files === 'object') return list;
    } catch { /* missing or damaged: the copy may be fine */ }
  }
  return null;
}
function writeList(busDir, list) {
  const text = JSON.stringify({ product: 'portable-ai-bus', ...list }, null, 1);
  for (const name of [LIST, COPY]) {
    const tmp = path.join(busDir, `${name}.new`), out = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(out, text); fs.fsyncSync(out); } finally { fs.closeSync(out); }
    fs.renameSync(tmp, path.join(busDir, name));
  }
}
/** The list is there but can't be read, for example after a power cut. Installing again puts everything right. */
const damaged = (busDir) => !readList(busDir) && [LIST, COPY].some((name) => fs.existsSync(path.join(busDir, name)));
const dropList = (busDir) => { for (const name of [LIST, COPY, `${LIST}.new`, `${COPY}.new`]) fs.rmSync(path.join(busDir, name), { force: true }); };
/** The folder of a run that was cut off. Only the one that the list names. */
function dropWork(busDir, list) {
  if (!/^setup-work-\w{6}$/.test(list?.work ?? '')) return;
  const full = inside(busDir, list.work);
  if (full) try { fs.rmSync(full, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* an old program file that is still open; it does no harm */ }
}

/** Why the bus can't go into this folder, or '' if it can. Changes nothing. */
function folderProblem(busDir) {
  const text = String(busDir ?? '');
  if (!/^[a-z]:\\[^\\]/i.test(text) || /[<>"|?*\0]/.test(text) || text.slice(2).includes(':')) return 'Type a folder on a drive of this computer, for example C:\\Portable AI Bus.';
  if (/[. ](\\|$)/.test(text.replace(/\\+$/, '')) || /\\(con|prn|aux|nul|com\d|lpt\d)(\.|\\|$)/i.test(text)) return 'Windows can\'t use this folder name. Choose another one.';
  if (text.length > 120) return 'This folder\'s path is too long. Choose a shorter one.';
  if (!fs.existsSync(text.slice(0, 3))) return `There is no drive ${text.slice(0, 2)} on this computer.`;
  const windows = path.resolve(process.env.SystemRoot ?? 'C:\\Windows').toLowerCase(), full = path.resolve(text).toLowerCase();
  if (full === windows || full.startsWith(windows + '\\')) return 'This folder belongs to Windows. Choose another one.';
  const stat = fs.statSync(text, { throwIfNoEntry: false });
  if (!stat) return '';
  if (!stat.isDirectory()) return 'This is a file, not a folder. Choose another one.';
  if (readList(text) || damaged(text)) return '';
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
  const before = readList(busDir), goal = before?.to ?? before?.version;
  if (goal && newer(goal, version)) throw new Error(`This setup file is for version ${version}, and the bus here belongs to version ${goal}. Get the newest setup file.`);
  const names = sources.flatMap(([dir, prefix]) => walk(dir).map((rel) => [prefix + rel, path.join(dir, rel)]));
  const made = !fs.existsSync(busDir), next = {}, moved = [], kept = [];
  fs.mkdirSync(busDir, { recursive: true });
  dropWork(busDir, before);
  // Named on the list before it exists, so that a run that was cut off never leaves a nameless folder.
  const work = path.join(busDir, `setup-work-${randomBytes(3).toString('hex')}`), fresh = path.join(work, 'new'), old = path.join(work, 'old');
  const move = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); moved.push([from, to]); };
  // Two updates can fall into the same second, and neither may replace what the other one kept.
  const day = path.join('Kept files', new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14));
  let stamp = day;
  for (let n = 2; fs.existsSync(path.join(busDir, stamp)); n++) stamp = `${day}-${n}`;
  try {
    writeList(busDir, { version: '0.0.0', files: {}, ...before, changing: true, to: version, work: path.basename(work) });
    fs.mkdirSync(work);
    for (const [rel, from] of names) {
      if (!inside(busDir, rel)) throw new Error(`${rel} would lead out of this folder, because a part of the way is a link.`);
      const to = path.join(fresh, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      next[rel] = hash(from);
      if (hash(to) !== next[rel]) throw new Error(`The copy of ${rel} is damaged.`);
    }
    if (before && keep) for (const rel of Object.keys(before.files)) if (rel.startsWith(keep) && !next[rel]) next[rel] = before.files[rel];
    // Written before the first file moves, with the older version. If the computer goes off now, setup sees "changing" and can repair it.
    writeList(busDir, { version: before?.version ?? '0.0.0', changing: true, to: version, work: path.basename(work),
      files: Object.fromEntries([...new Set([...Object.keys(before?.files ?? {}), ...Object.keys(next)])].map((rel) => [rel, [...new Set([...listed(before, rel), next[rel]].flat().filter(Boolean))]])) });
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
    writeList(busDir, { version, work: path.basename(work), files: next });
  } catch (error) {
    try {
      for (const [from, to] of moved.reverse()) { fs.mkdirSync(path.dirname(from), { recursive: true }); fs.renameSync(to, from); }
      // First the copies go. On a full drive the list would find no room beside them.
      dropWork(busDir, { work: path.basename(work) });
      if (before) writeList(busDir, before); else dropList(busDir);
    } catch {
      // The list still says "changing", with the old and the new content of each file, so nothing is lost.
      throw new Error('The bus is only partly changed, because a file is in use or the drive is full. Your own files are safe. Close other programs, open the setup file again and choose "Repair".');
    }
    prune(busDir, [...names.map(([rel]) => rel), path.join(stamp, 'x'), ...kept.map((rel) => path.join(stamp, rel))], made);
    if (error.code === 'ENOSPC') throw new Error('The drive is full. Nothing was changed.');
    if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw new Error('A file of the bus is still in use, or this folder may not be changed. Nothing was changed. Close the programs that use the bus and try again.');
    throw error;
  }
  dropWork(busDir, { work: path.basename(work) });
  prune(busDir, Object.keys(before?.files ?? {}), false);
  return { files: names.length, kept };
}
/** Takes away the folders of these files if they are empty now. An empty folder of the user's stays. */
function prune(busDir, rels, self = true) {
  const dirs = new Set();
  for (const rel of rels) for (let dir = path.dirname(path.normalize(rel)); dir !== '.'; dir = path.dirname(dir)) dirs.add(dir);
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) { const full = inside(busDir, dir); if (full) try { fs.rmdirSync(full); } catch { /* not empty, or not there */ } }
  if (self) try { fs.rmdirSync(busDir); } catch { /* not empty */ }
}
const inUse = (rel) => new Error(`Nothing was removed, because a file of the bus is still in use: ${rel}. Close the programs that use the bus and try again.`);
/** The list that a removal needs. Says why if there is none. */
function mustRead(busDir) {
  const list = readList(busDir);
  if (!list && damaged(busDir)) throw new Error('Nothing was removed, because the list of the bus\'s files is damaged. Open the setup file that you downloaded and choose "Repair", then uninstall.');
  if (!list || isLink(busDir)) throw new Error('This folder has no list of the bus\'s files, so nothing was removed.');
  return list;
}
/** Finds out whether a removal can work, before anything else is deleted. keep: a prefix that something else removes. */
function checkRemoval(busDir, keep = '') {
  const list = mustRead(busDir);
  for (const rel of Object.keys(list.files)) {
    const full = keep && rel.startsWith(keep) ? null : inside(busDir, rel);
    const stat = full && fs.lstatSync(full, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    // Windows refuses the first for a file that a program holds, and the second for a program that runs. Neither changes anything.
    try { fs.renameSync(full, full); if (stat.mode & 0o200) fs.closeSync(fs.openSync(full, 'r+')); } catch { throw inUse(rel); }
  }
  return list;
}
/** Removes the files on the list that nobody changed. Returns what stays. */
function removeBus(busDir, keep = '') {
  const list = checkRemoval(busDir, keep), rels = Object.keys(list.files), later = {};
  // A removal that is cut off can be seen by this. On a full drive it has to do without.
  try { writeList(busDir, { ...list, changing: true }); } catch (error) { if (error.code !== 'ENOSPC') throw error; }
  for (const rel of rels) {
    if (keep && rel.startsWith(keep)) { later[rel] = list.files[rel]; continue; }
    const full = inside(busDir, rel);
    // The list stays until the end, so the same button works again once the file is free.
    if (full && untouched(list, rel, full)) try { fs.rmSync(full); } catch (error) { throw new Error(`The bus is only partly removed, because a file is still in use (${rel}, ${error.code}). Close the programs that use the bus and try again.`); }
  }
  dropWork(busDir, list);
  // What is left for the cleaner stays on the list. If the cleaner can't run, a new install still knows these files.
  if (Object.keys(later).length) writeList(busDir, { version: list.version, changing: true, files: later }); else dropList(busDir);
  prune(busDir, rels);
  return { left: fs.existsSync(busDir) ? walk(busDir).filter((file) => !(keep && file.startsWith(keep)) && file !== LIST && file !== COPY) : [] };
}
/** Whether version a comes after version b. */
function newer(a, b) { const [x, y] = [a, b].map((v) => String(v).split('.').map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; }
const busVersion = (busDir) => readList(busDir)?.version ?? (damaged(busDir) ? '0.0.0' : null);
/** An install, update or removal was cut off in the middle. */
const halfDone = (busDir) => damaged(busDir) || Boolean(readList(busDir)?.changing);
/** Whether this person may make files where the bus should go. Tries it in the nearest folder that exists. */
function mayWrite(busDir) {
  let dir = path.resolve(busDir);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  try { fs.rmdirSync(fs.mkdtempSync(path.join(dir, 'setup-try-'))); return true; } catch { return false; }
}

module.exports = { folderProblem, mayWrite, halfDone, newer, mustRead, checkRemoval, installBus, removeBus, busVersion, readList, walk, hash };
