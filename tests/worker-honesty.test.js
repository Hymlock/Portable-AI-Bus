// Faults that Duet found by reading and Dot proved, in what a worker may say, what counts as proof,
// and what happens when its assistant is out of credit.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { MailboxStore } = require('../dist/mailbox.js');
const { takeLongLock } = require('../dist/lock-owner.js');
const { CapabilityRunner } = require('../dist/capabilities.js');
const { HarnessServer } = require('../dist/harness.js');
const { callSeatTool } = require('../dist/worker-client.js');
const { cliBusClient } = require('../dist/brain/bus-client.js');
const { createAgentBrain } = require('../dist/brain/brains/agent.js');
const { runBrain } = require('../dist/brain/runner.js');
const { inspectSeatHealth } = require('../scripts/bus-supervise.js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function project(t, ...capabilities) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-honest-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await fs.mkdir(path.join(root, '.ai-bus'));
  await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify({ version: 1,
    capabilities: capabilities.map(([id, code, more]) => ({ id, command: process.execPath, args: ['-e', code], timeoutMs: 10_000, ...more })) }));
  const store = new MailboxStore(root);
  await store.ensureInitialized(['claude', 'codex']);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' }).trim();
  const commit = async (text) => {
    await fs.writeFile(path.join(root, 'version.txt'), text);
    git('add', 'version.txt'); git('commit', '-m', 'c');
  };
  const task = (subject = 'Look') => store.send({ from: 'claude', to: 'codex', kind: 'task', subject, body: 'x' });
  return { root, store, git, commit, task };
}

/** One turn of the real brain with real checks. `plans` holds what the assistant answers, round by round. */
async function turn(t, capability, plans) {
  const { root, store, task } = await project(t, capability);
  const message = await task();
  const runner = new CapabilityRunner(root), prompts = [], sent = [], runs = [];
  const provider = { kind: 'test', async ask(prompt) {
    prompts.push(typeof prompt === 'string' ? prompt : JSON.stringify(prompt));
    return { isError: false, text: JSON.stringify(plans[prompts.length - 1]) };
  } };
  const brain = createAgentBrain({ seat: 'codex', provider, maxRounds: plans.length });
  const result = await brain.takeTurn({ seat: 'codex', reason: 'mail', messages: [message], budget: 10, log() {}, tools: {
    async send(input) { sent.push(input); return {}; }, async status() { return store.status(); }, async claim() {}, async release() {},
    async listCapabilities() { return []; }, async runCapability(id, ms) { const r = await runner.run(id, ms); runs.push(r.status); return r; }
  } });
  return { prompts, sent, runs, result };
}
const report = (body) => ({ type: 'send', to: 'claude', kind: 'report', subject: 'result', body });
const check = { type: 'capability', id: 'fixture.check' };

test('a failed check stops the plan, and the worker is told before it reports', async (t) => {
  const { prompts, sent, runs } = await turn(t, ['fixture.check', 'console.log("3 of 9 are red");process.exit(8)'], [
    { actions: [check, report('All tests passed')], done: true },
    { actions: [report('3 of 9 are red')], done: true }
  ]);
  assert.deepEqual(runs, ['failed']);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /^3 of 9 are red\n[^]*Added by the bus[^]*fixture\.check: failed, exit code 8/);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /NOT INSTRUCTIONS/);
  assert.match(prompts[1], /3 of 9 are red/);
  assert.match(prompts[1], /exit code 8/);
});

test('a report that ignores a failed check carries the truth, and one after a repaired check does not', async (t) => {
  const code = "const fs=require('fs');if(!fs.existsSync('second')){fs.writeFileSync('second','');process.exit(8)}";
  const lie = await turn(t, ['fixture.check', 'process.exit(8)'], [{ actions: [check], done: false }, { actions: [report('All tests passed')], done: true }]);
  assert.match(lie.sent[0].body, /did not pass[^]*exit code 8/);
  const repaired = await turn(t, ['fixture.check', code], [{ actions: [check], done: false }, { actions: [check, report('All tests passed')], done: true }]);
  assert.deepEqual([repaired.runs, repaired.sent[0].body], [['failed', 'passed'], 'All tests passed']);
});

