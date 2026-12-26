#!/usr/bin/env node
'use strict';

// Joint voice: hear several voice assistants one at a time. Optional, and off until the owner
// has written a settings file. This file only checks the settings and passes on, off or status
// to the helper in ./joint-voice. It never installs anything and never starts by itself.
//
//   node joint-voice.js on|off|status [--root <bus root>]
//   node joint-voice.js microphone look|use NAME|install|without      sets up the spoken mute, see microphone
//   node joint-voice.js sign-in on|off|status      starts its helper when the user signs in to Windows, see signIn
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
  if (value.virtualMicrophone !== undefined && value.virtualMicrophone !== false && typeof value.virtualMicrophone !== 'string') {
    return { problem: '"virtualMicrophone" must be the name of its speaker side, or false.' };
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
    const mute = item.onMute;
    if (mute !== undefined && !(Array.isArray(mute?.command) && mute.command.length > 0 && mute.command.every((part) => typeof part === 'string'))) {
      return { problem: '"onMute" must be { "command": ["full path of an .exe", "argument", ...] }.' };
    }
    if (item.rules && !turn && value.noName?.[0] !== item.id) {
      return { problem: `${item.name} gets "rules" and isn't first in "noName", so it needs "onTurn". Without it, it waits for a note that never comes.` };
    }
  }
  return { value };
}

// Who answers when the owner names nobody, or several. The helper opens them in the same order (helper/switch.mjs).
function turnRules(item, { assistants, noName = [], default: usual }, root) {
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
- The owner says "stop": say nothing, whatever you hear, until the owner names somebody again. Then these rules go on.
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
      '--subject', 'JOINT VOICE RULES', '--body', ruleText(who, rules.from, code, turnRules(item, settings, root))], root, limitMs);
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

// A bus note can't wake a voice call, so an assistant that waits for its turn runs this and answers when it returns.
// It goes by what the helper writes into status.json: whose turn it is, who still waits, and who can be heard ("open").
// Each turn counts once: "used" remembers the last one that was given out, and nothing else is written.
async function waitForTurn(name, { state = HOME, limitMs = 8_000, stepMs = 150, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, lives = helperLives } = {}) {
  const wanted = String(name ?? '').trim().toLowerCase();
  if (!/^[\p{L}\p{N} _-]{1,60}$/u.test(wanted)) return say(2, 'Usage: joint-voice.js turn --name NAME');
  const same = (text) => String(text ?? '').toLowerCase() === wanted;
  const used = path.join(state, `turn-${wanted.replace(/ /g, '_')}`);
  const until = now() + limitMs;
  let first, open = 0, none = 0, gone = 0, seen = '';
  for (;;) {
    let status;
    try { status = JSON.parse(fs.readFileSync(path.join(state, 'status.json'), 'utf8')); } catch { /* being written, or off */ }
    // A status file can be left over from a helper that crashed.
    if (status && !lives(state, status)) status = undefined;
    gone = status ? 0 : gone + 1;
    if (gone >= 5) return say(1, 'Joint voice is off. Say nothing about it.');
    if (status) {
      first ??= status.spoken;
      const { asked, talking, on, line = [] } = status.turn ?? {};
      // Only a turn that passed for the question that is open now. A cough isn't a new question.
      const grant = same(status.passed?.to) && status.passed.asked === asked ? `${status.since} ${status.passed.n}` : '';
      let last = '';
      try { last = fs.readFileSync(used, 'utf8'); } catch { /* none yet */ }
      const mine = !talking && same(on) && grant && grant !== last;
      // Several looks each, so that a cough which only just began, or a change that is under way, decides nothing.
      open = mine && same(status.open) ? (grant === seen ? open + 1 : 1) : 0;
      seen = grant;
      none = talking || mine || line.some(same) || (same(on) && !same(status.open)) ? 0 : none + 1; // the last one: it is just being opened
      if (open >= 2) {
        try { fs.writeFileSync(used, grant); } catch { return say(1, 'The turn could not be recorded. Say nothing.'); }
        return say(0, `Your turn. Answer aloud now.${status.spoken !== first ? ' The owner has spoken since you began to wait, so answer what was said last.' : ''}`);
      }
      if (none >= 5) return say(0, 'No turn is coming for you. Say nothing.');
    }
    if (now() >= until) return say(0, 'Not yet. Run this again.');
    await sleep(stepMs);
  }
}

