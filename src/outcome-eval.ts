/**
 * Read-only, metadata-only outcome evaluation over the existing durable bus artifacts.
 * Not a model grader or a worker watchdog; a finding is evidence to investigate, never
 * authority to retry a side effect. No network, credentials, output file or state writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

type Row = Record<string, unknown>;
type Finding = {
  code: string; severity: 'warning' | 'error'; seat?: string; seq?: number;
  ref?: string; tool?: string; count?: number; detail: string; next: string;
};
type Report = {
  schemaVersion: 1; checkedAt: string; windowHours: number; ageMinutes: number;
  coverage: { complete: boolean; limitations: string[] };
  facts: { mailboxHalted: boolean | null; hotMessages: number; auditRows: number; requestRecords: number; failedRequests: number; stallLedgers: number };
  findings: Finding[];
};
const MAX_FILE = 16 * 1024 * 1024;
const MAX_AUDIT = 8 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_TOTAL = 64 * 1024 * 1024;
const id = (x: unknown): string | undefined =>
  typeof x === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(x) ? x : undefined;
const hash = (x: string) => createHash('sha256').update(x).digest('hex');
const row = (x: unknown): Row | undefined => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Row : undefined;
const rows = (x: unknown): Row[] => Array.isArray(x) ? x.map(row).filter((v): v is Row => !!v) : [];
const millis = (x: unknown) => typeof x === 'string' ? Date.parse(x) : NaN;
const integer = (x: unknown): number | undefined => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : undefined;
const ref = (parts: string[]) => hash(JSON.stringify(parts)).slice(0, 16);
const seatOf = (principal: string) => principal.startsWith('seat:') ? id(principal.slice(5)) : undefined;
const safeTool = (x: unknown): string | undefined => typeof x === 'string' && /^[a-z][a-z0-9_]{1,79}$/.test(x) ? x : undefined;
const courtesy = new Set(['ack', 'receipt', 'ping']);
const inside = (root: string, child: string) => {
  const p = path.relative(root, child);
  return p === '' || (!p.startsWith('..' + path.sep) && p !== '..' && !path.isAbsolute(p));
};

export function evaluateOutcomes(rootPath: string, options: { now?: number; ageMinutes?: number; windowHours?: number } = {}): Report {
  const now = options.now ?? Date.now();
  const ageMinutes = options.ageMinutes ?? 15;
  const windowHours = options.windowHours ?? 24;
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime()) ||
      !Number.isFinite(ageMinutes) || ageMinutes < 1 || ageMinutes > 1440 ||
      !Number.isFinite(windowHours) || windowHours < 1 || windowHours > 720)
    throw new Error('Invalid time or bounds');
  const ageMs = ageMinutes * 60_000;
  const cutoff = now - windowHours * 3600_000;
  const old = (at: unknown) => millis(at) <= now - ageMs;
  const inWindow = (at: unknown) => millis(at) >= cutoff && millis(at) <= now;
  let remainingBytes = MAX_TOTAL;
  const limits = new Set<string>();
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const validDate = (value: unknown) => Number.isFinite(millis(value));
  const optionalDate = (value: unknown) => value === undefined || validDate(value);
  /** Do not silently project malformed entries out of the coverage claim. */
  function checkedRows(value: unknown, label: string, valid: (item: Row) => boolean, optional = false): Row[] {
    if (optional && value === undefined) return [];
    if (!Array.isArray(value)) { limits.add(label + ': invalid collection'); return []; }
    const accepted: Row[] = [];
    for (const entry of value) {
      const item = row(entry);
      if (!item || !valid(item)) limits.add(label + ': invalid member');
      else accepted.push(item);
    }
    return accepted;
  }
  const realRoot = fs.realpathSync(rootPath);
  const runtime = path.join(realRoot, '.ai-bus', 'runtime');
  // Resolve each actual path: a junction/symlink must not turn a local inspection
  // into a read of another workspace. No recursive walks of arbitrary directories.
  function checked(p: string): string {
    const resolved = fs.realpathSync(p);
    if (!inside(realRoot, resolved)) throw new Error('Path outside root');
    return resolved;
  }
  function readText(p: string, label: string): string | undefined {
    try {
      const f = checked(p);
      const fd = fs.openSync(f, 'r');
      try {
        const s = fs.fstatSync(fd);
        if (!s.isFile() || s.size > MAX_FILE || s.size > remainingBytes) throw new Error('File or aggregate bound');
        const bytes = Buffer.alloc(s.size);
        const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
        remainingBytes -= count;
        if (count !== s.size || fs.fstatSync(fd).size !== s.size) throw new Error('File changed');
        return bytes.toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch { limits.add(label + ': unavailable or outside read bounds'); return undefined; }
  }
  function parse(text: string | undefined, label: string): Row | undefined {
    if (text === undefined) return undefined;
    try {
      const value = row(JSON.parse(text));
      if (!value) throw new Error('shape');
      return value;
    } catch { limits.add(label + ': invalid JSON object'); return undefined; }
  }
  function list(dir: string, label: string, optional = false): string[] {
    try {
      const dirents = fs.readdirSync(checked(dir), { withFileTypes: true });
      const jsonEntries = dirents.filter(v => v.name.toLowerCase().endsWith('.json'));
      if (jsonEntries.some(v => !v.isFile() || v.isSymbolicLink())) limits.add(label + ': non-regular JSON entry skipped');
      const entries = jsonEntries.filter(v => v.isFile() && !v.isSymbolicLink()).map(v => v.name).sort();
      if (entries.length > MAX_ROWS) limits.add(label + ': file count exceeded');
      return entries.slice(0, MAX_ROWS);
    } catch (e) {
      if (!optional || (e as NodeJS.ErrnoException).code !== 'ENOENT') limits.add(label + ': unreadable directory');
      return [];
    }
  }
  const statePath = path.join(runtime, 'mailbox', 'state.json');
  const initialStateText = readText(statePath, 'mailbox state');
  const state = parse(initialStateText, 'mailbox state');
  const knownSeats = new Set((Array.isArray(state?.agents) ? state.agents : []).map(id).filter((s): s is string => !!s));
  if (!state || (state.schema !== 1 && state.schema !== 2) || typeof state.halted !== 'boolean' ||
      !Array.isArray(state.agents) || !Array.isArray(state.completions)) limits.add('mailbox state: unsupported or incomplete schema');
  if (state && (!Array.isArray(state.agents) || state.agents.some(x => !id(x)) ||
      knownSeats.size !== state.agents.length)) limits.add('mailbox state agents: invalid or duplicate seat');
  const completions = checkedRows(state?.completions, 'mailbox state completions',
    c => !!id(c.actor) && !!id(c.id) && ['step', 'goal'].includes(String(c.scope)) && validDate(c.at));
  for (const c of completions) {
    // Keep the absence-of-evidence finding, but disclose malformed evidence content too.
    if (c.evidence !== undefined && (!Array.isArray(c.evidence) || c.evidence.some(v => typeof v !== 'string'))) {
      limits.add('mailbox state completions: invalid evidence collection');
    }
  }
  if (state && state.goal !== null && state.goal !== undefined) {
    const goal = row(state.goal);
    const assignments = row(goal?.assignments);
    if (!goal || !validDate(goal.setAt) || !assignments ||
        Object.entries(assignments).some(([seat, value]) => !id(seat) || typeof value !== 'string')) {
      limits.add('mailbox state goal: invalid assignment or timestamp');
    }
  }
  if (state && state.baton !== null && state.baton !== undefined) {
    const baton = row(state.baton);
    if (!baton || !id(baton.holder) || !validDate(baton.since)) limits.add('mailbox state baton: invalid holder or timestamp');
  }
  const messages: Row[] = [];
  const inbox = path.join(runtime, 'mailbox', 'inbox');
  for (const file of list(inbox, 'hot mailbox')) {
    const m = parse(readText(path.join(inbox, file), 'hot mailbox row'), 'hot mailbox row');
    if (m && integer(m.seq) !== undefined && !!id(m.to) && typeof m.kind === 'string' && m.kind.trim() &&
        typeof m.read === 'boolean' && validDate(m.createdAt) && optionalDate(m.parkedAt) && optionalDate(m.expiredAt) &&
        (m.supersededBy === undefined || (integer(m.supersededBy) ?? 0) > 0)) {
      const checkpoints = checkedRows(m.recoveryCheckpoints, 'hot mailbox recovery checkpoints',
        c => !!id(c.seat) && integer(c.workId) === m.seq && ['open', 'closed'].includes(String(c.status)) && validDate(c.updatedAt), true);
      messages.push({
        seq:m.seq, to:m.to, kind:m.kind, read:m.read, createdAt:m.createdAt,
        supersededBy:m.supersededBy, parkedAt:m.parkedAt, expiredAt:m.expiredAt,
        recoveryCheckpoints:checkpoints.map(c=>({seat:c.seat,workId:c.workId,status:c.status,updatedAt:c.updatedAt}))
      });
    } else limits.add('hot mailbox: invalid row');
  }
  const requests: Row[] = [];
  const requestDir = path.join(runtime, 'harness', 'requests');
  for (const file of list(requestDir, 'request ledger', true)) {
    const r = parse(readText(path.join(requestDir, file), 'request ledger row'), 'request ledger row');
    if (r?.schemaVersion === 1 && id(r.requestId) && id(r.principal) &&
        ['in_progress', 'completed', 'failed'].includes(String(r.state)) && Number.isFinite(millis(r.startedAt))) requests.push({principal:r.principal,requestId:r.requestId,state:r.state,startedAt:r.startedAt,tool:r.tool});
    else limits.add('request ledger: invalid row');
  }
  const stallDir = path.join(runtime, 'stalls');
  const stalls: Row[] = [];
  for (const file of list(stallDir, 'stall ledgers', true)) {
    const s = parse(readText(path.join(stallDir, file), 'stall ledger'), 'stall ledger');
    if (s?.version === 1 && id(s.seat) && Array.isArray(s.open) && Array.isArray(s.recent)) {
      const open = checkedRows(s.open, 'stall ledgers open', x => !!id(x.id) && validDate(x.startedAt));
      const recent = checkedRows(s.recent, 'stall ledgers recent',
        x => ['returned','timed-out','exited','abandoned','threw'].includes(String(x.outcome)) && validDate(x.resolvedAt));
      stalls.push({seat:s.seat,open:open.map(x=>({id:x.id,startedAt:x.startedAt})),
        recent:recent.map(x=>({outcome:x.outcome,resolvedAt:x.resolvedAt}))});
    } else limits.add('stall ledgers: invalid row');
  }
  let audit: Row[] = [];
  const auditPath = path.join(runtime, 'harness', 'audit.ndjson');
  try {
    const file = checked(auditPath);
    const fd = fs.openSync(file, 'r');
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error('not a file');
      const start = Math.max(0, stat.size - Math.min(MAX_AUDIT, remainingBytes));
      const bytes = Buffer.alloc(stat.size - start);
      const count = fs.readSync(fd, bytes, 0, bytes.length, start);
      remainingBytes -= count;
      if (count !== bytes.length || fs.fstatSync(fd).size !== stat.size) limits.add('harness audit: changed during read');
      let lines = bytes.subarray(0, count).toString('utf8').split(/\r?\n/);
      // An arbitrary tail byte offset may land mid-row. Explicitly disclose coverage.
      if (start > 0) { lines.shift(); limits.add('harness audit: bounded tail only'); }
      if (lines.at(-1) !== '') { lines.pop(); limits.add('harness audit: partial final row'); }
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const value = row(JSON.parse(line));
          if (!value || !Number.isFinite(millis(value.at)) || typeof value.event !== 'string') throw new Error('shape');
          if (inWindow(value.at)) audit.push({at:value.at,event:value.event,principal:value.principal,requestId:value.requestId,tool:value.tool,code:value.code});
        } catch { limits.add('harness audit: invalid row'); }
      }
      if (audit.length > MAX_ROWS) { audit = audit.slice(-MAX_ROWS); limits.add('harness audit: row count exceeded'); }
    } finally { fs.closeSync(fd); }
  } catch { limits.add('harness audit: unavailable or outside read bounds'); }

  // A consistent current-state view is a prerequisite for any stale assignment finding.
  // This cannot be transactionally frozen without opening the active store for writes;
  // a changing state is therefore explicitly indeterminate, never "clear."
  const finalStateText = readText(statePath, 'mailbox state recheck');
  const stateStable = initialStateText !== undefined && initialStateText === finalStateText;
  if (!stateStable) limits.add('mailbox state changed during evaluation; current assignment checks withheld');

  if (stateStable && state && state.halted === false && row(state.goal)) {
    const goal = row(state.goal)!;
    const assigned = row(goal.assignments) ?? {};
    const current = millis(goal.setAt);
    const baton = row(state.baton);
    // A courier receipt or pre-goal unread backlog is not evidence of current work.
    for (const seat of knownSeats) {
      if (typeof assigned[seat] !== 'string' || !String(assigned[seat]).trim() || !Number.isFinite(current)) continue;
      const pending = messages.filter(m => m.to === seat && m.read === false && !m.supersededBy &&
        !m.parkedAt && !m.expiredAt && !courtesy.has(String(m.kind)) &&
        millis(m.createdAt) >= current && old(m.createdAt));
      if (pending.length) {
        const oldest = pending.reduce((a,b) => millis(a.createdAt) < millis(b.createdAt) ? a : b);
        add({ code: 'CURRENT_ASSIGNMENT_BACKLOG', severity: 'warning', seat, seq: integer(oldest.seq), count: pending.length,
          detail: 'Current-goal actionable mail remains unread beyond the age threshold; worker liveness/progress is not proven.',
          next: 'Inspect this seat and current assignment before reassigning or restarting; disregard obsolete work only by explicit mailbox action.' });
      }
      if (baton?.holder === seat && old(baton.since) && millis(baton.since) >= current && pending.length === 0) {
        add({ code: 'STALE_DECISION_BATON', severity: 'warning', seat,
          detail: 'The current decision baton has not moved beyond the age threshold; this is not proof of a dead worker.',
          next: 'Check actual progress evidence and any active recovery checkpoint; verify whether the operator or another seat is needed.' });
      }
    }
    for (const m of messages) for (const cp of rows(m.recoveryCheckpoints)) {
      const seat = id(cp.seat);
      if (seat && knownSeats.has(seat) && cp.status === 'open' && old(cp.updatedAt) && millis(cp.updatedAt) >= current) {
        add({ code: 'STALE_RECOVERY_CHECKPOINT', severity: 'warning', seat, seq: integer(cp.workId),
          detail: 'Current-goal recovery checkpoint is still open and has not been updated.',
          next: 'Inspect receipts, run state and checkpoint owner; resume only the remaining verified work.' });
      }
    }
  }
  else if (stateStable) limits.add(state?.halted ? 'assignment checks not run: the bus is paused' : 'assignment checks not run: there is no current goal');
  if (stateStable && state) for (const c of completions) {
    if (!inWindow(c.at) || !['step','goal'].includes(String(c.scope))) continue;
    if (!Array.isArray(c.evidence) || !c.evidence.some(x => typeof x === 'string' && x.trim())) {
      add({ code: 'COMPLETION_WITHOUT_EVIDENCE', severity: c.scope === 'goal' ? 'error' : 'warning',
        seat: id(c.actor), ref: typeof c.id === 'string' ? ref([c.id]) : undefined,
        detail: 'A structured completion claim has no evidence references; summarized success does not verify the outcome.',
        next: 'Require an independent artifact/test receipt and review the completion before treating it as verified.' });
    }
  }
  // Track one request by authenticated principal+ID. A queue-full refusal explicitly
  // permits retry; the same ID across separate principals is distinct.
  const histories = new Map<string, { starts: number; successes: number; refused: number; active: boolean; lastStart?: Row }>();
  const requestKey = (r: Row): string | undefined => {
    const principal = id(r.principal), request = id(r.requestId);
    return principal && request ? JSON.stringify([principal, request]) : undefined;
  };
  for (const a of audit) {
    if (!['tool_start','tool_complete','tool_refused'].includes(String(a.event))) continue;
    const key = requestKey(a);
    if (!key) { limits.add('harness audit: malformed request identity'); continue; }
    const h = histories.get(key) ?? { starts: 0, successes: 0, refused: 0, active: false };
    const principal = id(a.principal)!;
    if (a.event === 'tool_start') {
      if (h.active || h.successes) add({ code: 'REPEATED_REQUEST_START', severity: 'error', seat: seatOf(principal),
        ref: ref([key]), tool: safeTool(a.tool),
        detail: 'Same principal/request identity started another execution without a recorded retriable refusal.',
        next: 'Inspect durable request fingerprint and receipts for a duplicate/indeterminate side effect; do not blindly retry.' });
      h.starts++; h.active = true; h.lastStart = a;
    } else if (a.event === 'tool_refused' && a.code === 'queue_full') {
      h.active = false; h.refused++;
    } else if (a.event === 'tool_complete') {
      if (h.successes) add({ code: 'REPEATED_REQUEST_COMPLETION', severity: 'error', seat: seatOf(principal), ref: ref([key]), tool: safeTool(a.tool),
        detail: 'More than one completion appears for this request identity in the audit window.',
        next: 'Check the original request receipt and any duplicated artifact or external action.' });
      h.active = false; h.successes++;
    }
    histories.set(key,h);
  }
  for (const r of requests) {
    // Audit writes are best-effort; the durable receipt is authoritative for recorded state.
    const key = requestKey(r)!;
    // What is still open counts however long ago it began. The longer it hangs, the more it matters.
    if (!(millis(r.startedAt) <= now) || !old(r.startedAt) || r.state !== 'in_progress') continue;
    if (histories.get(key)?.successes) {
      add({ code: 'REQUEST_RECEIPT_MISMATCH', severity: 'error', seat: seatOf(id(r.principal)!),
        ref: ref([key]), tool: safeTool(r.tool), detail: 'Audit reports completion while the durable receipt remains in_progress.',
        next: 'Inspect exact receipt and process state; reconcile before another execution.' });
    } else add({ code: 'AGED_IN_PROGRESS_REQUEST', severity: 'warning', seat: seatOf(id(r.principal)!),
      ref: ref([key]), tool: safeTool(r.tool), detail: 'A durable request remains in_progress beyond the age threshold; it may still be running or interrupted.',
      next: 'Check actual process and artifacts; if interrupted, reconcile its evidence before using a new request ID.' });
  }
  const failed = requests.filter(r => r.state === 'failed' && inWindow(r.startedAt) && !histories.get(requestKey(r)!)?.refused);
  for (const seat of new Set(failed.map(r => seatOf(id(r.principal)!)))) {
    const own = failed.filter(r => seatOf(id(r.principal)!) === seat);
    add({ code: 'FAILED_REQUESTS', severity: 'warning', seat, count: own.length, tool: [...new Set(own.map(r => safeTool(r.tool)))].filter(Boolean).slice(0, 5).join(', ') || undefined,
      detail: 'Requests of this seat failed in the evaluation window.',
      next: 'Look at the receipts of these requests and at what the seat did afterwards. A refusal that was corrected needs nothing.' });
  }
  for (const s of stalls) {
    const seat = id(s.seat);
    for (const open of rows(s.open)) if (old(open.startedAt) && millis(open.startedAt) <= now) {
      add({ code:'UNRESOLVED_PROVIDER_STALL', severity:'warning',seat,
        ref: typeof open.id === 'string' ? ref([open.id]) : undefined,
        detail:'A provider stall timer remained open beyond the age threshold.',
        next:'Check provider health and current task progress; elapsed time does not identify quota exhaustion or cause.' });
    }
    const bad = rows(s.recent).filter(x => inWindow(x.resolvedAt) && ['timed-out','exited','abandoned','threw'].includes(String(x.outcome)));
    if (bad.length >= 3) add({ code:'RECURRING_PROVIDER_STALL', severity:'warning', seat,count:bad.length,
      detail:'At least three adverse stall resolutions occurred in the evaluation window (ledger retains a bounded recent history).',
      next:'Reproduce on a synthetic fixture, identify the shared cause and add a targeted regression test; avoid spending repeated retries.' });
  }
  // Deterministic aggregation without copying raw summaries, message bodies, prompts,
  // exception text, paths, credential fields, or raw request IDs into the report.
  findings.sort((a,b) => a.code.localeCompare(b.code) || (a.seat ?? '').localeCompare(b.seat ?? '') ||
    (a.seq ?? 0) - (b.seq ?? 0) || (a.ref ?? '').localeCompare(b.ref ?? ''));
  return {schemaVersion:1, checkedAt:new Date(now).toISOString(), windowHours, ageMinutes,
    coverage:{complete:limits.size === 0,limitations:[...limits].sort()},
    facts:{mailboxHalted: typeof state?.halted === 'boolean' ? state.halted : null, hotMessages:messages.length,auditRows:audit.length,requestRecords:requests.length,failedRequests:failed.length,stallLedgers:stalls.length},findings};
}

