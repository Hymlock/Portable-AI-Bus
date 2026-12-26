const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function optionFromCommandLine(commandLine, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /**
   * Both `--name value` and `--name=value`.
   *
   * grok raised the `=` form in r34 and said `identifyNodeProcess` already handled it while
   * the tick's local regex did not. Measured, and it was the other way round in the way that
   * matters: NEITHER handled it. `--seat=grok` returned undefined here too.
   *
   * That is not cosmetic. A brain launched as `--seat=grok` is invisible to this module, so
   * the supervisor cannot match it to a seat, treats the seat as absent, and restarts it
   * forever - while the real process keeps running. The bus would fight itself and every
   * signal would say the seat was dead.
   *
   * Fixed at the source so the tick and the supervisor cannot disagree about it, which is the
   * whole reason item 23 put them on one module.
   */
  const separator = '(?:\\s+|=)';
  const match = String(commandLine || '')
    .match(new RegExp(`(?:^|\\s)${escaped}${separator}(?:"([^"]*)"|(\\S+))`, 'i'));
  return match ? (match[1] ?? match[2]) : undefined;
}

function samePath(left, right) {
  if (!left || !right) return false;
  const normalize = (value) => {
    const resolved = path.resolve(value);
    const canonical = fs.existsSync(resolved) ? fs.realpathSync.native(resolved) : resolved;
    const cleaned = canonical.replace(/[\\/]+$/, '').normalize('NFC');
    return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
  };
  return normalize(left) === normalize(right);
}

/** Windows gives one line. Split it the way Windows programs do: quotes group, \" is a quote. */
function splitWindowsCommandLine(commandLine) {
  const args = [];
  let current = '', started = false, inQuotes = false;
  for (let i = 0; i < commandLine.length; i += 1) {
    const char = commandLine[i];
    if (char === '\\') {
      let count = 1;
      while (commandLine[i + 1] === '\\') { count += 1; i += 1; }
      if (commandLine[i + 1] === '"') {
        current += '\\'.repeat(Math.floor(count / 2));
        if (count % 2) { current += '"'; i += 1; }
      } else current += '\\'.repeat(count);
      started = true;
    } else if (char === '"') { inQuotes = !inQuotes; started = true;
    } else if (/\s/.test(char) && !inQuotes) {
      if (started) args.push(current);
      current = ''; started = false;
    } else { current += char; started = true; }
  }
  if (started) args.push(current);
  return args;
}

/**
 * Only the script that Node really runs counts, and only its own options. Words further along the
 * line may be anything: a program that merely gets the path of harness.js as input is not the bus,
 * and --stop-only must never end it.
 */
function identifyNodeProcess(processInfo) {
  const commandLine = String(processInfo.commandLine || processInfo.CommandLine || '');
  const argv = processInfo.argv ?? splitWindowsCommandLine(commandLine);
  const pid = Number(processInfo.pid ?? processInfo.ProcessId);
  if (!Number.isSafeInteger(pid) || pid < 1) return undefined;
  let at = 1;
  // The script must come first. The bus never gives Node flags of its own, and after one, such as
  // --eval, nobody can tell from outside which word is the script.
  if (String(argv[at] ?? '').startsWith('-')) return undefined;
  const script = String(argv[at] ?? '').replace(/\\/g, '/');
  const args = argv.slice(at + 1);
  const option = (name) => {
    const index = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
    if (index < 0) return undefined;
    return args[index] === name ? args[index + 1] : args[index].slice(name.length + 1);
  };
  const root = option('--root');
  const base = { pid, root, workdir: option('--workdir') ?? root, commandLine: commandLine || argv.join(' ') };
  if (/(?:^|\/)harness\.js$/i.test(script) && args[0] === 'serve') return { type: 'harness', ...base };
  if (/(?:^|\/)brain\/cli\.js$/i.test(script)) {
    return { type: 'brain', ...base, seat: option('--seat'), brain: option('--brain') };
  }
  if (/(?:^|\/)bus-supervise\.js$/i.test(script)) {
    return {
      type: 'supervisor', ...base,
      seats: String(option('--seats') || '').split(',').map((seat) => seat.trim()).filter(Boolean),
      brain: option('--brain')
    };
  }
  return undefined;
}

