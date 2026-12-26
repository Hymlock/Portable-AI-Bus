#!/usr/bin/env node
/**
 * Restart brains that die. The gap the architecture has admitted since day one.
 *
 *   node scripts/bus-supervise.js --root "<bus root>" [--workdir "<repo>"] [--seats a,b,c]
 *
 * ## Why
 *
 * `docs/LOOP_ARCHITECTURE.md`, under "Still owed": *"A crashed process is still a dead seat,
 * and the reachability gap stands: an agent that dies is unreachable by any route the bus
 * provides, because the route runs through the dead thing."*
 *
 * The runner survives a brain that throws. It cannot survive its own process being killed — and
 * when that happens nothing notices, because a dead seat and a quiet seat look identical from
 * the mailbox. This closes that specific hole and nothing more.
 *
 * ## What it will not do
 *
 * It does not restart a brain that is *failing* — only one that is **gone**. A seat whose model
 * is exhausted, whose plans are malformed, or which is merely idle is left alone; restarting it
 * would burn tokens and hide the fault. Liveness is the one condition a supervisor can judge
 * without guessing.
 *
 * It pauses after `--max-restarts` per seat (default 5) for one harness lease-stale interval,
 * then opens a fresh bounded burst. A brain that dies immediately and repeatedly has a real
 * problem, but permanent give-up is itself an unattended dead seat; the cooldown prevents both
 * a hot token-burning loop and permanent silence.
 *
 * ## Run it detached, not inside a job
 *
 * Restarted brains are spawned `detached` and unref'd, but Windows job objects kill the whole
 * tree regardless. Proved the hard way: supervising from inside a PowerShell `Start-Job`
 * correctly detected a dead seat and restarted it — then killed that restart when the job was
 * stopped, leaving the seat dead and the log reading "restarted pid 31768". A supervisor whose
 * own death takes its children with it is a supervisor that quietly does nothing.
 *
 *   ok    node scripts/bus-supervise.js --root … &        (a shell you leave running)
 *   ok    a service, scheduled task, or terminal of its own
 *   NOT   inside PowerShell Start-Job, or any harness that reaps its process tree
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { listNodeProcesses, processesForRoot, samePath } = require('./bus-processes');

const REPO = path.resolve(__dirname, '..');
const DIST = fs.existsSync(path.join(REPO, 'dist', 'harness.js'))
  ? path.join(REPO, 'dist')
  : path.join(REPO, 'bin');
const { DEFAULT_LEASE_STALE_MS } = require(path.join(DIST, 'harness.js'));

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : fallback;
}

const root = path.resolve(option('--root', path.resolve(REPO, '..', 'ai-bus')));
const workdir = path.resolve(option('--workdir', root));
let seats = option('--seats', 'claude,codex,grok,worker').split(',').map((s) => s.trim()).filter(Boolean);
const intervalMs = Math.max(15, Number(option('--interval-s', '30'))) * 1000;
const maxRestarts = Number(option('--max-restarts', '5'));
const PROGRESS_STALE_MS = 15 * 60_000;
const validSeat = (seat) => typeof seat === 'string' && /^[a-zA-Z0-9_.-]+$/.test(seat);
const COURTESY = new Set(['ack', 'receipt', 'ping']);
const brainFile = path.resolve(option('--brain', path.join(REPO, 'brains', 'agent-seat.js')));
const managed = process.argv.includes('--managed');
let seenRevision;

const restarts = new Map(seats.map((s) => [s, 0]));
const healthySince = new Map();
const healthyPid = new Map();
const budgetExhaustedAt = new Map();
const staleWarnings = new Map();
const budgetFile = path.join(root, '.ai-bus', 'runtime', 'supervisor-restart-budget.json');
const stamp = () => new Date().toISOString().slice(11, 19);

function latestTreeMtimeMs(directory) {
  let latest = 0;
  let entries;
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const item = path.join(directory, entry.name);
    if (entry.isDirectory()) latest = Math.max(latest, latestTreeMtimeMs(item));
    else if (entry.isFile()) {
      try { latest = Math.max(latest, fs.statSync(item).mtimeMs); } catch { /* changed mid-sweep */ }
    }
  }
  return latest;
}