function cli(argv: string[]): number {
  const opts: Record<string,string> = {};
  let check = false;
  for (let i=0;i<argv.length;i++) {
    const k=argv[i];
    if (k==='--check' && !check) {check=true;continue;}
    if (!['--root','--age-minutes','--window-hours','--now'].includes(k) || k in opts ||
        !argv[i+1] || argv[i+1].startsWith('--')) throw new Error('Invalid or duplicate option');
    opts[k]=argv[++i];
  }
  if (!opts['--root']) throw new Error('Required --root');
  const report=evaluateOutcomes(opts['--root'], {
    now:opts['--now']===undefined? undefined : Date.parse(opts['--now']),
    ageMinutes:opts['--age-minutes']===undefined?undefined:Number(opts['--age-minutes']),
    windowHours:opts['--window-hours']===undefined?undefined:Number(opts['--window-hours'])
  });
  console.log(JSON.stringify(report,null,2));
  return check ? (report.findings.length ? 1 : report.coverage.complete ? 0 : 2) : 0;
}
if (require.main===module) {
  try { process.exitCode=cli(process.argv.slice(2)); }
  catch { console.error('Usage: outcome-eval.js --root PATH [--age-minutes N] [--window-hours N] [--now ISO] [--check]. Input invalid or root unavailable.');process.exitCode=2; }
}