/**
 * ITEM 28: the process query had NO TIMEOUT, on the operator wake path.
 *
 * `spawnSync` without `timeout` waits forever. `bus-tick` calls this every interval to fill
 * the `brains:` field, so a wedged `powershell` or `ps` does not degrade the heartbeat - it
 * STOPS it. The tick is the thing that wakes a human operator, so the failure mode is: the
 * bus goes quiet, and the silence looks exactly like a quiet bus.
 *
 * Measured on 2026-08-19, on the coordinator's own watchdog rather than in a test. A monitor
 * doing this same query every two minutes stalled mid-run: the process stayed alive, the loop
 * never advanced, and no heartbeat fired for the better part of an hour while work continued.
 * Hymlock noticed the silence before I did, which is the whole problem with a stalled watchdog.
 *
 * It is also the same defect recorded upstream in the Mantella notes - a blocking
 * `requests.get` under a comment claiming a two-second timeout. A comment is not a timeout.
 *
 * On expiry `spawnSync` returns with `error` set and a null status, which the existing
 * status check already turns into a throw; every caller here treats a throw as "cannot see
 * the process list" and degrades rather than dying. The failure was never the error path - it
 * was that there was no error to take.
 */
const PROCESS_QUERY_TIMEOUT_MS = 10_000;

/** Only Node itself: a shell that was asked to start the bus has the same words on its line. */
function isNodeProgram(program) {
  return program === process.execPath || /^node(?:js)?$/.test(path.posix.basename(program));
}

/**
 * macOS: `ps` joins the arguments with spaces and shows no quotes, so "/work/Game Two" has to be put
 * together again. The bus writes its options as `--name value`, and a value goes on until the next
 * option. A line that doesn't have exactly this form is not ours, and nothing is guessed about it.
 * A folder could also have such words in its own name, so a value that together with what follows
 * names something that exists is refused too. `--managed` is the one option without a value; the
 * supervisor gets it last.
 */
const BUS_OPTIONS = new Set(['--root', '--workdir', '--claim-repo', '--port', '--seat', '--brain', '--seats', '--interval-s', '--max-restarts', '--listen-s', '--budget']);
function argvFromPs(line, exists = fs.existsSync) {
  const program = line.startsWith(`${process.execPath} `) ? process.execPath : line.split(/\s/, 1)[0];
  if (!isNodeProgram(program)) return undefined;
  const managed = / --managed\s*$/.test(line);
  const words = line.slice(program.length).replace(managed ? / --managed\s*$/ : /$^/, '');
  const match = words.match(/^\s+(\/?(?:(?! --).)+?\.js)((?: serve)?)((?: --[a-z][\w-]*(?: |=)(?!--)(?:(?! --[a-z]).)+)+)\s*$/);
  if (!match || /\.js\s/.test(match[1]) || !exists(match[1])) return undefined;
  if (managed && !/(?:^|\/)bus-supervise\.js$/.test(match[1])) return undefined;
  const options = [...match[3].matchAll(/ (--[a-z][\w-]*)(?: |=)((?:(?! --[a-z]).)+)/g)].flatMap((item) => [item[1], item[2].trimEnd()]);
  const names = options.filter((_, index) => index % 2 === 0);
  if (new Set(names).size !== names.length || names.some((name) => !BUS_OPTIONS.has(name))) return undefined;
  const values = match[3].trimEnd() + (managed ? ' --managed' : '');
  for (const item of values.matchAll(/ --(?:root|workdir|claim-repo|brain)(?: |=)/g)) {
    const from = item.index + item[0].length;
    for (const next of values.slice(from).matchAll(/ --[a-z]/g)) {
      const rest = values.slice(from + next.index);
      // The next option as a part of the name: up to each later option, and to the end.
      for (const stop of [...[...rest.slice(1).matchAll(/ --[a-z]/g)].map((found) => found.index + 1), rest.length]) {
        if (exists(values.slice(from, from + next.index + stop))) return undefined;
      }
    }
  }
  return [program, match[1], ...(match[2] ? ['serve'] : []), ...options, ...(managed ? ['--managed'] : [])];
}

