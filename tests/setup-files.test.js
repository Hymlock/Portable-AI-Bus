'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const files = require('../setup/app/bus-files.js');

const put = (dir, all) => { for (const [rel, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); } };
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const only = { skip: process.platform !== 'win32' && 'the setup program is for Windows' };
function place(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  put(dir, { 'v1/a.txt': 'a1', 'v1/sub/b.txt': 'b1', 'v1/sub/gone.txt': 'g1', 'v2/a.txt': 'a2', 'v2/sub/b.txt': 'b2', 'v2/new.txt': 'n2' });
  return { dir, v1: [[path.join(dir, 'v1'), '']], v2: [[path.join(dir, 'v2'), '']], bus: path.join(dir, 'My bus') };
}

test('installs, updates and removes exactly its own files', only, (t) => {
  const { v1, v2, bus } = place(t);
  files.installBus(v1, bus, '1.0.0');
  files.installBus(v2, bus, '2.0.0');
  assert.deepStrictEqual(files.walk(bus).sort(), ['a.txt', 'new.txt', 'setup-files.json', 'sub/b.txt']);
  assert.strictEqual(files.busVersion(bus), '2.0.0');
  assert.deepStrictEqual(files.removeBus(bus).left, []);
  assert.ok(!fs.existsSync(bus));
});

test('an update keeps what the user changed or put there, and a removal leaves it', only, (t) => {
  const { v1, v2, bus } = place(t);
  files.installBus(v1, bus, '1.0.0');
  put(bus, { 'a.txt': 'mine', 'new.txt': 'also mine', 'notes/x.txt': 'note', 'sub/gone.txt': 'changed' });
  const { kept } = files.installBus(v2, bus, '2.0.0');
  assert.deepStrictEqual(kept.sort(), ['a.txt', 'new.txt']);
  const saved = files.walk(path.join(bus, 'Kept files')).map((f) => read(path.join(bus, 'Kept files'), f)).sort();
  assert.deepStrictEqual(saved, ['also mine', 'mine']);
  assert.strictEqual(read(bus, 'a.txt'), 'a2');
  put(bus, { 'sub/b.txt': 'mine too' });
  const { left } = files.removeBus(bus);
  assert.strictEqual(left.length, 5);
  assert.strictEqual(read(bus, 'sub/b.txt'), 'mine too');
  assert.strictEqual(read(bus, 'notes/x.txt'), 'note');
});

test('a file in use sends everything back', only, (t) => {
  const { v1, v2, bus } = place(t);
  files.installBus(v1, bus, '1.0.0');
  const before = Object.fromEntries(files.walk(bus).map((f) => [f, read(bus, f)])), rename = fs.renameSync;
  fs.renameSync = (from, to) => { if (String(to).endsWith(path.join('old', 'sub', 'b.txt'))) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return rename(from, to); };
  try { assert.throws(() => files.installBus(v2, bus, '2.0.0'), /Nothing was changed/); } finally { fs.renameSync = rename; }
  assert.deepStrictEqual(Object.fromEntries(files.walk(bus).map((f) => [f, read(bus, f)])), before);
});

test('nothing behind a link is written or removed', only, (t) => {
  const { dir, v1, v2, bus } = place(t), other = path.join(dir, 'other');
  files.installBus(v1, bus, '1.0.0');
  put(other, { 'b.txt': 'b1', 'gone.txt': 'g1' });
  fs.rmSync(path.join(bus, 'sub'), { recursive: true });
  fs.symlinkSync(other, path.join(bus, 'sub'), 'junction');
  assert.throws(() => files.installBus(v2, bus, '2.0.0'), /link/);
  files.removeBus(bus);
  assert.deepStrictEqual(files.walk(other).sort(), ['b.txt', 'gone.txt']);
});

test('refuses folders that are not for the bus', only, (t) => {
  const { dir, v1, bus } = place(t);
  put(bus, { 'mine.txt': 'x' });
  for (const bad of ['', 'C:\\', 'bus', '..\\bus', 'C:\\a?b', 'C:\\CON\\x', 'C:\\bus.', process.env.SystemRoot + '\\bus', bus, path.join(dir, 'v1', 'a.txt')]) assert.notStrictEqual(files.folderProblem(bad), '', bad);
  assert.throws(() => files.installBus(v1, bus, '1.0.0'), /already holds/);
  assert.deepStrictEqual(files.walk(bus), ['mine.txt']);
  assert.throws(() => files.removeBus(bus), /nothing was removed/);
});
