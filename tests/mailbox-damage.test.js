// Faults that Duet found by reading and Dot proved: an answer that never came, a damaged file,
// a correction that got lost, and an inbox that finished work filled for good.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
require('./helpers/require-fresh-dist')();
const { MailboxStore } = require('../dist/mailbox.js');
const { HarnessServer } = require('../dist/harness.js');
const { callSeatTool } = require('../dist/worker-client.js');
const { cliBusClient } = require('../dist/brain/bus-client.js');

const DAY = 86_400_000;
async function box(t, options) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-damage-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const store = new MailboxStore(root, options);
  await store.ensureInitialized(['claude', 'codex', 'grok']);
  const inbox = path.join(root, '.ai-bus', 'runtime', 'mailbox', 'inbox');
  const send = (to, subject, more = {}) => store.send({ from: 'claude', to, subject, body: 'x', ...more });
  return { root, store, inbox, send };
}

test('a transcript that cannot be written does not make a delivered message look failed', async (t) => {
  const { root, store, send } = await box(t);
  const transcript = path.join(root, '.ai-bus', 'runtime', 'mailbox', 'transcript.md');
  await fs.rm(transcript);
  await fs.mkdir(transcript);
  assert.equal((await send('codex', 'hello')).seq, 1);
  assert.equal((await store.inbox('codex')).length, 1);
});

test('a slow git does not hold the lock, and a message that is too large is refused', async (t) => {
  const { store, send } = await box(t);
  let answer;
  const real = store.gitStamp.bind(store);
  store.gitStamp = () => new Promise((resolve) => { answer = resolve; });
  const slow = send('codex', 'slow');
  await new Promise(setImmediate);
  store.gitStamp = real;
  await send('grok', 'quick');
  answer(undefined);
  assert.equal((await slow).seq, 2);
  await assert.rejects(send('codex', 'large', { body: 'x'.repeat(256 * 1024 + 1) }), /larger than 256 KB/);
});

for (const [name, content] of [['empty', ''], ['cut off', '{"seq":1,'], ['without a message', 'null']]) {
  test(`one damaged message file (${name}) stops nobody and is named`, async (t) => {
    const { store, inbox, send } = await box(t);
    await send('codex', 'first'); await send('codex', 'second'); await send('grok', 'third');
    const file = (await fs.readdir(inbox)).sort()[0];
    await fs.writeFile(path.join(inbox, file), content);
    assert.deepEqual((await store.inbox('codex')).map((message) => message.seq), [2]);
    await store.acknowledge('codex', [2]);
    await store.read('grok');
    assert.equal((await send('codex', 'fourth')).seq, 4);
    for (const text of [(await store.status()).damagedWarning, (await store.statusBrief()).damagedWarning, (await store.doctor()).problems.join('\n')]) {
      assert.ok(text.includes(`Message file ${file} is damaged and left out.`), text);
    }
    assert.equal(await fs.readFile(path.join(inbox, file), 'utf8'), content, 'the file stays as it is');
  });
}

test('a correction that cannot be written leaves the old task in place', async (t) => {
  const { store, send } = await box(t);
  await send('codex', 'the task');
  const real = store.atomicJson.bind(store);
  store.atomicJson = async (file, value) => {
    if (value?.subject === 'corrected') throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    return real(file, value);
  };
  await assert.rejects(send('codex', 'corrected', { supersedes: 1 }), /no space/);
  store.atomicJson = real;
  assert.deepEqual((await store.inbox('codex')).map((message) => message.subject), ['the task']);
});

test('doctor names a task that was taken back in favour of nothing or of a foreign message', async (t) => {
  const { store, inbox, send } = await box(t);
  await send('codex', 'the task'); await send('grok', 'other');
  const file = path.join(inbox, (await fs.readdir(inbox)).sort()[0]);
  for (const [by, text] of [[9, /in favour of #9, which does not exist/], [2, /in favour of #2, which is a message between other seats/]]) {
    await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), supersededBy: by }));
    assert.match((await store.doctor()).problems.join('\n'), text);
  }
});

test('finished work with evidence and messages set aside leave the inbox after a while', async (t) => {
  let now = Date.now();
  const { store, send } = await box(t, { now: () => now });
  await store.configureRetention({ keepRecent: 0 });
  await send('codex', 'with evidence'); await send('codex', 'set aside');
  await send('grok', 'the newest, which keeps the baton');
  await store.acknowledge('codex', [1]);
  await store.recordEvidence({ agent: 'codex', workId: 1, subject: 'a.txt', statement: 'done' });
  await store.park('codex', 2, 'three tries');
  const hot = async () => (await store.status()).queueView.hot;
  now += 20 * DAY;
  await store.archive();
  assert.equal(await hot(), 3, 'both stay for now');
  now += 20 * DAY;
  await store.archive();
  assert.equal(await hot(), 2, 'the evidence held it for thirty days');
  now += 60 * DAY;
  await store.archive();
  assert.equal(await hot(), 1, 'a message set aside stays for ninety days');
});

