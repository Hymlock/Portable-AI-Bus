const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  bootstrapCoordinationRoot,
  identifyNodeProcess,
  optionFromCommandLine,
  processesForRoot,
  samePath
} = require('../scripts/bus-processes.js');

// Generate fictional Windows paths, not local machine/user paths.
const fakeWin = (drive, ...parts) => `${drive}:${String.fromCharCode(92)}${parts.join(String.fromCharCode(92))}`;
test('process identity parser keeps root, workdir, seat, and brain distinct', () => {
  const root = fakeWin('C','bus root'), workdir = fakeWin('D','repo path');
  const command = `node "${fakeWin('C','kit path','dist','brain','cli.js')}" --root "${root}" --workdir "${workdir}" --seat grok --brain "${fakeWin('C','kit path','brains','agent-seat.js')}"`;
  assert.equal(optionFromCommandLine(command, '--root'), root);
  const identity = identifyNodeProcess({ pid: 42, commandLine: command });
  assert.equal(identity.type, 'brain');
  assert.equal(identity.seat, 'grok');
  assert.equal(identity.root, root);
  assert.equal(identity.workdir, workdir);
});

test('exact-root selection never captures a same-seat process from another Bus', () => {
  // Root selection requires absolute host paths. Parser cases still exercise Windows quoting.
  const host = (...parts) => path.resolve(path.parse(process.cwd()).root, ...parts);
  const brain = host('kit','brains','agent-seat.js'), cli = host('kit','dist','brain','cli.js');
  const first = identifyNodeProcess({pid:10,commandLine:`node ${cli} --root ${host('bus-a')} --workdir ${host('repo-a')} --seat codex --brain ${brain}`});
  const second = identifyNodeProcess({pid:11,commandLine:`node ${cli} --root ${host('bus-b')} --workdir ${host('repo-b')} --seat codex --brain ${brain}`});
  assert.deepEqual(processesForRoot([first, second], host('bus-a')).map((item) => item.pid), [10]);
  assert.equal(samePath(first.workdir, host('repo-a')), true);
  assert.equal(samePath(first.workdir, second.workdir), false);
});

test('supervisor identity includes the configuration bus-up uses for idempotence', () => {
  const root = fakeWin('C','bus root'), workdir = fakeWin('D','repo path'), brain = fakeWin('C','kit','brains','agent-seat.js');
  const command = `node ${fakeWin('C','kit','scripts','bus-supervise.js')} --root "${root}" --workdir "${workdir}" --brain "${brain}" --seats codex,grok`;
  const identity = identifyNodeProcess({ pid: 43, commandLine: command });
  assert.equal(identity.type, 'supervisor');
  assert.equal(identity.root, root);
  assert.equal(identity.workdir, workdir);
  assert.deepEqual(identity.seats, ['codex', 'grok']);
  assert.equal(identity.brain, brain);
});

test('canonical path equality resolves trailing separators and directory links', async (t) => {
  const fixture = await fsp.mkdtemp(path.join(os.tmpdir(), 'portable-ai-bus-canonical-'));
  const target = path.join(fixture, 'target');
  const alias = path.join(fixture, 'alias');
  await fsp.mkdir(target);
  await fsp.symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => fsp.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  assert.equal(samePath(`${target}${path.sep}`, alias), true);
});

