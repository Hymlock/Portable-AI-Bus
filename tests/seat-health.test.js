const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
require('./helpers/require-fresh-dist')();
const { inspectSeatHealth } = require('../scripts/bus-supervise');
const { createProgressRecorder } = require('../dist/brain/progress');
const { runBrain } = require('../dist/brain/runner');
const now = Date.parse('2026-12-24T19:15:00Z');
const iso = (ms = now) => new Date(ms).toISOString();
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-recovery-health-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const runtime = path.join(root, '.ai-bus', 'runtime');
  const write = (rel, value) => {
    const dest = path.join(runtime, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, JSON.stringify(value));
  };
  fs.mkdirSync(path.join(runtime, 'mailbox', 'inbox'), { recursive: true });
  const brainFile = path.join(root, 'brain.js');
  const pid = 12345;
  const row = { type: 'brain', seat: 'managed', pid, root, workdir: root, brain: brainFile };
  write('mailbox/state.json', { agents: ['managed', 'external'], halted: false });
  write('harness/endpoint.json', { instanceId: 'instance', pid: 1234 });
  write('harness/leases.json', { schemaVersion: 1, instanceId: 'instance', state: 'running', staleAfterMs: 60000, leases: [] });
  const record = (seq, fields) => write(`mailbox/inbox/${seq}.json`, {
    seq, read: false, to: 'managed', kind: 'task', createdAt: iso(now - 1_200_000), ...fields
  });
  const health = (rows = [row], extra = {}) => inspectSeatHealth(root, {
    now, processes: { known: true, rows: [...rows, { type: 'harness', pid: 1234, root }] }, managedSeats: ['managed'], workdir: root,
    brainFile, ...extra
  }).seats.reduce((all, item) => ({ ...all, [item.seat]: item }), {});
  return { root, runtime, write, record, health, row, pid };
}

test('quiet live idle seat differs from stale actionable mail; courtesy and superseded do not count', (t) => {
  const f = fixture(t);
  f.record(1, { kind: 'ack' });
  f.record(2, { supersededBy: 3 });
  assert.equal(f.health().managed.status, 'idle');
  assert.equal(f.health().external.status, 'external-opaque');
  f.record(3, {});
  const state = f.health().managed;
  assert.equal(state.status, 'progress-overdue');
  assert.equal(state.pending, 1);
  assert.equal(state.canRestart, false);
});

test('open checkpoint not hidden by acknowledged mail; matching fresh action receipt moves progress clock', (t) => {
  const f = fixture(t);
  f.record(5, { read: true, recoveryCheckpoints: [{ status: 'open', seat: 'managed', workId: 5,
    openedAt: iso(now - 1200000), actionReceipts: ['receipt'] }] });
  assert.equal(f.health().managed.status, 'progress-overdue');
  f.write('brain-managed.progress.json', { schemaVersion: 1, seat: 'managed', pid: f.pid, phase: 'thinking',
    startedAt: iso(now - 1_000_000), updatedAt: iso(now - 1000),
    lastActionReceiptAt: iso(now - 1000), lastActionReceiptWorkId: 5 });
  assert.equal(f.health().managed.status, 'pending');
  f.write('brain-managed.progress.json', { schemaVersion: 1, seat: 'managed', pid: f.pid, phase: 'thinking',
    startedAt: iso(now - 1_000_000), updatedAt: iso(now - 1000),
    lastActionReceiptAt: iso(now - 1000), lastActionReceiptWorkId: 99 });
  assert.equal(f.health().managed.status, 'progress-overdue');
});

test('a current open runner stall differs from quota spent and historical stalls', (t) => {
  const f = fixture(t);
  f.record(1, {});
  f.write('brain-managed.progress.json', { schemaVersion: 1, seat: 'managed', pid: f.pid,
    phase: 'thinking', startedAt: iso(now - 30000), updatedAt: iso(now - 20000) });
  f.write('stalls/managed.json', { version: 1, seat: 'managed', open: [
    { source: 'runner', seat: 'managed', startedAtMs: now - 60000 }] });
  assert.equal(f.health().managed.status, 'progress-overdue');
  f.write('stalls/managed.json', { version: 1, seat: 'managed', open: [
    { source: 'runner', seat: 'managed', startedAtMs: now - 10000 }] });
  assert.equal(f.health().managed.status, 'stalled');
  f.write('spent-seats.json', { seats: [{ seat: 'managed', detail: 'quota', since: iso(now - 60_000) }] });
  assert.equal(f.health().managed.status, 'spent');
  assert.equal(f.health([]).managed.canRestart, false);
});

