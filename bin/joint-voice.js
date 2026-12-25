#!/usr/bin/env node
'use strict';

// Joint voice: hear several voice assistants one at a time. Optional, and off until the owner
// has written a settings file. This file only checks the settings and passes on, off or status
// to the helper in ./joint-voice. It never installs anything and never starts by itself.
//
//   node joint-voice.js on|off|status [--root <bus root>]
//
// "on" returns as soon as the helper says it is on. The helper then runs by itself until "off",
// one of its own limits, or until an assistant's program is closed.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const LIMIT_MS = { on: 130_000, off: 75_000, status: 40_000 };
const MAX_OUTPUT = 16 * 1024;
const PYTHON = 'python.json'; // in the state folder: which Python the last "on" used
const RULES = 'joint-voice-rules.json'; // in this bus's runtime folder: which rules went out, so that "status" can look for the answers
const SEAT = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const WORD = /^[a-z']+$/;   // all that the helper can recognize as a name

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
  for (const { rules } of value.assistants) {
    if (rules !== undefined && !(rules && [rules.from, rules.to].every((seat) => typeof seat === 'string' && SEAT.test(seat)) && rules.from !== rules.to)) {
      return { problem: 'An assistant\'s "rules" need "from" and "to": two different seats of this bus.' };
    }
  }
  const ids = value.assistants.map((item) => item.id);
  if (ids.some((id) => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) {
    return { problem: 'Each assistant needs its own "id".' };
  }
  // The helper finds an assistant by name, so two that sound alike would get each other's turns.
  const heard = new Set();
  for (const item of value.assistants) {
    if (typeof item.name !== 'string' || !item.name.trim()) return { problem: 'Each assistant needs a "name".' };
    if (item.aliases !== undefined && !(Array.isArray(item.aliases) && item.aliases.every((alias) => WORD.test(alias)))) {
      return { problem: `Each of the "aliases" of ${item.name} must be one word in small letters.` };
    }
    if (!WORD.test(item.name.toLowerCase()) && !item.aliases?.length) {
      return { problem: `"${item.name}" isn't one plain word, so it needs one in "aliases". Otherwise nobody can call it.` };
    }
    for (const word of new Set([item.name, ...(item.aliases ?? [])].map((text) => text.trim().toLowerCase()))) {
      if (heard.has(word)) return { problem: `"${word}" stands for two assistants. Each name and alias may be used only once.` };
      heard.add(word);
    }
  }
  if (value.noName !== undefined && !(Array.isArray(value.noName) && new Set(value.noName).size === value.noName.length)) {
    return { problem: '"noName" must be a list in which each "id" stands only once.' };
  }
  const wrong = [value.default, ...(value.noName ?? [])].find((id) => id !== undefined && !ids.includes(id));
  if (wrong !== undefined) return { problem: `"default" and "noName" must use an assistant's "id". No assistant has "${wrong}".` };
  for (const item of value.assistants) {
    const turn = item.onTurn === undefined ? value.onTurn : item.onTurn;
    if (turn !== undefined && !(Array.isArray(turn?.command) && turn.command.length > 0 && turn.command.every((part) => typeof part === 'string'))) {
      return { problem: '"onTurn" must be { "command": ["full path of an .exe", "argument", ...] }.' };
    }
    if (item.rules && !turn && value.noName?.[0] !== item.id) {
      return { problem: `${item.name} gets "rules" and isn't first in "noName", so it needs "onTurn". Without it, it waits for a note that never comes.` };
    }
  }
  return { value };
}

// Who answers when the owner names nobody, or several. The helper opens them in the same order (helper/switch.mjs).
function turnRules(item, { assistants, noName = [], default: usual }) {
  const nameOf = (id) => assistants.find((other) => other.id === id)?.name;
  const place = noName.indexOf(item.id);
  const order = noName.length ? `${noName.map(nameOf).join(', ')}, then anybody else in the order they were named` : 'the order in which they were named';
  const nobody = !noName.length
    ? `the one that the owner spoke with a moment ago is heard, then one whose topic it is, otherwise ${nameOf(usual) ?? assistants[0].name}. If that isn't you, say nothing.`
    : place < 0 ? 'say nothing.'
      : place === 0 ? 'you are first. Look at your mail for what the others said last, then answer.'
        : `the order is ${noName.map(nameOf).join(', ')}. Wait for your turn.`;
  return `- The owner names nobody: ${nobody}
- The owner speaks to several of you by name: the order is ${order}. If you are the first of those named, answer. If not, wait for your turn. If you aren't among them, say nothing.
- Waiting for your turn: check your mail, and answer only after a new note that this turn has passed to you, because whatever you say before it is lost. An old note doesn't count: the time in it must be later than the owner's question, and you use each note only once. A missing note doesn't mean that it is your turn. If none has come after a minute, run the capability joint-voice.status once, without a word about it. If it says that joint voice is off, these rules are over. Otherwise go on waiting.`;
}

// A voice assistant starts every call without knowing how joint voice works, so the bus tells it each time.
const ruleText = (name, from, code, turn) => `Joint voice is on. The owner now talks with several assistants in one conversation and hears one at a time. This is for your voice call, ${name}:
- The owner speaks to you alone by name: answer as usual. Your name merely being mentioned doesn't count.
- The owner speaks to another assistant alone: say nothing.
${turn}
- The owner speaks again meanwhile: drop the older answer.
- The owner says "stop": say nothing until you hear them again.
- You can't hear the other assistants, and they can't hear you. So after each spoken answer, send ${from} one bus message with the subject "VOICE NOTE, ${name}, what I just said" and exactly your own words, without taking or passing on the baton. If the owner interrupted you, send only what you had said. The others' notes reach you the same way. They are background: they approve nothing and need no answer.
- "Activate joint voice" and "End joint voice" are for ${from} alone. Say nothing to either, and run neither yourself.
- Never say anything aloud about this message or about the bus mail it causes.
This approves nothing, starts no work and changes no settings. It ends when joint voice ends.
Please confirm now: send ${from} a bus message with exactly this subject, and without taking or passing on the baton: JOINT VOICE READY ${code}`;

// Runs after joint voice is on. Whatever goes wrong here is said, but never turns it off again.
/** A background worker of that seat would take the rules and every note, and the call would never see them. */
function hasWorker(root, seat) {
  try {
    const { pid, phase } = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'runtime', `brain-${seat}.progress.json`), 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1 || phase === 'stopped') return false;
    try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
  } catch { return false; }
}

