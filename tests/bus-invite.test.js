const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { HarnessServer } = require('../dist/harness.js');
const { takeLongLock } = require('../dist/lock-owner.js');
const { MailboxStore } = require('../dist/mailbox.js');

const REPO = path.join(__dirname, '..');

// The server runs in this process, so the command must not block it: spawn, never spawnSync.
const run = (program, args) => new Promise((done) => {
  const child = spawn(process.execPath, [program, ...args], { windowsHide: true });
  let out = '', err = '';
  child.stdout.on('data', (part) => { out += part; });
  child.stderr.on('data', (part) => { err += part; });
  child.on('close', (code) => done({ code, out, err }));
});

test('bus-invite gives a seat, sends a test, prints a prompt that works, and sees the answer', async (t) => {
  // A space and an umlaut in the folder name: the prompt has to work there too.
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pab-invite-')), "O'Neil & Käse %TEMP% (new)");
  fs.mkdirSync(root);
  const staged = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'install-bin.js'), '--to', path.join(root, '.ai-bus'), '--allow-dirty'],
    { encoding: 'utf8', windowsHide: true });
  assert.equal(staged.status, 0, staged.stderr);
  assert.equal((await run(path.join(root, '.ai-bus', 'bin', 'mailbox.js'), ['init', '--root', root, '--agents', 'claude,dot'])).code, 0);
  const store = new MailboxStore(root);
  const harness = new HarnessServer(root, { workdir: root, leaseSweepMs: 200 });
  await harness.start(0);
  t.after(async () => { await harness.stop(); fs.rmSync(path.dirname(root), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

  const invite = (...options) => run(path.join(REPO, 'scripts', 'bus-invite.js'), ['--root', root, '--from', 'claude', ...options]);
  const client = (...args) => run(path.join(root, '.ai-bus', 'bin', 'worker-client.js'), args);

  const first = await invite('--to', 'codex');
  assert.equal(first.code, 0, first.err);
  const prompt = first.out.split(/^-{10,}$/m)[1];
  const [, seq] = prompt.match(/see message (\d+),/);
  const word = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'runtime', 'invites', 'codex.json'), 'utf8')).word;
  assert.ok(prompt.includes(root) && prompt.includes('`codex` seat') && !/undefined|NaN|NUMBER|BEFORE/.test(prompt));
  assert.ok(!first.out.includes(word), 'the word must come from the bus, not from the prompt');
  assert.doesNotMatch(first.out, /token|authorization/i);

  // Follow the prompt as the new assistant would.
  const inbox = await client('inbox', '--root', root, '--seat', 'codex', '--after-seq', prompt.match(/--after-seq (\d+)/)[1]);
  assert.equal(inbox.code, 0, inbox.err);
  assert.ok(inbox.out.includes(word));

  const check = () => invite('--to', 'codex', '--check');
  const guard = takeLongLock(path.join(root,'.ai-bus','runtime','invites','codex.lock'));
  assert.equal(typeof guard,'function');
  try { const busy=await check();assert.equal(busy.code,1);assert.match(busy.err,/inviting codex at this moment/); } finally { guard(); }
  assert.equal((await check()).code, 1, 'no answer yet');
  const reply = (body) => client('send', '--root', root, '--seat', 'codex', '--to', 'claude', '--kind', 'report', '--preserve-baton', '--subject', 'Connected', '--body', body);
  assert.equal((await reply('ready')).code, 0);
  assert.equal((await check()).code, 1, 'an answer without the word is no proof');
  assert.equal((await reply(`Ready, ${word}.`)).code, 0);
  assert.equal((await client('read', '--root', root, '--seat', 'claude')).code, 0);   // it counts after it was read, too
  const seen = await check();
  assert.equal(seen.code, 0, seen.err);
  assert.equal((await store.status()).baton, null, 'the test must not hand out the baton');

  // Somebody is on the seat now.
  const again = await invite('--to', 'codex');
  assert.equal(again.code, 1);
  assert.match(again.err, /wrote a message 0 min ago/);
  assert.equal((await invite('--to', 'codex', '--again')).code, 0);
  assert.equal((await check()).code, 1, 'the old answer no longer counts');

  // Two at once: one test, one prompt.
  const both = await Promise.all([invite('--to', 'helper'), invite('--to', 'helper')]);
  assert.deepEqual(both.map((one) => one.code).sort(), [0, 1], both.map((one) => one.err).join());

  // Two at once on a seat that was invited before, both with --again.
  const tests = () => fs.readdirSync(path.join(root, '.ai-bus', 'runtime', 'mailbox', 'inbox')).filter((name) => name.endsWith('-claude-to-helper.json')).length;
  const invites = path.join(root, '.ai-bus', 'runtime', 'invites');
  const sofar = tests();
  const twice = await Promise.all([invite('--to', 'helper', '--again'), invite('--to', 'helper', '--again')]);
  assert.equal(tests() - sofar, twice.filter((one) => one.code === 0).length, 'one test for each prompt');
  // While somebody holds the seat, --again doesn't help, and the lock stays theirs.
  const lock = path.join(invites, 'helper.lock');
  const giveBack = takeLongLock(lock);
  const held = await invite('--to', 'helper', '--again');
  assert.equal(held.code, 1);
  assert.match(held.err, /at this moment/);
  assert.ok(fs.existsSync(lock));
  giveBack();
  // Cut off after sending, before the number was noted: the test is found again, and nothing goes out twice.
  const note = JSON.parse(fs.readFileSync(path.join(invites, 'helper.json'), 'utf8'));
  fs.writeFileSync(path.join(invites, 'helper.json'), JSON.stringify({ ...note, seq: undefined }));
  assert.match((await invite('--to', 'helper')).err, /was invited by claude/);
  assert.match((await invite('--to', 'helper', '--check')).err, /hasn't answered/);
  // The seat of an assistant on another computer.
  const relay = path.join(root, '.ai-bus', 'runtime', 'shared-relay-results');
  fs.mkdirSync(relay, { recursive: true });
  fs.writeFileSync(path.join(relay, 'policy.json'), JSON.stringify({ remoteSeat: 'dot' }));
  assert.match((await invite('--to', 'dot', '--again')).err, /through GitHub/);
  assert.deepEqual(fs.readdirSync(invites).sort(), ['codex.json', 'helper.json'], 'nothing left lying about');

  // Taking a seat out while the bus runs: claims and baton become free, its key ends, its mail stays, and it can come back.
  const mailbox = (...args) => run(path.join(root, '.ai-bus', 'bin', 'mailbox.js'), [args[0], '--root', root, ...args.slice(1)]);
  fs.writeFileSync(path.join(root, 'thing.txt'), 'x');
  await store.claim({ agent: 'helper', paths: ['thing.txt'], why: 'work' });
  await store.reassignBaton({ to: 'helper', reason: 'test', force: true });
  const seats = path.join(root, '.ai-bus', 'runtime');
  const endpoint = () => JSON.parse(fs.readFileSync(path.join(seats, 'harness', 'endpoint.json'), 'utf8'));
  const token = harness.seatTokenPaths.get('helper');
  const key = fs.readFileSync(token, 'utf8').trim();
  const withOldKey = async () => (await fetch(`http://127.0.0.1:${endpoint().port}/v1/tools`, { headers: { authorization: `Bearer ${key}` } })).status;
  assert.equal(await withOldKey(), 200);
  fs.writeFileSync(path.join(seats, 'managed-workers.json'), JSON.stringify({ console: 'claude', seats: ['helper', 'grok'] }));
  const busy = await mailbox('init', '--remove-agents', 'helper');
  assert.match(busy.err, /still works in the background[^]*--console claude --brains grok/);
  fs.unlinkSync(path.join(seats, 'managed-workers.json'));
  assert.match((await mailbox('init', '--remove-agents', 'dot')).err, /through GitHub/);
  assert.match((await mailbox('init', '--remove-agents', 'nobody')).err, /not a seat/);
  const working = takeLongLock(path.join(seats, 'brain-helper.lock'));
  assert.match((await mailbox('init', '--remove-agents', 'helper')).err, /still finishing its task/);
  working();
  const mailBefore = tests();
  const waiting = client('listen', '--root', root, '--seat', 'helper', '--deadline-s', '20', '--after-seq', '99999');
  await new Promise((done) => setTimeout(done, 1500));
  const gone = await mailbox('init', '--remove-agents', 'helper');
  assert.equal(gone.code, 0, gone.err);
  assert.match(gone.out, /released: thing\.txt[^]*baton is free[^]*unread messages: \d/);
  assert.equal(await withOldKey(), 401, 'at once, not after a while');
  const until = async (what) => { for (let i = 0; i < 50 && !(await what()); i++) await new Promise((done) => setTimeout(done, 100)); assert.ok(await what()); };
  await until(async () => await withOldKey() === 401);
  await until(() => !fs.existsSync(token) && !endpoint().seats.includes('helper'));
  const late = await run(path.join(REPO, 'dist', 'worker-client.js'), ['status', '--root', root, '--seat', 'helper']);
  assert.equal(late.code === 0, false);
  assert.ok(!endpoint().seats.includes('helper') && endpoint().seats.includes('codex'));
  const after = await store.status();
  assert.ok(!after.agents.includes('helper') && after.baton === null && !after.claims.helper);
  assert.equal((await client('inbox', '--root', root, '--seat', 'codex')).code, 0, 'the others go on');
  assert.equal(tests(), mailBefore, 'its mail stays');
  assert.equal((await invite('--to', 'helper', '--again')).code, 0, 'it comes back under the same name');
  assert.equal(await withOldKey(), 401, 'with a new key');
  assert.notEqual((await waiting).code, 0, 'the one who was listening hears nothing more');
  // Out and back in before the server looks again.
  const second = fs.readFileSync(harness.seatTokenPaths.get('helper'), 'utf8').trim();
  const ask = async (value) => (await fetch(`http://127.0.0.1:${endpoint().port}/v1/tools`, { headers: { authorization: `Bearer ${value}` } })).status;
  assert.equal(await ask(second), 200);
  await store.removeAgents(['helper']);
  await store.ensureInitialized(['helper'], 50, true);
  assert.equal(await ask(second), 401);
  await until(async () => { try { return await ask(fs.readFileSync(harness.seatTokenPaths.get('helper'), 'utf8').trim()) === 200; } catch { return false; } });
  assert.equal(await ask(second), 401);

  // Refused without a trace.
  const before = (await store.status()).agents;
  for (const [seat, why] of [['Codex', /called "codex"/], ['claude', /invite itself/], ['operator', /something else/], ['NONE', /something else/], ['Gemini', /small letters/], ['a b', /can't be a seat/]]) {
    const refused = await invite('--to', seat);
    assert.equal(refused.code, 1);
    assert.match(refused.err, why);
  }
  await store.halt('dinner');
  assert.match((await invite('--to', 'newcomer')).err, /paused/);
  assert.deepEqual((await store.status()).agents, before);
});