test('confirmed dead managed brain may restart; external lease, unknown state, duplicate or wrong workdir cannot', (t) => {
  const f = fixture(t);
  assert.equal(f.health([]).managed.canRestart, true);
  assert.equal(f.health([]).external.canRestart, false);
  f.write('harness/leases.json', { schemaVersion: 1, instanceId: 'instance', state: 'running', staleAfterMs: 60000,
    leases: [{ seat: 'managed', instanceId: 'instance', firstSeenAt: iso(now - 1000) }] });
  assert.equal(f.health([]).managed.status, 'external-leased');
  assert.equal(f.health([]).managed.canRestart, false);
  assert.equal(f.health([{ ...f.row, workdir: path.join(f.root, 'other') }]).managed.status, 'ownership-conflict');
  assert.equal(f.health([f.row, { ...f.row, pid: 12346 }]).managed.canRestart, false);
  assert.equal(f.health([], { processes: { known: false, rows: [] } }).managed.canRestart, false);
  f.write('harness/leases.json', { schemaVersion: 1, instanceId: 'old-instance', state: 'running', staleAfterMs: 60000, leases: [] });
  assert.equal(f.health([]).managed.canRestart, false);
  f.write('mailbox/state.json', { agents: ['managed', 'external'], halted: true });
  assert.equal(f.health([]).managed.status, 'halted');
});

test('progress recorder records actual checkpoint receipt and excludes arbitrary notes and model logs', async (t) => {
  const f = fixture(t);
  let offset = 0;
  const recorder = createProgressRecorder(f.root, 'managed', () => iso(now + offset++));
  const checkpoint = { workId: 8, note: 'resume', actionReceipts: [] };
  const task = { seq: 8, from: 'external', to: 'managed', kind: 'task', body: 'test', subject: 'test' };
  const events = [];
  const bus = {
    async peek() { return [task]; },
    async acknowledge() {},
    async read() { return [task]; },
    async listen(_seat, _deadline, _after, signal) {
      if (signal?.aborted) return 'timeout';
      return new Promise((resolve) => signal?.addEventListener('abort', () => resolve('timeout'), { once: true }));
    },
    async openRecovery() { return checkpoint; },
    async recordRecoveryAction(_seat, _work, action) { if (!checkpoint.actionReceipts.includes(action)) checkpoint.actionReceipts.push(action); return checkpoint; },
    tools() { return { async send() {}, async status() {}, async claim() {}, async release() {}, async runCapability() {}, async listCapabilities() {} }; }
  };
  await runBrain({
    seat: 'managed', bus, maxWakes: 1, onProgress: (event) => { events.push(event); recorder(event); },
    brain: { name: 'fixture', async takeTurn(ctx) {
      ctx.log('fake-progress', { receipt: 'should-not-be-persisted' });
      await ctx.recordRecoveryAction('action-one');
      await ctx.recordRecoveryAction('action-one');
      return { done: false, note: 'still working' };
    } }
  });
  assert.equal(events.filter((item) => item.newActionReceipt).length, 1);
  const receipt = JSON.parse(fs.readFileSync(path.join(f.runtime, 'brain-managed.progress.json'), 'utf8'));
  assert.equal(receipt.phase, 'stopped');
  assert.equal(receipt.lastActionReceiptWorkId, 8);
  assert.equal(receipt.actionReceiptCount, 1);
  assert.ok(receipt.lastActionReceiptAt);
  assert.doesNotMatch(JSON.stringify(receipt), /fake-progress|should-not-be-persisted|action-one|still working/);
});

test('staged supervisor resolves bin rather than requiring an absent dist, and read-only tick health is callable', (t) => {
  const f = fixture(t);
  const stage = path.join(f.root, 'stage');
  const scripts = path.join(stage, 'scripts');
  const bin = path.join(stage, 'bin');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  for (const file of ['bus-supervise.js', 'bus-processes.js', 'bus-tick.js', 'operator-heartbeat.js']) {
    fs.copyFileSync(path.join(__dirname, '..', 'scripts', file), path.join(scripts, file));
  }
  // The isolated module resolution test uses the actual compiled dependencies, not a fake harness.
  for (const file of fs.readdirSync(path.join(__dirname, '..', 'dist')).filter((name) => name.endsWith('.js'))) {
    fs.copyFileSync(path.join(__dirname, '..', 'dist', file), path.join(bin, file));
  }
  const result = execFileSync(process.execPath, [path.join(scripts, 'bus-tick.js'), '--root', f.root, '--health-json'], { encoding: 'utf8', timeout: 20000 });
  const parsed = JSON.parse(result);
  assert.equal(parsed.mailboxKnown, true);
  assert.equal(parsed.seats.length, 2);
  assert.equal(fs.existsSync(path.join(f.runtime, 'seat-health.json')), false, 'read-only command did not write a recovery receipt');
});

