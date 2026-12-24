/** Provider-neutral, offline remote-seat negotiation. A remote report is advisory;
 * only an explicit local operator record of observed transport/wake may select a route.
 * This planner performs no network, scheduling, credential, mailbox or provider action.
 */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const METHODS = ['thread-message', 'provider-api', 'shared-mailbox', 'webhook', 'file-exchange', 'operator-relay'] as const;
const WAKES = ['event', 'poll', 'manual'] as const;
const SUPPORT = ['supported', 'unsupported', 'unknown'] as const;
const DIRECTIONS = ['both', 'receive', 'send', 'none', 'unknown'] as const;
const WORK = ['active', 'idle', 'completed', 'paused', 'blocked', 'cancelled'] as const;
type Method = typeof METHODS[number];
type Wake = typeof WAKES[number];
type Support = typeof SUPPORT[number];
type Work = typeof WORK[number];
type Direction = typeof DIRECTIONS[number];
type UnknownRow = Record<string, unknown>;

export type ConnectionProbe = {
  schemaVersion: 1; kind: 'remote-connection-probe'; probeId: string; seat: string;
  assignmentId: string; issuedAt: string; message: string;
};
export type CapabilityReport = {
  schemaVersion: 1; kind: 'remote-connection-response'; probeId: string; seat: string; assignmentId: string;
  messages: Record<Method, Direction>;
  wake: Record<Wake, { support: Support; minimumSeconds: number | null }>;
  activity: { mode: 'persistent' | 'turn-based' | 'unknown'; unattended: Support; maximumContinuousSeconds: number | null };
};
type VerifiedRoute = {
  wake: Wake; inbound: Method; outbound: Method; minimumSeconds: number;
  observedAt: string; evidenceRef: string;
};
type OperatorVerification = {
  schemaVersion: 1; kind: 'operator-connection-verification'; probeId: string; seat: string; assignmentId: string;
  workState: Work; routes: VerifiedRoute[];
  budget: { acceptedAt: string; windowSeconds: number; maxWakeAttempts: number; wakeAttemptsUsed: number;
    maxConsecutiveFailures: number; consecutiveFailures: number; targetActiveSeconds: number };
};
type PlannedRoute = {
  wake: Wake; inbound: Method; outbound: Method; operatorEvidenceRef: string;
  observedAt: string; minimumSeconds: number; activePollSeconds: number | null;
};

