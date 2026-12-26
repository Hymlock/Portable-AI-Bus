#!/usr/bin/env node
/**
 * Writes the prompt that connects another assistant, in a window of its own, to this bus.
 *
 *   node scripts/bus-invite.js --root "<project>" --from claude --to codex            seat, connection test, prompt
 *   node scripts/bus-invite.js --root "<project>" --from claude --to codex --check    did the right answer come back?
 *   ... --again    go on although this seat was invited or used a short while ago
 *
 * It starts no assistant and restarts nothing. The invitation is kept in .ai-bus/runtime/invites/<seat>.json, so that
 * --check knows the number and the word. <seat>.lock beside it is held from the first look to the prompt: of two
 * invitations at once, one goes out. A lock whose program was cut off gives way.
 *
 * What it can't see: a chat window that is open but has been silent for a while. Only the owner knows about those.
 */

const { spawnSync } = require('node:child_process');
const { randomInt, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const WORDS = ['maple', 'amber', 'copper', 'harbor', 'lantern', 'meadow', 'pebble', 'quince', 'saddle', 'thistle', 'velvet', 'willow'];
const GUIDE = { claude: 'CLAUDE.md', grok: 'GROK.md' };
const stop = (message) => { console.error(message); process.exit(1); };
process.on('uncaughtException', (error) => stop(`bus-invite FAILED: ${error?.message ?? error}`));

const KNOWN = { '--root': true, '--from': true, '--to': true, '--again': false, '--check': false };
const given = {};
for (let i = 2; i < process.argv.length; i++) {
  const name = process.argv[i];
  if (!Object.hasOwn(KNOWN, name)) stop(`Unknown option: ${name}`);
  if (Object.hasOwn(given, name)) stop(`Duplicate option: ${name}`);
  if (!KNOWN[name]) { given[name] = true; continue; }
  const value = process.argv[++i];
  if (value === undefined || value.startsWith('--')) stop(`Missing value for ${name}.`);
  given[name] = value;
}
const root = path.resolve(given['--root'] ?? '.');
const [from, to] = [given['--from'], given['--to']];
for (const [option, seat] of [['--from', from], ['--to', to]]) {
  if (!seat) stop(`${option} is missing. Example: --from claude --to codex`);
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(seat)) stop(`"${seat}" can't be a seat. Use letters, digits, dot, underscore or hyphen.`);
}
if (from.toLowerCase() === to.toLowerCase()) stop('An assistant can\'t invite itself.');
// Names that mean something else to the bus ("--brains none") or to Windows, where a key can't be a file called con.token.
if (/^(operator|none|con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(to)) stop(`"${to}" can't be an assistant's name, because it means something else here.`);
if (/[\r\n]/.test(root)) stop('The folder\'s name has a line break in it, so it can\'t stand in a prompt.');

const bin = path.join(root, '.ai-bus', 'bin');
const client = path.join(bin, 'worker-client.js');
if (!fs.existsSync(client)) stop(`There is no bus in ${root}. Install it there first.`);

function run(program, args) {
  const result = spawnSync(process.execPath, [program, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return { ok: result.status === 0, out: result.stdout ?? '', why: (result.stderr || result.error?.message || result.stdout || '').trim() };
}
function ask(command, ...args) {
  const answer = run(client, [command, '--root', root, '--seat', from, ...args]);
  if (!answer.ok) stop(`The bus didn't take "${command}" from ${from}: ${answer.why}\n`
    + `If the bus is off, start it: node .ai-bus/scripts/bus-up.js --root . --console ${from} --brains none`);
  return JSON.parse(answer.out).result;
}
const readJson = (...parts) => {
  try { return JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'runtime', 'harness', ...parts), 'utf8')); } catch { return {}; }
};

