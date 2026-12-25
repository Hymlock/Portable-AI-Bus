'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
require('./helpers/require-fresh-dist')();
const { lockOwner, lockOwnerAlive } = require('../dist/lock-owner.js');

test('a lock from before the computer started belongs to nobody, even if its number is in use again', () => {
  const now = Date.now(), pid = process.ppid;   // a program that really runs
  const at = (ms) => new Date(ms).toISOString();
  const beforeStart = now - os.uptime() * 1000 - 120_000;
  const later = () => beforeStart + 300_000, earlier = () => beforeStart - 5_000, unknown = () => undefined;
  assert.equal(lockOwnerAlive({ pid, at: at(now) }, now, undefined, later), true);
  assert.equal(lockOwnerAlive({ pid, at: at(beforeStart) }, now, undefined, later), false);
  assert.equal(lockOwnerAlive({ pid, at: at(beforeStart) }, now, undefined, earlier), true, 'the clock was set, the program is the same');
  assert.equal(lockOwnerAlive({ pid, at: at(beforeStart) }, now, undefined, unknown), true, 'without proof the lock stays');
  assert.equal(lockOwnerAlive({ pid }, now, undefined, later), true, 'without a time nobody can tell');
  assert.equal(lockOwnerAlive({ pid, at: at(now), boot: 'one' }, now, 'two'), false);
  assert.equal(lockOwnerAlive({ pid, at: at(beforeStart), boot: 'one' }, now, 'one', later), true);
  const mine = lockOwner({ id: 'x' });
  for (const shift of [0, 120_000, 9e9]) assert.equal(lockOwnerAlive(mine, now + shift), true, 'our own lock, whatever the clock says');
  assert.equal(lockOwnerAlive({ ...mine, mark: 'another program' }, now), false, 'a container');
  assert.equal(lockOwnerAlive({ pid, at: '2020-01-01T00:00:00.000Z' }, now, undefined), false, 'asks the system itself');
});

test('mail goes out after a power cut left the mailbox lock behind', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-bus-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'dist', 'mailbox.js'), ...args, '--root', root], { encoding: 'utf8' });
  assert.equal(cli('init', '--agents', 'codex,grok').status, 0);
  const lock = path.join(root, '.ai-bus', 'runtime', 'mailbox', '.lock');
  fs.writeFileSync(lock, JSON.stringify({ id: 'old', pid: process.pid, at: '2020-01-01T00:00:00.000Z' }));
  const sent = cli('send', '--from', 'codex', '--to', 'grok', '--subject', 'after', '--body', 'one');
  assert.equal(sent.status, 0, sent.stderr);
  assert.equal(fs.existsSync(lock), false);
});

test('a lock that somebody holds for a moment is waited for, and the refusal says whether anybody still holds it', async (t) => {
  const { takeLock, takeLockSync, writeWhole } = require('../dist/lock-owner.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-take-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'x.lock');
  const release = takeLockSync(lock, 'x_locked');
  setTimeout(release, 150);
  (await takeLock(lock, 'x_locked', 5_000))();
  writeWhole(lock, JSON.stringify({ pid: process.pid }));
  assert.throws(() => takeLockSync(lock, 'x_locked', 50), /^Error: x_locked: program \d+ is still working with it/);
  assert.throws(() => writeWhole(lock, 'other'), { code: 'EEXIST' });
  fs.writeFileSync(lock, JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid }));
  await assert.rejects(takeLock(lock, 'x_locked', 50), /^Error: x_locked: no program holds/);
  assert.deepEqual(fs.readdirSync(dir), ['x.lock'], 'never taken away, and nothing left behind');
});

test('four programs that change one file under this lock lose nothing', async (t) => {
  const { execFile } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-lock-race-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }));
  const counter = path.join(dir, 'counter');
  fs.writeFileSync(counter, '0');
  const code = `const fs = require('node:fs'), { takeLock } = require(${JSON.stringify(path.join(__dirname, '..', 'dist', 'lock-owner.js'))});
    const file = ${JSON.stringify(counter)};
    (async () => { for (let i = 0; i < 25; i++) { const release = await takeLock(file + '.lock', 'busy'); try { fs.writeFileSync(file, String(Number(fs.readFileSync(file, 'utf8')) + 1)); } finally { release(); } } })();`;
  await Promise.all([1, 2, 3, 4].map(() => new Promise((resolve, reject) => execFile(process.execPath, ['-e', code], (error) => (error ? reject(error) : resolve())))));
  assert.equal(fs.readFileSync(counter, 'utf8'), '100');
});