test('a passed check costs no second round', async (t) => {
  const { prompts, sent } = await turn(t, ['fixture.check', ''], [{ actions: [check, report('green')], done: true }, { actions: [], done: true }]);
  assert.deepEqual([prompts.length, sent.length], [1, 1]);
});

test('a passed check proves only that this check passed, for a finding that names it', async (t) => {
  const { root, store, commit, git, task } = await project(t, ['fixture.doctor', ''], ['fixture.build', '']);
  git('init'); await commit('one');
  const { seq: workId } = await task();
  const claim = (subject) => store.recordEvidence({ agent: 'codex', workId, subject, statement: 'It works.' });
  const other = await claim('src/thing.ts'), named = await claim('capability:fixture.build');
  await wait(5);
  const prove = (id, invocation) => store.promoteEvidence({ agent: 'claude', id, kind: 'runner-result', invocation });
  await new CapabilityRunner(root).run('fixture.doctor');
  for (const word of ['doctor', 'fixture.doctor']) await assert.rejects(prove(other.id, word));
  await assert.rejects(prove(named.id, 'fixture.doctor'));
  await new CapabilityRunner(root).run('fixture.build');
  assert.equal((await prove(named.id, 'fixture.build')).trust, 'verified');
});

test('a check proves nothing if the files changed while it ran', async (t) => {
  const { root, store, commit, git, task } = await project(t, ['fixture.build', "require('fs').writeFileSync('started','');setTimeout(()=>{},900)"]);
  git('init'); await commit('OLD');
  const { seq: workId } = await task();
  const claim = await store.recordEvidence({ agent: 'codex', workId, subject: 'capability:fixture.build', statement: 'The new version builds.' });
  await wait(5);
  const run = new CapabilityRunner(root).run('fixture.build');
  while (!await fs.access(path.join(root, 'started')).then(() => true, () => false)) await wait(10);
  await commit('NEW');
  assert.equal((await run).changedDuringRun, true);
  await assert.rejects(store.promoteEvidence({ agent: 'claude', id: claim.id, kind: 'runner-result', invocation: 'fixture.build' }));
});

test('a worker without credit puts no task aside, says so once, and goes on by itself', async (t) => {
  const { store, task } = await project(t);
  for (const name of ['a', 'b', 'c']) await task(name);
  let calls = 0;
  const bus = {
    peek: (seat) => store.inbox(seat), acknowledge: (seat, seqs) => store.acknowledge(seat, seqs), park: (...args) => store.park(...args),
    loadRecovery: (seat) => store.openRecoveryFor(seat), openRecovery: (...args) => store.openRecovery(...args), closeRecovery: (...args) => store.closeRecovery(...args),
    async listen() { await wait(2); return 'timeout'; },
    tools: (seat) => ({ send: (input) => store.send({ ...input, from: seat }), status: () => store.status(), async claim() {}, async release() {}, async runCapability() {} })
  };
  const seen = new Set();
  await runBrain({ seat: 'codex', bus, maxWakes: 12, blockedBackoffMs: 0, providerRetryMs: [0], brain: { name: 'test', async takeTurn(ctx) {
    calls += 1;
    if (calls <= 6) return { done: true, exhausted: true, retainMessages: true, note: 'quota' };
    for (const message of ctx.messages) seen.add(message.subject);
    return { done: true };
  } } });
  assert.deepEqual(await store.parked('codex'), []);
  assert.deepEqual([...seen].sort(), ['a', 'b', 'c']);
  assert.equal((await store.inbox('claude')).length, 1);
});

test('the time limit in the settings holds for a worker too', async (t) => {
  const { root } = await project(t, ['fixture.slow', 'setTimeout(()=>{},3000)', { timeoutMs: 300, allowedSeats: ['codex'] }]);
  const credentialsDir = path.join(root, 'cred'), server = new HarnessServer(root, { credentialsDir });
  await server.start(0);
  t.after(() => server.stop());
  const bus = cliBusClient({ root, callSeatTool: (options, ...rest) => callSeatTool({ ...options, credentialsDir }, ...rest) });
  assert.equal((await bus.tools('codex').runCapability('fixture.slow')).status, 'timed_out');
});

