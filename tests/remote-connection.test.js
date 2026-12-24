const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
require('./helpers/require-fresh-dist')();
const { createConnectionProbe, parseCapabilityReport, planRemoteConnection } = require('../dist/remote-connection');
const NOW = Date.parse('2026-12-24T19:30:00Z');
const probe = createConnectionProbe('duet', 'assignment-42', NOW - 60_000, 'fixture-probe');
const response = () => {
  const report = JSON.parse(probe.message.split('\n').at(-1));
  report.messages['thread-message'] = 'both';
  report.messages['operator-relay'] = 'both';
  report.wake.event = { support: 'supported', minimumSeconds: 1 };
  report.wake.poll = { support: 'supported', minimumSeconds: 60 };
  report.wake.manual = { support: 'supported', minimumSeconds: null };
  report.activity = { mode: 'turn-based', unattended: 'unsupported', maximumContinuousSeconds: null };
  return report;
};
const route = (wake, min = 1, method = 'thread-message') => ({
  wake, inbound: method, outbound: method, minimumSeconds: min,
  observedAt: new Date(NOW - 30000).toISOString(), evidenceRef: 'host-proof-' + wake
});
const verified = (routes = [], workState = 'active', budget = {}) => ({
  schemaVersion: 1, kind: 'operator-connection-verification', probeId: probe.probeId,
  seat: probe.seat, assignmentId: probe.assignmentId, workState, routes,
  budget: { acceptedAt: new Date(NOW).toISOString(), windowSeconds: 3600, maxWakeAttempts: 60, wakeAttemptsUsed: 0, maxConsecutiveFailures: 3, consecutiveFailures: 0, targetActiveSeconds: 120, ...budget }
});
test('self-reported support is advisory, not a verified route or authorization', () => {
  const report = response();
  const plan = planRemoteConnection(probe, report, undefined, NOW);
  assert.equal(plan.mode, 'unverified');
  assert.equal(plan.route, null);
  assert.equal(plan.budget, null);
  assert.deepEqual(plan.operatorObservedRoutes, []);
  assert.equal(plan.remoteReported.wake.event.support, 'supported');
  assert.throws(() => parseCapabilityReport({ ...report, operatorObservedRoutes: [route('event')] }, probe), /response/);
  assert.throws(() => parseCapabilityReport({ ...report, probeId: 'wrong' }, probe), /does not match/);
  assert.throws(() => parseCapabilityReport({ ...report, wake: { ...report.wake, poll: { support:'supported', minimumSeconds:'60' } } }, probe), /minimumSeconds/);
});
test('operator-verified event preferred; short poll fallback is dormant and provider turn-based is honest', () => {
  const plan = planRemoteConnection(probe, response(), verified([route('poll', 60), route('event', 1)]), NOW);
  assert.equal(plan.mode, 'event');
  assert.equal(plan.route.activePollSeconds, null);
  assert.equal(plan.fallback.wake, 'poll');
  assert.equal(plan.fallback.activePollSeconds, 120);
  assert.equal(plan.budget.maxWakeAttempts, 60);
  assert.ok(plan.advisory.some(s => s.includes('never run concurrent')));
  assert.ok(plan.advisory.some(s => s.includes('do not assume provider-side persistent')));
});
test('poll-only active cadence uses 1-5 minute target when possible and honors slower provider and host limits', () => {
  let report = response();
  report.wake.event.support = 'unsupported';
  let plan = planRemoteConnection(probe, report, verified([route('poll', 60)], 'active', { targetActiveSeconds: 60 }), NOW);
  assert.equal(plan.mode, 'poll');
  assert.equal(plan.route.activePollSeconds, 60);
  assert.equal(plan.budget.maxWakeAttempts, 60);
  report.wake.poll.minimumSeconds = 180;
  plan = planRemoteConnection(probe, report, verified([route('poll', 240)]), NOW);
  assert.equal(plan.route.activePollSeconds, 240);
  assert.equal(plan.budget.maxWakeAttempts, 15);
  report.wake.poll.minimumSeconds = 600;
  plan = planRemoteConnection(probe, report, verified([route('poll', 300)]), NOW);
  assert.equal(plan.route.activePollSeconds, 600);
  assert.equal(plan.budget.maxWakeAttempts, 6);
  assert.equal(plan.fallback, null);
});
test('idle and terminal/paused/blocked/cancelled work cannot schedule remote invocation', () => {
  const routes = [route('event'), route('poll', 60)];
  const idle = planRemoteConnection(probe, response(), verified(routes,'idle'), NOW);
  assert.equal(idle.mode, 'passive');
  assert.equal(idle.budget, null);
  assert.equal(idle.fallback, null);
  for (const state of ['completed','paused','blocked','cancelled']) {
    const plan = planRemoteConnection(probe, response(), verified(routes,state), NOW);
    assert.equal(plan.mode,'stopped');
    assert.equal(plan.route,null);
    assert.equal(plan.budget,null);
  }
});
test('conflicting remote report and operator-relay cannot silently become unattended routes', () => {
  const report = response();
  report.wake.event.support = 'unsupported';
  const routes = [route('event'), route('poll',60,'operator-relay'), route('manual',1,'operator-relay')];
  const plan = planRemoteConnection(probe, report, verified(routes), NOW);
  assert.equal(plan.mode,'manual');
  assert.equal(plan.budget,null);
  assert.equal(plan.operatorObservedRoutes.length,1);
  assert.ok(plan.advisory.some(s => s.includes('conflicts')));
});
test('reject stale or foreign operator records, duplicates, unlimited budgets and unsuitable accepted window', () => {
  const report = response();
  assert.throws(() => planRemoteConnection(probe, report, { ...verified(), seat:'other' }, NOW), /does not match/);
  const bad = route('event');
  bad.observedAt = new Date(NOW - 120000).toISOString();
  assert.throws(() => planRemoteConnection(probe, report, verified([bad]), NOW), /outside current probe/);
  assert.throws(() => planRemoteConnection(probe, report, verified([route('poll'),route('poll')]), NOW), /duplicate/);
  assert.throws(() => planRemoteConnection(probe, report, verified([], 'active', {maxWakeAttempts:Infinity}), NOW), /maxWakeAttempts/);
  const plan = planRemoteConnection(probe, report, verified([route('poll',600)], 'active', {windowSeconds: 60}), NOW);
  assert.equal(plan.mode,'stopped');
  assert.equal(plan.budget,null);
  assert.ok(plan.advisory.some(s => s.includes('exceeds')));
  const fallback = planRemoteConnection(probe, response(), verified([route('event',600), route('poll',60)], 'active', {windowSeconds: 240}), NOW);
  assert.equal(fallback.mode, 'poll', 'event route unsuitable for window does not suppress compatible verified poll');
});
test('real CLI generates bound probe and plans only explicit local verification', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'pab-remote-connection-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const binary = path.join(__dirname,'../dist/remote-connection.js');
  const run = args => JSON.parse(execFileSync(process.execPath,[binary,...args],{encoding:'utf8',windowsHide:true}));
  const liveProbe = run(['probe','--seat','duet','--assignment','cli-42']);
  const liveReport = JSON.parse(liveProbe.message.split('\n').at(-1));
  liveReport.messages['thread-message'] = 'both';
  liveReport.wake.poll = {support:'supported',minimumSeconds:60};
  const liveVerification = {...verified(), probeId:liveProbe.probeId, assignmentId:liveProbe.assignmentId,
    routes:[{...route('poll',60), observedAt:new Date().toISOString()}],
    budget: {...verified().budget, acceptedAt:new Date().toISOString()}};
  const write = (name,value) => { const target=path.join(root,name); fs.writeFileSync(target,JSON.stringify(value)); return target; };
  const p=write('probe.json',liveProbe), r=write('response.json',liveReport), v=write('verified.json',liveVerification);
  assert.equal(run(['plan','--probe',p,'--response',r]).mode,'unverified');
  assert.equal(run(['plan','--probe',p,'--response',r,'--operator-verification',v]).mode,'poll');
  const invalid=spawnSync(process.execPath,[binary,'plan','--probe',p,'--response',r,'--operator-verification',r],{encoding:'utf8',windowsHide:true});
  assert.equal(invalid.status,2);
});
test('an unchanged accepted authorization cannot renew its wake window when replanned days later', () => {
  const plan = planRemoteConnection(probe, response(), verified([route('poll',60)]), NOW + 8 * 86400_000);
  assert.equal(plan.mode, 'stopped');
  assert.equal(plan.budget, null);
  assert.equal(plan.authorizationWindow.expiresAt, new Date(NOW + 3600_000).toISOString());
  assert.equal(plan.authorizationWindow.remainingWindowSeconds, 0);
});

