const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { HarnessServer } = require('../dist/harness.js');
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
