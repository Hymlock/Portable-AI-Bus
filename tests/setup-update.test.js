'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const Module = require('node:module');
require('./helpers/require-fresh-dist')();

// The records that the bus keeps in the user's own folder go to a folder of this test.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-home-'));
process.env.USERPROFILE = process.env.HOME = HOME;
test.after(() => fs.promises.rm(HOME, { recursive: true, force: true }));
const BUS = path.join(__dirname, '..');
const tool = (command, root, ...rest) => JSON.parse(spawnSync(process.execPath, [path.join(BUS, 'setup', 'app', 'bus-tool.js'), command, '--bus', BUS, '--root', root, ...rest], { encoding: 'utf8', windowsHide: true }).stdout);
/** The bus as VS Code runs it. */
function vscodeBus() {
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (_, fallback) => fallback }), workspaceFolders: [] }, window: {} } : load.call(this, request, ...rest); };
  try { return new (require('../dist/bus.js').WorkspaceBus)({ extensionUri: { fsPath: BUS }, workspaceState: { get: (_, fallback) => fallback, update: async () => {} }, extension: { packageJSON: require('../package.json') } }); } finally { Module._load = load; }
}
const project = (t) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-update-')); t.after(() => fs.promises.rm(root, { recursive: true, force: true })); assert.equal(tool('add', root).state, 'off'); return root; };
const inBus = (root, name) => path.join(root, '.ai-bus', name);
const edit = (file, change) => { const value = JSON.parse(fs.readFileSync(file, 'utf8')); change(value); fs.writeFileSync(file, JSON.stringify(value)); };
const OLD = '// the old program';

test('an update keeps who plans, builds and reviews, and brings back a cut-off project with its mail', (t) => {
  const root = project(t);
  edit(inBus(root, 'workflow.json'), (w) => { w.roles.reviewer = 'grok'; });
  const mail = fs.readFileSync(inBus(root, 'runtime/mailbox/state.json'), 'utf8');
  fs.unlinkSync(inBus(root, 'bin/mailbox.js'));
  assert.notEqual(tool('status', root).state, 'none');
  const answer = tool('update', root);
  assert.equal(answer.current, true, JSON.stringify(answer));
  assert.equal(JSON.parse(fs.readFileSync(inBus(root, 'workflow.json'), 'utf8')).roles.reviewer, 'grok');
  assert.equal(JSON.parse(fs.readFileSync(inBus(root, 'runtime/mailbox/state.json'), 'utf8')).createdAt, JSON.parse(mail).createdAt);
});

test('the small window offers the start of the microphone helper only in a project with the spoken mute', { skip: process.platform !== 'win32' }, (t) => {
  const root = project(t), file = inBus(root, 'joint-voice.json');
  assert.deepEqual(tool('microphone', root), { uses: false });
  for (const virtualMicrophone of ['', false]) { fs.writeFileSync(file, JSON.stringify({ virtualMicrophone })); assert.deepEqual(tool('microphone', root), { uses: false }); }
  fs.writeFileSync(file, JSON.stringify({ virtualMicrophone: 'CABLE Input' }));
  const seen = tool('microphone', root); // only looks, and changes nothing in Windows
  assert.equal(seen.uses, true); assert.equal(typeof seen.on, 'boolean');
});

test('an update that is refused changes no program', async (t) => {
  const root = project(t), program = inBus(root, 'bin/mailbox.js');
  const refused = (words) => { fs.writeFileSync(program, OLD); assert.match(tool('update', root).error ?? '', words); assert.equal(fs.readFileSync(program, 'utf8'), OLD); };

  edit(inBus(root, 'install-state.json'), (s) => { s.extensionVersion = '99.0.0'; });
  refused(/newer bus version 99\.0\.0/);
  edit(inBus(root, 'install-state.json'), (s) => { s.extensionVersion = '0.0.1'; });

  await vscodeBus().suspend(root);
  refused(/Bring the Bus's Files Back/);
  await vscodeBus().resume(root);

  // Another program holds the server's lock, as a VS Code window does.
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' });
  t.after(() => other.kill());
  const lock = inBus(root, 'runtime/harness/server.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: other.pid }));
  refused(/still runs the server/);
  fs.unlinkSync(lock);
  assert.equal(tool('update', root).current, true);
});
