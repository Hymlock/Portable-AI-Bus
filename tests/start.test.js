const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { spawn, spawnSync } = require('node:child_process');
const { listNodeProcesses, onSyncedDrive, processesForRoot, stopExactProcesses } = require('../scripts/bus-processes');
const BUS_UP = path.join(__dirname, '..', 'scripts', 'bus-up.js');

function setup(t, folder = 'project') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-ai-bus-start-'));
  const root = path.join(base, folder);
  fs.mkdirSync(root);
  t.after(async () => {
    await stopExactProcesses(processesForRoot(listNodeProcesses(), root));
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  fs.writeFileSync(path.join(base, 'none.js'), 'process.exit(0);'); // so no real worker can start
  // 14 s ends bus-up before its own
  // 15 s wait for a server is over.
  const up = (...args) => spawnSync(process.execPath, [BUS_UP, '--root', root, '--brain', path.join(base, 'none.js'), ...args], {
    encoding: 'utf8', timeout: 14_000, env: { ...process.env, HOME: base, USERPROFILE: base }
  });
  const owner = (pid) => {
    const dir = path.join(root, '.ai-bus', 'runtime', 'harness');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'server.lock'), JSON.stringify({ instanceId: 'other', pid }));
  };
  return { base, root, up, owner };
}

test('a server inside another program is named at once', (t) => {
  const { up, owner } = setup(t);
  owner(process.pid);
  const result = up();
  assert.equal(result.status, 1, 'bus-up must end by itself');
  assert.match(result.stderr, new RegExp(`process ${process.pid}\\) already runs the server`));
  assert.match(result.stderr, /Stop This Window's Server/);
});

test('other settings are refused before anything starts, with the command to use', async (t) => {
  const { base, root, up, owner } = setup(t);
  owner(process.pid);
  const fake = path.join(base, 'bus-supervise.js');
  fs.writeFileSync(fake, 'console.log("up"); setInterval(() => {}, 1000);');
  const child = spawn(process.execPath, [fake, '--root', root, '--workdir', root,
    '--brain', path.join(base, 'none.js'), '--seats', 'codex,grok'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const result = up('--console', 'codex');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already running in this project with other settings/);
  assert.match(result.stderr, /bus-restart\.js.* --console codex/);
});

test('a synced folder gets a warning at the first start only, and no refusal', (t) => {
  const { root, up, owner } = setup(t, 'OneDrive - Firm');
  owner(process.pid); // ends the run early, after the warning
  assert.match(up().stdout, /copied to the cloud[\s\S]*workdir/, 'the start must go on after the warning');
  fs.writeFileSync(path.join(root, '.ai-bus', 'runtime', 'harness-serve.log'), '');
  assert.doesNotMatch(up().stdout, /copied to the cloud/);
  for (const parts of [['Users', 'a', 'Library', 'CloudStorage', 'Dropbox', 'p'], ['Users', 'a', 'iCloudDrive', 'p'], ['Users', 'a', 'Dropbox (Personal)', 'p']])
    assert.equal(onSyncedDrive(parts.join('/')), true, parts.join('/'));
  for (const parts of [['Users', 'a', 'onedrive-tools', 'p'], ['Users', 'a', 'My Drivers', 'p']])
    assert.equal(onSyncedDrive(parts.join('\\')), false, parts.join('/'));
});

test('a worker with other settings is refused before anything starts, also without a supervisor', async (t) => {
  const { base, root, up } = setup(t);
  const dir = path.join(base, 'brain');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'cli.js'), 'console.log("up"); setInterval(() => {}, 1000);');
  const child = spawn(process.execPath, [path.join(dir, 'cli.js'), '--root', root, '--workdir', root,
    '--brain', path.join(base, 'other.js'), '--seat', 'grok'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const result = up();
  assert.match(result.stderr, /already running in this project with other settings/);
  assert.equal(fs.existsSync(path.join(root, '.ai-bus')), false, 'nothing was written');
});

test('a start after a night goes on, although a worker still has the turn', async (t) => {
  const { base, root } = setup(t);
  const { MailboxStore } = require('../dist/mailbox.js');
  const store = new MailboxStore(root);
  await store.ensureInitialized(['claude', 'codex']);
  await store.send({ from: 'claude', to: 'codex', kind: 'task', subject: 'evening', body: 'go on' });
  const file = path.join(root, '.ai-bus', 'runtime', 'mailbox', 'state.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(state.baton.holder, 'codex');
  state.baton.since = new Date(Date.now() - 12 * 3_600_000).toISOString();
  fs.writeFileSync(file, JSON.stringify(state));
  const result = spawnSync(process.execPath, [BUS_UP, '--root', root, '--brain', path.join(base, 'none.js'), '--brains', 'codex'],
    { encoding: 'utf8', timeout: 90_000, env: { ...process.env, HOME: base, USERPROFILE: base } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /codex's turn for 12 hours[^]*reassign --to claude[^]*brain:codex +started[^]*supervisor   started/);
});

test('a server that is just starting is waited for, not doubled and not called VS Code', async (t) => {
  const { base, root, up, owner } = setup(t);
  const dir = path.join(base, 'dist');
  fs.mkdirSync(dir);
  // The project is its working folder, and it takes the lock two seconds before it says where it answers.
  fs.writeFileSync(path.join(dir, 'harness.js'), `const fs = require('fs');
    setTimeout(() => fs.writeFileSync('.ai-bus/runtime/harness/endpoint.json', JSON.stringify({ pid: process.pid })), 3000);
    console.log('up'); setInterval(() => {}, 1000);`);
  const child = spawn(process.execPath, [path.join(dir, 'harness.js'), 'serve', '--root', '.', '--workdir', '.'],
    { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.once('data', resolve));
  owner(child.pid);
  const result = up('--brains', 'none');
  // On a busy computer it has found its address before the start looks for the first time.
  assert.match(result.stdout, /harness      (?:started|already serving)/, result.stderr);
  assert.doesNotMatch(result.stderr, /VS Code/);
  assert.equal(fs.existsSync(path.join(root, '.ai-bus', 'runtime', 'harness-serve.log')), false, 'no second server');
});