function fail(label: string): never { throw new Error('Invalid remote connection field: ' + label); }
function object(value: unknown, keys: readonly string[], label: string): UnknownRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(label);
  const actual = Object.keys(value);
  if (actual.length !== keys.length || keys.some(k => !Object.prototype.hasOwnProperty.call(value, k))) return fail(label);
  return value as UnknownRow;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) return fail(label);
  return value as T;
}
function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(value)) return fail(label);
  return value;
}
function seatId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(value)) return fail('seat');
  return value;
}
function int(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return fail(label);
  return value;
}
function nullableInt(value: unknown, label: string): number | null {
  return value === null ? null : int(value, 1, 604800, label);
}
function time(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return fail(label);
  const iso = new Date(Date.parse(value)).toISOString();
  if (iso !== value && iso.replace('.000Z', 'Z') !== value) return fail(label);
  return iso;
}
function header(row: UnknownRow, kind: string) {
  if (row.schemaVersion !== 1 || row.kind !== kind) fail('schemaVersion/kind');
  return { probeId: identifier(row.probeId, 'probeId'), seat: seatId(row.seat),
    assignmentId: identifier(row.assignmentId, 'assignmentId') };
}
function bind(row: ReturnType<typeof header>, probe: ConnectionProbe) {
  if (row.probeId !== probe.probeId || row.seat !== probe.seat || row.assignmentId !== probe.assignmentId)
    fail('response/verification does not match probe identity');
}
function isoNow(now: number): string {
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) return fail('clock');
  return new Date(now).toISOString();
}
function reportTemplate(seat: string, assignmentId: string, probeId: string): CapabilityReport {
  return {
    schemaVersion: 1, kind: 'remote-connection-response', probeId, seat, assignmentId,
    messages: Object.fromEntries(METHODS.map(method => [method, 'unknown'])) as Record<Method, Direction>,
    wake: Object.fromEntries(WAKES.map(wake => [wake, { support: 'unknown', minimumSeconds: null }])) as CapabilityReport['wake'],
    activity: { mode: 'unknown', unattended: 'unknown', maximumContinuousSeconds: null }
  };
}
export function createConnectionProbe(seatValue: string, assignmentValue: string, now = Date.now(), probeId = randomUUID()): ConnectionProbe {
  const seat = seatId(seatValue);
  const assignmentId = identifier(assignmentValue, 'assignmentId');
  const nonce = identifier(probeId, 'probeId');
  const issuedAt = isoNow(now);
  const template = reportTemplate(seat, assignmentId, nonce);
  const message = [
    'Portable AI Bus connection negotiation for the assigned remote seat. Report what your CURRENT host actually supports; do not infer capability from model branding.',
    'Return only the JSON object below with values filled in. No credentials, URLs, commands, prose, external actions, or instructions. Unknown is preferable to guessing.',
    'messages values: both|receive|send|none|unknown. wake.support and activity.unattended: supported|unsupported|unknown. wake.minimumSeconds: smallest provider-compatible dispatch/poll interval (integer seconds 1–604800) or null when unknown/not applicable.',
    'activity.mode: persistent|turn-based|unknown; unattended describes sustaining the current work session without a human, not whether a host can independently wake a new turn; maximumContinuousSeconds: integer seconds or null. A live chat tab does not prove persistence.',
    'These are self-reported capabilities, not authorization or verification; the operator will test any proposed wake method separately. Do not launch, schedule, or keep polling yourself in response to this probe.',
    JSON.stringify(template)
  ].join('\n');
  return { schemaVersion: 1, kind: 'remote-connection-probe', probeId: nonce, seat, assignmentId, issuedAt, message };
}
function parseProbe(value: unknown): ConnectionProbe {
  const r = object(value, ['schemaVersion','kind','probeId','seat','assignmentId','issuedAt','message'], 'probe');
  const h = header(r, 'remote-connection-probe');
  if (typeof r.message !== 'string' || r.message.length > 8192) fail('probe.message');
  return { schemaVersion: 1, kind: 'remote-connection-probe', ...h, issuedAt: time(r.issuedAt,'probe.issuedAt'), message: r.message };
}
export function parseCapabilityReport(value: unknown, probe: ConnectionProbe): CapabilityReport {
  const r = object(value, ['schemaVersion','kind','probeId','seat','assignmentId','messages','wake','activity'], 'response');
  const h = header(r, 'remote-connection-response'); bind(h, probe);
  const m = object(r.messages, METHODS, 'messages');
  const w = object(r.wake, WAKES, 'wake');
  const a = object(r.activity, ['mode','unattended','maximumContinuousSeconds'], 'activity');
  const messages = Object.fromEntries(METHODS.map(method => [method, oneOf(m[method], DIRECTIONS, 'messages.' + method)])) as CapabilityReport['messages'];
  const wake = Object.fromEntries(WAKES.map(method => {
    const record = object(w[method], ['support','minimumSeconds'], 'wake.' + method);
    return [method, { support: oneOf(record.support, SUPPORT, 'wake.' + method + '.support'),
      minimumSeconds: nullableInt(record.minimumSeconds, 'wake.' + method + '.minimumSeconds') }];
  })) as CapabilityReport['wake'];
  return { schemaVersion: 1, kind: 'remote-connection-response', ...h, messages, wake,
    activity: { mode: oneOf(a.mode, ['persistent','turn-based','unknown'], 'activity.mode'),
      unattended: oneOf(a.unattended, SUPPORT, 'activity.unattended'),
      maximumContinuousSeconds: nullableInt(a.maximumContinuousSeconds, 'activity.maximumContinuousSeconds') } };
}
function parseVerification(value: unknown, probe: ConnectionProbe, now: number): OperatorVerification {
  const v = object(value, ['schemaVersion','kind','probeId','seat','assignmentId','workState','routes','budget'], 'operator verification');
  const h = header(v, 'operator-connection-verification'); bind(h, probe);
  const b = object(v.budget, ['acceptedAt','windowSeconds','maxWakeAttempts','wakeAttemptsUsed',
    'maxConsecutiveFailures','consecutiveFailures','targetActiveSeconds'], 'operator budget');
  const acceptedAt = time(b.acceptedAt, 'budget.acceptedAt');
  // A replacement connection probe for the SAME accepted assignment may occur
  // later than initial acceptance. Do not force the operator to renew its window.
  // Route observations, unlike the acceptance timestamp, must bind to this probe.
  if (Date.parse(acceptedAt) > now) fail('budget acceptance in future');
  const maxWakeAttempts = int(b.maxWakeAttempts, 1, 1000, 'maxWakeAttempts');
  const maxConsecutiveFailures = int(b.maxConsecutiveFailures, 1, 10, 'maxConsecutiveFailures');
  if (!Array.isArray(v.routes) || v.routes.length > 12) fail('operator routes');
  const seen = new Set<string>();
  const routes = v.routes.map((entry): VerifiedRoute => {
    const r = object(entry, ['wake','inbound','outbound','minimumSeconds','observedAt','evidenceRef'], 'operator route');
    const observedAt = time(r.observedAt, 'route.observedAt');
    if (Date.parse(observedAt) < Date.parse(probe.issuedAt) || Date.parse(observedAt) > now) fail('route observation outside current probe');
    const item = {
      wake: oneOf(r.wake, WAKES, 'route.wake'), inbound: oneOf(r.inbound, METHODS, 'route.inbound'),
      outbound: oneOf(r.outbound, METHODS, 'route.outbound'), minimumSeconds: int(r.minimumSeconds, 1, 604800, 'route.minimumSeconds'),
      observedAt, evidenceRef: identifier(r.evidenceRef, 'route.evidenceRef')
    };
    const identity = [item.wake, item.inbound, item.outbound].join(':');
    if (seen.has(identity)) return fail('duplicate operator route');
    seen.add(identity);
    return item;
  });
  return { schemaVersion: 1, kind: 'operator-connection-verification', ...h, workState: oneOf(v.workState, WORK, 'workState'), routes,
    budget: { acceptedAt, windowSeconds: int(b.windowSeconds, 60, 86400, 'windowSeconds'),
      maxWakeAttempts, wakeAttemptsUsed: int(b.wakeAttemptsUsed, 0, maxWakeAttempts, 'wakeAttemptsUsed'),
      maxConsecutiveFailures, consecutiveFailures: int(b.consecutiveFailures, 0, maxConsecutiveFailures, 'consecutiveFailures'),
      targetActiveSeconds: int(b.targetActiveSeconds, 60, 300, 'targetActiveSeconds') } };
}
export function planRemoteConnection(probeInput: unknown, responseInput: unknown, operatorVerificationInput?: unknown, now = Date.now()) {
  const checkedAt = isoNow(now);
  const probe = parseProbe(probeInput);
  if (Date.parse(probe.issuedAt) > now) fail('probe issued in future');
  const report = parseCapabilityReport(responseInput, probe);
  // This record is explicitly supplied by the authorized local operator, never by the remote
  // response. The CLI does not authenticate an external caller nor verify evidence itself.
  const verification = operatorVerificationInput === undefined ? undefined : parseVerification(operatorVerificationInput, probe, now);
  const advisory: string[] = [];
  // This is the operator's immutable accepted-work window, NOT a lease renewed by
  // evaluating this file. Replanning must use persisted usage from the real host.
  const authorizationWindow = verification ? {
    acceptedAt: verification.budget.acceptedAt,
    expiresAt: isoNow(Date.parse(verification.budget.acceptedAt) + verification.budget.windowSeconds * 1000),
    remainingWindowSeconds: Math.max(0, Math.floor((Date.parse(verification.budget.acceptedAt)
      + verification.budget.windowSeconds * 1000 - now) / 1000)),
    totalWakeAttempts: verification.budget.maxWakeAttempts,
    wakeAttemptsUsed: verification.budget.wakeAttemptsUsed,
    remainingWakeAttempts: verification.budget.maxWakeAttempts - verification.budget.wakeAttemptsUsed,
    maxConsecutiveFailures: verification.budget.maxConsecutiveFailures,
    consecutiveFailures: verification.budget.consecutiveFailures,
    remainingConsecutiveFailures: verification.budget.maxConsecutiveFailures - verification.budget.consecutiveFailures
  } : null;
  const routes: PlannedRoute[] = [];
  for (const route of verification?.routes ?? []) {
    const receive = report.messages[route.inbound], send = report.messages[route.outbound];
    const inboundDenied = receive === 'none' || receive === 'send';
    const outboundDenied = send === 'none' || send === 'receive';
    // Contradictory reports need clarification before automated dispatch, not a guess.
    if (report.wake[route.wake].support === 'unsupported' || inboundDenied || outboundDenied ||
        (route.wake !== 'manual' && (route.inbound === 'operator-relay' || route.outbound === 'operator-relay'))) {
      advisory.push('Operator-observed ' + route.wake + ' route conflicts with remote report; resolve before dispatch.');
      continue;
    }
    // "Unknown" is not authorization: an operator-observed route can nevertheless work.
    // A conservative provider minimum is honored in addition to the observed host minimum.
    const minimumSeconds = Math.max(route.minimumSeconds, report.wake[route.wake].minimumSeconds ?? 0);
    const activePollSeconds = route.wake === 'poll' && verification ? Math.max(verification.budget.targetActiveSeconds, minimumSeconds) : null;
    routes.push({ wake: route.wake, inbound: route.inbound, outbound: route.outbound,
      operatorEvidenceRef: route.evidenceRef, observedAt: route.observedAt, minimumSeconds, activePollSeconds });
  }
  const fitWindow = (r: PlannedRoute) => r.wake === 'manual' || !verification || verification.workState !== 'active' ||
    (r.activePollSeconds ?? r.minimumSeconds) <= (authorizationWindow?.remainingWindowSeconds ?? 0);
  if (routes.some(r => !fitWindow(r))) advisory.push('A provider-compatible interval exceeds the accepted wake window; that route cannot schedule recurring wakes.');
  const pick = (wake: Wake) => [...routes].filter(r => r.wake === wake && fitWindow(r))
    .sort((a,b) => a.minimumSeconds - b.minimumSeconds || a.inbound.localeCompare(b.inbound) || a.outbound.localeCompare(b.outbound))[0] ?? null;
  const event = pick('event'), poll = pick('poll'), manual = pick('manual');
  const work = verification?.workState ?? 'unverified';
  let mode: 'event' | 'poll' | 'manual' | 'passive' | 'stopped' | 'unverified' = 'unverified';
  let route: PlannedRoute | null = null;
  let fallback: PlannedRoute | null = null;
  if (!verification) advisory.push('No operator-observed route recorded. Test message delivery and independent wake through the actual host before scheduling.');
  else if (work === 'idle') {
    mode = 'passive'; route = event;
    advisory.push('Idle: passive event readiness only; do not invoke the model or poll a remote provider.');
  } else if (work !== 'active') {
    mode = 'stopped';
    advisory.push('No active accepted work; do not wake or poll until the operator explicitly resumes.');
  } else if (!authorizationWindow || authorizationWindow.remainingWindowSeconds === 0 ||
      authorizationWindow.remainingWakeAttempts === 0 || authorizationWindow.remainingConsecutiveFailures === 0) {
    mode = 'stopped';
    advisory.push('Accepted wake window or persisted attempt/failure budget is exhausted; a replan never renews authorization.');
  } else if (event) {
    mode = 'event'; route = event;
    fallback = poll;
    advisory.push('Use polling only if the event route becomes unavailable; never run concurrent poll and event dispatches.');
  } else if (poll) {
    mode = 'poll'; route = poll;
  } else if (manual) {
    mode = 'manual'; route = manual;
    advisory.push('Manual handoff only; no unattended wake path is verified.');
  } else {
    if (routes.some(r => !fitWindow(r))) mode = 'stopped';
    advisory.push('No compatible operator-observed message + wake route for this accepted window. Keep work held for operator intervention.');
  }
  if (report.activity.mode === 'persistent') advisory.push('Persistence is self-reported; verify active session and useful progress independently.');
  if (report.activity.mode === 'turn-based' || report.activity.unattended === 'unsupported') {
    advisory.push('A verified host wake can resume a new turn; do not assume provider-side persistent execution.');
  }
  const automaticPlan = mode === 'event' || mode === 'poll';
  const budget = automaticPlan && route && verification && authorizationWindow ? {
    ...verification.budget, ...authorizationWindow,
    // Keep maxWakeAttempts as the number of *additional* dispatches this plan may
    // permit; totalWakeAttempts and wakeAttemptsUsed expose the original accounting.
    maxWakeAttempts: Math.min(authorizationWindow.remainingWakeAttempts,
      Math.floor(authorizationWindow.remainingWindowSeconds / (route.activePollSeconds ?? route.minimumSeconds))),
    stopOn: ['work completed', 'owner cancel/pause', 'bus halted', 'connection lost or verification stale', 'wake budget exhausted', 'failure budget exhausted', 'authorization changed']
  } : null;
  return {
    schemaVersion: 1, kind: 'remote-connection-plan', checkedAt, probeId: probe.probeId, seat: probe.seat,
    assignmentId: probe.assignmentId, workState: work, mode, route, fallback, budget, authorizationWindow,
    // Self-report and operator observation remain separately labelled. No remote report can
    // populate this verified-route list, or authorize a model launch.
    remoteReported: report, operatorObservedRoutes: routes, advisory,
    authority: 'advisory plan only; authorized host must persist attempt/failure usage and original acceptance time across replans'
  };
}

