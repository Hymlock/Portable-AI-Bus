const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
require('./helpers/require-fresh-dist')();
const { CapabilityRunner } = require('../dist/capabilities');
const { jointVoice } = require('../bin/joint-voice');

// No test here starts the real helper, touches sound or opens a microphone. A small stand-in
// takes the place of voice.py, and Node takes the place of Python.
const STAND_IN = `
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const [command, ...rest] = process.argv.slice(2), state = rest[rest.indexOf('--dir') + 1], mark = path.join(state, 'on');
fs.mkdirSync(state, { recursive: true });
fs.appendFileSync(path.join(state, 'calls.txt'), command + '\\n');
const mode = fs.existsSync(path.join(state, 'mode')) ? fs.readFileSync(path.join(state, 'mode'), 'utf8') : '';
if (command === 'on' && mode === 'hang') setInterval(() => {}, 1000);
else if (command === 'on') {
  if (fs.existsSync(mark)) { console.log('It is already on.'); process.exit(1); }
  // Keeps the output pipes, as a careless helper might.
  const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'inherit' });
  helper.unref(); fs.writeFileSync(mark, String(helper.pid)); console.log('On.'); process.exit(0);
} else if (command === 'off') {
  if (!fs.existsSync(mark)) { console.log('Already off. All sound is back.'); process.exit(0); }
  try { process.kill(Number(fs.readFileSync(mark, 'utf8'))); } catch {}
  fs.rmSync(mark); console.log('Off. All sound is back.');
} else console.log(fs.existsSync(mark) ? 'On.' : 'Off. All sound is back.');
`;