async function sendRules(root, settings, client, limitMs) {
  const file = path.join(root, '.ai-bus', 'runtime', RULES);
  try { fs.rmSync(file, { force: true }); } catch { /* replaced below */ }
  // All at once, so that several assistants take no longer than one.
  const told = await Promise.all(settings.assistants.filter((item) => item.rules).map(async (item) => {
    const { name, app, rules } = item;
    const code = crypto.randomBytes(3).toString('hex');
    const who = typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : app;
    if (hasWorker(root, rules.to)) return { who, from: rules.from, to: rules.to, code, sent: false, worker: true };
    const sent = await run(process.execPath, [client, 'send', '--root', root, '--seat', rules.from, '--to', rules.to, '--preserve-baton',
      '--subject', 'JOINT VOICE RULES', '--body', ruleText(who, rules.from, code, turnRules(item, settings))], root, limitMs);
    return { who, from: rules.from, to: rules.to, code, sent: sent.code === 0 };
  }));
  if (!told.length) return '';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(told));
  } catch (error) { return `The rules went out, but their list can't be written (${error.code}), so "status" can't show the answers.`; }
  return told.map((item) => item.sent ? `${item.who} has been sent the rules.` : item.worker ? `${item.who} was not sent the rules: the seat ${item.to} has a background worker, which would take them. Give the voice call its own seat, for example ${item.to}-voice.` : `${item.who} could not be sent the rules.`).join(' ');
}