test('coordination bootstrap installs missing config and bins without overwriting operator config', async (t) => {
  const fixture = await fsp.mkdtemp(path.join(os.tmpdir(), 'portable-ai-bus-lifecycle-'));
  const repo = path.join(fixture, 'repo');
  const root = path.join(fixture, 'root');
  for (const relative of ['bin', 'templates', 'dist', 'dist/adapters']) {
    await fsp.mkdir(path.join(repo, relative), { recursive: true });
  }
  await fsp.mkdir(root);
  await fsp.writeFile(path.join(repo, 'templates', 'capabilities.json'), '{"version":1,"capabilities":[]}');
  await fsp.writeFile(path.join(repo, 'bin', 'tool-catalog.js'), 'catalog');
  await fsp.writeFile(path.join(repo, 'bin', 'joint-voice.js'), 'joint-voice');
  await fsp.cp(path.join(__dirname, '..', 'bin', 'joint-voice'), path.join(repo, 'bin', 'joint-voice'), {
    recursive: true, filter: (file) => !file.includes('__pycache__')
  });
  await fsp.writeFile(path.join(repo, 'templates', 'tool-catalog.json'), '{"tools":[]}');
  await fsp.writeFile(path.join(repo, 'dist', 'seat-name.js'), 'seat-name');
  await fsp.writeFile(path.join(repo, 'dist', 'lock-owner.js'), 'lock-owner');
  await fsp.writeFile(path.join(repo, 'dist', 'mailbox.js'), 'mailbox');
  await fsp.writeFile(path.join(repo, 'dist', 'evidence.js'), 'evidence');
  await fsp.writeFile(path.join(repo, 'dist', 'claim-walk.js'), 'claim-walk');
  await fsp.writeFile(path.join(repo, 'dist', 'capabilities.js'), 'capabilities');
  await fsp.writeFile(path.join(repo, 'dist', 'jobs.js'), 'jobs');
  await fsp.writeFile(path.join(repo, 'dist', 'outcome-eval.js'), 'outcome-eval');
  await fsp.writeFile(path.join(repo, 'dist', 'relay-dispatch.js'), 'relay-dispatch');
  await fsp.writeFile(path.join(repo, 'dist', 'foreign-text.js'), 'foreign-text');
  await fsp.writeFile(path.join(repo, 'dist', 'remote-host-controller.js'), 'remote-host-controller');
  await fsp.writeFile(path.join(repo, 'dist', 'remote-host-cli.js'), 'remote-host-cli');
  await fsp.writeFile(path.join(repo, 'dist', 'shared-relay-results.js'), 'shared-relay-results');
  await fsp.writeFile(path.join(repo, 'dist', 'relay-activate.js'), 'relay-activate');
  await fsp.writeFile(path.join(repo, 'dist', 'project-specialists.js'), 'project-specialists');
  await fsp.writeFile(path.join(repo, 'dist', 'reward-accounts.js'), 'reward-accounts');
  await fsp.writeFile(path.join(repo, 'dist', 'talent-directory.js'), 'talent-directory');
  await fsp.writeFile(path.join(repo, 'dist', 'specialist-jobs.js'), 'specialist-jobs');
  await fsp.writeFile(path.join(repo, 'dist', 'talent-playbooks.js'), 'talent-playbooks');
  await fsp.writeFile(path.join(repo, 'dist', 'remote-relay.js'), 'remote-relay');
  await fsp.writeFile(path.join(repo, 'dist', 'remote-relay-token.js'), 'remote-relay-token');
  await fsp.writeFile(path.join(repo, 'dist', 'remote-connection.js'), 'remote-connection');
  await fsp.writeFile(path.join(repo, 'dist', 'harness.js'), 'harness');
  await fsp.writeFile(path.join(repo, 'dist', 'worker-client.js'), 'worker-client');
  await fsp.writeFile(path.join(repo, 'dist', 'workspace-key.js'), 'workspace-key');
  await fsp.writeFile(path.join(repo, 'dist', 'adapters', 'skse-devkit.js'), 'adapter');
  t.after(() => fsp.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

  // Assert the exact SET, not a count. `created.length === 4` passed while `harness.js`,
  // `worker-client.js` and `workspace-key.js` were missing, so every documented
  // `.ai-bus/bin/worker-client.js` command failed with MODULE_NOT_FOUND in a bootstrapped root
  // while the docs and the test both looked satisfied. A count cannot notice a wrong mapping.
  const created = bootstrapCoordinationRoot(repo, root);
  const relative = created.map((p) => path.relative(root, p).split(path.sep).join('/')).sort();
  assert.deepEqual(relative, [
    '.ai-bus/bin/capabilities.js',
    '.ai-bus/bin/claim-walk.js',
    '.ai-bus/bin/evidence.js',
    '.ai-bus/bin/foreign-text.js',
    '.ai-bus/bin/harness.js',
    '.ai-bus/bin/jobs.js',
    '.ai-bus/bin/joint-voice.js',
    '.ai-bus/bin/joint-voice/config.example.json',
    '.ai-bus/bin/joint-voice/extension/core.js',
    '.ai-bus/bin/joint-voice/helper/Gate.cs',
    '.ai-bus/bin/joint-voice/helper/Pass.cs',
    '.ai-bus/bin/joint-voice/helper/PassFiles.cs',
    '.ai-bus/bin/joint-voice/helper/Setup.cs',
    '.ai-bus/bin/joint-voice/helper/bridge.mjs',
    '.ai-bus/bin/joint-voice/helper/ear.py',
    '.ai-bus/bin/joint-voice/helper/end.ps1',
    '.ai-bus/bin/joint-voice/helper/gate.ps1',
    '.ai-bus/bin/joint-voice/helper/limits.mjs',
    '.ai-bus/bin/joint-voice/helper/microphone.ps1',
    '.ai-bus/bin/joint-voice/helper/pass.ps1',
    '.ai-bus/bin/joint-voice/helper/switch.mjs',
    '.ai-bus/bin/joint-voice/helper/turns.mjs',
    '.ai-bus/bin/joint-voice/relay/chime.py',
    '.ai-bus/bin/joint-voice/vbcable/README.txt',
    '.ai-bus/bin/joint-voice/vbcable/VBCABLE_Driver_Pack46.zip',
    '.ai-bus/bin/joint-voice/voice/voice.py',
    '.ai-bus/bin/lock-owner.js',
    '.ai-bus/bin/mailbox.js',
    '.ai-bus/bin/outcome-eval.js',
    '.ai-bus/bin/project-specialists.js',
    '.ai-bus/bin/relay-activate.js',
    '.ai-bus/bin/relay-dispatch.js',
    '.ai-bus/bin/remote-connection.js',
    '.ai-bus/bin/remote-host-cli.js',
    '.ai-bus/bin/remote-host-controller.js',
    '.ai-bus/bin/remote-relay-token.js',
    '.ai-bus/bin/remote-relay.js',
    '.ai-bus/bin/reward-accounts.js',
    '.ai-bus/bin/seat-name.js',
    '.ai-bus/bin/shared-relay-results.js',
    '.ai-bus/bin/skse-devkit.js',
    '.ai-bus/bin/specialist-jobs.js',
    '.ai-bus/bin/talent-directory.js',
    '.ai-bus/bin/talent-playbooks.js',
    '.ai-bus/bin/tool-catalog.defaults.json',
    '.ai-bus/bin/tool-catalog.js',
    '.ai-bus/bin/worker-client.js',
    '.ai-bus/bin/workspace-key.js',
    '.ai-bus/capabilities.json'
  ]);
  // Contents too: a count-preserving wrong mapping would otherwise pass.
  for (const [file, expected] of [['harness.js', 'harness'], ['worker-client.js', 'worker-client'],
                                  ['workspace-key.js', 'workspace-key'], ['jobs.js','jobs'], ['outcome-eval.js','outcome-eval'], ['remote-relay.js','remote-relay'], ['remote-relay-token.js','remote-relay-token'], ['remote-connection.js','remote-connection']]) {
    assert.equal(fs.readFileSync(path.join(root, '.ai-bus', 'bin', file), 'utf8'), expected,
      `${file} staged from the wrong source`);
  }
  const config = path.join(root, '.ai-bus', 'capabilities.json');
  await fsp.writeFile(config, 'operator-owned');
  assert.deepEqual(bootstrapCoordinationRoot(repo, root), []);
  assert.equal(fs.readFileSync(config, 'utf8'), 'operator-owned');
});

test('coordination bootstrap upgrades only the exact legacy default capability template', async (t) => {
  const fixture = await fsp.mkdtemp(path.join(os.tmpdir(), 'portable-ai-bus-upgrade-'));
  const repo = path.resolve(__dirname, '..');
  const root = path.join(fixture, 'root');
  await fsp.mkdir(path.join(root, '.ai-bus'), { recursive: true });
  const current = await fsp.readFile(path.join(repo, 'templates', 'capabilities.json'), 'utf8');
  const legacy = current.replace(/\$\{bus\}\/\.ai-bus\/bin/g, '${workspace}/.ai-bus/bin')
    .replace(', "--root", "${bus}"', '');
  await fsp.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), legacy.replace(/\r?\n/g, '\r\n'));
  t.after(() => fsp.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  bootstrapCoordinationRoot(repo, root);
  assert.equal(await fsp.readFile(path.join(root, '.ai-bus', 'capabilities.json'), 'utf8'), current);
  // Exercise the real compiled dependency graph, not only a hand-maintained filename list.
  // Importing these modules must work in a fresh root without a checkout node_modules tree.
  for (const name of ['harness.js', 'mailbox.js', 'worker-client.js', 'jobs.js', 'outcome-eval.js', 'remote-relay.js', 'remote-relay-token.js', 'remote-connection.js']) {
    assert.doesNotThrow(() => require(path.join(root, '.ai-bus', 'bin', name)));
  }
});