async function setup(t, settings) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-voice-'));
  const helper = path.join(root, 'helper-files');
  const state = path.join(root, 'state');
  await fs.mkdir(path.join(root, '.ai-bus'), { recursive: true });
  await fs.mkdir(path.join(root, 'models'));
  await fs.mkdir(path.join(helper, 'voice'), { recursive: true });
  await fs.mkdir(path.join(helper, 'helper'), { recursive: true });
  await fs.writeFile(path.join(helper, 'package.json'), '{"type":"commonjs"}');
  // Node runs a file with an unknown extension as CommonJS, so the stand-in can keep the real name.
  await fs.writeFile(path.join(helper, 'voice', 'voice.py'), STAND_IN);
  if (settings !== null) {
    await fs.writeFile(path.join(root, '.ai-bus', 'joint-voice.json'), JSON.stringify({
      python: process.execPath,
      node: process.execPath,
      models: path.join(root, 'models'),
      assistants: [{ name: 'One', app: 'FirstApp' }, { name: 'Two', app: 'Second App' }],
      ...settings
    }));
  }
  const ask = (command, options = {}) => jointVoice(command, { root, helper, state, platform: 'win32', ...options });
  t.after(async () => {
    await ask('off').catch(() => {});
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const calls = async () => (await fs.readFile(path.join(state, 'calls.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return { root, helper, state, ask, calls };
}

test('joint voice is off by default: without settings, on refuses and starts nothing', async (t) => {
  const { ask, calls } = await setup(t, null);
  const on = await ask('on');
  assert.equal(on.code, 1);
  assert.match(on.text, /off by default/);
  assert.deepEqual(await calls(), []);
  assert.equal((await ask('off')).code, 0);
  assert.equal((await ask('status')).code, 0);
});

test('on returns while the helper keeps running, a second on is refused, and off ends it', async (t) => {
  const { ask, state } = await setup(t);
  const started = Date.now();
  assert.deepEqual(await ask('on'), { code: 0, text: 'On.' });
  assert.ok(Date.now() - started < 10_000, 'on waited for the helper to end');
  const pid = Number(await fs.readFile(path.join(state, 'on'), 'utf8'));
  assert.doesNotThrow(() => process.kill(pid, 0));
  assert.equal((await ask('status')).text, 'On.');
  assert.deepEqual(await ask('on'), { code: 1, text: 'It is already on.' });
  assert.deepEqual(await ask('off'), { code: 0, text: 'Off. All sound is back.' });
  assert.deepEqual(await ask('off'), { code: 0, text: 'Already off. All sound is back.' });
});

test('an on that never answers is turned off again and reported as not started', async (t) => {
  const { ask, state, calls } = await setup(t);
  await fs.mkdir(state);
  await fs.writeFile(path.join(state, 'mode'), 'hang');
  const on = await ask('on', { limits: { on: 1_500 } });
  assert.equal(on.code, 1);
  assert.match(on.text, /^Not started\..*sound is back/);
  assert.deepEqual(await calls(), ['on', 'off']);
});

test('wrong settings are explained and start nothing', async (t) => {
  const { root, ask, calls } = await setup(t);
  const file = path.join(root, '.ai-bus', 'joint-voice.json');
  const good = JSON.parse(await fs.readFile(file, 'utf8'));
  const cases = [
    [{ ...good, python: 'python' }, /full path of a Python/],
    [{ ...good, node: 'node' }, /full path of node/],
    [{ ...good, models: path.join(root, 'nowhere') }, /speech model/],
    [{ ...good, assistants: good.assistants.slice(0, 1) }, /at least two/],
    [{ ...good, assistants: [good.assistants[0], { name: 'Two', app: "x'; calc; '" }] }, /program's name/],
    [{ ...good, assistants: [good.assistants[0], { name: 'Two', app: 'firstapp' }] }, /its own program/]
  ];
  for (const [settings, reason] of cases) {
    await fs.writeFile(file, JSON.stringify(settings));
    const on = await ask('on');
    assert.equal(on.code, 1);
    assert.match(on.text, reason);
  }
  await fs.writeFile(file, '{');
  assert.match((await ask('on')).text, /not valid JSON/);
  assert.deepEqual(await calls(), []);
});

test('off still reaches the helper when the settings file is gone', async (t) => {
  const { root, helper, state, ask } = await setup(t);
  await fs.writeFile(path.join(helper, 'helper', 'bridge.mjs'),
    "import fs from 'node:fs'; const a = process.argv, dir = a[a.indexOf('--dir') + 1]; fs.writeFileSync(dir + '/bridge.txt', a[2]); try { process.kill(Number(fs.readFileSync(dir + '/on', 'utf8'))); } catch {} console.log('Off. All sound is back.');");
  await ask('on');
  await fs.rm(path.join(root, '.ai-bus', 'joint-voice.json'));
  assert.deepEqual(await ask('off'), { code: 0, text: 'Off. All sound is back.' });
  assert.equal(await fs.readFile(path.join(state, 'bridge.txt'), 'utf8'), 'off');
});

test('other systems and a bus without the files say so instead of failing', async (t) => {
  const { root, ask } = await setup(t);
  assert.deepEqual(await ask('on', { platform: 'linux' }), { code: 1, text: 'Not started. Joint voice needs Windows.' });
  assert.equal((await ask('off', { platform: 'linux' })).code, 0);
  const missing = await ask('on', { helper: path.join(root, 'nothing-here') });
  assert.equal(missing.code, 1);
  assert.match(missing.text, /not installed/);
  assert.equal((await ask('restart')).code, 2);
});

test('the shipped template lets every seat stop joint voice and no seat start it', async (t) => {
  const template = JSON.parse(await fs.readFile(path.resolve(__dirname, '..', 'templates', 'capabilities.json'), 'utf8'));
  const seats = Object.fromEntries(template.capabilities.filter((item) => item.id.startsWith('joint-voice.')).map((item) => [item.id, item.allowedSeats]));
  assert.deepEqual(seats, { 'joint-voice.on': [], 'joint-voice.off': ['*'], 'joint-voice.status': ['*'] });

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-voice-seat-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await fs.mkdir(path.join(root, '.ai-bus', 'bin'), { recursive: true });
  await fs.copyFile(path.resolve(__dirname, '..', 'bin', 'joint-voice.js'), path.join(root, '.ai-bus', 'bin', 'joint-voice.js'));
  await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify(template));
  await assert.rejects(() => new CapabilityRunner(root).run('joint-voice.on', { seat: 'claude' }));
  // The files of the helper aren't in this workspace, so off has nothing to do anywhere.
  const receipt = await new CapabilityRunner(root).run('joint-voice.off', { seat: 'claude' });
  assert.equal(receipt.status, 'passed');
  assert.match(receipt.stdout.tail, /^Off\./);
});
