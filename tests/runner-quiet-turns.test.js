const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { MailboxStore } = require('../dist/mailbox.js');
const { runBrain } = require('../dist/brain/runner.js');

/** The real mailbox with a stand-in for the assistant. The run ends when the worker waits for the `waits`th time. */
async function setup(t, { waits = 1, onWait } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-quiet-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const store = new MailboxStore(root);
  await store.ensureInitialized(['claude', 'codex', 'grok']);
  const task = await store.send({ from: 'claude', to: 'codex', kind: 'task', subject: 'the task', body: 'do it' });
  const state = { waited: 0, turns: [], events: [] };
  let stop;
  const stopSignal = new Promise((resolve) => { stop = resolve; });
  const bus = {
    peek: (seat) => store.inbox(seat),
    read: (seat) => store.inbox(seat),
    acknowledge: (seat, seqs) => store.acknowledge(seat, seqs),
    park: (seat, seq, reason) => store.park(seat, seq, reason),
    paused: () => store.isHalted(),
    loadRecovery: (seat) => store.openRecoveryFor(seat),
    openRecovery: (seat, work, note) => store.openRecovery(seat, work, note),
    closeRecovery: (seat, work, reason) => store.closeRecovery(seat, work, reason),
    recallAssignment: (seat, work) => store.recallAssignment(seat, work),
    async listen(seat, seconds, afterSeq, signal) {
      if (state.events.at(-1) === 'seat-listening') {   // the listener beside a turn
        await new Promise((resolve) => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
        return 'timeout';
      }
      state.waited += 1;
      const woken = await onWait?.(store, state);
      if (state.waited >= waits) { stop(); await new Promise(setImmediate); }
      return woken ? 'mail' : 'timeout';
    },
    tools: (seat) => ({
      send: (input) => store.send({ ...input, from: seat }),
      status: () => store.status(), claim: async () => ({}), release: async () => ({}), runCapability: async () => ({})
    })
  };
  const run = (takeTurn, options = {}) => runBrain({
    seat: 'codex', bus, stopSignal, maxWakes: 60, blockedBackoffMs: 0, sleep: async () => {},
    log: (event) => state.events.push(event),
    brain: { name: 'stand-in', async takeTurn(ctx) { state.turns.push(ctx.messages.map((m) => m.seq)); return takeTurn(ctx, state.turns.length); } },
    ...options
  });
  return { store, state, run, task };
}
const quiet = (state) => state.turns.filter((seqs) => seqs.length === 0).length;

test('a worker that waits for an answer asks its assistant ten more times, not for ever', async (t) => {
  const { store, state, run, task } = await setup(t);
  await run(async () => ({ done: false, note: 'waiting for the answer about the colour' }));
  assert.equal(quiet(state), 10);
  assert.equal(state.waited, 1);
  assert.equal((await store.openRecoveryFor('codex')).workId, task.seq, 'the work stays open');
  const told = await store.inbox('claude');
  assert.equal(told.length, 1);
  assert.match(told[0].subject, /^WAITING: #1 the task/);
  assert.match(told[0].body, /10 more turns.*\n.*about the colour/);
});

test('an answer lets it go on, and the sender is told only once', async (t) => {
  const { store, state, run } = await setup(t, {
    waits: 3,
    onWait: async (box, seen) => seen.waited === 2 && Boolean(await box.send({ from: 'claude', to: 'codex', kind: 'answer', subject: 'blue', body: 'blue' }))
  });
  await run(async () => ({ done: false, note: 'still open' }));
  assert.equal(quiet(state), 20);
  assert.equal((await store.inbox('claude')).filter((message) => message.subject.startsWith('WAITING: #1')).length, 1);
});

test('unfinished work that keeps failing without new mail stops after three turns', async (t) => {
  const { state, run } = await setup(t);
  await run(async (ctx, turn) => turn === 1 ? { done: false, note: 'begun' } : { done: false, retainMessages: true, blocked: true, note: 'grok holds the file' });
  assert.equal(quiet(state), 3);
});

test('a message that was set aside is not gone on with', async (t) => {
  const { store, state, run } = await setup(t);
  await run(async () => ({ done: false, retainMessages: true, note: 'no usable plan' }));
  assert.deepEqual(state.turns, [[1], [1], [1]]);
  assert.equal(await store.openRecoveryFor('codex'), undefined);
});

test('during a pause no turn begins, and after it the work goes on', async (t) => {
  const { store, state, run } = await setup(t);
  let sleeps = 0;
  await run(async (ctx, turn) => {
    if (turn === 1) { await store.halt('look first', { force: true, by: 'claude' }); return { done: false, note: 'half done' }; }
    assert.equal(await store.isHalted(), false);
    return { done: true };
  }, { sleep: async () => { if ((sleeps += 1) === 5) await store.resume(); } });
  assert.equal(sleeps, 5);
  assert.equal(state.turns.length, 2);
  assert.ok(state.events.includes('bus-paused-waiting') && state.events.includes('bus-running-again'));
});

test('a correction during the work does not end the worker: it takes the corrected task next', async (t) => {
  const { store, state, run, task } = await setup(t);
  let corrected;
  await run(async (ctx, turn) => {
    if (turn === 1) corrected = await store.send({ from: 'claude', to: 'codex', kind: 'task', subject: 'the task, corrected', body: 'do it so', supersedes: task.seq });
    return { done: turn > 1, note: 'on it' };
  });
  assert.deepEqual(state.turns, [[task.seq], [corrected.seq]]);
  assert.deepEqual(await store.inbox('codex'), []);
  assert.equal(await store.openRecoveryFor('codex'), undefined);
});

test('a worker that restarts does not resume a task that was taken back', async (t) => {
  const { store, task } = await setup(t);
  await store.openRecovery('codex', task.seq, 'half done');
  assert.equal((await store.openRecoveryFor('codex')).workId, task.seq);
  await store.send({ from: 'claude', to: 'codex', kind: 'task', subject: 'corrected', body: 'x', supersedes: task.seq });
  assert.equal(await store.openRecoveryFor('codex'), undefined);
});

test('a short break in the connection after the work does not make the worker do it again', async (t) => {
  const { store, state, run } = await setup(t);
  const real = store.acknowledge.bind(store);
  let broken = 2;
  store.acknowledge = async (...input) => { if (broken-- > 0) throw new Error('socket hang up'); return real(...input); };
  await run(async () => ({ done: true }));
  assert.deepEqual(state.turns, [[1]]);
  assert.deepEqual(await store.inbox('codex'), []);
});