function staleCodeWarning({ coordinationRoot, seat, pid, distRoot = DIST }) {
  const markerFile = path.join(coordinationRoot, '.ai-bus', 'runtime', `brain-${seat}.code.json`);
  let marker;
  try { marker = JSON.parse(fs.readFileSync(markerFile, 'utf8')); } catch {
    return `${seat} stale-code: running brain has no readable loaded-code marker`;
  }
  if (marker.pid !== pid) {
    return `${seat} stale-code: loaded-code marker belongs to pid ${marker.pid ?? 'unknown'}, running pid is ${pid}`;
  }
  if (!samePath(marker.distRoot, distRoot)) {
    return `${seat} stale-code: loaded dist ${marker.distRoot ?? 'unknown'}, expected ${distRoot}`;
  }
  const currentDistMtimeMs = latestTreeMtimeMs(distRoot);
  if (!Number.isFinite(marker.loadedDistMtimeMs) || currentDistMtimeMs > marker.loadedDistMtimeMs) {
    return `${seat} stale-code: dist changed after pid ${pid} loaded it ` +
      `(loaded=${marker.loadedDistMtimeMs ?? 'unknown'}, current=${currentDistMtimeMs})`;
  }
  return undefined;
}

/**
 * Item 9: the detector already existed. Its only sink was bus-supervise.log, which nobody
 * reads. Persist the current stale set next to the other runtime signals so bus-tick (the
 * operator wake line) and anything else watching disk can see it.
 *
 * This is deliberately not a mailbox send. send() always moves or steals the baton except
 * on a delayed ack, and delayed acks are skipped by the runner. Mailing "you are stale"
 * would either look like progress (item 8) or seize leadership. A file plus the tick line
 * is the sink an operator actually receives.
 */
function staleCodeNoticePath(coordinationRoot) {
  return path.join(coordinationRoot, '.ai-bus', 'runtime', 'stale-code.json');
}

function emptyStaleCodeNotices() {
  return { version: 1, autoRestart: false, seats: [] };
}

function readStaleCodeNotices(coordinationRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(staleCodeNoticePath(coordinationRoot), 'utf8'));
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.seats)) return emptyStaleCodeNotices();
    return {
      version: 1,
      autoRestart: false,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
      seats: parsed.seats.filter((item) => item && typeof item.seat === 'string' && typeof item.warning === 'string')
    };
  } catch {
    return emptyStaleCodeNotices();
  }
}

function writeStaleCodeNotices(coordinationRoot, seats, now = () => new Date().toISOString()) {
  const file = staleCodeNoticePath(coordinationRoot);
  if (!Array.isArray(seats) || seats.length === 0) {
    try { fs.unlinkSync(file); } catch { /* absent is the green case */ }
    return undefined;
  }
  const snapshot = {
    version: 1,
    autoRestart: false,
    updatedAt: now(),
    seats: [...seats].sort((left, right) => left.seat.localeCompare(right.seat))
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  return snapshot;
}

/**
 * ITEM 22: AN ABSENT SEAT IS NOT NOTICED.
 *
 * Measured 2026-08-19. grok's brain died on every wake for hours. This supervisor was running
 * the whole time and behaved exactly as designed: it restarted the seat, hit the restart
 * budget, and settled into cool-down-and-retry. Its only sink for that was `console.log`.
 *
 * Nobody was reading the console. The seat stayed absent, and the operator-visible signals -
 * mailbox state, baton, `status` - all looked normal, because a seat with no brain still has a
 * mailbox and can still hold the baton. The coordinator misdiagnosed it twice, first as "out
 * of credits" and then as "working", before running `bus-restart` by hand and being told
 * `missing brains=grok` in one line.
 *
 * This is item 9 again - a detector whose only sink is a log - in a path item 9 never covered.
 * The stale-code notice above is the shape the project already settled on for exactly this,
 * so a dead seat gets the same durable treatment rather than a second invented mechanism.
 *
 * The notice is written when the restart budget is EXHAUSTED, not on the first death: a seat
 * that dies once and comes back is the supervisor working, and crying about it is how a
 * signal becomes noise. It clears the moment the seat is live again, because a stale alarm
 * about a recovered seat is worse than none - it teaches people to ignore the file.
 */
/**
 * ITEM 25: only an OBSERVATION clears a liveness alarm. An assumption never does.
 *
 * Stated as a predicate rather than an inline `!running.assumedLive` so the rule is nameable
 * and testable, and so the next person adding a signal to this sweep has something to reuse
 * instead of re-deriving it. I derived it wrong once already.
 */
function clearsDeadSeatAlarm(running) {
  /**
   * grok r34: the NAME was positive and the IMPLEMENTATION was still negative.
   *
   * `Boolean(running) && running.assumedLive !== true` clears on an empty object, on a
   * seat-only record, on `assumedLive: undefined`, on the STRING 'true', on `1`, and on
   * `assumedLive: false` with no pid. Fail-open, again, in the function written to stop
   * exactly that.
   *
   * Today's producers never emit those shapes - the success path always carries a pid and
   * never sets assumedLive - so this was not live. That is not a defence. grok's words: "Still
   * the wrong quantity. The next signal on this sweep re-derives it." A negative test asks
   * "have I been told this is fake?"; the question is "have I SEEN it alive?", and only a real
   * pid answers that.
   */
  return Boolean(running)
    && running.assumedLive !== true
    && Number.isSafeInteger(running.pid)
    && running.pid >= 1;
}

/**
 * A SPENT seat is alive and cannot think - written by the brain's exhaustion handler
 * (src/brain/cli.ts recordSpentSeat). Read here so one place owns "which seats are unusable",
 * whether the cause is a missing process (dead) or a missing wallet (spent).
 */
function readSpentSeatNotices(coordinationRoot) {
  try {
    const file = path.join(coordinationRoot, '.ai-bus', 'runtime', 'spent-seats.json');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed && parsed.seats) ? parsed : { seats: [] };
  } catch {
    return { seats: [] };
  }
}

