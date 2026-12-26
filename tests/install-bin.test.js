// S4 installer provenance tests. Every install target and source repository is disposable.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const installerSource = path.resolve(__dirname, '..', 'scripts', 'install-bin.js');
const realGit = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' })
  .split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-install-bin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.copyFileSync(installerSource, path.join(root, 'scripts', 'install-bin.js'));
  fs.chmodSync(path.join(root, 'scripts', 'install-bin.js'), 0o755);
  const files = [
    ['bin/tool-catalog.js', 'tool-catalog.js'],
    ['bin/joint-voice.js', 'joint-voice.js'],
    ['bin/joint-voice/config.example.json', 'joint-voice/config.example.json'],
    ['bin/joint-voice/extension/core.js', 'joint-voice/extension/core.js'],
    ['bin/joint-voice/helper/Gate.cs', 'joint-voice/helper/Gate.cs'],
    ['bin/joint-voice/helper/bridge.mjs', 'joint-voice/helper/bridge.mjs'],
    ['bin/joint-voice/helper/ear.py', 'joint-voice/helper/ear.py'],
    ['bin/joint-voice/helper/end.ps1', 'joint-voice/helper/end.ps1'],
    ['bin/joint-voice/helper/gate.ps1', 'joint-voice/helper/gate.ps1'],
    ['bin/joint-voice/helper/limits.mjs', 'joint-voice/helper/limits.mjs'],
    ['bin/joint-voice/helper/pass.ps1', 'joint-voice/helper/pass.ps1'],
    ['bin/joint-voice/helper/Pass.cs', 'joint-voice/helper/Pass.cs'],
    ['bin/joint-voice/helper/PassFiles.cs', 'joint-voice/helper/PassFiles.cs'],
    ['bin/joint-voice/helper/Setup.cs', 'joint-voice/helper/Setup.cs'],
    ['bin/joint-voice/helper/microphone.ps1', 'joint-voice/helper/microphone.ps1'],
    ['bin/joint-voice/vbcable/README.txt', 'joint-voice/vbcable/README.txt'],
    ['bin/joint-voice/vbcable/VBCABLE_Driver_Pack46.zip', 'joint-voice/vbcable/VBCABLE_Driver_Pack46.zip'],
    ['bin/joint-voice/helper/switch.mjs', 'joint-voice/helper/switch.mjs'],
    ['bin/joint-voice/helper/turns.mjs', 'joint-voice/helper/turns.mjs'],
    ['bin/joint-voice/relay/chime.py', 'joint-voice/relay/chime.py'],
    ['bin/joint-voice/voice/voice.py', 'joint-voice/voice/voice.py'],
    ['templates/tool-catalog.json', 'tool-catalog.defaults.json'],
    ['dist/seat-name.js', 'seat-name.js'],
    ['dist/lock-owner.js', 'lock-owner.js'],
    ['dist/mailbox.js', 'mailbox.js'],
    ['dist/evidence.js', 'evidence.js'],
    ['dist/claim-walk.js', 'claim-walk.js'],
    ['dist/capabilities.js', 'capabilities.js'],
    ['dist/jobs.js', 'jobs.js'],
    ['dist/outcome-eval.js', 'outcome-eval.js'],
  ['dist/remote-relay.js', 'remote-relay.js'],
  ['dist/remote-relay-token.js', 'remote-relay-token.js'],
    ['dist/relay-dispatch.js', 'relay-dispatch.js'],
    ['dist/foreign-text.js', 'foreign-text.js'],
  ['dist/remote-connection.js', 'remote-connection.js'],
  ['dist/remote-host-controller.js', 'remote-host-controller.js'],
  ['dist/remote-host-cli.js', 'remote-host-cli.js'],
  ['dist/shared-relay-results.js', 'shared-relay-results.js'],
  ['dist/relay-activate.js', 'relay-activate.js'],
  ['dist/project-specialists.js', 'project-specialists.js'],
  ['dist/reward-accounts.js', 'reward-accounts.js'],
  ['dist/talent-directory.js', 'talent-directory.js'],
  ['dist/specialist-jobs.js', 'specialist-jobs.js'],
  ['dist/talent-playbooks.js', 'talent-playbooks.js'],
    ['dist/harness.js', 'harness.js'],
    ['dist/worker-client.js', 'worker-client.js'],
    ['dist/workspace-key.js', 'workspace-key.js'],
    ['dist/adapters/skse-devkit.js', 'skse-devkit.js']
  ];
  for(const name of ['bus-up.js','bus-down.js','bus-restart.js','bus-processes.js','bus-console.js','bus-tick.js','bus-invite.js','operator-heartbeat.js','bus-supervise.js']) files.push(['scripts/'+name,name]);
  for (const [from] of files) {
    const target = path.join(root, from);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '..', from), target);
  }
  fs.copyFileSync(path.resolve(__dirname, '..', 'src', 'mailbox.ts'), path.join(root, 'src', 'mailbox.ts'));
  // Copying can otherwise make the source appear newer than the built output.
  fs.utimesSync(path.join(root, 'src', 'mailbox.ts'), new Date(0), new Date(0));
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.json']) {
    fs.copyFileSync(path.resolve(__dirname, '..', name), path.join(root, name));
  }
  const git = (args) => execFileSync(realGit, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '--quiet']);
  git(['config', 'user.email', ['s4-test','example.invalid'].join('@')]);
  git(['config', 'user.name', 'S4 Test']);
  git(['add', '.']);
  git(['commit', '--quiet', '-m', 'S4 fixture']);
  return { root, installer: path.join(root, 'scripts', 'install-bin.js'), target: path.join(root, 'target', '.ai-bus'), head: git(['rev-parse', 'HEAD']).trim() };
}