test('replanning consumes elapsed window and persisted dispatch/failure counters, never renews them', () => {
  const verification = verified([route('poll',60)], 'active', {maxWakeAttempts: 30, wakeAttemptsUsed: 7, consecutiveFailures: 1});
  const first = planRemoteConnection(probe, response(), verification, NOW);
  const again = planRemoteConnection(probe, response(), verification, NOW + 10 * 60000);
  assert.equal(first.budget.expiresAt, again.budget.expiresAt);
  assert.equal(first.budget.maxWakeAttempts, 23);
  assert.equal(again.budget.maxWakeAttempts, 23);
  assert.equal(again.budget.remainingWindowSeconds, 3000);
  assert.equal(again.budget.remainingConsecutiveFailures, 2);
  const nearEnd = planRemoteConnection(probe, response(), verification, NOW + 55 * 60000);
  assert.equal(nearEnd.budget.maxWakeAttempts, 2, 'remaining time and cadence cap remaining dispatches');
  const exhausted = planRemoteConnection(probe, response(), {...verification, budget:{...verification.budget, wakeAttemptsUsed:30}}, NOW);
  assert.equal(exhausted.mode,'stopped');
  assert.equal(exhausted.budget,null);
  const failed = planRemoteConnection(probe, response(), {...verification, budget:{...verification.budget, consecutiveFailures:3}}, NOW);
  assert.equal(failed.mode,'stopped');
  const missing = {...verification, budget:{...verification.budget}};
  delete missing.budget.acceptedAt;
  assert.throws(() => planRemoteConnection(probe,response(),missing,NOW),/operator budget/);
});
test('fresh connection probe keeps older original accepted work authority instead of requiring renewal', () => {
  const next = createConnectionProbe(probe.seat, probe.assignmentId, NOW + 5 * 60000, 'reprobe');
  const report = { ...response(), probeId: next.probeId };
  const verification = { ...verified([route('poll',60)], 'active', {wakeAttemptsUsed: 8}), probeId: next.probeId,
    routes: [{ ...route('poll',60), observedAt: new Date(NOW + 6 * 60000).toISOString() }] };
  const plan = planRemoteConnection(next, report, verification, NOW + 10 * 60000);
  assert.equal(plan.mode, 'poll');
  assert.equal(plan.authorizationWindow.acceptedAt, new Date(NOW).toISOString());
  assert.equal(plan.authorizationWindow.expiresAt, new Date(NOW + 3600_000).toISOString());
  assert.equal(plan.authorizationWindow.wakeAttemptsUsed, 8);
  assert.equal(plan.authorizationWindow.remainingWindowSeconds, 3000);
});