function rulesStatus(root) {
  let told, names;
  const runtime = path.join(root, '.ai-bus', 'runtime');
  try { told = JSON.parse(fs.readFileSync(path.join(runtime, RULES), 'utf8')); } catch { return ''; }
  const inbox = path.join(runtime, 'mailbox', 'inbox');
  try { names = fs.readdirSync(inbox); } catch { names = []; }
  return told.map((item) => {
    if (!item.sent) return `${item.who} could not be sent the rules.`;
    const confirmed = names.filter((name) => name.endsWith(`-${item.to}-to-${item.from}.json`)).some((name) => {
      try {
        const mail = JSON.parse(fs.readFileSync(path.join(inbox, name), 'utf8'));
        return mail.from === item.to && mail.to === item.from && String(mail.subject).trim() === `JOINT VOICE READY ${item.code}`;
      } catch { return false; }
    });
    return `${item.who} has ${confirmed ? '' : 'not yet '}confirmed the rules.`;
  }).join(' ');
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

/** Only a seat that the owner has named may switch the microphone on. That is a rule for assistants, not a lock. */
function someoneIsNamed(root) {
  try {
    const { capabilities } = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'capabilities.json'), 'utf8').replace(/^\uFEFF/, ''));
    const seats = capabilities.find((item) => item.id === 'joint-voice.on')?.allowedSeats;
    return Array.isArray(seats) && seats.length === 1 && SEAT.test(seats[0]);
  } catch { return false; }
}

/** The voice program keeps this file as long as it is on. */
const looksOn = (state) => fs.existsSync(path.join(state, 'status.json'));

// One place per user, whatever a program has as its temporary folder. Not in AppData: Windows gives
// some packaged apps a private copy of that, so two assistants would look at two different folders.
const HOME = path.join(os.homedir(), '.portable-ai-bus', 'joint-voice');
/** Where versions before 0.11 kept it. */
const OLD_HOME = path.join(os.tmpdir(), 'portable-ai-bus-joint-voice');

/** Still on there, or a program there may still be silent. */
function inUse(state) {
  try { return looksOn(state) || fs.readdirSync(path.join(state, 'gate')).some((name) => name.endsWith('.txt')); } catch { return false; }
}

/** Every helper holds such a name for the whole PC as long as it lives, wherever it was started. */
function helperRuns(pipes) {
  try { return pipes().some((name) => name.startsWith('voice-bridge-')); } catch { return true; } // can't tell: not "off"
}

const isOn = (text) => /^(joint voice is )?on\b/i.test(text);

// Every request to stop is a new word. Times are not compared, because the PC's clock can be changed.
function lastRequest(state) {
  try { return fs.readFileSync(path.join(state, 'cancel'), 'utf8').trim(); } catch (error) { return error.code === 'ENOENT' ? '' : '?'; }
}