test('real supervisor entry point reserves one restart before launch and prevents a new supervisor bypassing budget', async (t) => {
  const f = fixture(t);
  // Isolated inert process with the documented harness argv; no live project or provider.
  const fakeHarness = path.join(f.root, 'harness.js');
  fs.writeFileSync(fakeHarness, 'setInterval(() => {}, 1000);');
  const harness = spawn(process.execPath, [fakeHarness, 'serve', '--root', f.root], { windowsHide: true, stdio: 'ignore' });
  t.after(() => { try { harness.kill(); } catch {} });
  await new Promise((resolve, reject) => { harness.once('spawn', resolve); harness.once('error', reject); });
  f.write('harness/endpoint.json', { instanceId: 'instance', pid: harness.pid });
  const stage = path.join(f.root, 'stage');
  const scripts = path.join(stage, 'scripts');
  const bin = path.join(stage, 'bin');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(path.join(bin, 'brain'), { recursive: true });
  for (const name of ['bus-supervise.js', 'bus-processes.js']) {
    fs.copyFileSync(path.join(__dirname, '..', 'scripts', name), path.join(scripts, name));
  }
  for (const name of fs.readdirSync(path.join(__dirname, '..', 'dist')).filter((name) => name.endsWith('.js'))) {
    fs.copyFileSync(path.join(__dirname, '..', 'dist', name), path.join(bin, name));
  }
  const marker = path.join(f.root, 'launches.txt');
  // Stand-in for the exact child CLI: it records a launch and exits; never contacts a model.
  fs.writeFileSync(path.join(bin, 'brain', 'cli.js'), `require('fs').appendFileSync(${JSON.stringify(marker)}, 'launch\\n');`);
  const argv = [path.join(scripts, 'bus-supervise.js'), '--root', f.root, '--workdir', f.root,
    '--seats', 'managed', '--brain', path.join(f.root, 'brain.js'), '--max-restarts', '1', '--once'];
  const opts = { encoding: 'utf8', windowsHide: true, timeout: 30000 };
  const first = execFileSync(process.execPath, argv, opts);
  assert.match(first, /was dead - restarted pid/);
  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'launch\n');
  const budget = JSON.parse(fs.readFileSync(path.join(f.runtime, 'supervisor-restart-budget.json')));
  assert.equal(budget.seats[0].restarts, 1);
  assert.ok(budget.seats[0].exhaustedAt);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const second = execFileSync(process.execPath, argv, opts);
  assert.match(second, /DEAD after 1 restarts - cooling down/);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'launch\n');
});

test('the status line says when the disk is full, and nothing when it has room or cannot be asked', () => {
  const { fullDiskLines } = require('../scripts/bus-tick.js');
  assert.match(fullDiskLines(() => ({ bavail: 100, bsize: 4096 })).join(), /^DISK FULL/);
  assert.deepEqual(fullDiskLines(() => ({ bavail: 1e6, bsize: 4096 })), []);
  assert.deepEqual(fullDiskLines(() => { throw new Error('no answer'); }), []);
});

test('the status line tells an assistant that is not signed in from one that is out of credit', (t) => {
  const { noticeLines } = require('../scripts/bus-tick.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-signed-out-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.ai-bus', 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(root, '.ai-bus', 'runtime', 'spent-seats.json'),
    JSON.stringify({ seats: [{ seat: 'codex', detail: 'codex: Not signed in' }, { seat: 'grok', detail: 'usage limit reached' },
      { seat: 'a', detail: '403 Forbidden' }, { seat: 'b', detail: 'Invalid API key' }, { seat: 'c', detail: 'Sign in required' }] }));
  const lines = noticeLines(root, ['codex', 'grok']).join('\n');
  assert.match(lines, /NOT-SIGNED-IN codex,a,b,c /);
  assert.match(lines, /SPENT-SEAT grok/);
  assert.doesNotMatch(lines, /SPENT-SEAT[^\n]*codex/);
});
