#!/usr/bin/env node
'use strict';
// What the setup window does with the bus of one project. It runs in the user's own Node.js, prints one line of JSON and ends.
//   node bus-tool.js <running|status|add|update|remove|backup|start|pause|resume|stop|microphone> --root "<project>" [--console seat] [--brains a,b|none] [--to folder] [--set on|off]
// Adding, updating and removing is the VS Code extension's own code, so both ways do the same and own the same files.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');

const args = process.argv.slice(2);
const command = args[0];
const option = (name) => { const i = args.indexOf(name); return i > 0 ? args[i + 1] : undefined; };
const BUS = path.resolve(option('--bus') ?? path.join(__dirname, '..', '..'));   // the folder that holds dist and scripts
const say = (value) => process.stdout.write(JSON.stringify(value) + '\n');

/** The extension's class outside VS Code: default settings, no window, nothing remembered between runs. */
function workspaceBus(root) {
  const load = Module._load;
  // Who plans, builds and reviews stays as the project has it.
  let roles = {};
  try { roles = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'workflow.json'), 'utf8')).roles ?? {}; } catch { /* a new project */ }
  const kept = { 'workflow.plannerSeat': roles.planner, 'workflow.implementerSeat': roles.implementer, 'workflow.reviewerSeat': roles.reviewer };
  const vscode = { workspace: { getConfiguration: () => ({ get: (name, fallback) => kept[name] ?? fallback }), workspaceFolders: [] }, window: {}, CancellationError: Error };
  Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
  try {
    const { WorkspaceBus } = require(path.join(BUS, 'dist', 'bus.js'));
    return new WorkspaceBus({ extensionUri: { fsPath: BUS }, workspaceState: { get: (_, fallback) => fallback, update: async () => {} }, extension: { packageJSON: require(path.join(BUS, 'package.json')) } });
  } finally { Module._load = load; }
}

/** An update or a removal that was cut off can leave the messages without the programs. That is still a bus. */
const hasBus = (root) => ['bin/mailbox.js', 'install-state.json', 'runtime/mailbox'].some((name) => fs.existsSync(path.join(root, '.ai-bus', name)));
const processes = (root) => {
  const { listNodeProcesses, processesForRoot } = require(path.join(BUS, 'scripts', 'bus-processes.js'));
  return processesForRoot(listNodeProcesses(), root);
};
function node(script, rest, root) {
  const run = spawnSync(process.execPath, [path.join(BUS, script), ...rest], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 180_000 });
  if (run.status !== 0) throw new Error((run.stderr || run.stdout || run.error?.message || `${script} ended with ${run.status}`).trim());
  return run.stdout;
}
const mailbox = (root, ...rest) => node('dist/mailbox.js', [rest[0], '--root', root, ...rest.slice(1)], root);

function status(root) {
  const dir = path.join(root, '.ai-bus');
  if (!hasBus(root)) return { state: 'none' };
  const same = (a, b) => fs.existsSync(a) && fs.readFileSync(a).equals(fs.readFileSync(b));
  const current = ['mailbox.js', 'harness.js', 'worker-client.js', 'capabilities.js', 'project-specialists.js'].every((f) => same(path.join(dir, 'bin', f), path.join(BUS, 'dist', f)));
  const running = processes(root);
  let halted = false;
  try { const text = mailbox(root, 'status', '--json'); halted = Boolean(JSON.parse(text.slice(text.indexOf('{'))).halted); } catch { /* a bus that was never started has no state yet */ }
  return { state: running.some((p) => p.type === 'harness') ? (halted ? 'pause' : 'on') : 'off', current, seats: running.filter((p) => p.seat).map((p) => p.seat) };
}

function backup(root, to) {
  const target = path.join(path.resolve(to), `${path.basename(root)}-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`);
  if (fs.existsSync(target)) throw new Error(`The backup folder already exists: ${target}`);
  const from = path.join(root, '.ai-bus');
  // A development kit can be several gigabytes, and neither an update nor a removal touches it.
  fs.cpSync(from, path.join(target, '.ai-bus'), { recursive: true, errorOnExist: true, force: false, filter: (f) => path.relative(from, f).split(path.sep)[0] !== 'toolchains' });
  const prompts = path.join(root, 'tmp', 'ai-prompts');
  if (fs.existsSync(prompts)) fs.cpSync(prompts, path.join(target, 'tmp', 'ai-prompts'), { recursive: true });
  return target;
}

/** Projects whose bus runs from this folder, also those that were started by command. */
function runningRoots() {
  const { listNodeProcesses } = require(path.join(BUS, 'scripts', 'bus-processes.js'));
  const mine = listNodeProcesses().filter((p) => p.root && path.isAbsolute(p.root) && p.commandLine.toLowerCase().replaceAll('/', '\\').includes(BUS.toLowerCase() + path.sep));
  return [...new Map(mine.map((p) => [path.resolve(p.root).toLowerCase(), path.resolve(p.root)])).values()];
}
/** Puts the project on the setup window's list, so that it can be ended and updated from there. */
function register(root) {
  const file = path.join(process.env.PORTABLE_AI_BUS_SETUP_DATA || path.join(process.env.LOCALAPPDATA ?? '', 'Portable AI Bus'), 'state.json');
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8')), projects = Array.isArray(state.projects) ? state.projects : [];
    if (path.resolve(state.bus).toLowerCase() !== BUS.toLowerCase() || projects.some((p) => path.resolve(p).toLowerCase() === root.toLowerCase())) return;
    fs.writeFileSync(`${file}.tool`, JSON.stringify({ ...state, projects: [...projects, root] }, null, 1));
    fs.renameSync(`${file}.tool`, file);
  } catch { /* the bus was not installed with the setup window */ }
}

