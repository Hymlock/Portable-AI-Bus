const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./helpers/require-fresh-dist')();
const { resolveCodexCommand, resolveProvider } = require('../dist/brain/providers.js');
const { chainProviders } = require('../dist/brain/chain.js');

test('codex is found in the VS Code extension directory, not just on PATH', () => {
  // The real install on this machine ships inside openai.chatgpt-*/bin/, and nothing puts it
  // on PATH. A PATH-only search reports "not installed" for a CLI that is present AND logged
  // in - which is exactly how `claude` was misdiagnosed as missing once already.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  const arch = process.platform === 'win32' ? 'windows-x86_64' : process.platform === 'darwin' ? 'macos-x86_64' : 'linux-x86_64';
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const binDir = path.join(home, '.vscode', 'extensions', 'openai.chatgpt-26.803.41515-win32-x64', 'bin', arch);
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, exe), '');

  const savedHome = process.env.USERPROFILE;
  const savedPath = process.env.PATH;
  const savedData = process.env.APPDATA;
  delete process.env.APPDATA;
  const savedExplicit = process.env.CODEX_CLI_PATH;
  process.env.USERPROFILE = home;
  process.env.PATH = '';
  delete process.env.CODEX_CLI_PATH;
  try {
    assert.equal(resolveCodexCommand(), path.join(binDir, exe));
  } finally {
    if (savedHome === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = savedHome;
    process.env.PATH = savedPath;
    if (savedData !== undefined) process.env.APPDATA = savedData;
    if (savedExplicit) process.env.CODEX_CLI_PATH = savedExplicit;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('on Windows, codex is found inside the npm package too', { skip: process.platform !== 'win32' }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-npm-'));
  const real = path.join(base, 'npm', 'node_modules', '@openai', 'codex', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe');
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, '');
  const names = ['APPDATA', 'USERPROFILE', 'PATH', 'CODEX_CLI_PATH'], saved = names.map((name) => process.env[name]);
  Object.assign(process.env, { APPDATA: base, USERPROFILE: base, PATH: '' });
  delete process.env.CODEX_CLI_PATH;
  try {
    assert.equal(resolveCodexCommand(), real);
  } finally {
    names.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('an explicit path and CODEX_CLI_PATH both win over the search', () => {
  assert.equal(resolveCodexCommand('D:/work/custom/codex.exe'), 'D:/work/custom/codex.exe');
  const saved = process.env.CODEX_CLI_PATH;
  process.env.CODEX_CLI_PATH = 'D:/work/from-env/codex.exe';
  try {
    assert.equal(resolveCodexCommand(), 'D:/work/from-env/codex.exe');
  } finally {
    if (saved) process.env.CODEX_CLI_PATH = saved; else delete process.env.CODEX_CLI_PATH;
  }
});

test('a codex link reports kind "codex", so the record says WHICH vendor served', () => {
  // Without this the log says `exec` and the whole point - proving a reply came off OpenAI's
  // wallet rather than Anthropic's - is unverifiable after the fact.
  const provider = resolveProvider({ kind: 'codex', codex: { command: 'nonexistent-codex' } });
  assert.equal(provider.kind, 'codex');
});

test('a dead codex link does not stop a seat - the chain falls through to Anthropic', async () => {
  // Hymlock's constraint runs in BOTH directions. Codex being down must not stop the bus any
  // more than Claude being down does.
  const chain = chainProviders([
    resolveProvider({ kind: 'codex', codex: { command: 'definitely-not-installed-codex' } }),
    { kind: 'cli', async ask() { return { text: 'claude answered', isError: false }; },
      async probe() { return { ok: true, detail: '' }; } }
  ], { rateLimitBackoffMs: 1, sleep: async () => {} });

  const reply = await chain.ask('hello');
  assert.equal(reply.text, 'claude answered');
  assert.equal(reply.servedBy, 'cli');
  assert.equal(reply.exhausted, false);
  assert.equal(reply.attempts[0].kind, 'codex');
});

test('codex probe starts no program, so it can never cost a model call', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const calls = path.join(dir, 'calls.txt');
  const windows = process.platform === 'win32';
  const command = path.join(dir, windows ? 'codex-stand-in.cmd' : 'codex-stand-in');
  fs.writeFileSync(command, windows ? `@echo call>>"${calls}"\r\n` : `#!/bin/sh\necho call >> "${calls}"\n`, { mode: 0o755 });

  const probe = (name) => resolveProvider({ kind: 'codex', codex: { command: name, cwd: dir } }).probe();
  assert.equal((await probe(command)).ok, true);
  assert.equal((await probe(path.join(dir, 'missing.exe'))).ok, false);
  assert.equal(fs.existsSync(calls), false, 'the probe started the program');

  // Without this, a stand-in that can't write would pass too.
  require('node:child_process').spawnSync(`"${command}"`, { shell: true, windowsHide: true });
  assert.equal(fs.existsSync(calls), true, 'the stand-in must write when somebody starts it');
});