/** Linux keeps the exact list. */
function listFromProc() {
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map((name) => {
    try {
      const argv = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0');
      if (argv[argv.length - 1] === '') argv.pop();
      const item = isNodeProgram(argv[0] || '') ? identifyNodeProcess({ pid: Number(name), argv }) : undefined;
      if (!item) return undefined;
      const from = (value) => (value && !path.isAbsolute(value) ? path.resolve(fs.readlinkSync(`/proc/${name}/cwd`), value) : value);
      return { ...item, root: from(item.root), workdir: from(item.workdir) };
    } catch { return undefined; }   // it ended meanwhile, or belongs to somebody else
  }).filter(Boolean);
}

const FUNDED_SEATS = ['claude', 'codex', 'grok'];

/** Without --brains: every funded seat but the pilot. "none" or an empty list: no workers. A gap in the list stays, so that it is refused. */
function workerSeats(consoleSeat, brains) {
  if (brains === undefined) return FUNDED_SEATS.filter((seat) => seat !== consoleSeat);
  const seats = brains.split(',').map((seat) => seat.trim());
  if (seats.length === 1 && (seats[0] === '' || seats[0] === 'none')) return [];
  if (seats.includes('none')) throw new Error('--brains none cannot be combined with other seats.');
  return seats;
}

