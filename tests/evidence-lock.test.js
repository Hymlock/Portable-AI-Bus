const assert = require('node:assert/strict');
const { execFile, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { EvidenceStore } = require('../dist/evidence.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-evidence-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }));
  const dir = path.join(root, '.ai-bus', 'runtime', 'mailbox');
  fs.mkdirSync(dir, { recursive: true });
  return { root, dir, lock: path.join(dir, 'evidence.json.lock') };
}
const input = (seat) => ({ workId: 1, subject: seat, statement: 'x', recordedBy: seat });
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

test('debris is cleared although the program that cleared it before died twice', async (t) => {
  const { root, dir, lock } = fixture(t);
  const store = new EvidenceStore(root);
  const dead = () => JSON.stringify({ pid: deadPid(), at: new Date().toISOString() });
  fs.writeFileSync(lock, '{not-json');
  const first = `${lock}.clearing-${await store.debrisKey(lock)}`;
  fs.writeFileSync(first, dead());
  fs.writeFileSync(`${lock}.clearing-${await store.debrisKey(first)}`, dead());
  await store.record(input('codex'));
  assert.deepEqual(fs.readdirSync(dir), ['evidence.json']);
});

test('a live program that clears is not disturbed', async (t) => {
  const { root, lock } = fixture(t);
  const store = new EvidenceStore(root);
  fs.writeFileSync(lock, '');
  fs.writeFileSync(`${lock}.clearing-${await store.debrisKey(lock)}`, JSON.stringify({ pid: process.ppid, at: new Date().toISOString() }));
  assert.equal(await store.clearDebris(lock), false);
  assert.ok(fs.existsSync(lock));
});

test('eight programs that meet at the same debris lose no record', async (t) => {
  const { root, dir, lock } = fixture(t);
  fs.writeFileSync(lock, '{not-json');
  const startAt = Date.now() + 1500;
  const script = (seat) => `
    const { EvidenceStore } = require(${JSON.stringify(path.join(__dirname, '..', 'dist', 'evidence.js'))});
    const store = new EvidenceStore(${JSON.stringify(root)});
    while (Date.now() < ${startAt}) {}
    (async () => { for (let i = 0; i < 5; i++) await store.record({ workId: 1, subject: '${seat}-' + i, statement: 'x', recordedBy: '${seat}' }); })()
      .catch((error) => { console.error(error); process.exitCode = 1; });`;
  await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', script(`s${i}`)], (error, _out, err) => (error ? reject(new Error(err)) : resolve()));
  })));
  const { records, nextEventId } = JSON.parse(fs.readFileSync(path.join(dir, 'evidence.json'), 'utf8'));
  assert.equal(new Set(records.map((item) => item.subject)).size, 40);
  assert.equal(new Set(records.map((item) => item.sourceEventId)).size, 40);
  assert.equal(nextEventId, 41);
  assert.deepEqual(fs.readdirSync(dir), ['evidence.json']);
});