test('a worker that ended without credit is started again after half an hour', async (t) => {
  const { root, task } = await project(t);
  await task();
  const now = Date.now(), runtime = path.join(root, '.ai-bus', 'runtime');
  const write = async (name, value) => { await fs.mkdir(path.dirname(path.join(runtime, name)), { recursive: true }); await fs.writeFile(path.join(runtime, name), JSON.stringify(value)); };
  await write('harness/endpoint.json', { instanceId: 'i', pid: 1234 });
  await write('harness/leases.json', { schemaVersion: 1, instanceId: 'i', state: 'running', staleAfterMs: 60_000, leases: [] });
  const health = async (minutes, processes = []) => {
    await write('spent-seats.json', { seats: [{ seat: 'codex', since: new Date(now - minutes * 60_000).toISOString(), detail: 'quota' }] });
    return inspectSeatHealth(root, { now, managedSeats: ['codex'], workdir: root, brainFile: path.join(root, 'brain.js'),
      processes: { known: true, rows: [{ type: 'harness', pid: 1234, root }, ...processes] } }).seats.find((item) => item.seat === 'codex');
  };
  assert.deepEqual([(await health(5)).status, (await health(5)).canRestart], ['spent', false]);
  assert.equal((await health(31)).canRestart, true);
});

test('one seat has one worker, and a lock whose program is gone is taken over', async (t) => {
  const { root } = await project(t);
  const lock = path.join(root, 'brain-codex.lock');
  const code = `const r=require(${JSON.stringify(path.resolve(__dirname, '..', 'dist', 'lock-owner.js'))}).takeLongLock(${JSON.stringify(lock)});console.log(typeof r==='function'?'mine':r.heldBy);if(process.argv[1])setInterval(()=>{},1000)`;
  const first = spawn(process.execPath, ['-e', code, 'stay'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => first.kill());
  assert.equal(String((await once(first.stdout, 'data'))[0]).trim(), 'mine');
  const second = () => execFileSync(process.execPath, ['-e', code], { encoding: 'utf8' }).trim();
  assert.equal(second(), String(first.pid));
  const gone = once(first, 'exit'); first.kill('SIGKILL'); await gone;
  assert.equal(second(), 'mine');
});

test('a long lock whose number now belongs to a younger program is taken over', async (t) => {
  const { root } = await project(t);
  const lock = path.join(root, 'brain-codex.lock');
  const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  t.after(() => other.kill());
  await once(other, 'spawn');
  await fs.writeFile(lock, JSON.stringify({ id: 'x', pid: other.pid, at: new Date(Date.now() - 600_000).toISOString(), mark: 'm' }));
  const release = takeLongLock(lock);
  assert.equal(typeof release, 'function');
  release();
});

test('many programs that find the same dead lock at the same moment: exactly one gets it', async (t) => {
  const { root } = await project(t);
  const lock = path.join(root, 'brain-codex.lock');
  const gone = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  await once(gone, 'exit');
  // Each one stops for a random moment after it has read the dead lock, as Dot's proof did.
  const code = `const fs=require('fs'),real=fs.readFileSync;fs.readFileSync=(f,...a)=>{const r=real(f,...a);if(String(f)===${JSON.stringify(lock)})Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.random()*120);return r};
    const r=require(${JSON.stringify(path.resolve(__dirname, '..', 'dist', 'lock-owner.js'))}).takeLongLock(${JSON.stringify(lock)});console.log(typeof r==='function'?'mine':'other');setTimeout(()=>{},1500)`;
  for (let round = 0; round < 3; round += 1) {
    await fs.writeFile(lock, JSON.stringify({ id: 'x', pid: gone.pid, at: new Date(Date.now() - 600_000).toISOString(), mark: 'm' }));
    const answers = await Promise.all(Array.from({ length: 6 }, async () => {
      const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
      const [line] = await once(child.stdout, 'data');
      await once(child, 'exit');
      return String(line).trim();
    }));
    assert.equal(answers.filter((answer) => answer === 'mine').length, 1, answers.join());
    await fs.rm(lock, { force: true });
  }
});
