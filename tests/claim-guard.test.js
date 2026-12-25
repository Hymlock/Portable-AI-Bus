const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { guardStagedPaths, coveredBy, formatGuardResult } = require('../dist/claim-guard.js');

const claims = {
  claude: [{ path: 'src/brain/providers.ts' }, { path: 'src/brain/chain.ts' }],
  grok: [{ path: 'src/brain/brains' }, { path: 'tests' }],
  codex: [{ path: 'src/brain/auth' }]
};

test('durable workspace claims bind to the actual repository and filesystem identity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-roots-'));
  try {
    const repo = path.join(root, 'project');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    const target = path.join(repo, 'src', 'owned.ts');
    fs.writeFileSync(target, 'export {};');
    const info = fs.statSync(target, { bigint: true });
    const claim = { root, path: 'project/src/owned.ts', identity: `filesystem-v1:${info.dev}:${info.ino}` };
    assert.equal(guardStagedPaths('codex', ['src/owned.ts'], { codex: [claim] }, { repoRoot: repo }).ok, true);
    assert.equal(guardStagedPaths('codex', ['src/owned.ts'], { codex: [{ ...claim, identity: 'filesystem-v1:0:0' }] }, { repoRoot: repo }).ok, false);
    const wrong = guardStagedPaths('grok', ['src/owned.ts'], { codex: [claim] }, { repoRoot: repo });
    assert.match(wrong.violations[0].reason, /claimed by codex/);
    const other = path.join(root, 'other');
    fs.mkdirSync(path.join(other, 'src'), { recursive: true });
    fs.writeFileSync(path.join(other, 'src', 'owned.ts'), 'export {};');
    assert.equal(guardStagedPaths('codex', ['src/owned.ts'], { codex: [claim] }, { repoRoot: other }).ok, false);
    assert.equal(guardStagedPaths('codex', ['src/owned.ts'], { codex: [{ root, path: 'project/src' }] }, { repoRoot: repo }).ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('reproduces the real incident: claude staging grok files is refused', () => {
  // Verbatim from commit 5af3b1c, which swept grok's work into a claude commit about baton
  // handoff. `git add -A` in a shared worktree stages everyone, and the agent running it cannot
  // tell, because a staged file looks identical whoever wrote it.
  const result = guardStagedPaths('claude', [
    'src/brain/runner.ts',
    'src/brain/brains/agent.ts',
    'src/brain/brains/index.ts',
    'tests/agent-brain.test.js'
  ], claims);

  assert.equal(result.ok, false);
  assert.equal(result.violations.length, 4, 'runner.ts is unclaimed by claude too');
  const brains = result.violations.find((v) => v.path === 'src/brain/brains/agent.ts');
  assert.match(brains.reason, /claimed by grok/, 'must name the OTHER owner, not just refuse');
});

test('staging only your own claimed paths passes', () => {
  const result = guardStagedPaths('claude',
    ['src/brain/providers.ts', 'src/brain/chain.ts'], claims);
  assert.equal(result.ok, true);
  assert.equal(result.checked, 2);
});

test('a claim covers everything beneath it', () => {
  assert.equal(coveredBy('src/brain/auth/anthropic.ts', 'src/brain/auth'), true);
  assert.equal(coveredBy('src/brain/auth', 'src/brain/auth'), true);
  assert.equal(coveredBy('src/brain/authority.ts', 'src/brain/auth'), false,
    'a prefix match must not leak across a name boundary');
});

test('shared paths are allowed without a claim', () => {
  // Without this the guard blocks routine work - lockfiles, build output - and gets switched
  // off, which is worse than no guard at all.
  const result = guardStagedPaths('claude',
    ['package-lock.json', 'dist/brain/chain.js', '.gitignore'], claims);
  assert.equal(result.ok, true);
});

test('an unclaimed path nobody owns is still refused, with different advice', () => {
  const result = guardStagedPaths('claude', ['src/something-new.ts'], claims);
  assert.equal(result.ok, false);
  assert.match(result.violations[0].reason, /claim it first/);
  assert.doesNotMatch(result.violations[0].reason, /claimed by/,
    'do not invent an owner for a path nobody claimed');
});

test('windows path separators are handled', () => {
  const result = guardStagedPaths('grok', ['src\\brain\\brains\\agent.ts'], claims);
  assert.equal(result.ok, true, 'backslashes must not defeat the check');
});

test('the refusal message says what to do instead', () => {
  const result = guardStagedPaths('claude', ['src/brain/brains/agent.ts'], claims);
  const text = formatGuardResult('claude', result);
  assert.match(text, /REFUSING/);
  assert.match(text, /git add -A/, 'name the practice that caused it');
  assert.match(text, /Stage your own paths by name/);
});

test('a seat with no claims can commit nothing but shared paths', () => {
  const result = guardStagedPaths('hymlock', ['src/brain/chain.ts'], claims);
  assert.equal(result.ok, false, 'no claims means no ownership, not blanket permission');
});

test('installed hook refuses to guess the active seat assignment', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-bus-claim-hook-'));
  execFileSync('git', ['init', '-q', repo]);
  const install = () => execFileSync(process.execPath, [
    path.join(__dirname, '..', 'scripts', 'claim-guard-cli.js'),
    '--root', repo, '--repo', repo, '--seat', 'codex', '--install-hook'
  ], { stdio: 'pipe' });
  install();
  install();   // its own check may be renewed
  const hook = fs.readFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'utf8');
  assert.match(hook, /BUS_SEAT names the assignment/);
  assert.doesNotMatch(hook, /BUS_SEAT=/,
    'install-time seat must not become a default identity for future commits');
  const file = path.join(repo, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(file, '#!/bin/sh\necho own check\n');
  assert.throws(install, /a check of its own/);
  assert.match(fs.readFileSync(file, 'utf8'), /own check/);
  fs.rmSync(file); execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', 'my-hooks']);
  install(); assert.ok(fs.existsSync(path.join(repo, 'my-hooks', 'pre-commit')), 'the place Git really uses');
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

test('claim guard skips compile only for a genuine config-free staged Git tree', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-guard-no-ts-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  git('init', '--initial-branch=main');
  const stateDir = path.join(repo, '.ai-bus', 'runtime', 'mailbox');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({
    claims: { codex: [{ path: 'report.txt' }, { path: 'tsconfig.json' }], grok: [{ path: 'foreign.txt' }] }
  }));
  const run = () => {
    try {
      return { status: 0, output: execFileSync(process.execPath, [
        path.join(__dirname, '..', 'scripts', 'claim-guard-cli.js'),
        '--root', repo, '--repo', repo, '--seat', 'codex'
      ], { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, BUS_ALLOW_BROKEN_BUILD: '0' } }) };
    } catch (error) {
      return { status: error.status, output: `${error.stdout}\n${error.stderr}` };
    }
  };
  const skip = () => {
    const result = run();
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /compile check not applicable.*Claims checked/);
    assert.doesNotMatch(result.output, /compile OK|BROKEN_BUILD=1/);
  };
  const refuse = () => {
    const result = run();
    assert.equal(result.status, 1, result.output);
    assert.doesNotMatch(result.output, /compile check not applicable/);
    return result.output;
  };
  fs.writeFileSync(path.join(repo, 'report.txt'), 'new');
  git('add', 'report.txt');
  skip(); // genuinely unborn branch
  fs.writeFileSync(path.join(repo, 'foreign.txt'), 'not mine');
  git('add', 'foreign.txt');
  assert.match(refuse(), /claimed by grok/);
  git('rm', '--cached', 'foreign.txt');
  const commit = (msg) => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=.git/empty-hooks', 'commit', '-m', msg);
  commit('config-free baseline');
  fs.writeFileSync(path.join(repo, 'report.txt'), 'updated');
  git('add', 'report.txt');
  skip(); // existing valid HEAD

  const config = path.join(repo, 'tsconfig.json');
  fs.writeFileSync(config, '{}');
  assert.match(refuse(), /index contains no tsconfig/); // unstaged
  fs.unlinkSync(config);
  fs.symlinkSync(path.join(repo, 'missing-config'), config, 'file');
  assert.match(refuse(), /index contains no tsconfig/); // dangling config still exists
  fs.unlinkSync(config);
  fs.writeFileSync(config, '{}');
  git('add', 'tsconfig.json');
  assert.match(refuse(), /node_modules is missing/); // normal compile path retained
  commit('tracked config');
  git('rm', 'tsconfig.json');
  assert.match(refuse(), /index contains no tsconfig/); // deliberately deleted config
  fs.writeFileSync(path.join(repo, '.git', 'refs', 'heads', 'main'), 'corrupt\n');
  const broken = run();
  assert.notEqual(broken.status, 0, broken.output);
  assert.doesNotMatch(broken.output, /compile check not applicable/);
});