function listNodeProcesses({ platform = process.platform, spawn = spawnSync } = {}) {
  if (platform === 'win32') {
    const command = [
      "$ErrorActionPreference='Stop'",
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8',   // or a folder name with an accent comes back changed
      "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine) | ConvertTo-Json -Compress"
    ].join('; ');
    const result = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8', windowsHide: true, timeout: PROCESS_QUERY_TIMEOUT_MS
    });
    if (result.error || result.status !== 0) {
      throw new Error(`Cannot inspect Node processes safely: ${(result.error?.message || result.stderr || result.stdout || 'process query failed').toString().trim()}`);
    }
    const parsed = JSON.parse((result.stdout || '[]').trim() || '[]');
    return (Array.isArray(parsed) ? parsed : [parsed]).map(identifyNodeProcess).filter(Boolean);
  }

  if (platform === 'linux' && fs.existsSync('/proc/self/cmdline')) return listFromProc();

  const result = spawn('ps', ['-ww', '-eo', 'pid=,args='], { encoding: 'utf8', timeout: PROCESS_QUERY_TIMEOUT_MS });
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot inspect Node processes safely: ${(result.error?.message || result.stderr || '').toString().trim()}${result.error?.code === 'ENOENT' ? '. The program `ps` is missing. Install it, on Linux usually with the package procps.' : ''}`);
  }
  return (result.stdout || '').split(/\r?\n/).map((line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    const argv = match && argvFromPs(match[2]);
    return argv ? identifyNodeProcess({ pid: Number(match[1]), argv, commandLine: match[2] }) : undefined;
  }).filter(Boolean);
}

function processesForRoot(processes, root) {
  // `--root .` means the folder in which that program was started, not ours. Two projects can both
  // have one, so only the server that this project's own endpoint file names is accepted.
  let serverPid;
  try {
    serverPid = JSON.parse(fs.readFileSync(path.join(root, '.ai-bus', 'runtime', 'harness', 'endpoint.json'), 'utf8')).pid;
  } catch { /* no server was started here */ }
  return processes.filter((item) => (item.root && !path.isAbsolute(item.root)
    ? item.type === 'harness' && item.pid === serverPid
    : samePath(item.root, root)))
    .map((item) => (item.workdir === item.root ? { ...item, root, workdir: root } : item));
}

// joint-voice.js runs these; it finds them next to itself.
const JOINT_VOICE_FILES = [
  'config.example.json',
  'extension/core.js',
  'helper/Gate.cs',
  'helper/bridge.mjs',
  'helper/ear.py',
  'helper/end.ps1',
  'helper/gate.ps1',
  'helper/limits.mjs',
  'helper/pass.ps1',
  'helper/Pass.cs',
  'helper/PassFiles.cs',
  'helper/Setup.cs',
  'helper/microphone.ps1',
  'helper/switch.mjs',
  'helper/turns.mjs',
  'relay/chime.py',
  'vbcable/README.txt',
  'vbcable/VBCABLE_Driver_Pack46.zip',
  'voice/voice.py'
];

function bootstrapCoordinationRoot(repo, root, outdated = []) {
  const busDir = path.join(root, '.ai-bus');
  const created = [];
  // A new bus folder is private: it holds messages and logs. An existing one keeps its rights.
  if (!fs.existsSync(busDir)) fs.mkdirSync(busDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(busDir, 'bin'), { recursive: true });
  const capabilitySource = path.join(repo, 'templates', 'capabilities.json');
  const capabilityDestination = path.join(busDir, 'capabilities.json');
  // The core coordination binaries, and they must travel TOGETHER. `harness.js` requires
  // ./capabilities, ./mailbox and ./workspace-key; `worker-client.js` requires ./workspace-key.
  // Staging a partial set leaves imports that resolve to nothing, which is how a bootstrapped
  // root ended up with a working `mailbox.js` while every documented `worker-client.js` and
  // `harness.js` command failed with MODULE_NOT_FOUND.
  //
  // Deliberately NOT staged here, and this stays a lightweight bootstrap rather than drifting
  // into full `stageBundle()` parity: `bin/` legacy utilities; `dist/brain`, `brains/` and the
  // dependency trees, because source-checkout `bus-up` runs brains from the REPO and copying
  // them would drag native modules along; `scripts/`, already being executed from source; and
  // providers, templates, docs and guides, which are installation assets rather than runtime.
  const sources = [
    [path.join(repo, 'bin', 'tool-catalog.js'), path.join(busDir, 'bin', 'tool-catalog.js')],
    [path.join(repo, 'bin', 'joint-voice.js'), path.join(busDir, 'bin', 'joint-voice.js')],
    ...JOINT_VOICE_FILES.map((file) => [path.join(repo, 'bin', 'joint-voice', file), path.join(busDir, 'bin', 'joint-voice', file)]),
    [path.join(repo, 'templates', 'tool-catalog.json'), path.join(busDir, 'bin', 'tool-catalog.defaults.json')],
    [capabilitySource, capabilityDestination],
      [path.join(repo, 'dist', 'seat-name.js'), path.join(busDir, 'bin', 'seat-name.js')],
      [path.join(repo, 'dist', 'lock-owner.js'), path.join(busDir, 'bin', 'lock-owner.js')],
      [path.join(repo, 'dist', 'mailbox.js'), path.join(busDir, 'bin', 'mailbox.js')],
      [path.join(repo, 'dist', 'evidence.js'), path.join(busDir, 'bin', 'evidence.js')],
      [path.join(repo, 'dist', 'claim-walk.js'), path.join(busDir, 'bin', 'claim-walk.js')],
    [path.join(repo, 'dist', 'capabilities.js'), path.join(busDir, 'bin', 'capabilities.js')],
    [path.join(repo, 'dist', 'jobs.js'), path.join(busDir, 'bin', 'jobs.js')],
    [path.join(repo, 'dist', 'outcome-eval.js'), path.join(busDir, 'bin', 'outcome-eval.js')],
    [path.join(repo, 'dist', 'remote-relay.js'), path.join(busDir, 'bin', 'remote-relay.js')],
    [path.join(repo, 'dist', 'remote-relay-token.js'), path.join(busDir, 'bin', 'remote-relay-token.js')],
    [path.join(repo, 'dist', 'remote-connection.js'), path.join(busDir, 'bin', 'remote-connection.js')],
    [path.join(repo, 'dist', 'relay-dispatch.js'), path.join(busDir, 'bin', 'relay-dispatch.js')],
    [path.join(repo, 'dist', 'foreign-text.js'), path.join(busDir, 'bin', 'foreign-text.js')],
    [path.join(repo, 'dist', 'remote-host-controller.js'), path.join(busDir, 'bin', 'remote-host-controller.js')],
    [path.join(repo, 'dist', 'remote-host-cli.js'), path.join(busDir, 'bin', 'remote-host-cli.js')],
    [path.join(repo, 'dist', 'shared-relay-results.js'), path.join(busDir, 'bin', 'shared-relay-results.js')],
    [path.join(repo, 'dist', 'relay-activate.js'), path.join(busDir, 'bin', 'relay-activate.js')],
    [path.join(repo, 'dist', 'specialist-jobs.js'), path.join(busDir, 'bin', 'specialist-jobs.js')],
    [path.join(repo, 'dist', 'project-specialists.js'), path.join(busDir, 'bin', 'project-specialists.js')],
    [path.join(repo, 'dist', 'reward-accounts.js'), path.join(busDir, 'bin', 'reward-accounts.js')],
    [path.join(repo, 'dist', 'talent-directory.js'), path.join(busDir, 'bin', 'talent-directory.js')],
    [path.join(repo, 'dist', 'talent-playbooks.js'), path.join(busDir, 'bin', 'talent-playbooks.js')],
    [path.join(repo, 'dist', 'harness.js'), path.join(busDir, 'bin', 'harness.js')],
    [path.join(repo, 'dist', 'worker-client.js'), path.join(busDir, 'bin', 'worker-client.js')],
    [path.join(repo, 'dist', 'workspace-key.js'), path.join(busDir, 'bin', 'workspace-key.js')],
    [path.join(repo, 'dist', 'adapters', 'skse-devkit.js'), path.join(busDir, 'bin', 'skse-devkit.js')]
  ];
  for (const [source, destination] of sources) {
    if (!fs.existsSync(source)) throw new Error(`Cannot bootstrap coordination root; missing distribution asset: ${source}`);
    if (fs.existsSync(destination)) {
      // Upgrade only the exact previously shipped default. Arbitrary/operator capability files
      // remain untouched; equality with the generated legacy default is the ownership proof.
      if (destination === capabilityDestination) {
        const currentDefault = fs.readFileSync(source, 'utf8');
        const legacyDefault = currentDefault.replace(/\$\{bus\}\/\.ai-bus\/bin/g, '${workspace}/.ai-bus/bin')
          .replace(', "--root", "${bus}"', '');
        const normalizeNewlines = (value) => value.replace(/\r\n/g, '\n');
        if (normalizeNewlines(fs.readFileSync(destination, 'utf8')) === normalizeNewlines(legacyDefault)) {
          fs.copyFileSync(source, destination);
          created.push(destination);
        }
      }
      else if (!fs.readFileSync(destination).equals(fs.readFileSync(source))) outdated.push(destination);
      continue;
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    created.push(destination);
  }
  return created;
}

async function stopExactProcesses(processes, timeoutMs = 15_000, { platform = process.platform, kill = process.kill.bind(process) } = {}) {
  // The supervisor first, or it may start the others again.
  const owned = processes.filter((item) => item.pid !== process.pid)
    .sort((left, right) => (right.type === 'supervisor') - (left.type === 'supervisor'));
  const alive = (item) => {
    try { kill(item.pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
  };
  // The group, because a worker's provider belongs to it. A program that somebody started by hand
  // has no group of its own, so it gets the signal itself.
  const signal = (item, name) => {
    try { kill(-item.pid, name); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      try { kill(item.pid, name); } catch (inner) { if (inner.code !== 'ESRCH') throw inner; }
    }
  };
  if (platform !== 'win32') {
    const foreign = owned.filter((item) => {
      try { kill(item.pid, 0); return false; } catch (error) { return error.code === 'EPERM'; }
    });
    if (foreign.length) throw new Error(`Nothing was stopped: ${foreign.map((item) => item.pid).join(', ')} belongs to another user.`);
  }
  for (const item of owned) {
    if (platform === 'win32') {
      const stopped = spawnSync('taskkill', ['/PID', String(item.pid), '/T', '/F'], {
        encoding: 'utf8', windowsHide: true, timeout: 20_000
      });
      if (stopped.status !== 0 && !/not found|no running instance/i.test(`${stopped.stdout}\n${stopped.stderr}`)) {
        throw new Error(`Failed to stop exact Bus process tree ${item.pid}: ${(stopped.stderr || stopped.stdout).trim()}`);
      }
    } else {
      signal(item, 'SIGTERM');
    }
  }
  const deadline = Date.now() + timeoutMs;
  // A worker that waits for mail notices the polite request only when its wait ends.
  let forceAt = platform === 'win32' ? Infinity : Date.now() + timeoutMs / 3;
  while (Date.now() < deadline) {
    const live = owned.filter(alive);
    if (live.length === 0) return;
    if (Date.now() >= forceAt) {
      forceAt = Infinity;
      for (const item of live) signal(item, 'SIGKILL');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out stopping exact Bus process(es): ${owned.map((item) => item.pid).join(', ')}`);
}