function deadSeatNoticePath(coordinationRoot) {
  return path.join(coordinationRoot, '.ai-bus', 'runtime', 'dead-seats.json');
}

function readDeadSeatNotices(coordinationRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(deadSeatNoticePath(coordinationRoot), 'utf8'));
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.seats)) return { version: 1, seats: [] };
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
      seats: parsed.seats.filter((item) => item && typeof item.seat === 'string')
    };
  } catch {
    return { version: 1, seats: [] };
  }
}

/**
 * `dead` is a Map of seat -> reason (or undefined to clear). Seats absent from the map keep
 * whatever was recorded, for the same reason syncStaleCodeNotices does: inventing a clear for
 * a seat nobody looked at hides a real condition.
 */
function syncDeadSeatNotices(coordinationRoot, dead, now = () => new Date().toISOString()) {
  const current = new Map(readDeadSeatNotices(coordinationRoot).seats.map((item) => [item.seat, item]));
  for (const [seat, reason] of dead) {
    if (reason) current.set(seat, { seat, reason, at: current.get(seat)?.at ?? now() });
    else current.delete(seat);
  }
  const file = deadSeatNoticePath(coordinationRoot);
  if (current.size === 0) {
    try { fs.unlinkSync(file); } catch { /* absent is the green case */ }
    return { version: 1, seats: [] };
  }
  const snapshot = {
    version: 1,
    updatedAt: now(),
    seats: [...current.values()].sort((left, right) => left.seat.localeCompare(right.seat))
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  return snapshot;
}

/**
 * Merge just-checked seats into the durable notice. Seats we did not inspect (assumedLive)
 * keep whatever was already recorded; inventing a clear would hide a real stale condition.
 */
function syncStaleCodeNotices(coordinationRoot, checked, now = () => new Date().toISOString()) {
  const current = new Map(readStaleCodeNotices(coordinationRoot).seats.map((item) => [item.seat, item]));
  for (const [seat, warning] of checked) {
    if (warning) current.set(seat, { seat, warning, at: now() });
    else current.delete(seat);
  }
  return writeStaleCodeNotices(coordinationRoot, [...current.values()], now);
}

/**
 * Observations across the durable inbox, work checkpoints, provider ledger and exact
 * local processes. This is advisory: a lease or tool return never proves useful work.
 * A failed observation must not license a restart.
 */
function readJsonBounded(file, maxBytes = 4 * 1024 * 1024) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('observation not a bounded file');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** The one with the lower number stays. One with other settings, or a single look with --once, doesn't count. */
function supervisorYields(rows, pid, own) {
  const list = (value) => [...(value ?? [])].sort().join(',');
  return rows.some((item) => item.type === 'supervisor' && item.pid < pid && !/\s--once(?:\s|$)/.test(item.commandLine ?? '')
    && samePath(item.workdir, own.workdir) && samePath(item.brain, own.brainFile) && list(item.seats) === list(own.seats));
}

function observeLocalProcesses(coordinationRoot) {
  try {
    return { known: true, rows: processesForRoot(listNodeProcesses(), coordinationRoot) };
  } catch {
    return { known: false, rows: [] };
  }
}

function observeMailbox(coordinationRoot) {
  try {
    const dir = path.join(coordinationRoot, '.ai-bus', 'runtime', 'mailbox');
    const state = readJsonBounded(path.join(dir, 'state.json'));
    if (!Array.isArray(state.agents) || !state.agents.every(validSeat) || typeof state.halted !== 'boolean') {
      throw new Error('invalid mailbox state');
    }
    const inbox = path.join(dir, 'inbox');
    const files = fs.readdirSync(inbox).filter((name) => name.endsWith('.json'));
    if (files.length > 10_000) throw new Error('mailbox scan limit exceeded');
    const pending = new Map(state.agents.map((seat) => [seat, []]));
    const checkpoints = new Map(state.agents.map((seat) => [seat, []]));
    for (const file of files) {
      const row = readJsonBounded(path.join(inbox, file));
      if (!row || !Number.isSafeInteger(row.seq) || typeof row.read !== 'boolean' || typeof row.to !== 'string') {
        throw new Error('invalid inbox record');
      }
      if (!row.read && !row.parkedAt && row.supersededBy === undefined && !COURTESY.has(String(row.kind ?? '').toLowerCase())) {
        pending.get(row.to)?.push({ seq: row.seq, at: row.createdAt });
      }
      // Pruning pins open checkpoints. Superseded/parked rows cannot authorize resumed work.
      if (!row.parkedAt && row.supersededBy === undefined) {
        for (const item of row.recoveryCheckpoints ?? []) {
          if (item?.status === 'open' && item.workId === row.seq) {
            checkpoints.get(item.seat)?.push({
              workId: item.workId, openedAt: item.openedAt,
              actionReceiptCount: Array.isArray(item.actionReceipts) ? item.actionReceipts.length : 0
            });
          }
        }
      }
    }
    return { known: true, state, pending, checkpoints };
  } catch {
    return { known: false };
  }
}

function observeLeases(coordinationRoot, now) {
  const file = path.join(coordinationRoot, '.ai-bus', 'runtime', 'harness');
  try {
    const endpoint = readJsonBounded(path.join(file, 'endpoint.json'));
    const ledger = readJsonBounded(path.join(file, 'leases.json'));
    if (ledger.schemaVersion !== 1 || ledger.state !== 'running' ||
        !endpoint.instanceId || ledger.instanceId !== endpoint.instanceId ||
        !Number.isFinite(ledger.staleAfterMs) || ledger.staleAfterMs <= 0 || !Array.isArray(ledger.leases)) {
      throw new Error('no consistent current lease ledger');
    }
    const seats = new Set();
    for (const item of ledger.leases) {
      if (!validSeat(item?.seat) || item.instanceId !== endpoint.instanceId) throw new Error('invalid lease');
      const last = Math.max(...[item.firstSeenAt, item.lastWakeAt, item.lastHeartbeatAt]
        .filter((v) => typeof v === 'string').map(Date.parse).filter(Number.isFinite));
      if (!Number.isFinite(last) || last > now) throw new Error('invalid lease time');
      if (now - last <= ledger.staleAfterMs) seats.add(item.seat);
    }
    return { known: true, seats, endpointPid: endpoint.pid };
  } catch {
    return { known: false, seats: new Set() };
  }
}

function optionalObservation(file) {
  try { return { known: true, value: readJsonBounded(file) }; }
  catch (error) { return { known: false, missing: error.code === 'ENOENT' }; }
}

/**
 * The managed set describes processes this supervisor is authorized to start. The
 * operator tick may see other seats; a missing Node process for them is "opaque", not dead.
 * A conflicting same-root process is never replaced (even under another workdir/brain).
 */
const SPENT_RETRY_MS = 30 * 60_000;
function inspectSeatHealth(coordinationRoot, options = {}) {
  const now = options.now ?? Date.now();
  const processes = options.processes ?? observeLocalProcesses(coordinationRoot);
  const mailbox = options.mailbox ?? observeMailbox(coordinationRoot);
  const leases = options.leases ?? observeLeases(coordinationRoot, now);
  const runtime = path.join(coordinationRoot, '.ai-bus', 'runtime');
  const spentObs = optionalObservation(path.join(runtime, 'spent-seats.json'));
  const spentKnown = spentObs.missing || (spentObs.known && Array.isArray(spentObs.value?.seats));
  const spentNotes = new Map(spentKnown ? (spentObs.value?.seats ?? []).map((item) => [item?.seat, item]) : []);
  // A worker that has ended can't notice new credit. After half an hour it is started again, and it writes
  // a new note if there is still none. So an empty account costs one try each half hour.
  const spentLately = (seat) => {
    const age = now - Date.parse(spentNotes.get(seat)?.since ?? '');
    return age >= 0 && age < SPENT_RETRY_MS;
  };
  const all = new Set([...(mailbox.state?.agents ?? []), ...(options.managedSeats ?? [])]);
  const managed = new Set(options.managedSeats ?? []);
  const staleMs = options.staleMs ?? PROGRESS_STALE_MS;
  const results = [];
  for (const seat of all) {
    if (!validSeat(seat)) continue;
    const rows = processes.rows.filter((row) => row.type === 'brain' && row.seat === seat);
    const exact = rows.length === 1 && (!options.workdir || samePath(rows[0].workdir, options.workdir))
      && (!options.brainFile || samePath(rows[0].brain, options.brainFile)) ? rows[0] : undefined;
    const pending = mailbox.pending?.get(seat) ?? [];
    const checkpoints = mailbox.checkpoints?.get(seat) ?? [];
    const pendingWork = pending.length > 0 || checkpoints.length > 0;
    const liveLease = leases.seats.has(seat);
    const receipt = optionalObservation(path.join(runtime, `brain-${seat}.progress.json`)).value;
    const receiptMatches = Boolean(exact && receipt?.schemaVersion === 1 && receipt.seat === seat
      && receipt.pid === exact.pid && Number.isFinite(Date.parse(receipt.startedAt))
      && Number.isFinite(Date.parse(receipt.updatedAt)) && Date.parse(receipt.updatedAt) <= now);
    const stall = optionalObservation(path.join(runtime, 'stalls', `${seat}.json`)).value;
    const openStalls = receiptMatches && stall?.version === 1 && stall.seat === seat
      && Array.isArray(stall.open) && receipt.phase === 'thinking'
      ? stall.open.filter((item) => item?.seat === seat && item.source === 'runner'
        && Number.isFinite(item.startedAtMs) && item.startedAtMs >= Date.parse(receipt.startedAt)
        && item.startedAtMs <= now).length : 0;
    const firstPendingAt = Math.min(...[...pending.map((item) => item.at),
      ...checkpoints.map((item) => item.openedAt)].map(Date.parse).filter(Number.isFinite));
    const workIds = [...pending.map((item) => item.seq), ...checkpoints.map((item) => item.workId)];
    const matchingActionAt = receiptMatches && workIds.includes(receipt.lastActionReceiptWorkId)
      ? Date.parse(receipt.lastActionReceiptAt) : NaN;
    const progressClock = Math.max(Number.isFinite(firstPendingAt) ? firstPendingAt : -Infinity,
      Number.isFinite(matchingActionAt) && matchingActionAt <= now ? matchingActionAt : -Infinity);
    const ageMs = pendingWork && Number.isFinite(progressClock) ? Math.max(0, now - progressClock) : null;
    let status = 'idle';
    let reason = 'no unread substantive work or open recovery checkpoint';
    let canRestart = false;
    if (!mailbox.known || !processes.known || !spentKnown || !mailbox.state.agents.includes(seat)) {
      status = 'unknown'; reason = 'mailbox, process or quota observation incomplete';
    } else if (mailbox.state.halted) {
      status = 'halted'; reason = 'bus is halted';
    } else if (exact ? spentNotes.has(seat) : spentLately(seat)) {
      status = 'spent'; reason = exact ? 'provider exhaustion recorded; the worker tries again by itself' : 'provider exhaustion recorded less than half an hour ago; no restart yet';
    } else if (rows.length > 0 && !exact) {
      status = 'ownership-conflict'; reason = 'multiple or differently configured local brains; do not restart';
    } else if (!exact) {
      if (liveLease) {
        status = 'external-leased'; reason = 'fresh seat lease without matching local process; provider work is opaque';
      } else if (!managed.has(seat)) {
        status = 'external-opaque'; reason = 'no supervised process ownership; inspect provider session, not PID';
      } else if (!leases.known || !Number.isSafeInteger(leases.endpointPid) || !processes.rows.some((row) => row.type === 'harness' && row.pid === leases.endpointPid)) {
        status = 'unknown'; reason = 'current lease or harness process observation unavailable; do not restart';
      } else {
        status = 'managed-dead'; reason = 'configured brain absent with no competing local process or current lease';
        canRestart = true;
      }
    } else if (openStalls > 0) {
      status = 'stalled'; reason = 'open runner stall from current process; do not kill in-flight provider';
    } else if (receiptMatches && receipt.phase === 'spent') {
      status = 'spent'; reason = 'current runner reports provider exhaustion';
    } else if (receiptMatches && receipt.phase === 'broken') {
      status = 'broken'; reason = 'current runner reports provider failure, not quota exhaustion';
    } else if (receiptMatches && receipt.phase === 'blocked') {
      status = 'blocked'; reason = 'runner reports a blocked wake';
    } else if (pendingWork && ageMs !== null && ageMs >= staleMs) {
      status = 'progress-overdue'; reason = 'pending work with no recent recorded action receipt; inspect actual provider progress';
    } else if (pendingWork) {
      status = 'pending'; reason = 'work is queued/open; progress not certified by liveness';
    } else if (receiptMatches && receipt.phase === 'thinking') {
      status = 'working'; reason = 'runner has an in-flight turn without pending mailbox work';
    }
    results.push({
      seat, status, reason, canRestart,
      pending: pending.length, openCheckpoints: checkpoints.length,
      workIds, progressAgeMs: ageMs, currentLease: liveLease,
      managed: managed.has(seat), pid: exact?.pid ?? null,
      openStalls, receiptPhase: receiptMatches ? receipt.phase : null,
      checkpointActionReceipts: checkpoints.reduce((n, item) => n + item.actionReceiptCount, 0)
    });
  }
  return { schemaVersion: 1, checkedAt: new Date(now).toISOString(), mailboxKnown: mailbox.known,
    processesKnown: processes.known, leasesKnown: leases.known, seats: results };
}

function writeSeatHealth(coordinationRoot, snapshot) {
  atomicJson(path.join(coordinationRoot, '.ai-bus', 'runtime', 'seat-health.json'), snapshot);
}

function atomicJson(file, snapshot) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temp, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch { /* renamed */ }
  }
}