async function main() {
  if (command === 'running') return say({ roots: runningRoots() });
  const root = path.resolve(option('--root') ?? '');
  if (!option('--root')) throw new Error('Which project? Give its folder after --root.');
  if (command !== 'status' && !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`This folder doesn't exist: ${root}`);
  const has = hasBus(root);
  if (fs.lstatSync(path.join(root, '.ai-bus'), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The .ai-bus folder of this project is a link to another place, so setup leaves it alone.');
  // The bus makes these two folders if they are missing. Only what it made is taken away again.
  const MADE = path.join(root, '.ai-bus', 'setup-made.json'), missing = ['tmp', 'docs'].filter((name) => !fs.existsSync(path.join(root, name)));
  const note = () => { if (!has && missing.length) fs.writeFileSync(MADE, JSON.stringify(missing)); };
  const mustHave = () => { if (!has) throw new Error(`No bus was found in ${root}.`); };
  const stop = () => node('scripts/bus-down.js', ['--root', root], root);
  switch (command) {
    case 'status': return say(status(root));
    case 'add': case 'update': {
      if (command === 'update') mustHave();
      if (has) stop();
      if (has && await workspaceBus(root).serverRunsElsewhere(root)) throw new Error('Another program, probably VS Code, still runs the server of this bus. Close it, then try again. Nothing was changed in this project.');
      if (command === 'add' && (path.relative(BUS, root) === '' || !path.relative(BUS, root).startsWith('..') && !path.isAbsolute(path.relative(BUS, root)))) throw new Error('This is the folder of the bus itself. Choose the folder of your project.');
      const saved = has && option('--to') ? backup(root, option('--to')) : undefined;
      await workspaceBus(root).installOverlay(root).catch((error) => {
        throw /^Resume or remove the suspended overlay/.test(error.message) ? new Error('The bus\'s files are put away in this project. In VS Code, run "Portable AI Bus: Bring the Bus\'s Files Back", then update again.') : error;
      });
      note();
      return say({ ...status(root), backup: saved });
    }
    case 'start': {
      const seat = option('--console') ?? 'claude', brains = option('--brains') || 'none';
      // The first start sets the project up as "add" does, so the assistants find their instructions in it.
      if (!has) await workspaceBus(root).installOverlay(root);
      const out = node('scripts/bus-up.js', ['--root', root, '--console', seat, '--brains', brains], root);
      note(); register(root);
      const guide = ['CLAUDE.md', 'AGENTS.md', 'GROK.md'].find((name) => name === { claude: 'CLAUDE.md', codex: 'AGENTS.md', grok: 'GROK.md' }[seat] && fs.existsSync(path.join(root, name))) ?? '.ai-bus/OPERATOR.md';
      const client = (what) => `node .ai-bus/bin/worker-client.js ${what} --root . --seat ${seat}`;
      return say({ ...status(root), out: out.split('\n\n{')[0], next: `The bus runs. For the assistant in the chat window: your seat is "${seat}". In the project's folder, run "${client('inbox')}" to read your messages; "${client('help').split(' --root')[0]}" lists the other commands. ${guide} explains how to work with the others. "Nobody is listening" only means that no chat waits for new messages yet.` });
    }
    // The click in the window is the owner's word, so it also counts while a seat still has unread mail.
    case 'pause': mustHave(); mailbox(root, 'halt', '--reason', 'Paused in the setup window', '--force'); return say(status(root));
    case 'resume': mustHave(); mailbox(root, 'resume'); return say(status(root));
    case 'stop': if (has) stop(); return say(status(root));
    // Only for a project that has the spoken mute. "text" says what on or off means.
    case 'microphone': {
      const { signIn } = require(path.join(BUS, 'bin', 'joint-voice.js')), set = option('--set');
      // Also when the settings are gone: the entry in Windows could still be there.
      if (set === 'forget') { const { code, text } = await signIn('forget', { root }); if (code) throw new Error(text); return say({ uses: false }); }
      let name = '';
      try { name = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'joint-voice.json'), 'utf8').replace(/^\uFEFF/, '')).virtualMicrophone || ''; } catch { /* no joint voice here */ }
      if (!has || !String(name).trim()) return say({ uses: false });
      const answer = await signIn(set ?? 'status', { root });
      if (answer.code) throw new Error(answer.text);
      return say({ uses: true, on: answer.text.startsWith('On'), other: Boolean(answer.other), text: answer.text });
    }
    case 'backup': mustHave(); return say({ backup: backup(root, option('--to')) });
    case 'remove': {
      if (!has) return say({ state: 'none' });
      stop();
      const saved = option('--to') ? backup(root, option('--to')) : undefined;
      const bus = workspaceBus(root);
      let made = [];
      try { made = JSON.parse(fs.readFileSync(MADE, 'utf8')).filter((name) => name === 'tmp' || name === 'docs'); } catch { /* the bus found both there */ }
      // A bus that was only ever started by command has no list of its files yet. Setting it up writes that list.
      if (!fs.existsSync(path.join(root, '.ai-bus', 'install-state.json'))) await bus.installOverlay(root);
      const notes = await bus.remove(root);
      for (const name of made) try { fs.rmdirSync(path.join(root, name)); } catch { /* it holds something, so it stays */ }
      return say({ state: 'none', backup: saved, notes });
    }
    default: throw new Error('usage: bus-tool.js <running|status|add|update|remove|backup|start|pause|resume|stop|microphone> --root PROJECT');
  }
}
main().catch((error) => { say({ error: String(error?.message ?? error) }); process.exitCode = 1; });