function install(f, extra = [], env = {}) {
  return spawnSync(process.execPath, [f.installer, '--to', f.target, ...extra], {
    cwd: f.root,
    env: { ...process.env, ...env },
    encoding: 'utf8'
  });
}

function failingGit(t, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-install-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const script = path.join(dir, 'git-failure.js');
  const operation = mode === 'rev-parse' ? 'rev-parse' : 'status';
  fs.writeFileSync(script, `const childProcess = require('node:child_process');
const realExecFileSync = childProcess.execFileSync;
childProcess.execFileSync = (file, args, ...rest) => {
  if (file === 'git' && Array.isArray(args) && args.includes(${JSON.stringify(operation)})) {
    const error = new Error('injected git ${operation} failure');
    error.status = 128;
    throw error;
  }
  return realExecFileSync.call(childProcess, file, args, ...rest);
};
`);
  return { NODE_OPTIONS: `--require=${script}` };
}

function assertRefusedWithoutWrites(result, f, operation) {
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, new RegExp(`cannot verify source provenance: git ${operation} failed`));
  assert.equal(fs.existsSync(f.target), false, 'provenance failure must happen before any target write');
}

test('S4 git status failure refuses install even with --allow-dirty', (t) => {
  const f = fixture(t);
  const result = install(f, ['--allow-dirty'], failingGit(t, 'status'));
  assertRefusedWithoutWrites(result, f, 'status');
});

test('S4 git HEAD failure refuses install before writing', (t) => {
  const f = fixture(t);
  const result = install(f, [], failingGit(t, 'rev-parse'));
  assertRefusedWithoutWrites(result, f, 'rev-parse HEAD');
});

test('S4 dirty source refuses install before writing; --allow-dirty records dirty', (t) => {
  const f = fixture(t);
  fs.appendFileSync(path.join(f.root, 'package.json'), '\n');
  const refused = install(f);
  assert.notEqual(refused.status, 0, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /source worktree is dirty/);
  assert.equal(fs.existsSync(f.target), false);

  const allowed = install(f, ['--allow-dirty']);
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(f.target, 'bin', 'bin-manifest.json'), 'utf8'));
  assert.equal(manifest.dirty, true);
  assert.equal(manifest.commit, f.head);
});

test('S4 clean install manifest records base and current commit', (t) => {
  const f = fixture(t);
  const result = install(f);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(f.target, 'bin', 'bin-manifest.json'), 'utf8'));
  assert.equal(manifest.base, 'd5b7d54');
  assert.equal(manifest.commit, f.head);
  assert.match(manifest.commit, /^[0-9a-f]{40}$/);
  assert.equal(manifest.dirty, false);
  assert.equal(Object.keys(manifest.files).length, 48);
  assert.ok(manifest.files['relay-dispatch.js']);
  assert.ok(manifest.files['foreign-text.js']);
  assert.equal(Object.keys(manifest.scripts).length, 9);
  assert.ok(fs.existsSync(path.join(f.target,'scripts','bus-down.js')));
  assert.ok(fs.existsSync(path.join(f.target,'scripts','bus-supervise.js')));
});