/** Persist retry counts before launch; a restarted supervisor cannot reset a crashing seat's budget. */
function loadRestartBudget() {
  const obs = optionalObservation(budgetFile);
  if (obs.missing) return true;
  if (!obs.known || obs.value?.schemaVersion !== 1 || !Array.isArray(obs.value.seats)) return false;
  const known = new Set();
  for (const item of obs.value.seats) {
    if (!validSeat(item?.seat) || known.has(item.seat) || !Number.isSafeInteger(item.restarts)
        || item.restarts < 0 || (item.exhaustedAt !== undefined && !Number.isFinite(item.exhaustedAt))) return false;
    known.add(item.seat);
    if (!seats.includes(item.seat)) continue;
    restarts.set(item.seat, item.restarts);
    if (item.exhaustedAt === undefined) budgetExhaustedAt.delete(item.seat);
    // After the clock was set back, a time in the future counts as now.
    else budgetExhaustedAt.set(item.seat, Math.min(item.exhaustedAt, Date.now()));
  }
  return true;
}

function persistRestartBudget() {
  atomicJson(budgetFile, { schemaVersion: 1, seats: seats.map((seat) => ({
    seat, restarts: restarts.get(seat) ?? 0, exhaustedAt: budgetExhaustedAt.get(seat)
  })) });
}