// Names only: no request goes out. A renamed folder, or Desktop and Documents in iCloud, are not seen.
const SYNCED = /^(?:OneDrive|Dropbox|Google ?Drive|My Drive|iCloud ?Drive|CloudStorage|Mobile Documents)(?: - .+| \(.+\))?$/i;
function onSyncedDrive(folder) {
  const real = fs.existsSync(folder) ? fs.realpathSync.native(folder) : folder;
  return [folder, real].some((item) => item.split(/[\\/]/).some((part) => SYNCED.test(part)));
}

// Status subcommands only. Never pass provider output or errors to the caller.
function signInHint(kind, command, cwd, launch = require('node:child_process').spawn, limit = 3000) {
  if (!['codex', 'cli'].includes(kind)) return Promise.resolve('');
  const codex = kind === 'codex';
  return new Promise(resolve => {
    let child, output = '', timer;
    const finish = value => { clearTimeout(timer); resolve(value); };
    try {
      const args = codex ? ['login', 'status'] : ['auth', 'status'];
      // The worker uses cmd.exe for batch files. A status check never runs a shell.
      // Use only known npm entry points beside a standard shim.
      if (/\.(cmd|bat)$/i.test(command)) {
        const folder = path.join(path.dirname(command), 'node_modules');
        const entry = path.join(folder, codex ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js');
        if (!path.isAbsolute(command) || !fs.existsSync(entry)) return finish('unknown');
        command = process.execPath;
        args.unshift(entry);
      }
      child = launch(command, args,
        { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      timer = setTimeout(() => {
        finish('unknown');
        child.stdout.destroy(); child.stderr.destroy(); child.unref();
        try { child.kill('SIGKILL'); } catch { /* advisory only */ }
      }, limit);
      const collect = chunk => { if (output.length < 8192) output += String(chunk).slice(0, 8192); };
      child.stdout.on('data', collect);
      child.stderr.on('data', codex ? collect : () => {});
      child.once('error', () => finish('unknown'));
      child.once('close', code => {
        if (code !== 0 && code !== 1) return finish('unknown');
        if (codex) {
          const no = /^\s*not logged in\s*$/im.test(output);
          const yes = /^\s*logged in(?: using .+)?\s*$/im.test(output);
          if (yes === no) return finish('unknown');
          return finish(no ? 'not signed in' : code === 0 ? 'signed in' : 'unknown');
        }
        try {
          const { loggedIn } = JSON.parse(output);
          if (loggedIn === false) return finish('not signed in');
          if (loggedIn === true && code === 0) return finish('signed in');
        } catch { /* older CLI or failed check */ }
        finish('unknown');
      });
    } catch { finish('unknown'); }
  });
}

function workerSummary(seat, processes, ready, hint) {
  const matches = processes?.filter(p => p.type === 'brain' && p.seat === seat);
  let state = 'Waiting. Could not verify the worker yet.';
  if (matches?.length === 0) state = 'Not started. No worker process is running.';
  if (matches?.length === 1) {
    try {
      state = ready(matches[0]) ? 'Started.' : 'Waiting for the worker to be ready. Check again in half a minute.';
    } catch { /* keep waiting */ }
  }
  if (hint === 'signed in') state += ' Signed in.';
  if (hint?.startsWith('not signed in')) state += ' Not signed in. Run ' + (seat === 'codex' ? 'codex login' : 'claude auth login') + '.';
  return seat + ': ' + state;
}

module.exports = {
  signInHint, workerSummary,
  FUNDED_SEATS,
  workerSeats,
  bootstrapCoordinationRoot,
  argvFromPs,
  identifyNodeProcess,
  listNodeProcesses,
  onSyncedDrive,
  optionFromCommandLine,
  processesForRoot,
  samePath,
  stopExactProcesses
};