const letters = path.join(root, '.ai-bus', 'runtime', 'mailbox', 'inbox');
/** Messages of one seat, oldest first, whether they have been read or not. */
function written(sender, receiver = '') {
  return fs.readdirSync(letters).filter((name) => name.replace(/^\d+-/, '').startsWith(`${sender}-to-${receiver}`)).sort()
    .map((name) => { try { return JSON.parse(fs.readFileSync(path.join(letters, name), 'utf8')); } catch { return null; } })
    .filter((m) => m && m.from === sender && m.kind !== 'ack' && (!receiver || m.to === receiver));
}
const minutes = (at) => Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60_000));
const invites = path.join(root, '.ai-bus', 'runtime', 'invites');
const invitation = path.join(invites, `${to}.json`);
function keep(value) {
  const next = `${invitation}.${randomUUID()}`;
  fs.writeFileSync(next, JSON.stringify(value), { flag: 'wx' });
  fs.renameSync(next, invitation);
}
const readInvitation = () => { try { return JSON.parse(fs.readFileSync(invitation, 'utf8')); } catch { return null; } };

// --- Later: did the new assistant answer the test? ------------------------------------------------------------

if (given['--check']) {
  if (!fs.existsSync(invites)) stop(`Nobody has invited ${to} with this command yet.`);
  const checkLock = require(path.join(bin, 'lock-owner.js')).takeLongLock(path.join(invites, `${to}.lock`));
  if (typeof checkLock !== 'function') stop(`Somebody else is inviting ${to} at this moment. Try --check in a minute.`);
  process.once('exit', checkLock);
  const asked = readInvitation();
  if (!asked) stop(`Nobody has invited ${to} with this command yet.`);
  if (asked.from !== from) stop(`${asked.from} invited ${to}, so ${asked.from} gets the answer.`);
  // Cut off between sending and noting the number: the message itself has it.
  asked.seq ??= written(from, to).findLast((m) => m.kind === 'task' && m.body.includes(asked.word))?.seq;
  if (!asked.seq) stop(`The last invitation of ${to} broke off before its test was sent. Repeat it with --again.`);
  const answers = written(to, from).filter((m) => m.seq > asked.seq);
  const right = answers.find((m) => m.body.toLowerCase().includes(asked.word));
  if (right) { console.log(`${to} is connected. It answered with the right word in message ${right.seq}.`); process.exit(0); }
  stop(answers.length ? `${to} wrote something, but not the word from the test. Ask the owner what the other window shows.`
    : `${to} hasn't answered the test yet. Ask the owner whether the prompt was pasted, and what the other window shows.`);
}

// --- Now: seat, test, prompt ----------------------------------------------------------------------------------

const status = ask('status');
if (status.halted) stop('The bus is paused. Ask the owner whether to go on. After their yes: node .ai-bus/bin/mailbox.js resume --root .');

const twin = status.agents.find((seat) => seat.toLowerCase() === to.toLowerCase());
if (twin && twin !== to) stop(`This seat is called "${twin}" here. Use --to ${twin}.`);

if (!twin && !/^[a-z][a-z0-9-]{0,31}$/.test(to)) stop(`Use a short name in small letters for a new seat, not "${to}".`);

// A seat that belongs to an assistant on another computer, connected through GitHub, also while that one is off.
try {
  const relay = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'runtime', 'shared-relay-results', 'policy.json'), 'utf8'));
  if (relay.remoteSeat === to) stop(`${to} belongs to the assistant that is connected through GitHub. Choose another name for this one.`);
} catch (error) { if (error.code !== 'ENOENT') stop(`I can't tell whether ${to} belongs to an assistant on another computer: ${error.message}`); }

// From here to the prompt only one invitation of this seat.
fs.mkdirSync(invites, { recursive: true });
const lock = require(path.join(bin, 'lock-owner.js')).takeLongLock(path.join(invites, `${to}.lock`));
if (typeof lock !== 'function') stop(`Somebody else is inviting ${to} at this moment. Try --check in a minute.`);
process.on('exit', lock);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));