function startBrain(seat) {
  const logFile = path.join(root, '.ai-bus', 'runtime', `brain-${seat}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const out = fs.openSync(logFile, 'a');
  try {
    const child = spawn(process.execPath, [
      path.join(DIST, 'brain', 'cli.js'),
      '--root', root, '--seat', seat, '--brain', brainFile, '--workdir', workdir
    ], { detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    child.on('error', (error) => console.log(`tick ${stamp()} ${seat} launch failed: ${error.code ?? error.name}`));
    child.unref();
    return child.pid ?? null;
  } finally {
    fs.closeSync(out);
  }
}

function managedWorkersPath(coordinationRoot) { return path.join(coordinationRoot, '.ai-bus', 'runtime', 'managed-workers.json'); }
function managedWorkersAckPath(coordinationRoot) { return path.join(coordinationRoot, '.ai-bus', 'runtime', 'managed-workers-ack.json'); }
function readManagedWorkers(coordinationRoot) {
  const file = managedWorkersPath(coordinationRoot);
  let st; try { st=fs.lstatSync(file); } catch(e){ if(e.code==='ENOENT')return undefined; throw e; }
  if(!st.isFile()||st.isSymbolicLink()||st.size>16384)throw new Error('Unsafe managed worker settings');
  const v=JSON.parse(fs.readFileSync(file,'utf8')), {isSeatName,uniqueSeatNames}=require(path.join(DIST,'seat-name.js'));
  if(v.version!==1||typeof v.revision!=='string'||! /^[a-f0-9-]{36}$/i.test(v.revision)||
     !samePath(v.root,coordinationRoot)||typeof v.workdir!=='string'||!path.isAbsolute(v.workdir)||typeof v.brain!=='string'||!path.isAbsolute(v.brain)||
     !isSeatName(v.console)||!Array.isArray(v.seats)||v.seats.length>2||new Set(v.seats).size!==v.seats.length||v.seats.some(x=>!isSeatName(x)||x===v.console))
    throw new Error('Invalid managed worker settings');
  uniqueSeatNames([v.console,...v.seats]);
  return v;
}
function writeManagedWorkers(coordinationRoot,settings) { atomicJson(managedWorkersPath(coordinationRoot),settings); }
function sweep() {
  let next;
  if(managed){
    next=readManagedWorkers(root);
    if(!next||!samePath(next.workdir,workdir)||!samePath(next.brain,brainFile))throw new Error('Managed worker settings do not match supervisor');
    seats=next.seats.slice();
  }
  const processes = observeLocalProcesses(root);
  if (!processes.known) {
    console.log(`tick ${stamp()} process list unreadable - assuming all seats live`);
  }
  const health = inspectSeatHealth(root, { processes, managedSeats: seats, workdir, brainFile });
  try { writeSeatHealth(root, health); } catch (error) { console.log(`tick ${stamp()} seat-health receipt failed: ${error.code ?? error.name}`); }
  if (!processes.known) return;
  // A manually started second supervisor must not race another supervisor's launch.
  if (processes.rows.some((item) => item.type === 'supervisor' && item.pid !== process.pid)) {
    // Two starts at the same moment can bring two. If both only waited, nobody would restart anything.
    if (supervisorYields(processes.rows, process.pid, { workdir, brainFile, seats })) {
      console.log(`tick ${stamp()} the same supervisor runs twice - this one ends, the other goes on`);
      process.exit(0);
    }
    console.log(`tick ${stamp()} another supervisor owns this root - no restarts`);
    return;
  }
  if (managed) {
    atomicJson(managedWorkersAckPath(root),{version:1,pid:process.pid,revision:next.revision,seats:seats.slice()});
    seenRevision=next.revision;
  }
  if (!loadRestartBudget()) {
    console.log(`tick ${stamp()} restart budget unreadable - no restarts`);
    return;
  }
  const live = new Map(health.seats.filter((item) => item.pid)
    .map((item) => [item.seat, { seat: item.seat, pid: item.pid }]));
  const bySeat = new Map(health.seats.map((item) => [item.seat, item]));
  const checkedStale = new Map();
  // Item 22: what this sweep learned about ABSENCE, written durably at the end of the tick.
  const checkedDead = new Map();
  for (const seat of seats) {
    const running = live.get(seat);
    if (running) {
      /**
       * ITEM 25. This was `checkedDead.set(seat, undefined)` unconditionally, and grok found
       * it in r29(d): when the process list is unreadable, liveBrains() returns EVERY seat as
       * `{ assumedLive: true }` - deliberately failing CLOSED so the supervisor does not read
       * "I cannot see" as "everything died" and restart the world.
       *
       * My line then read that assumption as observation and CLEARED the durable alarm. So
       * restarts failed closed while the notice failed OPEN, in the same tick, on the same
       * data: a seat that really was dead had its DEAD-SEAT notice erased by a process list
       * the supervisor could not even read.
       *
       * The guard immediately below already does this correctly for stale-code, and I walked
       * straight past it. `assumedLive` means WE DO NOT KNOW, and "we do not know" must never
       * clear an alarm - it can only decline to raise one.
       */
      if (clearsDeadSeatAlarm(running)) checkedDead.set(seat, undefined);
      const firstHealthyAt = healthyPid.get(seat) === running.pid ? (healthySince.get(seat) ?? Date.now()) : Date.now();
      healthySince.set(seat, firstHealthyAt);
      healthyPid.set(seat, running.pid);
      if ((restarts.get(seat) ?? 0) > 0 && Date.now() - firstHealthyAt >= DEFAULT_LEASE_STALE_MS) {
        restarts.set(seat, 0);
        budgetExhaustedAt.delete(seat);
        persistRestartBudget();
        console.log(`tick ${stamp()} ${seat} stayed live through one lease-stale window - restart budget reset.`);
      }
      if (!running.assumedLive) {
        const warning = staleCodeWarning({ coordinationRoot: root, seat, pid: running.pid });
        if (warning && staleWarnings.get(seat) !== warning) console.log(`tick ${stamp()} ${warning} - NOT restarting.`);
        if (warning) staleWarnings.set(seat, warning);
        else staleWarnings.delete(seat);
        checkedStale.set(seat, warning);
      }
      continue;
    }
    healthySince.delete(seat);
    healthyPid.delete(seat);
    const observation = bySeat.get(seat);
    if (!observation?.canRestart) {
      // Quota, halt, lease, externally owned or unreadable state are never dead-process
      // authorization. Do not clear existing alarms from ambiguous evidence either.
      console.log(`tick ${stamp()} ${seat} ${observation?.status ?? 'unknown'} - no restart`);
      continue;
    }
    // A dead seat is not running stale code; it is not running. Drop its notice so a corpse
    // cannot keep the operator-facing tick red after the process is gone.
    checkedStale.set(seat, undefined);
    const count = restarts.get(seat) ?? 0;
    if (count >= maxRestarts) {
      const exhaustedAt = budgetExhaustedAt.get(seat) ?? Date.now();
      budgetExhaustedAt.set(seat, exhaustedAt);
      persistRestartBudget();
      if (Date.now() - exhaustedAt < DEFAULT_LEASE_STALE_MS) {
        console.log(`tick ${stamp()} ${seat} DEAD after ${maxRestarts} restarts - cooling down, then retrying.`);
        // Item 22: the durable sink. Until this, that console line was the ONLY record that a
        // seat was gone, and nobody was reading it.
        checkedDead.set(seat, `no brain process; ${maxRestarts} restarts failed, cooling down and retrying`);
        continue;
      }
      // Permanent give-up is another silent dead seat. Open a fresh bounded burst after one
      // harness lease-stale interval, avoiding both a hot restart loop and permanent deafness.
      restarts.set(seat, 0);
      budgetExhaustedAt.delete(seat);
      console.log(`tick ${stamp()} ${seat} restart cooldown elapsed - opening a fresh budget.`);
    }
    // Recheck immediately before launch; a process or lease may have appeared since the sweep.
    const freshProcesses = observeLocalProcesses(root);
    const fresh = inspectSeatHealth(root, { processes: freshProcesses, managedSeats: [seat], workdir, brainFile });
    if (freshProcesses.rows.some((item) => item.type === 'supervisor' && item.pid !== process.pid)
        || !fresh.seats.find((item) => item.seat === seat)?.canRestart) {
      console.log(`tick ${stamp()} ${seat} ownership changed - no restart`);
      continue;
    }
    if (!fs.existsSync(path.join(DIST, 'brain', 'cli.js'))) {
      console.log(`tick ${stamp()} ${seat} staged brain unavailable - no restart`);
      checkedDead.set(seat, 'supervised brain runtime is not staged');
      continue;
    }
    const nextCount = (restarts.get(seat) ?? 0) + 1;
    restarts.set(seat, nextCount);
    if (nextCount >= maxRestarts) budgetExhaustedAt.set(seat, Date.now());
    // Reserve attempt durably BEFORE spawning: failure to persist fails closed.
    persistRestartBudget();
    try {
      const pid = startBrain(seat);
      console.log(`tick ${stamp()} ${seat} was dead - restarted pid ${pid} (${nextCount}/${maxRestarts})`);
    } catch (error) {
      console.log(`tick ${stamp()} ${seat} restart failed (${nextCount}/${maxRestarts}): ${error.code ?? error.name}`);
      checkedDead.set(seat, 'brain launch failed; retry subject to durable budget');
    }
  }
  syncStaleCodeNotices(root, checkedStale);
  syncDeadSeatNotices(root, checkedDead);
}

function sweepSafely() {
  try { sweep(); } catch (error) { console.log(`tick ${stamp()} supervisor observation or state write failed: ${error.code ?? error.name}; launch aborted`); }
}

if (require.main === module) {
  if (!Number.isSafeInteger(maxRestarts) || maxRestarts < 1 || maxRestarts > 100 || !Number.isFinite(intervalMs)) throw new Error('invalid supervisor interval or restart budget');
  console.log(`supervising ${seats.join(', ')} every ${intervalMs / 1000}s (max ${maxRestarts} restarts each)`);
  console.log(`root ${root}`);
  console.log(`workdir ${workdir}`);
  sweepSafely();
  /**
   * `--once` runs a single sweep and exits, mirroring bus-tick.
   *
   * Added because grok's r34 named a real gap in my instrument rather than my code: the item-25
   * tests exercise the PREDICATE, and "a sweep that kept the predicate and still cleared
   * unconditionally would pass every author gate". That is true, and it can only be closed by
   * driving the sweep itself.
   *
   * Useful outside the tests too - an operator can ask "what would the supervisor do right
   * now?" without leaving a process running.
   */
  if (!process.argv.includes('--once')) {
    setInterval(sweepSafely, intervalMs);
    if(managed)setInterval(()=>{try{const next=readManagedWorkers(root);if(next?.revision!==seenRevision)sweepSafely()}catch{/* fail closed; regular sweep reports malformed settings */}},1000);
  }
}

module.exports = { readManagedWorkers, writeManagedWorkers, managedWorkersAckPath, readSpentSeatNotices,
  supervisorYields,
  latestTreeMtimeMs,
  staleCodeWarning,
  staleCodeNoticePath,
  readStaleCodeNotices,
  writeStaleCodeNotices,
  syncStaleCodeNotices,
  deadSeatNoticePath,
  readDeadSeatNotices,
  syncDeadSeatNotices,
  clearsDeadSeatAlarm,
  inspectSeatHealth,
  observeLocalProcesses,
  observeMailbox,
  observeLeases,
  writeSeatHealth
};
