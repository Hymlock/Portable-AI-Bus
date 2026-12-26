const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { MailboxStore } = require('../dist/mailbox.js');
const { runBrain } = require('../dist/brain/runner.js');
const { createAgentBrain, parsePlan } = require('../dist/brain/brains/agent.js');
const { chainProviders } = require('../dist/brain/chain.js');
const { providerFailureText } = require('../dist/brain/providers.js');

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
/** The real agent brain with an assistant that answers from a list, by the number of the call. */
async function worker(t, answer) {
  const it = await setup(t, { waits: 1 });
  const prompts = [];
  const provider = chainProviders([{ kind: 'exec', async ask(prompt) { prompts.push(prompt); return answer(prompts.length, prompt); } }], { sleep: async () => {} });
  const brain = createAgentBrain({ seat: 'codex', provider, log: (event) => it.state.events.push(event) });
  await it.run((ctx) => brain.takeTurn(ctx));
  return { ...it, prompts, box: (await it.store.inbox('claude')).filter((m) => m.kind !== 'ack' && m.kind !== 'receipt') };
}
const plan = (actions, done = true, note) => ({ text: JSON.stringify({ actions, done, ...(note ? { note } : {}) }) });
const report = { type: 'send', to: 'claude', kind: 'report', subject: 'result', body: 'all of it' };

test('a task that runs out of time is tried three times, then its sender is told', async (t) => {
  const late = providerFailureText({ code: 124, stdout: '', stderr: 'some other words' }, 'x');
  const { store, prompts, box } = await worker(t, () => ({ text: late, isError: true }));
  assert.equal(prompts.length, 3, 'no second call in one turn, and no turn after the third');
  assert.equal(box.length, 1);
  assert.match(box[0].subject, /^NOT DONE/);
  assert.equal((await store.inbox('codex')).length, 0, 'nothing waits behind it');
});

test('a later turn without mail still owes the report, and shows the task again', async (t) => {
  const { store, prompts, box } = await worker(t, (call) => call <= 12 ? plan([], false, 'half done') : call === 13 ? plan([]) : plan([report]));
  assert.match(prompts[12], /do it/, 'the text of the task goes with the second turn');
  assert.match(prompts[13], /without answering the task/);
  assert.deepEqual(box.map((m) => m.body), ['all of it']);
  assert.equal(await store.openRecoveryFor('codex'), undefined);
});

test('a refused step holds back the report behind it and is named to the assistant', async (t) => {
  const { prompts, box } = await worker(t, (call) => call === 1
    ? plan([{ type: 'capability', id: 'check', timeoutMs: '60000' }, { ...report, body: 'all checks passed' }, { type: 'send', to: 'claude', kind: 'ack', subject: 'ok', body: 'ok' }])
    : plan([report]));
  assert.match(prompts[1], /Step 1 of your plan \(capability\) was NOT carried out/);
  assert.deepEqual(box.map((m) => m.body), ['all of it']);
  assert.equal(parsePlan(JSON.stringify({ actions: [report], done: true })).refused, undefined);
});

test('a note is not the answer to a task; an answer without a kind is', async (t) => {
  const promise = { type: 'send', to: 'claude', kind: 'note', subject: 'soon', body: "I'll look at it" };
  const { kind, ...bare } = report;
  const { store, prompts, box } = await worker(t, (call) => call === 1 ? plan([promise]) : plan([bare]));
  assert.equal(prompts.length, 2);
  assert.deepEqual(box.map((m) => m.kind), ['note', 'report']);
  assert.equal(await store.openRecoveryFor('codex'), undefined);
});

test('a task that reaches the limit of one turn goes on in the next', async (t) => {
  const many = Array.from({ length: 31 }, (_, i) => ({ type: 'claim', paths: [`f${i}`], why: 'work' }));
  const { box } = await worker(t, (call) => call === 1 ? plan([...many, report]) : plan([report]));
  assert.deepEqual(box.map((m) => m.body), ['all of it']);
});