// Traces of somebody on this seat: it is listening, it wrote in the last half hour, or it has just been invited.
const { leases = [], staleAfterMs = 60_000 } = readJson('leases.json');
const last = written(to).at(-1);
const earlier = readInvitation();
const trace = leases.some((lease) => lease.seat === to && Date.now() - Date.parse(lease.lastHeartbeatAt) < staleAfterMs) ? 'is listening right now'
  : last && minutes(last.createdAt) < 30 ? `wrote a message ${minutes(last.createdAt)} min ago`
    : earlier && minutes(earlier.at) < 30 ? `was invited by ${earlier.from} ${minutes(earlier.at)} min ago` : '';
if (trace && !given['--again']) {
  stop(`${to} ${trace}. One seat is for one assistant. If its window is open, let the owner say "Check mail" there.\n`
    + 'If it is closed, or the owner wants to start over, repeat this command with --again.');
}
const waiting = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (!twin) {
  const added = run(path.join(bin, 'mailbox.js'), ['init', '--root', root, '--add-agents', '--agents', to]);
  if (!added.ok) stop(`The seat ${to} couldn't be added: ${added.why}`);
}
// The server makes the key of a new seat while it runs, and lists the seat only afterwards.
const until = Date.now() + 30_000;
while (!(readJson('endpoint.json').seats ?? []).includes(to)) {
  if (Date.now() > until) stop(`${to} has a seat now, but the running bus doesn't know it yet. It needs a restart, which cuts off a running task.\n`
    + 'Wait until nobody is busy, restart it with the names of everybody who works in the background, and repeat this command:\n'
    + `node .ai-bus/scripts/bus-restart.js --root . --console ${from} --brains NAMES-OR-none`);
  waiting(250);
}

const word = `${WORDS[randomInt(WORDS.length)]} ${randomInt(10, 100)}`;
// Noted before it is sent: if this breaks off in between, the next invitation sees that a test may be on its way.
const at = new Date().toISOString();
keep({ from, at, word });
const { seq } = ask('send', '--to', to, '--kind', 'task', '--preserve-baton', '--subject', 'Connection test',
  '--body', `Reply with the words: ready, ${word}. Change nothing.`);
keep({ from, at, seq, word });
const guide = GUIDE[to.toLowerCase()] ?? 'AGENTS.md';
const rules = fs.existsSync(path.join(root, guide)) ? ` Before you change files, read ${guide} in this folder.${/^(claude|codex|grok)$/i.test(to) ? '' : ` It may name only claude, codex and grok. Your seat is still ${to}.`}` : '';
const call = 'node .ai-bus/bin/worker-client.js';

console.log(`Give the owner everything between the two lines, as one block to copy. It goes into a new chat of ${to}, opened in this project.
----------------------------------------------------------------
You are the \`${to}\` seat on the Portable AI Bus of the project "${path.basename(root)}". The bus is a mailbox on this computer, through which several assistants work together. \`${from}\` sent you a message. Use only this seat and only this project.

Work in this folder: ${root}
If it has no folder .ai-bus, stop and tell me. Otherwise run these there:
${call} status --root . --seat ${to}
${call} inbox --root . --seat ${to} --after-seq ${seq - 1}

You should see message ${seq}, "Connection test". If you don't, stop and tell me: somebody else may have answered it. Leave older mail for later. The message says which words to send back. Put them in place of WORDS:
${call} send --root . --seat ${to} --to ${from} --kind report --preserve-baton --subject "Connected" --body "WORDS"
Then mark it as read:
${call} read --root . --seat ${to} --seqs ${seq}

After that, tell me that you are connected. When I say "check mail", run this:
${call} inbox --root . --seat ${to} --all
If it says "hasMore":true, run it again with --after-seq and the last number you saw, until you have read everything. Then follow the newest instructions that apply, answer on the bus, and mark what you have dealt with as read.${rules} If a command fails, show me the message and change nothing.
----------------------------------------------------------------
Tell the owner: "Open ${to} in this project, paste the block and send it. If it asks whether it may run these lines, say yes. When it says that it's connected, come back here and say: Check mail."
Then see whether it worked:
node .ai-bus/scripts/bus-invite.js --root . --from ${from} --to ${to} --check`);