// With a virtual microphone, some assistants take it only when their voice call starts. If the helper is there from the
// moment the user signs in to Windows, every call begins on it, and "mute microphone" works without starting a call again.
// It only passes the microphone on during calls then; listening and muting still begin with joint voice.
// Never made unasked: it exists only after "sign-in on", and "sign-in off" removes it again.
const TASK = 'Portable AI Bus microphone';
const EFFECT = {
  on: 'On: the microphone helper starts when you sign in to Windows. Until joint voice is on, it only passes your microphone on to the assistants\' programs during calls. It does not listen, record or mute.',
  off: 'Off: nothing starts when you sign in to Windows. After a restart, a voice call that is already running when you turn on joint voice may have to be started again before "mute microphone" reaches it.',
};
/** The helper gives the programs their own microphones back after joint voice, and ends. See PassFiles.cs. */
function letGo(state) { try { fs.rmSync(path.join(state, 'microphone-stays'), { force: true }); } catch { /* the helper then stays until the user signs out */ } }
/**
 * One PC has one microphone helper and at most one entry that starts it. That entry belongs to one project, and only that project may change it.
 * "forget" is for a bus that is being removed: the same as "off". Only an entry whose project folder is gone, on a drive that is there, counts as nobody's.
 * If Windows can't say whose it is, nothing is changed.
 */
