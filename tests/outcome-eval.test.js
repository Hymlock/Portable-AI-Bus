const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const crypto = require('node:crypto');
const cp = require('node:child_process');
require('./helpers/require-fresh-dist')();
const { evaluateOutcomes } = require('../dist/outcome-eval');

const NOW = Date.parse('2026-12-24T19:00:00Z');
const iso = minutes => new Date(NOW - minutes * 60000).toISOString();
function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-eval-'));
  // Tests only remove their own freshly allocated fixture, never a passed root.
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const runtime = path.join(root, '.ai-bus','runtime');
  function write(name, value, raw = false) {
    const target = path.join(runtime, name);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target, raw ? value : JSON.stringify(value), 'utf8');
  }
  function message(seq, extra={}) {
    write('mailbox/inbox/'+String(seq).padStart(6,'0')+'-operator-to-dot.json', {
      schema:1, seq, round:seq, createdAt:iso(35), from:'operator', to:'dot', kind:'task',
      subject:'PRIVATE SUBJ', body:'PRIVATE BODY', read:false, ...extra
    });
  }
  function event(event, requestId, extra={}) {return {at:iso(35),event,principal:'seat:dot',requestId,tool:'mailbox_send',...extra};}
  function audit(events){write('harness/audit.ndjson',events.map(x=>JSON.stringify(x)).join('\n')+(events.length?'\n':''),true);}
  function request(requestId, extra={}) {
    write('harness/requests/'+crypto.createHash('sha256').update(JSON.stringify([requestId,extra.principal??'seat:dot'])).digest('hex')+'.json',{
      schemaVersion:1,requestId, principal:'seat:dot',tool:'mailbox_send',fingerprint:'PRIVATE FINGERPRINT',
      state:'in_progress', startedAt:iso(35), result:{token:'PRIVATE TOKEN'}, ...extra
    });
  }
  const state={
    schema:2,halted:false,agents:['dot','astra'],seq:10,
    goal:{statement:'PRIVATE GOAL',doneWhen:'PRIVATE CONDITION',setAt:iso(90),assignments:{dot:'PRIVATE ASSIGNMENT',astra:'PRIVATE ASSIGNMENT'}},
    baton:{holder:'dot',since:iso(35),reason:'PRIVATE REASON'},
    completions:[], ...overrides
  };
  write('mailbox/state.json',state);
  fs.mkdirSync(path.join(runtime,'mailbox/inbox'),{recursive:true});
  audit([]);
  return {root,runtime,write,message,event,audit,request,state,report:()=>evaluateOutcomes(root,{now:NOW})};
}
const codes = report => report.findings.map(x=>x.code);
test('deterministic outcome eval identifies stale current work and missing evidence', t => {
  const f=fixture(t,{completions:[
    {scope:'step',actor:'dot',at:iso(10),id:'private-step-id',summary:'PRIVATE SUMMARY',evidence:[]},
    {scope:'goal',actor:'operator',at:iso(8),id:'private-goal-id',summary:'PRIVATE SUMMARY',evidence:[]},
    {scope:'step',actor:'astra',at:iso(5),id:'verified-step-id',evidence:['PRIVATE RECEIPT']}
  ]});
  f.message(1,{createdAt:iso(120)}); // old goal backlog, not current
  f.message(2,{kind:'ack'});          // receipt is not work
  f.message(3,{supersededBy:4});
  f.message(4,{read:true,recoveryCheckpoints:[{seat:'astra',workId:4,status:'open',updatedAt:iso(35),note:'PRIVATE NOTE'}]});
  f.message(5,{parkedAt:iso(31)});
  f.message(6,{expiredAt:iso(30)});
  f.message(7,{createdAt:iso(50)});
  f.message(8,{createdAt:iso(45)});
  const report=f.report();
  assert.equal(report.coverage.complete,true);
  assert.deepEqual(codes(report),['COMPLETION_WITHOUT_EVIDENCE','COMPLETION_WITHOUT_EVIDENCE','CURRENT_ASSIGNMENT_BACKLOG','STALE_RECOVERY_CHECKPOINT']);
  const pending=report.findings.find(x=>x.code==='CURRENT_ASSIGNMENT_BACKLOG');
  assert.equal(pending.seq,7);
  assert.equal(pending.count,2);
  assert.equal(report.findings.filter(x=>x.severity==='error').length,1);
  assert.deepEqual(report,f.report());
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));
});
test('retriable queue full is not a duplicate, same ID under a different principal is independent',t=>{
  const f=fixture(t,{halted:true});
  f.audit([
    f.event('tool_start','legitimate'), f.event('tool_refused','legitimate',{code:'queue_full'}),
    f.event('tool_start','legitimate'), f.event('tool_complete','legitimate'),
    f.event('tool_start','legitimate',{principal:'seat:astra'}), f.event('tool_complete','legitimate',{principal:'seat:astra'}),
    f.event('tool_start','duplicated'), f.event('tool_start','duplicated'), f.event('tool_complete','duplicated'), f.event('tool_complete','duplicated'),
    f.event('tool_start','mismatch'),f.event('tool_complete','mismatch')
  ]);
  f.request('legitimate',{state:'completed'});
  f.request('mismatch');
  f.request('old-in-progress');
  f.request('old-failed',{state:'failed'});
  f.request('fresh',{startedAt:iso(2)});
  const report=f.report();
  assert.deepEqual(codes(report),['AGED_IN_PROGRESS_REQUEST','FAILED_REQUESTS','REPEATED_REQUEST_COMPLETION','REPEATED_REQUEST_START','REQUEST_RECEIPT_MISMATCH']);
  assert.ok(!JSON.stringify(report).includes('legitimate'));
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));
});
test('stall age and adverse outcomes are signals, not quota or process claims', t=>{
  const f=fixture(t,{halted:true});
  f.write('stalls/dot.json',{version:1,seat:'dot',started:5,resolved:4,
    open:[{id:'private-stall-one',startedAt:iso(30)}],
    recent:[{outcome:'timed-out',resolvedAt:iso(23)},{outcome:'abandoned',resolvedAt:iso(21)},
      {outcome:'exited',resolvedAt:iso(19)},{outcome:'returned',resolvedAt:iso(5)}]});
  const report=f.report();
  assert.deepEqual(codes(report),['RECURRING_PROVIDER_STALL','UNRESOLVED_PROVIDER_STALL']);
  assert.equal(report.findings[0].count,3);
});
test('halted or no current goal does not flag old mail, active fresh work not a stall', t=>{
  const f=fixture(t,{goal:null});
  f.message(1);
  assert.deepEqual(codes(f.report()),[]);
  f.write('mailbox/state.json',{...f.state,goal:{setAt:iso(60),assignments:{dot:'active'}},baton:{holder:'dot',since:iso(1)}});
  f.message(1,{createdAt:iso(2)});
  assert.deepEqual(codes(f.report()),[]);
  f.write('mailbox/state.json',{...f.state,halted:true});
  f.message(1);
  assert.deepEqual(codes(f.report()),[]);
});
test('malformed and partial audit record yields incomplete report, check exit nonzero',t=>{
  const f=fixture(t,{halted:true});
  f.write('harness/audit.ndjson','{"event":"malformed"}\n{"event":"partial"',true);
  const report=f.report();
  assert.equal(report.coverage.complete,false);
  assert.equal(report.findings.length,0);
  const proc=cp.spawnSync(process.execPath,[path.join(__dirname,'../dist/outcome-eval.js'),'--root',f.root,'--now',new Date(NOW).toISOString(),'--check'],{encoding:'utf8'});
  assert.equal(proc.status,2);
  assert.equal(JSON.parse(proc.stdout).coverage.complete,false);
});
test('actual mailbox state and ledger compatibility, no report artifacts or source changes', async t=>{
  const { MailboxStore }=require('../dist/mailbox');
  const { createStallLedger }=require('../dist/brain/stall-ledger');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pab-eval-livefixture-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new MailboxStore(root);
  await store.ensureInitialized(['dot','astra']);
  await store.setGoal({statement:'fixture goal',doneWhen:'fixture criteria',setBy:'dot'});
  const completion=await store.complete({actor:'dot',scope:'step',summary:'fixture claim'});
  const runtime=path.join(root,'.ai-bus','runtime');
  const auditPath=path.join(runtime,'harness','audit.ndjson');
  fs.mkdirSync(path.dirname(auditPath),{recursive:true}); fs.writeFileSync(auditPath,'');
  const led=createStallLedger({seat:'dot',filePath:path.join(runtime,'stalls','dot.json'),now:()=>Date.now()-60*60000});
  led.start({seat:'dot',source:'runner',thresholdMs:1});
  const snap=()=>{
    const out={};
    const walk=folder=>{for(const item of fs.readdirSync(folder,{withFileTypes:true})){
      const f=path.join(folder,item.name); if(item.isDirectory()) walk(f); else out[path.relative(root,f)]=crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    }};
    walk(runtime);return out;
  };
  const before=snap();
  const report=evaluateOutcomes(root,{now:Date.parse(completion.at)+60*60000});
  assert.equal(report.coverage.complete,true);
  assert.ok(codes(report).includes('COMPLETION_WITHOUT_EVIDENCE'));
  assert.ok(codes(report).includes('UNRESOLVED_PROVIDER_STALL'));
  assert.deepEqual(snap(),before);
});
test('invalid state collection members and timestamps make coverage incomplete instead of a false green', t => {
  const f = fixture(t, { agents: [{}], completions: [null], goal: { setAt: 'bad', assignments: {} },
    baton: { holder: 'dot', since: 'bad' } });
  const report = f.report();
  assert.equal(report.coverage.complete, false);
  assert.ok(report.coverage.limitations.some(x => x.includes('agents')));
  assert.ok(report.coverage.limitations.some(x => x.includes('completions')));
  assert.ok(report.coverage.limitations.some(x => x.includes('goal')));
  assert.ok(report.coverage.limitations.some(x => x.includes('baton')));
  const proc = cp.spawnSync(process.execPath, [path.join(__dirname,'../dist/outcome-eval.js'), '--root', f.root,
    '--now', new Date(NOW).toISOString(), '--check'], { encoding:'utf8' });
  assert.equal(proc.status, 2);
});

