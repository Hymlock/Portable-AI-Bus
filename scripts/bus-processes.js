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

function identifyNodeProcess(processInfo) {
  const commandLine = String(processInfo.commandLine || processInfo.CommandLine || '');
  const pid = Number(processInfo.pid ?? processInfo.ProcessId);
  if (!Number.isSafeInteger(pid) || pid < 1) return undefined;
  const root = optionFromCommandLine(commandLine, '--root');
  const workdir = optionFromCommandLine(commandLine, '--workdir') ?? root;
  if (/harness\.js(?:"|\s).*\bserve\b/i.test(commandLine)) {
    return { type: 'harness', pid, root, workdir, commandLine };
  }
  if (/brain[\\/]cli\.js(?:"|\s)/i.test(commandLine)) {
    return {
      type: 'brain', pid, root, workdir,
      seat: optionFromCommandLine(commandLine, '--seat'),
      brain: optionFromCommandLine(commandLine, '--brain'),
      commandLine
    };
  }
  if (/bus-supervise\.js(?:"|\s)/i.test(commandLine)) {
    return {
      type: 'supervisor', pid, root, workdir,
      seats: String(optionFromCommandLine(commandLine, '--seats') || '')
        .split(',').map((seat) => seat.trim()).filter(Boolean),
      brain: optionFromCommandLine(commandLine, '--brain'),
      commandLine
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

// Windows quotes an argument with a space; other systems report it bare. Without the quotes a
// root such as "/work/Game Two" was read as "/work/Game", which is another project's bus.
const quoted = (value) => (/\s/.test(value) ? `"${value}"` : value);

/** Only Node itself: a shell that was asked to start the bus has the same words on its line. */
function isNodeProgram(program) {
  return program === process.execPath || /^node(?:js)?$/.test(path.posix.basename(program));
}

/** One process from its exact argument list (Linux, /proc/PID/cmdline). */
function commandLineFromArguments(args) {
  return isNodeProgram(args[0] || '') ? args.map(quoted).join(' ') : undefined;
}

/** One process from a `ps` line (macOS). A value goes on until the next option or the end. */
function commandLineFromPs(line) {
  const rest = line.startsWith(`${process.execPath} `) ? line.slice(process.execPath.length) : undefined;
  if (rest === undefined && !isNodeProgram(line.split(/\s/, 1)[0])) return undefined;
  return `node${rest ?? line.slice(line.split(/\s/, 1)[0].length)}`
    .replace(/(\s--[a-z][\w-]*)(?:\s+|=)(?!--)(.+?)(?=\s+--[a-z]|\s*$)/g, (_, name, value) => `${name} ${quoted(value)}`);
}

function listFromProc() {
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map((name) => {
    try {
      const args = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0');
      if (args[args.length - 1] === '') args.pop();
      const commandLine = commandLineFromArguments(args);
      return commandLine && identifyNodeProcess({ pid: Number(name), commandLine });
    } catch { return undefined; }   // it ended meanwhile, or belongs to somebody else
  }).filter(Boolean);
}

function listNodeProcesses() {
  if (process.platform === 'win32') {
    const command = [
      "$ErrorActionPreference='Stop'",
      "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine) | ConvertTo-Json -Compress"
    ].join('; ');
    const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8', windowsHide: true, timeout: PROCESS_QUERY_TIMEOUT_MS
    });
    if (result.error || result.status !== 0) {
      throw new Error(`Cannot inspect Node processes safely: ${(result.error?.message || result.stderr || result.stdout || 'process query failed').toString().trim()}`);
    }
    const parsed = JSON.parse((result.stdout || '[]').trim() || '[]');
    return (Array.isArray(parsed) ? parsed : [parsed]).map(identifyNodeProcess).filter(Boolean);
  }

  if (process.platform === 'linux' && fs.existsSync('/proc/self/cmdline')) return listFromProc();

  const result = spawnSync('ps', ['-ww', '-eo', 'pid=,args='], { encoding: 'utf8', timeout: PROCESS_QUERY_TIMEOUT_MS });
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot inspect Node processes safely: ${(result.error?.message || result.stderr || '').toString().trim()}`);
  }
  return (result.stdout || '').split(/\r?\n/).map((line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    const commandLine = match && commandLineFromPs(match[2]);
    return commandLine ? identifyNodeProcess({ pid: Number(match[1]), commandLine }) : undefined;
  }).filter(Boolean);
}

function processesForRoot(processes, root) {
  return processes.filter((item) => samePath(item.root, root));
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
  'helper/switch.mjs',
  'helper/turns.mjs',
  'relay/chime.py',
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
        encoding: 'utf8', windowsHide: true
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

module.exports = {
  bootstrapCoordinationRoot,
  commandLineFromArguments,
  commandLineFromPs,
  identifyNodeProcess,
  listNodeProcesses,
  optionFromCommandLine,
  processesForRoot,
  samePath,
  stopExactProcesses
};