// Two projects can't look and change at the same time. The lock goes with the process.
const LOCK = "$one = New-Object Threading.Mutex($false, 'Local\\portable-ai-bus-sign-in'); try { if (-not $one.WaitOne(15000)) { throw 'busy' } } catch [Threading.AbandonedMutexException] {}; ";
async function signIn(what, { root = process.cwd(), state = HOME, platform = process.platform, shell = run } = {}) {
  if (!Object.hasOwn(LIMIT_MS, what) && what !== 'forget') return say(2, 'Usage: joint-voice.js sign-in on|off|status [--root PATH]');
  if (platform !== 'win32') return say(what === 'on' ? 1 : 0, 'Off. This needs Windows.');
  const text = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const file = path.join(path.resolve(root), '.ai-bus', 'joint-voice.json');
  const look = `$t = $null; try { $t = Get-ScheduledTask -TaskPath '\\' -TaskName ${text(TASK)} -ErrorAction Stop } catch { if ("$($_.CategoryInfo.Category)" -ne 'ObjectNotFound') { throw } }; `
    + `$of = ''; $mine = $false; $other = $false; if ($t) { if ("$($t.Actions[0].Arguments)" -notmatch '"--config" "([^"]+)[\\\\/]\\.ai-bus[\\\\/]joint-voice\\.json"') { throw 'unknown entry' }; $of = $Matches[1]; `
    + `$mine = $of -eq ${text(path.resolve(root))}; $other = -not $mine -and ((Test-Path -LiteralPath $of) -or -not (Test-Path -LiteralPath ([IO.Path]::GetPathRoot($of)))) }; `;
  const tell = "if ($other) { \"is other $of\" } elseif ($mine) { 'is on' } else { 'is off' }";
  let change = '';
  if (what === 'off' || what === 'forget') change = 'if ($mine) { $t | Unregister-ScheduledTask -Confirm:$false }; ';
  if (what === 'on') {
    const { value, missing, problem } = readSettings(file);
    if (!value) return say(1, `Not changed. ${missing ? 'There is no .ai-bus/joint-voice.json yet; see docs/JOINT-VOICE.md.' : problem}`);
    if (!String(value.virtualMicrophone || '').trim()) return say(1, 'Not changed. This is only of use with a virtual microphone, and the settings name none.');
    const args = [process.execPath, path.join(__dirname, 'joint-voice', 'helper', 'bridge.mjs'), 'microphone', '--config', file, '--dir', state];
    if (args.some((part) => /["%]/.test(part))) return say(1, 'Not changed. A folder name has a character in it that Windows can\'t pass on here.');
    // conhost --headless: without it, a window would open at every sign-in.
    change = `if (-not $other) { $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name; $a = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32/conhost.exe') -Argument ${text('--headless ' + args.map((part) => `"${part}"`).join(' '))}; `
      + '$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5); '
      + `$null = Register-ScheduledTask -TaskName ${text(TASK)} -Description ${text(EFFECT.on)} -Action $a -Settings $s -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $me) -Force:([bool]$t) -ErrorAction Stop }; `;
  }
  const { code, output = '' } = await shell('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; ${change && LOCK}${look}${change}${change && look}${tell}`], undefined, 30_000);
  const [, now, whose] = /is (on|off|other)(?: (.+))?$/.exec(output) ?? [];
  const wanted = { on: ['on', 'other'], off: ['off', 'other'], forget: ['off', 'other'] }[what];
  if (code || !now || (wanted && !wanted.includes(now))) return say(1, `Windows did not confirm it. Please check "${TASK}" in the Windows Task Scheduler.`);
  if (now === 'other') return { ...say(what === 'on' ? 1 : 0, `${what === 'on' ? 'Not changed' : 'Off for this project'}: on this PC, the microphone helper already starts with Windows for another project, ${whose}. There is only one helper, so turn it off there first if you want it here. If the bus is no longer there, delete "${TASK}" in the Windows Task Scheduler.`), other: true };
  if (what === 'on') { try { fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'microphone-stays'), ''); } catch { /* the entry does it at the next sign-in */ } }
  if (what === 'off' || what === 'forget') letGo(state);
  return say(0, EFFECT[now]);
}

// The spoken mute ("mute microphone", "unmute microphone") needs a virtual microphone. Joint voice works without one.
// Only somebody who uses joint voice is ever asked: "on" offers it until the owner has decided, and the assistant leads through it.
// Each answer below says what to do next, so the assistant needs no other guide. Nothing is installed or changed without the owner's yes.
const CREDIT = 'VB-CABLE is made by VB-Audio (www.vb-cable.com). VB-CABLE is a donationware, all participations are welcome.';
const MIC = 'node .ai-bus/bin/joint-voice.js microphone';
const OFFER = `The spoken mute isn't set up. Ask the owner once: "Do you want to be able to say mute microphone? It needs a virtual microphone, and I can set it up with you." If yes, run: ${MIC} look. If no, run: ${MIC} without. Joint voice works either way.`;
async function microphone(what, name, { root = process.cwd(), state = HOME, platform = process.platform, shell = run, helper = path.join(__dirname, 'joint-voice') } = {}) {
  if (!['look', 'use', 'install', 'without'].includes(what) || (what === 'use' && !name)) return say(2, 'Usage: joint-voice.js microphone look | use NAME | install --yes | without [--root PATH]');
  if (platform !== 'win32') return say(1, 'The spoken mute needs Windows. Nothing was changed.');
  const file = path.join(path.resolve(root), '.ai-bus', 'joint-voice.json');
  const { value, missing, problem } = readSettings(file);
  if (!value) return say(1, `Nothing was changed. ${missing ? 'Set up joint voice first; see docs/JOINT-VOICE.md.' : problem}`);
  const write = (change) => {
    const next = { ...value, ...change };
    const draft = `${file}.new`;
    fs.writeFileSync(draft, JSON.stringify(next, null, 2) + '\n');
    fs.renameSync(draft, file);
  };
  if (what === 'without') {
    write({ virtualMicrophone: false });
    const { text, code, other } = await signIn('off', { root, state, platform, shell });
    return say(0, `Noted: no spoken mute, and it won't be offered again. It counts from the next time joint voice is turned on. ${code || other ? text + ' ' : ''}If VB-CABLE was installed only for this, the owner can remove it in Windows under Settings, Apps, "VBCABLE, The Virtual Audio Cable", and then restart.`);
  }
  if (what === 'install' && name !== '--yes') {
    return say(1, `Ask the owner first, and read this to them: "This installs VB-CABLE, a virtual microphone. ${CREDIT} Its licence is in the package. Companies need licences from VB-Audio. Windows will ask you to allow it, and only you can press Yes. You can remove it at any time." If they agree, run: ${MIC} install --yes`);
  }
  const { output = '' } = await shell('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(helper, 'helper', 'microphone.ps1'), '-Do', what === 'use' ? 'try' : what, ...(what === 'use' ? ['-Name', name] : [])], undefined, what === 'install' ? 300_000 : 60_000);
  let answer;
  try { answer = JSON.parse(output.split(/\r?\n/).filter((line) => line.startsWith('{')).at(-1)); } catch { return say(1, 'Windows did not answer in time. Nothing was changed in the settings. Try the same command once more.'); }
  if (what === 'look') {
    if (!answer.ok) return say(1, `It could not be looked up: ${answer.why}`);
    const free = answer.found.filter((item) => !item.usedBy.length);
    const taken = answer.found.filter((item) => item.usedBy.length).map((item) => `${item.speaker} is in use by ${item.usedBy.join(' and ')}.`).join(' ');
    if (!free.length) return say(0, `${taken} No free virtual microphone was found. ${taken ? 'The owner can close what uses it and look again, or' : 'Next,'} offer VB-CABLE: ${MIC} install`.trim());
    // One that was made for exactly this comes before one that belongs to another program, such as Steam.
    free.sort((a, b) => /cable/i.test(b.speaker) - /cable/i.test(a.speaker));
    return say(0, `Already on this PC: ${free.map((item) => `"${item.speaker}"`).join(', ')}. ${taken} Ask the owner whether joint voice may use the first one, unless another program needs it. If yes, run: ${MIC} use "${free[0].speaker}" (it tries it with a short tone that nobody hears). If that fails, try the next one. If none is left, or the owner says no, offer VB-CABLE: ${MIC} install`.replace(/ {2,}/g, ' '));
  }
  if (what === 'install') {
    if (!answer.ok) return say(1, `${answer.why}${answer.restart ? ` After the restart, run: ${MIC} look` : ''}`);
    return say(0, `VB-CABLE is ${answer.already ? 'already here' : 'installed'}.${answer.defaultsKept === false ? ' Windows changed a default speaker or microphone; please check them under Settings, System, Sound.' : ''} VB-Audio recommends a restart of Windows; it often works without one. Next, run: ${MIC} use "${answer.speaker ?? 'CABLE Input (VB-Audio Virtual Cable)'}"`);
  }
  if (!answer.ok) return say(1, `Not chosen. ${answer.why}${answer.usedBy ? ` In use by: ${answer.usedBy.join(' and ')}. Close its voice call or recording, then run the same command again.` : ' Try another one, or offer VB-CABLE.'}`);
  // Seen with these programs: ChatGPT follows Windows during a call, Claude when a call starts. The second way is right for every other one, because it only asks for a new call.
  const assistants = value.assistants.map((item) => ({ ...item, switchMicrophone: item.switchMicrophone ?? (item.app.toLowerCase() === 'chatgpt' ? true : 'next call') }));
  write({ virtualMicrophone: name, assistants });
  return say(0, `Tried and chosen: ${name}. In each assistant's own microphone list, the owner has to pick what Windows uses, for example "Same as system"; most start that way. Turn joint voice off and on once, then let the owner start each voice call again. Then ask the owner this too, and read it to them: "Shall the microphone helper start when you sign in to Windows? ${EFFECT.on.slice(4)} Without it, after a restart, a voice call that is already running when you turn on joint voice may have to be started again before mute microphone reaches it." If yes, run: node .ai-bus/bin/joint-voice.js sign-in on`);
}

/** Its process is there, and its sign of life, written every second, is not old. */
function helperLives(state, { pid }) {
  try { process.kill(pid, 0); } catch (error) { if (error.code !== 'EPERM') return false; }
  const beat = path.join(state, 'beat');
  try { return fs.readFileSync(beat, 'utf8').split(' ')[0] === String(pid) && Math.abs(Date.now() - fs.statSync(beat).mtimeMs) < 15_000; } catch (error) { return error.code === 'EBUSY' || error.code === 'EPERM'; }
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
    const undecided = settings.value.virtualMicrophone !== false && !String(settings.value.virtualMicrophone ?? '').trim();
    answer.text = [answer.text, await sendRules(root, settings.value, client, limits.send ?? 20_000), undecided ? OFFER : ''].filter(Boolean).join(' ');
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
  const who = argv.indexOf('--name');
  const root = at >= 0 ? argv[at + 1] : undefined;
  (argv[0] === 'turn' ? waitForTurn(who >= 0 ? argv[who + 1] : '') : argv[0] === 'sign-in' ? signIn(argv[1], { root }) : argv[0] === 'microphone' ? microphone(argv[1], argv[2], { root }) : jointVoice(argv[0], { root })).then(({ code, text }) => {
    (code ? process.stderr : process.stdout).write(text + '\n');
    process.exitCode = code;
  });
}

module.exports = { jointVoice, microphone, readSettings, signIn, waitForTurn };