test('malformed checkpoint/stall/completion entries are not silently discarded', t => {
  const f = fixture(t, { completions: [{ scope: 'step', actor: 'dot', id: 'test', at: 'bad', evidence: [] }] });
  f.message(1, { recoveryCheckpoints: [null, { seat: 'dot', status: 'open', workId: 1, updatedAt: 'bad' }] });
  f.write('stalls/dot.json', { version: 1, seat: 'dot',
    open: [null, { id: 'open-one', startedAt: 'bad' }],
    recent: [{ outcome: 'timed-out', resolvedAt: 'bad' }, 'omitted'] });
  const report = f.report();
  assert.equal(report.coverage.complete, false);
  assert.ok(report.coverage.limitations.some(x => x.includes('checkpoints')));
  assert.ok(report.coverage.limitations.some(x => x.includes('stall')));
  assert.ok(report.coverage.limitations.some(x => x.includes('completion')));
});

test('JSON symlinks/non-regular records are disclosed as unread coverage instead of silently skipped', t => {
  const f = fixture(t, { halted: true });
  // Non-regular JSON path must be reported even on platforms without file-symlink permission.
  fs.mkdirSync(path.join(f.runtime, 'mailbox', 'inbox', 'not-a-file.json'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(),'pab-eval-link-'));
  t.after(() => fs.rmSync(outside,{recursive:true,force:true}));
  const target = path.join(outside, 'private.json');
  fs.writeFileSync(target, JSON.stringify({ body: 'PRIVATE OUTSIDE ROOT' }));
  try { fs.symlinkSync(target, path.join(f.runtime, 'mailbox', 'inbox', 'link.json'), 'file'); }
  catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
    // The non-regular path above still exercises the same limitation branch.
  }
  const report = f.report();
  assert.equal(report.coverage.complete, false);
  assert.ok(report.coverage.limitations.some(x => x.includes('non-regular')));
  assert.ok(!JSON.stringify(report).includes('PRIVATE OUTSIDE ROOT'));
});

test('an old hang stays a finding, failures are counted, and a paused bus is no clean report',t=>{
  const f=fixture(t);
  f.request('old-hang',{startedAt:iso(48*60)});
  for(const name of ['a','b','c'])f.request(name,{state:'failed',startedAt:iso(5)});
  f.write('stalls/dot.json',{version:1,seat:'dot',open:[{id:'s',source:'provider',seat:'dot',startedAt:iso(48*60),startedAtMs:NOW-48*3600000}],recent:[]});
  const codes=evaluateOutcomes(f.root,{now:NOW}).findings;
  for(const code of ['AGED_IN_PROGRESS_REQUEST','UNRESOLVED_PROVIDER_STALL'])assert.ok(codes.some(x=>x.code===code),code);
  assert.equal(codes.find(x=>x.code==='FAILED_REQUESTS').count,3);
  const paused=fixture(t,{halted:true}),report=evaluateOutcomes(paused.root,{now:NOW});
  assert.equal(report.coverage.complete,false);assert.match(report.coverage.limitations.join(),/the bus is paused/);
});