async function server(t) {
  const { root } = await box(t);
  await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify({ version: 1, capabilities: [] }));
  const credentialsDir = path.join(root, '.credentials');
  const harness = new HarnessServer(root, { token: 'test-token', credentialsDir });
  await harness.start(0);
  t.after(() => harness.stop());
  const cli = (...args) => promisify(execFile)(process.execPath, [path.join(__dirname, '../dist/worker-client.js'), args[0], '--root', root, '--seat', 'codex', '--credentials-dir', credentialsDir, ...args.slice(1)]);
  return { root, harness, credentialsDir, cli };
}

test('the command read shows the mail first and then marks exactly that', async (t) => {
  const { harness, cli } = await server(t);
  for (const subject of ['one', 'two']) await harness.mailbox.send({ from: 'claude', to: 'codex', subject, body: 'x' });
  const order = [];
  const { inbox, acknowledge } = harness.mailbox;
  harness.mailbox.inbox = (...input) => { order.push('look'); return inbox.apply(harness.mailbox, input); };
  harness.mailbox.acknowledge = (...input) => { order.push(`mark ${input[1]}`); return acknowledge.apply(harness.mailbox, input); };
  const first = JSON.parse((await cli('read')).stdout).result;
  assert.deepEqual([first.messages.map((message) => message.seq), first.hasMore], [[1], true]);
  assert.deepEqual(order.slice(0, 2), ['look', 'mark 1']);
  assert.deepEqual((await inbox.call(harness.mailbox, 'codex')).map((message) => message.seq), [2]);
  harness.mailbox.acknowledge = async () => { throw new Error('busy'); };
  const failed = await cli('read').catch((error) => error);
  assert.match(failed.stdout, /"subject":"two"/);
  assert.match(failed.stderr, /shown but may still count as unread.*read --seqs 2/);
});

test('a send without an answer says how to ask again without sending twice', async (t) => {
  const { harness, cli } = await server(t);
  const { send } = harness.mailbox;
  harness.mailbox.send = async (...input) => { await new Promise((resolve) => setTimeout(resolve, 600)); return send.apply(harness.mailbox, input); };
  const args = ['send', '--to', 'claude', '--subject', 'slow', '--body', 'x'];
  const failed = await cli(...args, '--request-timeout-ms', '200').catch((error) => error);
  const id = /--request-id ([0-9a-f-]{36})/.exec(failed.stderr)?.[1];
  assert.ok(id, failed.stderr);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(JSON.parse((await cli(...args, '--request-id', id)).stdout).result.seq, 1);
  assert.equal((await harness.mailbox.inbox('claude')).length, 1);
});

test('a worker that cannot look into its inbox does not take that for no mail', async (t) => {
  const { root, credentialsDir, harness } = await server(t);
  const bus = cliBusClient({ root, callSeatTool: (options, ...more) => callSeatTool({ ...options, credentialsDir }, ...more) });
  assert.deepEqual(await bus.peek('codex'), []);
  harness.mailbox.inbox = async () => { throw new Error('the disk is busy'); };
  await assert.rejects(bus.peek('codex'), /disk is busy/);
});

test('a message file that holds another message counts as damaged, and the other one stays unread once', async (t) => {
  const { store, inbox, send } = await box(t);
  await send('codex', 'first'); await send('codex', 'second');
  const [one, two] = (await fs.readdir(inbox)).sort();
  await fs.copyFile(path.join(inbox, two), path.join(inbox, one));
  assert.deepEqual((await store.inbox('codex')).map((message) => message.seq), [2]);
  assert.match((await store.status()).damagedWarning, /000001/);
});

test('a full disk right after the delivery does not make the sender send it twice', async (t) => {
  const { store, send } = await box(t);
  const real = store.writeStateUnsafe.bind(store);
  let full = true;
  store.writeStateUnsafe = async (state) => {
    if (full && state.seq === 1) { full = false; throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); }
    return real(state);
  };
  const first = await send('codex', 'once');
  assert.equal(first.seq, 1);
  assert.match(first.deliveryWarning, /delivered, don't send it again/);
  assert.equal((await send('codex', 'next')).seq, 2);
  assert.deepEqual((await store.inbox('codex')).map((message) => message.seq), [1, 2]);
});
