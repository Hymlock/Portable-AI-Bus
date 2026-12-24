const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
require('./helpers/require-fresh-dist')();
const {RemoteHostController}=require('../dist/remote-host-controller');
function fixture(t){
 let now=1700000000000;
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pab-host-')));
 const membership={schemaVersion:1,approvalDigest:'a'.repeat(64),state:'active',root,seat:'remote',repoId:1,issueId:2,acceptedAt:now,windowMs:300000,maxPolls:2,pollMs:60000,includeExisting:false};
 let healthy=true, current={...membership};
 const calls=[];
 const assignments=new Map();
 const add=(seq,sender='local',createdAt=now)=>assignments.set(seq,{id:'assignment-'+seq,seq,digest:'b'.repeat(64),sender,createdAt});
 const adapter={membership:()=>current,now:()=>now,eventHealthy:()=>healthy,select:async seq=>assignments.get(seq),export:async r=>{calls.push(['export',r.seq,r.sender]);return 'outstanding';},import:async(r,id)=>{calls.push(['import',r.seq,id]);return id===r.seq+10?'completed':'ignored';},discover:async r=>{calls.push(['poll',r.seq]);return [];}};
 let controller;
 const open=()=>controller=new RemoteHostController(membership,adapter);
 t.after(async()=>{if(controller)await controller.close();fs.rmSync(root,{recursive:true,force:true});});
 return {membership,adapter,calls,add,open,close:async()=>{await controller.close();controller=undefined;},advance:ms=>now+=ms,health:x=>healthy=x,setState:x=>current={...current,state:x},scopeChange:()=>current={...current,approvalDigest:'c'.repeat(64)}};
}
test('single standing membership handles multiple authenticated senders; idle/event healthy never polls',async t=>{
 const f=fixture(t),c=f.open();await c.tick();assert.deepEqual(f.calls,[]);
 f.add(1,'alice');f.add(2,'bob');
 await c.onMailbox(1);await c.onMailbox(2);await c.onMailbox(1);await c.tick();
 await c.onComment({repoId:99,issueId:2,commentId:11});
 await c.onComment({repoId:1,issueId:2,commentId:11});
 await c.onComment({repoId:1,issueId:2,commentId:11});
 assert.deepEqual(f.calls,[['export',1,'alice'],['export',2,'bob'],['import',1,11]]);
});
test('provider polling fallback only outstanding, bounded and persists restart',async t=>{
 const f=fixture(t);f.health(false);f.add(1);let c=f.open();
 await c.tick();await c.onMailbox(1);await c.tick();await c.tick();
 await f.close();c=f.open();await c.tick();f.advance(60000);await c.tick();f.advance(60000);await c.tick();
 assert.deepEqual(f.calls,[['export',1,'local'],['poll',1],['poll',1]]);
 f.advance(200000);await c.tick();f.add(2);await c.onMailbox(2);await c.tick();
 assert.deepEqual(f.calls.slice(-2),[['export',2,'local'],['poll',2]]);
});
test('expiry is per assignment rather than standing membership',async t=>{
 const f=fixture(t),c=f.open();f.add(1);await c.onMailbox(1);f.advance(300001);
 await c.onComment({repoId:1,issueId:2,commentId:11});f.add(2);await c.onMailbox(2);await c.onComment({repoId:1,issueId:2,commentId:12});
 assert.deepEqual(f.calls,[['export',1,'local'],['export',2,'local'],['import',2,12]]);
});
test('pause, changed approval digest, old mail and duplicate controller refuse',async t=>{
 const f=fixture(t),c=f.open();f.add(1,'local',f.membership.acceptedAt-1);f.add(2);
 assert.equal(await c.onMailbox(1),'ineligible');
 assert.throws(()=>new RemoteHostController(f.membership,f.adapter),/EEXIST/);
 f.setState('paused');assert.equal(await c.onMailbox(2),'stopped');assert.deepEqual(f.calls,[]);
 await f.close();f.setState('active');const d=f.open();f.scopeChange();assert.equal(await d.onMailbox(2),'stopped');
});
test('ambiguous export remains reserved on disk; no repeat after restart',async t=>{
 const f=fixture(t);f.add(1);let calls=0;
 f.adapter.export=async()=>{calls++;throw new Error('ambiguous');};
 let c=f.open();await assert.rejects(c.onMailbox(1),/ambiguous/);
 await f.close();c=f.open();assert.equal(await c.onMailbox(1),'reserved');assert.equal(calls,1);
});