test('names with an accent, deletions and moves are checked for what they are', (t) => {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-bus-guard-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const repo = path.join(folder, 'a$HOME b');
  fs.mkdirSync(path.join(repo, 'mine', 'deep'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q');
  for (const name of ['Müller.md', 'gone.md', 'mine/deep/a.md', 'grok.md']) fs.writeFileSync(path.join(repo, name), `text of ${name}`);
  git('add', '-A'); git('commit', '-qm', 'start');
  const { filesystemIdentityMaterial } = require('../dist/workspace-key.js');
  const claim = (name) => { const s = fs.statSync(path.join(repo, name), { bigint: true }); return { path: name, root: repo, identity: filesystemIdentityMaterial(s.dev, s.ino) }; };
  const claims = { claude: [claim('Müller.md'), claim('gone.md'), claim('mine')], grok: [claim('grok.md')] };
  const mailbox = path.join(repo, '.ai-bus', 'runtime', 'mailbox');
  fs.mkdirSync(mailbox, { recursive: true });
  fs.writeFileSync(path.join(mailbox, 'state.json'), JSON.stringify({ claims }));
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'claim-guard-cli.js'), '--root', repo, '--repo', repo, '--seat', 'claude', '--install-hook'], { stdio: 'pipe' });
  const commit = () => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, BUS_SEAT: 'claude' } });
  fs.appendFileSync(path.join(repo, 'Müller.md'), ' more');
  fs.rmSync(path.join(repo, 'gone.md')); fs.rmSync(path.join(repo, 'mine'), { recursive: true });
  git('add', '-u'); commit();
  fs.renameSync(path.join(repo, 'grok.md'), path.join(repo, 'taken.md'));
  git('add', '-A', 'grok.md', 'taken.md');
  assert.throws(commit, (error) => /grok\.md\s+claimed by grok/.test(`${error.stdout}${error.stderr}`));
});

