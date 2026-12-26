#!/usr/bin/env node
/**
 * Writes the prompt that connects another assistant, in a window of its own, to this bus.
 *
 *   node scripts/bus-invite.js --root "<project>" --from claude --to codex [--again]
 *   node scripts/bus-invite.js --root "<project>" --from claude --to codex --check --after 41 --word "maple 42"
 *
 * It gives the new assistant a seat if it has none, sends a connection test with a word of its own, and prints the
 * prompt with every name and number filled in. The owner pastes it. It starts no assistant and restarts nothing.
 *
 * What it can't see: a chat window that is open but has been silent for half an hour. Only the owner knows about those.
 */

const { spawnSync } = require('node:child_process');
const { randomInt } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const WORDS = ['maple', 'amber', 'copper', 'harbor', 'lantern', 'meadow', 'pebble', 'quince', 'saddle', 'thistle', 'velvet', 'willow'];
const GUIDE = { claude: 'CLAUDE.md', grok: 'GROK.md' };
const stop = (message) => { console.error(message); process.exit(1); };
process.on('uncaughtException', (error) => stop(`bus-invite FAILED: ${error?.message ?? error}`));

const KNOWN = { '--root': true, '--from': true, '--to': true, '--after': true, '--word': true, '--again': false, '--check': false };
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
if (to.toLowerCase() === 'operator') stop('"operator" is the owner of the bus, not an assistant.');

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

// --- Later: did the new assistant answer the test? ------------------------------------------------------------

if (given['--check']) {
  const word = given['--word'];
  let after = Number(given['--after']);
  if (!word || !Number.isSafeInteger(after) || after < 0) stop('--check needs --after NUMBER and --word "THE WORD".');
  for (;;) {
    const page = ask('inbox', '--all', '--after-seq', String(after));
    const answer = page.messages.find((m) => m.from === to && m.kind !== 'ack' && m.body.toLowerCase().includes(word.toLowerCase()));
    if (answer) {
      console.log(`${to} is connected. It answered with the right word in message ${answer.seq}.`);
      process.exit(0);
    }
    if (!page.hasMore || !page.messages.length) break;
    after = page.messages.at(-1).seq;
  }
  stop(`No answer from ${to} with "${word}" is unread yet. Ask the owner what the other window shows. If you have read the answer already, look there.`);
}

// --- Now: seat, test, prompt ----------------------------------------------------------------------------------

const status = ask('status');
if (status.halted) stop('The bus is paused. Ask the owner whether to go on. After their yes: node .ai-bus/bin/mailbox.js resume --root .');

const twin = status.agents.find((seat) => seat.toLowerCase() === to.toLowerCase());
if (twin && twin !== to) stop(`This seat is called "${twin}" here. Use --to ${twin}.`);

// Two traces of somebody on this seat: it listens now, or it wrote a message in the last half hour.
const { leases = [], staleAfterMs = 60_000 } = readJson('leases.json');
const listening = leases.some((lease) => lease.seat === to && Date.now() - Date.parse(lease.lastHeartbeatAt) < staleAfterMs);
const letters = path.join(root, '.ai-bus', 'runtime', 'mailbox', 'inbox');
const newest = fs.readdirSync(letters).filter((name) => name.replace(/^\d+-/, '').startsWith(`${to}-to-`)).sort().at(-1);
const wrote = newest ? Math.round((Date.now() - Date.parse(JSON.parse(fs.readFileSync(path.join(letters, newest), 'utf8')).createdAt)) / 60_000) : Infinity;
if ((listening || wrote < 30) && !given['--again']) {
  stop(`${to} is on the bus already: ${listening ? 'it is listening right now' : `it wrote a message ${wrote} min ago`}. One seat is for one assistant, so send it a message instead.\n`
    + 'If the owner has closed that one and wants a new window, repeat this command with --again.');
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
const { seq } = ask('send', '--to', to, '--kind', 'task', '--preserve-baton', '--subject', 'Connection test',
  '--body', `Reply with the words: ready, ${word}. Change nothing.`);
const guide = GUIDE[to.toLowerCase()] ?? 'AGENTS.md';
const call = 'node .ai-bus/bin/worker-client.js';

console.log(`Give the owner everything between the two lines, as one block to copy. It goes into a new chat of ${to}, opened in this project.
----------------------------------------------------------------
You are the \`${to}\` seat on the Portable AI Bus of the project "${path.basename(root)}". The bus is a mailbox on this computer, through which several assistants work together. \`${from}\` sent you a message. Use only this seat and only this project.

Work in this folder: ${root}
Run these there:
${call} status --root . --seat ${to}
${call} inbox --root . --seat ${to} --after-seq ${seq - 1}

This shows message ${seq}, the connection test. Leave older mail for later. Answer the test on the bus:
${call} send --root . --seat ${to} --to ${from} --kind report --preserve-baton --subject "Connected" --body "YOUR ANSWER"
Then mark it as read:
${call} read --root . --seat ${to} --seqs ${seq}

After that, tell me that you are connected. When I say "check mail", run inbox with --all in place of --after-seq ${seq - 1}. If it says "hasMore":true, run it again with --after-seq and the last number you saw, until you have read everything. Then follow the newest instructions that apply, answer on the bus, and mark what you have dealt with as read. Before you change files, read ${guide} in this folder, if there is one. If a command fails, show me the message and change nothing.
----------------------------------------------------------------
Tell the owner: "Open ${to} in this project, paste the block and send it. If it asks whether it may run these lines, say yes. When it says that it's connected, come back here and say: Check mail."
Then see whether it worked:
node .ai-bus/scripts/bus-invite.js --root . --from ${from} --to ${to} --check --after ${seq} --word "${word}"`);