test('hard interruption after import reservation holds exact assignment on restart',async t=>{
 const f=fixture(t);f.add(1);f.add(2);let c=f.open();await c.onMailbox(1);await c.onMailbox(2);await f.close();
 const dir=path.join(f.membership.root,'.ai-bus','runtime','remote-host');
 const receipts=fs.readdirSync(dir).filter(x=>/^[a-f0-9]{64}-[a-f0-9]{64}\.json$/.test(x));
 const file=receipts.map(x=>path.join(dir,x)).find(x=>JSON.parse(fs.readFileSync(x,'utf8')).seq===1);
 assert.ok(file);const r=JSON.parse(fs.readFileSync(file,'utf8'));r.commentIds.push(11);r.pendingCommentId=11;
 fs.writeFileSync(file,JSON.stringify(r)); // simulated power loss immediately before import outcome receipt
 c=f.open();assert.equal(await c.onMailbox(1),'held');
 await c.onComment({repoId:1,issueId:2,commentId:11,assignmentId:'assignment-1'});
 await c.onComment({repoId:1,issueId:2,commentId:12,assignmentId:'assignment-2'});
 assert.deepEqual(f.calls,[['export',1,'local'],['export',2,'local'],['import',2,12]]);
});

test('fallback discovery is bound to the exact outstanding receipt; result received stops only that receipt',async t=>{
 const f=fixture(t);f.health(false);f.add(1,'alice');f.add(2,'bob');
 f.adapter.discover=async r=>r.seq===2?[{repoId:1,issueId:2,commentId:12}]:[];
 f.adapter.import=async(r,commentId)=>{f.calls.push(['import',r.seq,commentId]);assert.equal(r.seq,2);return 'result-received';};
 const c=f.open();await c.onMailbox(1);await c.onMailbox(2);await c.tick();
 assert.equal(await c.onMailbox(2),'result-received');
 f.advance(60000);await c.tick();assert.deepEqual(f.calls,[['export',1,'alice'],['export',2,'bob'],['import',2,12]]);
});

test('untrusted hint accelerates verified discovery, not raw import; shares durable poll budget',async t=>{
 const f=fixture(t);f.health(false);f.add(1);f.add(2);
 f.adapter.discover=async r=>{f.calls.push(['poll',r.seq]);return r.seq===2?[{repoId:1,issueId:2,commentId:12}]:[];};
 const c=f.open();await c.onMailbox(1);await c.onMailbox(2);
 assert.equal(await c.onHint({repoId:999,issueId:2,commentId:12}),true);
 assert.equal(await c.onHint({repoId:1,issueId:2,commentId:999}),true);
 assert.deepEqual(f.calls,[['export',1,'local'],['export',2,'local'],['poll',1],['poll',2],['import',2,12]]);
 assert.equal(await c.onHint({repoId:1,issueId:2,commentId:12}),true); // verified replay, no extra poll
 assert.equal(await c.onHint({repoId:1,issueId:2,commentId:998}),false); // rate limit
 await f.close();const d=f.open();f.advance(10000);
 assert.equal(await d.onHint({repoId:1,issueId:2,commentId:998}),true);
 f.advance(60000);await d.tick(); // still bounded; prior hint attempts persisted
 assert.deepEqual(f.calls.slice(-2),[['import',2,12],['poll',1]]);
});

test('metadata spool is pinned and bounded; local watcher consumes only valid ID hints; optional failure leaves fallback',async t=>{
 const {queueRemoteHint,subscribeRemoteHints}=require('../dist/remote-host-controller');
 const f=fixture(t),m=f.membership,signal=new AbortController(),seen=[];
 assert.throws(()=>queueRemoteHint(m,{repoId:9,issueId:2,commentId:12}),/outside/);
 assert.throws(()=>queueRemoteHint(m,{repoId:1,issueId:2,commentId:12,body:'forbidden'}),/outside/);
 const hint={repoId:1,issueId:2,commentId:12};
 assert.equal(queueRemoteHint(m,hint),true);assert.equal(queueRemoteHint(m,hint),false);
 const stop=await subscribeRemoteHints(m,async c=>{seen.push(c);return true;},signal.signal);t.after(stop);
 for(let i=0;i<40&&!seen.length;i++)await new Promise(r=>setTimeout(r,25));
 assert.deepEqual(seen,[hint]);
 const other={...hint,commentId:13};queueRemoteHint(m,other);
 for(let i=0;i<100&&seen.length<2;i++)await new Promise(r=>setTimeout(r,25));
 assert.deepEqual(seen,[hint,other]);
 signal.abort();await new Promise(r=>setTimeout(r,25));
 const root=path.join(m.root,'.ai-bus','runtime','remote-hints');
 const dir=path.join(root,fs.readdirSync(root)[0]);
 assert.equal(fs.readdirSync(dir).filter(n=>n.endsWith('.json')).length,0);
 const unavailable={...m,root:path.join(m.root,'absent')};
 const closed=await subscribeRemoteHints(unavailable,async()=>{throw Error('must not call');},new AbortController().signal);closed();
});