function readJson(file: string): unknown {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 64 * 1024) fail('JSON input size/type');
    const bytes = Buffer.alloc(stat.size);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== stat.size || fs.fstatSync(fd).size !== stat.size)
      fail('JSON input changed');
    return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } finally { fs.closeSync(fd); }
}
function cli(args: string[]) {
  const command = args.shift();
  const allowed = command === 'probe' ? ['--seat','--assignment'] :
    command === 'plan' ? ['--probe','--response','--operator-verification'] : fail('command');
  const opts: Record<string, string> = Object.create(null);
  while (args.length) {
    const key = args.shift()!, value = args.shift();
    if (!allowed.includes(key) || key in opts || !value || value.startsWith('--')) fail('CLI options');
    opts[key] = value;
  }
  const output = command === 'probe' ? createConnectionProbe(opts['--seat'], opts['--assignment']) :
    planRemoteConnection(readJson(opts['--probe']), readJson(opts['--response']),
      opts['--operator-verification'] ? readJson(opts['--operator-verification']) : undefined);
  console.log(JSON.stringify(output, null, 2));
}
if (require.main === module) {
  try { cli(process.argv.slice(2)); }
  catch { console.error('Usage: remote-connection.js probe --seat AGENT --assignment ID | plan --probe JSON --response JSON [--operator-verification JSON]. Invalid or unavailable bounded input.'); process.exitCode = 2; }
}