for (const relative of ['bin/tool-catalog.js', 'templates/tool-catalog.json']) {
  test(`S4 changed catalog asset refuses a supposedly clean installation: ${relative}`, (t) => {
    const f = fixture(t);
    fs.appendFileSync(path.join(f.root, relative), '\n ');
    const result = install(f);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /source worktree is dirty/);
    assert.equal(fs.existsSync(path.join(f.target, 'bin', 'bin-manifest.json')), false);
  });
}


test('installer compares compiled mailbox against its own source, not unrelated tool catalog', t => {
  const f=fixture(t);
  const source=path.join(f.root,'src','mailbox.ts');
  const compiled=path.join(f.root,'dist','mailbox.js');
  const catalog=path.join(f.root,'bin','tool-catalog.js');
  fs.utimesSync(compiled,new Date(10_000),new Date(10_000));
  fs.utimesSync(source,new Date(20_000),new Date(20_000));
  fs.utimesSync(catalog,new Date(30_000),new Date(30_000));
  const result=install(f,['--allow-dirty']);
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/mailbox.js is older than .*mailbox.ts/);
  assert.equal(fs.existsSync(f.target),false);
});

test('installer refuses unknown local script then verified backup on explicit override', t => {
  const f=fixture(t);
  const local=path.join(f.target,'scripts','bus-supervise.js');
  fs.mkdirSync(path.dirname(local),{recursive:true});
  fs.writeFileSync(local,'custom local script');
  let result=install(f);
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/customized local scripts/);
  assert.equal(fs.readFileSync(local,'utf8'),'custom local script');
  assert.equal(fs.existsSync(path.join(f.target,'bin','bin-manifest.json')),false);
  result=install(f,['--replace-scripts']);
  assert.equal(result.status,0,result.stdout+result.stderr);
  const manifest=JSON.parse(fs.readFileSync(path.join(f.target,'bin','bin-manifest.json'),'utf8'));
  assert.equal(fs.readFileSync(path.join(f.target,manifest.scriptBackup,'bus-supervise.js'),'utf8'),'custom local script');
  assert.equal(fs.readFileSync(local,'utf8'),fs.readFileSync(path.join(f.root,'scripts','bus-supervise.js'),'utf8'));
  // A file in bin that was changed here is replaced, but kept; parts from the VS Code setup are named.
  fs.writeFileSync(path.join(f.target,'bin','harness.js'),'my own change');fs.mkdirSync(path.join(f.target,'brains'));
  result=install(f);assert.equal(result.status,0,result.stderr);const out=JSON.parse(result.stdout);
  assert.deepEqual(out.changedBins,['harness.js']);assert.equal(fs.readFileSync(path.join(f.target,out.binBackup,'harness.js'),'utf8'),'my own change');
  assert.deepEqual(out.notUpdated,['brains']);assert.match(result.stderr,/Not updated: brains/);
  assert.deepEqual(JSON.parse(install(f).stdout).changedBins,[]);
});

test('an update that is stopped half way says so, leaves no remains, and the next one finishes it', { skip: process.platform !== 'win32' }, (t) => {
  const f = fixture(t);
  assert.equal(install(f).status, 0);
  const target = path.join(f.target, 'bin', 'worker-client.js');
  for (const name of ['mailbox', 'worker-client']) fs.appendFileSync(path.join(f.root, 'dist', name + '.js'), '\n// new\n');
  // A program that reads a file without sharing it, as a virus scanner does.
  const holder = require('node:child_process').spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${target}','Open','Read','Read');'held';Start-Sleep 20`], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => holder.kill());
  require('node:child_process').execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},1500)']);
  const stopped = install(f, ['--allow-dirty']);
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /stopped half way|nothing was changed/);
  assert.deepEqual(fs.readdirSync(f.target, { recursive: true }).filter((name) => name.includes('.tmp-')), []);
  holder.kill();
  require('node:child_process').execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},500)']);
  assert.equal(install(f, ['--allow-dirty']).status, 0);
  assert.match(fs.readFileSync(target, 'utf8'), /\/\/ new/);
});
