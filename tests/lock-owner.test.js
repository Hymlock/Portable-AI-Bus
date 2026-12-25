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
