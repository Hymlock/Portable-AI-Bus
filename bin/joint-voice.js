#!/usr/bin/env node
'use strict';

// Joint voice: hear several voice assistants one at a time. Optional, and off until the owner
// has written a settings file. This file only checks the settings and passes on, off or status
// to the helper in ./joint-voice. It never installs anything and never starts by itself.
//
//   node joint-voice.js on|off|status [--root <bus root>]
//
// "on" returns as soon as the helper says it is on. The helper then runs by itself until "off",
// one of its own limits, or the end of a call.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const LIMIT_MS = { on: 130_000, off: 75_000, status: 40_000 };
const MAX_OUTPUT = 16 * 1024;
const PYTHON = 'python.json'; // in the state folder: which Python the last "on" used

const say = (code, text) => ({ code, text });

function isFile(file) { try { return fs.statSync(file).isFile(); } catch { return false; } }
function isDirectory(dir) { try { return fs.statSync(dir).isDirectory(); } catch { return false; } }

function readSettings(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (error) {
    if (error.code === 'ENOENT') return { missing: true };
    return { problem: `The settings file can't be read (${error.code}).` };
  }
  if (text.length > 256 * 1024) return { problem: 'The settings file is too large.' };
  let value;
  try { value = JSON.parse(text); } catch { return { problem: 'The settings file is not valid JSON.' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { problem: 'The settings file must hold one JSON object.' };
  if (typeof value.python !== 'string' || !path.isAbsolute(value.python) || !isFile(value.python)) {
    return { problem: 'Set "python" to the full path of a Python that has faster-whisper.' };
  }
  if (typeof value.node !== 'string' || !path.isAbsolute(value.node) || !isFile(value.node)) {
    return { problem: 'Set "node" to the full path of node.exe.' };
  }
  if (typeof value.models !== 'string' || !path.isAbsolute(value.models) || !isDirectory(value.models)) {
    return { problem: 'Set "models" to the full path of the folder with the speech model.' };
  }
  if (!Array.isArray(value.assistants) || value.assistants.length < 2) {
    return { problem: 'Set "assistants" to at least two assistants.' };
  }
  const apps = value.assistants.map((item) => item && item.app);
  // Plain program names only: they are later used to find a program, never to start one.
  if (apps.some((app) => typeof app !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,99}$/.test(app))) {
    return { problem: 'Each assistant needs "app": the program\'s name without .exe.' };
  }
  if (new Set(apps.map((app) => app.toLowerCase())).size !== apps.length) {
    return { problem: 'Each assistant needs its own program, because one program can\'t be silenced in part.' };
  }
  return { value };
}

// Resolves on exit, not on close: the helper outlives "on" and must never keep it waiting.
function run(executable, args, cwd, limitMs) {
  return new Promise((resolve) => {
    let output = '';
    let done = false;
    let child;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      child?.unref();
      resolve({ ...result, output: output.trim() });
    };
    const timer = setTimeout(() => { child?.kill(); finish({ timedOut: true, code: null }); }, limitMs);
    try {
      child = spawn(executable, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) { finish({ failed: error.code ?? 'error', code: null }); return; }
    const add = (chunk) => { if (output.length < MAX_OUTPUT) output += String(chunk).slice(0, MAX_OUTPUT - output.length); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.once('error', (error) => finish({ failed: error.code ?? 'error', code: null }));
    child.once('exit', (code) => setTimeout(() => finish({ code }), 200));
  });
}

async function jointVoice(command, options = {}) {
  const root = path.resolve(options.root ?? process.cwd());
  const platform = options.platform ?? process.platform;
  const helper = options.helper ?? path.join(__dirname, 'joint-voice');
  // One place per user, not per bus: two buses on one PC must see the same helper.
  const state = options.state ?? path.join(os.tmpdir(), 'portable-ai-bus-joint-voice');
  const limits = { ...LIMIT_MS, ...options.limits };
  if (!Object.hasOwn(LIMIT_MS, command)) return say(2, 'Usage: joint-voice.js on|off|status [--root PATH]');
  if (platform !== 'win32') {
    return command === 'on' ? say(1, 'Not started. Joint voice needs Windows.') : say(0, 'Off. Joint voice needs Windows.');
  }

  const entry = path.join(helper, 'voice', 'voice.py');
  if (!isFile(entry)) {
    return command === 'on' ? say(1, 'Not started. The joint voice files are not installed.') : say(0, 'Off. The joint voice files are not installed.');
  }
  // Asked before anything that can fail, and for every bus: a start that is still under way sees it too.
  if (command === 'off') signalStop(state);
  const file = path.join(root, '.ai-bus', 'joint-voice.json');
  const settings = readSettings(file);
  if (command === 'on') {
    if (!settings.value) {
      return say(1, 'Not started. ' + (settings.missing
        ? 'Joint voice is off by default. The owner turns it on by writing .ai-bus/joint-voice.json; see docs/JOINT-VOICE.md.'
        : settings.problem));
    }
    try { rememberPython(state, settings.value.python); } catch (error) {
      return say(1, `Not started. Its folder can't be written (${error.code}).`);
    }
  }
  // "off" and "status" must work from a bus without settings, or after they were moved. Only the
  // voice program itself knows about a start that is still under way, so it is always the one asked.
  const python = settings.value?.python ?? rememberedPython(state);
  if (!python) {
    if (!fs.existsSync(path.join(state, PYTHON))) return say(0, 'Off. It has not been used on this PC.');
    return say(1, `${command === 'off' ? 'It has been asked to stop, but that' : 'Its state'} could not be checked, because its Python is gone. Please check the Windows volume mixer.`);
  }
  const ask = (what) => run(python, [entry, what, '--config', file, '--dir', state], helper, limits[what]);
  const result = await ask(command);
  if (command === 'on' && (result.timedOut || result.failed)) {
    // Never leave a half-started helper behind.
    const undo = result.timedOut ? await ask('off') : null;
    const reason = result.timedOut ? 'It did not say it was on in time.' : `Python could not be started (${result.failed}).`;
    return say(1, ['Not started.', reason, undo ? `Turning it off again: ${undo.output || 'no answer; check the Windows volume mixer.'}` : ''].filter(Boolean).join(' '));
  }
  return report(command, result);
}

// The voice program ends, or doesn't finish starting, as soon as it sees these two files.
function signalStop(state) {
  if (!isDirectory(state)) return;
  for (const name of ['cancel', 'stop']) try { fs.writeFileSync(path.join(state, name), ''); } catch { /* it is asked directly as well */ }
}

function rememberPython(state, python) {
  fs.mkdirSync(state, { recursive: true });
  const file = path.join(state, PYTHON);
  fs.writeFileSync(file + '.new', JSON.stringify({ python }));
  fs.renameSync(file + '.new', file);
}

function rememberedPython(state) {
  try {
    const { python } = JSON.parse(fs.readFileSync(path.join(state, PYTHON), 'utf8'));
    return typeof python === 'string' && path.isAbsolute(python) && isFile(python) ? python : null;
  } catch { return null; }
}

function report(command, result) {
  if (result.timedOut) return say(1, `No answer to "${command}" in time. If an assistant can't be heard, check the Windows volume mixer.`);
  if (result.failed) return say(1, `The helper could not be started (${result.failed}).`);
  return say(result.code === 0 ? 0 : 1, result.output || (result.code === 0 ? 'Done.' : `The helper ended with an error (${result.code}).`));
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--root');
  jointVoice(argv[0], { root: at >= 0 ? argv[at + 1] : undefined }).then(({ code, text }) => {
    (code ? process.stderr : process.stdout).write(text + '\n');
    process.exitCode = code;
  });
}

module.exports = { jointVoice, readSettings };