test('the hook works with a relative folder, refuses when nobody can tell who holds what, and lets an honest merge pass', (t) => {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-bus-hook-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const repo = path.join(folder, 'project');
  fs.mkdirSync(repo);
  const env = { ...process.env, BUS_SEAT: 'claude' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe', env });
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  git('init', '-q', '-b', 'main');
  for (const name of ['mine.txt', 'theirs.txt', 'package-lock.json']) write(name, 'start\n');
  git('add', '-A'); git('commit', '-qm', 'start');
  git('checkout', '-qb', 'other');
  write('mine.txt', 'other\n'); write('theirs.txt', 'other\n'); git('commit', '-qam', 'other');
  git('checkout', '-q', 'main');
  const { filesystemIdentityMaterial } = require('../dist/workspace-key.js');
  const claim = (name) => { const s = fs.statSync(path.join(repo, name), { bigint: true }); return { path: name, root: repo, identity: filesystemIdentityMaterial(s.dev, s.ino) }; };
  const mailbox = path.join(repo, '.ai-bus', 'runtime', 'mailbox'), state = path.join(mailbox, 'state.json');
  fs.mkdirSync(mailbox, { recursive: true });
  const hold = (claims) => fs.writeFileSync(state, JSON.stringify({ claims }));
  hold({ claude: [claim('mine.txt')], grok: [claim('theirs.txt'), claim('package-lock.json')] });
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'claim-guard-cli.js'), '--root', 'project', '--repo', 'project', '--seat', 'claude', '--install-hook'], { cwd: folder, stdio: 'pipe' });
  const refused = (pattern) => assert.throws(() => git('commit', '-qm', 'x'), (error) => pattern.test(`${error.stdout}${error.stderr}`));

  write('theirs.txt', 'taken\n'); git('add', 'theirs.txt'); refused(/claimed by grok/);
  git('reset', '-q', '--hard');
  write('package-lock.json', 'taken\n'); git('add', 'package-lock.json'); refused(/claimed by grok/);
  git('reset', '-q', '--hard');

  hold({ claude: [claim('mine.txt')], grok: [claim('theirs.txt')] });
  write('mine.txt', 'main\n'); git('add', 'mine.txt'); git('commit', '-qm', 'main');
  assert.throws(() => git('merge', 'other'));
  hold({ claude: [claim('mine.txt')], grok: [claim('theirs.txt')] });
  write('mine.txt', 'both\n'); git('add', 'mine.txt'); git('commit', '-qm', 'merged');

  write('mine.txt', 'again\n'); git('add', 'mine.txt');
  for (const damaged of ['{"claims":', '{}', 'null', '{"claims":[]}', '{"claims":{"grok":{}}}', '{"claims":{"grok":[{}]}}']) {
    fs.writeFileSync(state, damaged); refused(/nobody knows who holds/);
  }
  fs.rmSync(state); refused(/nobody knows who holds/);
});