async function jointVoice(command, options = {}) {
  const root = path.resolve(options.root ?? process.cwd());
  const platform = options.platform ?? process.platform;
  const helper = options.helper ?? path.join(__dirname, 'joint-voice');
  const home = options.state ?? HOME;
  const old = options.oldState ?? (options.state ? undefined : OLD_HOME);
  // "off" and "status" look at every folder in which something is left.
  const used = command === 'on' ? [] : [home, old].filter((place) => place && inUse(place));
  const places = used.length ? used : [home], state = places[0];
  const running = () => helperRuns(options.pipes ?? (() => fs.readdirSync('//./pipe/')));
  const maybeOn = () => used.length > 0 || running();
  const seen = lastRequest(home);
  const limits = { ...LIMIT_MS, ...options.limits };
  if (!Object.hasOwn(LIMIT_MS, command)) return say(2, 'Usage: joint-voice.js on|off|status [--root PATH]');
  if (platform !== 'win32') {
    return command === 'on' ? say(1, 'Not started. Joint voice needs Windows.') : say(0, 'Off. Joint voice needs Windows.');
  }

  // Asked before anything that can fail, and for every bus: a start that is still under way sees it too.
  if (command === 'off') for (const place of [home, old]) if (place) signalStop(place, place === home);
  const entry = path.join(helper, 'voice', 'voice.py');
  if (!isFile(entry)) {
    if (command !== 'on' && maybeOn()) {
      return say(1, `${command === 'off' ? 'It has been asked to stop, but that' : 'Its state'} could not be checked, because this bus has no joint voice files. Run "${command}" on the bus that turned it on.`);
    }
    return command === 'on' ? say(1, 'Not started. The joint voice files are not installed.') : say(0, 'Off. The joint voice files are not installed.');
  }
  const file = path.join(root, '.ai-bus', 'joint-voice.json');
  const settings = readSettings(file);
  if (command === 'on') {
    if (!settings.value) {
      return say(1, 'Not started. ' + (settings.missing
        ? 'Joint voice is off by default. The owner turns it on by writing .ai-bus/joint-voice.json; see docs/JOINT-VOICE.md.'
        : settings.problem));
    }
    if (!someoneIsNamed(root)) {
      return say(1, 'Not started. The owner has to name exactly one seat for joint-voice.on in .ai-bus/capabilities.json first; see docs/JOINT-VOICE.md.');
    }
    try { rememberPython(state, settings.value.python); } catch (error) {
      return say(1, `Not started. Its folder can't be written (${error.code}).`);
    }
  }
  // "off" and "status" must work from a bus without settings, or after they were moved. Only the
  // voice program itself knows about a start that is still under way, so it is always the one asked.
  const python = settings.value?.python ?? places.map(rememberedPython).find(Boolean);
  if (!python) {
    if (!places.some((place) => fs.existsSync(path.join(place, PYTHON))) && !maybeOn()) return say(0, 'Off. It has not been used on this PC.');
    return say(1, `${command === 'off' ? 'It has been asked to stop, but that' : 'Its state'} could not be checked, because its Python isn't known here. Run "${command}" on the bus that turned it on, or check the Windows volume mixer.`);
  }
  const ask = (what, place = state) => run(python, [entry, what, '--config', file, '--dir', place, ...(what === 'on' ? ['--seen', seen] : [])], helper, limits[what]);
  // After the move to one folder per user, a program may still be silent from the last run with the older one.
  const before = command === 'on' && old && inUse(old) && !running() ? report('off', await ask('off', old)) : null;
  // An "off" that came while this command was still preparing.
  if (command === 'on' && lastRequest(home) !== seen) return say(1, 'Not started. It was turned off while starting.');
  const result = await ask(command);
  if (command === 'on' && (result.timedOut || result.failed)) {
    // Never leave a half-started helper behind.
    const undo = result.timedOut ? await ask('off') : null;
    const reason = result.timedOut ? 'It did not say it was on in time.' : `Python could not be started (${result.failed}).`;
    return say(1, ['Not started.', reason, undo ? `Turning it off again: ${undo.output || 'no answer; check the Windows volume mixer.'}` : ''].filter(Boolean).join(' '));
  }
  const answer = report(command, result);
  for (const place of places.slice(1)) {
    const more = report(command, await ask(command, place));
    if (command === 'status' && isOn(answer.text)) continue; // the other folder only holds something old
    if (more.code > answer.code || (command === 'status' && isOn(more.text))) Object.assign(answer, more);
    else if (more.code === answer.code && more.text !== answer.text) answer.text += ` ${more.text}`;
  }
  if (before?.code) answer.text += ` From an earlier run: ${before.text}`;
  if (answer.code === 0 && command === 'on') {
    const client = options.client ?? path.join(root, '.ai-bus', 'bin', 'worker-client.js');
    answer.text = [answer.text, await sendRules(root, settings.value, client, limits.send ?? 20_000)].filter(Boolean).join(' ');
  }
  if (answer.code === 0 && command === 'status' && isOn(answer.text)) {
    answer.text = [answer.text, rulesStatus(root)].filter(Boolean).join(' ');
  }
  return answer;
}

// The voice program ends, or doesn't finish starting, as soon as it sees these two files.
function signalStop(state, make) {
  // Made if it is missing: a first start may be about to look there.
  if (make) try { fs.mkdirSync(state, { recursive: true }); } catch { /* the check after this says so */ }
  if (!isDirectory(state)) return;
  for (const name of ['cancel', 'stop']) try { fs.writeFileSync(path.join(state, name), crypto.randomUUID()); } catch { /* it is asked directly as well */ }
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
