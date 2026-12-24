const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
require('./helpers/require-fresh-dist')();
const { MailboxStore } = require('../dist/mailbox');
const { HarnessServer } = require('../dist/harness');

async function fixture(t, cleanup = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-preserve-baton-'));
  if (cleanup) t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const mailbox = new MailboxStore(root);
  await mailbox.ensureInitialized(['relay', 'recipient', 'third']);
  const base = { from: 'relay', to: 'recipient', kind: 'note', subject: 'relay note', body: 'informational only' };
  return { root, mailbox, base };
}
test('preserveBaton atomically retains another seat, exact original since/reason, and delivery', async t => {
  const { mailbox, base } = await fixture(t);
  await mailbox.send({ ...base, to: 'third', subject: 'original decision' });
  const original = (await mailbox.snapshot()).baton;
  assert.equal(original.holder, 'third');
  const sent = await mailbox.send({ ...base, preserveBaton: true });
  assert.deepEqual((await mailbox.snapshot()).baton, original);
  assert.ok((await mailbox.inbox('recipient')).some(x => x.seq === sent.seq));
  await mailbox.send({ ...base, keepBaton: true });
  assert.equal((await mailbox.snapshot()).baton.holder, 'relay', 'existing keepBaton still assigns sender');
  await mailbox.send({ ...base, preserveBaton: false });
  assert.equal((await mailbox.snapshot()).baton.holder, 'recipient', 'false retains ordinary handoff');
});
test('preserveBaton with null baton remains unheld and invalid flags create no durable delivery', async t => {
  const { mailbox, base } = await fixture(t);
  assert.equal((await mailbox.snapshot()).baton, null);
  await mailbox.send({ ...base, preserveBaton: true });
  assert.equal((await mailbox.snapshot()).baton, null);
  const before = await mailbox.snapshot();
  for (const fields of [
    { keepBaton: true, preserveBaton: true },
    { keepBaton: false, preserveBaton: true },
    { keepBaton: true, preserveBaton: false },
    { preserveBaton: 'true' }
  ]) await assert.rejects(mailbox.send({ ...base, ...fields }), /preserveBaton/i);
  const after = await mailbox.snapshot();
  assert.equal(after.seq, before.seq);
  assert.equal(after.round, before.round);
  assert.equal(after.baton, null);
  assert.equal((await mailbox.inbox('recipient')).length, 1);
});
test('authenticated harness advertises and forwards preserveBaton without broadening actor authorization', async t => {
  const { root, mailbox, base } = await fixture(t, false);
  await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify({ version: 1, capabilities: [] }));
  const server = new HarnessServer(root, { token: 'test-operator-token',
    seatTokens: { relay: 'test-relay-token', recipient: 'test-recipient-token', third: 'test-third-token' },
    credentialsDir: path.join(root, '.credentials') });
  t.after(async () => { await server.stop(); await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const endpoint = await server.start(0);
  const request = async (url, body) => {
    const response = await fetch(`http://127.0.0.1:${endpoint.port}${url}`, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { authorization: 'Bearer test-relay-token', 'content-type': 'application/json' }
    });
    return { status: response.status, body: await response.json() };
  };
  const tools = await request('/v1/tools');
  const send = tools.body.tools.find(x => x.name === 'mailbox_send');
  assert.equal(send.inputSchema.properties.preserveBaton.type, 'boolean');
  await mailbox.send({ ...base, to: 'third', subject: 'decision to third' });
  const before = await mailbox.snapshot();
  const post = (input, requestId) => request('/v1/tool', { requestId, name: 'mailbox_send', input });
  const reply = await post({ ...base, preserveBaton: true }, 'preserve-1');
  assert.equal(reply.status, 200);
  assert.deepEqual((await mailbox.snapshot()).baton, before.baton);
  const replay = await post({ ...base, preserveBaton: true }, 'preserve-1');
  assert.equal(replay.body.result.seq, reply.body.result.seq);
  const conflicting = await post({ ...base, preserveBaton: true, keepBaton: false }, 'conflict');
  assert.equal(conflicting.status, 400);
  const invalid = await post({ ...base, preserveBaton: 'true' }, 'invalid');
  assert.equal(invalid.status, 400);
  const foreign = await post({ ...base, from: 'third', preserveBaton: true }, 'foreign');
  assert.equal(foreign.status, 403);
  const after = await mailbox.snapshot();
  assert.equal(after.seq, before.seq + 1);
  assert.deepEqual(after.baton, before.baton);
});

test('direct mailbox CLI preserves a third holder without silently ignoring flag', async t => {
  const { mailbox, root, base } = await fixture(t);
  await mailbox.send({ ...base, to: 'third', subject: 'original CLI decision' });
  const before = await mailbox.snapshot();
  const args = [path.join(__dirname, '../dist/mailbox.js'), 'send', '--root', root,
    '--from', 'relay', '--to', 'recipient', '--subject', 'CLI message', '--body', 'note'];
  execFileSync(process.execPath, [...args, '--preserve-baton', 'true'], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual((await mailbox.snapshot()).baton, before.baton);
  assert.throws(() => execFileSync(process.execPath, [...args, '--preserve-baton', '--keep-baton', 'false'],
    { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }), /mutually exclusive/);
  assert.equal((await mailbox.snapshot()).seq, before.seq + 1);
});
