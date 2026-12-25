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
 await c.onComment({repoId:1,issueId:2,commentId:11,assignmentId:'assignment-1'});
 await c.onComment({repoId:1,issueId:2,commentId:11,assignmentId:'assignment-1'});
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
 await c.onComment({repoId:1,issueId:2,commentId:11,assignmentId:'assignment-1'});f.add(2);await c.onMailbox(2);await c.onComment({repoId:1,issueId:2,commentId:12,assignmentId:'assignment-2'});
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

test('deferred exact comment persists through restart; retry bounded while other tasks continue',async t=>{
 const f=fixture(t);f.add(1);f.add(2);let paused=true;
 f.adapter.import=async(r,id)=>{f.calls.push(['import',r.seq,id]);return r.seq===1&&paused?'deferred':'result-received';};
 let c=f.open();await c.onMailbox(1);await c.onMailbox(2);
 await c.onComment({repoId:1,issueId:2,commentId:11,assignmentId:'assignment-1'});
 await c.onComment({repoId:1,issueId:2,commentId:12,assignmentId:'assignment-2'});
 assert.equal(await c.onMailbox(1),'outstanding');assert.equal(await c.onMailbox(2),'result-received');
 await c.onComment({repoId:1,issueId:2,commentId:11,assignmentId:'assignment-1'});
 assert.equal(f.calls.filter(x=>x[0]==='import'&&x[1]===1).length,1,'event replay cannot bypass retry budget');
 await f.close();c=f.open();paused=false;f.advance(60000);await c.tick();
 assert.equal(await c.onMailbox(1),'result-received');
 await c.onComment({repoId:1,issueId:2,commentId:11,assignmentId:'assignment-1'});
 assert.deepEqual(f.calls.filter(x=>x[0]==='import'),[['import',1,11],['import',2,12],['import',1,11]]);
 f.add(3);await c.onMailbox(3);paused=true;f.adapter.import=async()=> 'deferred';
 await c.onComment({repoId:1,issueId:2,commentId:13,assignmentId:'assignment-3'});
 f.advance(300001);await c.tick();assert.equal(await c.onMailbox(3),'held');
});
test('fallback discovery is bound to exact receipt; repeated discovered result deduplicates during bounded drain',async t=>{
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

test('transient discovery failure does not kill host; persisted backoff lets another task and eventual response progress',async t=>{
 const f=fixture(t);f.health(false);f.add(1);f.add(2);f.add(3);
 let tries=0;
 f.adapter.discover=async r=>{f.calls.push(['poll',r.seq]);if(r.seq===1&&++tries===1)throw Error('relay_discovery_transient_token_revoked');return [{repoId:1,issueId:2,commentId:r.seq+10}];};
 let c=f.open();await c.onMailbox(1);await c.onMailbox(2);await c.tick();
 assert.equal(await c.onMailbox(2),'completed');assert.equal(await c.onMailbox(1),'outstanding');
 await f.close();c=f.open();await c.onMailbox(3);await c.tick();
 assert.equal(await c.onMailbox(3),'completed');assert.equal(tries,1);
 f.advance(10000);assert.equal(await c.onHint({repoId:1,issueId:2,commentId:11}),false);assert.equal(tries,1);
 f.advance(50000);await c.tick();assert.equal(await c.onMailbox(1),'completed');assert.equal(tries,2);
});

test('definitive discovery refusal and exhausted transient budget hold only affected assignments, not future mailbox work',async t=>{
 const f=fixture(t);f.health(false);f.add(1);f.add(2);f.add(3);f.add(4);
 f.adapter.discover=async r=>{f.calls.push(['poll',r.seq]);if(r.seq===1)throw Error('relay_child_github_discover_comments_http_403_token_revoked');if(r.seq===2)throw Error('relay_child_github_discover_comments_http_503_token_revoked');if(r.seq===3)throw Error('app_token_or_relay_failed_check_token_expiry');return [{repoId:1,issueId:2,commentId:r.seq+10}];};
 const c=f.open();for(let i=1;i<=3;i++)await c.onMailbox(i);await c.tick();
 assert.equal(await c.onMailbox(1),'held');assert.equal(await c.onMailbox(2),'outstanding');assert.equal(await c.onMailbox(3),'held');
 f.advance(60000);await c.tick();assert.equal(await c.onMailbox(2),'held');await c.onMailbox(4);await c.tick();assert.equal(await c.onMailbox(4),'completed');
 f.advance(60000);await c.tick();assert.equal(f.calls.filter(x=>x[0]==='poll'&&x[1]===1).length,1);assert.equal(f.calls.filter(x=>x[0]==='poll'&&x[1]===2).length,2);
});

test('run initial timer discovery failure is contained and watch can continue',async t=>{
 const f=fixture(t);f.health(false);f.add(1);f.add(2);const c=f.open();await c.onMailbox(1);
 f.adapter.discover=async r=>{if(r.seq===1)throw Error('github_http_503');return [{repoId:1,issueId:2,commentId:r.seq+10}];};
 c.watch=async()=>{await new Promise(r=>setTimeout(r,20));assert.equal(await c.onMailbox(2),'outstanding');await c.tick();assert.equal(await c.onMailbox(2),'completed');};
 await c.run({root:f.membership.root,seat:f.membership.seat});
});

test('event hint uses the same durable discovery isolation, preserving transient hint and continuing other work',async t=>{
 const f=fixture(t);f.health(false);f.add(1);f.add(2);f.add(3);f.add(4);let tries=0;
 f.adapter.discover=async r=>{f.calls.push(['poll',r.seq]);if(r.seq===1&&++tries===1)throw Error('relay_discovery_transient_token_revoked');if(r.seq===2)throw Error('app_token_or_relay_failed_check_token_expiry');return [{repoId:1,issueId:2,commentId:r.seq+10}];};
 let c=f.open();for(let i=1;i<=3;i++)await c.onMailbox(i);
 assert.equal(await c.onHint({repoId:1,issueId:2,commentId:11}),false,'transient hint remains queued');
 assert.equal(await c.onMailbox(1),'outstanding');assert.equal(await c.onMailbox(2),'held');assert.equal(await c.onMailbox(3),'completed');
 assert.equal(await c.onHint({repoId:1,issueId:2,commentId:11}),false);assert.equal(tries,1);
 await f.close();c=f.open();await c.onMailbox(4);await c.tick();assert.equal(await c.onMailbox(4),'completed');assert.equal(tries,1);
 f.advance(60000);assert.equal(await c.onHint({repoId:1,issueId:2,commentId:11}),true);assert.equal(await c.onMailbox(1),'completed');assert.equal(tries,2);
 assert.equal(f.calls.filter(x=>x[0]==='poll'&&x[1]===2).length,1,'definitive failure not retried');
});

test('run hint callback keeps watching after scoped discovery and import holds',async t=>{
 const f=fixture(t);f.health(true);f.add(1);f.add(2);f.adapter.discover=async r=>{if(r.seq===1)throw Error('github_http_503');return [{repoId:1,issueId:2,commentId:r.seq+10}];};
 const c=f.open();await c.onMailbox(1);await c.onMailbox(2);let callback;
 c.watch=async()=>{assert.equal(await callback({repoId:1,issueId:2,commentId:11}),false);assert.equal(await c.onMailbox(1),'outstanding');assert.equal(await c.onMailbox(2),'completed');};
 await c.run({root:f.membership.root,seat:f.membership.seat},undefined,async receive=>{callback=receive;return ()=>{};});
 const g=fixture(t);g.health(true);g.add(1);g.add(2);g.adapter.discover=async r=>[{repoId:1,issueId:2,commentId:r.seq+10}];g.adapter.import=async r=>{if(r.seq===1)throw Error('uncertain-import');return 'completed';};const d=g.open();await d.onMailbox(1);
 d.watch=async()=>{await callback({repoId:1,issueId:2,commentId:11});assert.equal(await d.onMailbox(1),'held');await d.onMailbox(2);await callback({repoId:1,issueId:2,commentId:12});assert.equal(await d.onMailbox(2),'completed');};
 await d.run({root:g.membership.root,seat:g.membership.seat},undefined,async receive=>{callback=receive;return ()=>{};});
});

test('blocked and multiple results drain across same batch and restart; exact completion after fixed window',async t=>{
 const f=fixture(t);f.health(false);f.add(1);
 let page=0;f.adapter.discover=async r=>{assert.equal(r.seq,1);page++;return (page===1?[11,12,13]:[12,14]).map(commentId=>({repoId:1,issueId:2,commentId}));};
 f.adapter.import=async(r,id)=>{f.calls.push(['import',r.seq,id]);return id===11?'blocked':'result-shared';};
 f.adapter.complete=async r=>{assert.equal(r.sharedResultCommentId,12);assert.deepEqual(r.matchedCommentIds,[11,12,13,14]);f.calls.push(['complete',r.seq]);return 'acknowledged';};
 let c=f.open();await c.onMailbox(1);await c.tick();
 assert.equal(await c.onMailbox(1),'result-received');
 assert.deepEqual(f.calls,[['export',1,'local'],['import',1,11],['import',1,12],['import',1,13]]);
 await f.close();c=f.open();f.advance(60000);await c.tick();
 assert.deepEqual(f.calls.slice(-1),[['import',1,14]]);
 assert.equal(await c.onMailbox(1),'result-received');
 f.advance(240001);await c.tick();assert.equal(await c.onMailbox(1),'completed');
 assert.deepEqual(f.calls.slice(-1),[['complete',1]]);
 await c.onComment({repoId:1,issueId:2,commentId:15,assignmentId:'assignment-1'});await c.tick();assert.deepEqual(f.calls.slice(-1),[['complete',1]]);
 const dir=path.join(f.membership.root,'.ai-bus','runtime','remote-host'),receipt=fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}-[a-f0-9]{64}\.json$/.test(n)).map(n=>JSON.parse(fs.readFileSync(path.join(dir,n),'utf8')))[0];
 assert.equal(receipt.completionAck,'acknowledged');assert.equal(receipt.responseWindowUntil,receipt.acceptedAt+f.membership.windowMs);
});
test('failed import holds only its exact assignment; unscoped event never imports raw ID, expiry preserves others',async t=>{
 const f=fixture(t);f.health(false);f.add(1);f.add(2);let scans=0;
 f.adapter.discover=async r=>{scans++;return [{repoId:1,issueId:2,commentId:r.seq+10}];};
 f.adapter.import=async(r,id)=>{f.calls.push(['import',r.seq,id]);if(r.seq===1)throw Error('uncertain');return 'result-received';};
 let c=f.open();await c.onMailbox(1);await c.onMailbox(2);
 await c.onComment({repoId:1,issueId:2,commentId:999}); // discovery, never raw import
 assert.equal(scans,2);assert.equal(await c.onMailbox(1),'held');assert.equal(await c.onMailbox(2),'result-received');
 assert.deepEqual(f.calls,[['export',1,'local'],['export',2,'local'],['import',1,11],['import',2,12]]);
 await f.close();c=f.open();f.advance(60000);await c.tick();assert.equal(await c.onMailbox(1),'held');assert.equal(await c.onMailbox(2),'result-received');
 f.setState('paused');await c.onComment({repoId:1,issueId:2,commentId:13,assignmentId:'assignment-2'});assert.equal(f.calls.length,4);
});

test('legacy terminal receipt without response window is not reopened',async t=>{
 const f=fixture(t);f.health(false);f.add(1);let c=f.open();await c.onMailbox(1);await f.close();
 const dir=path.join(f.membership.root,'.ai-bus','runtime','remote-host'),file=path.join(dir,fs.readdirSync(dir).find(n=>/^[a-f0-9]{64}-[a-f0-9]{64}\.json$/.test(n)));
 const r=JSON.parse(fs.readFileSync(file,'utf8'));r.state='result-received';r.commentIds=[11];r.matchedCommentIds=[11];delete r.responseWindowUntil;fs.writeFileSync(file,JSON.stringify(r));
 c=f.open();await c.tick();await c.onComment({repoId:1,issueId:2,commentId:12,assignmentId:'assignment-1'});
 assert.equal(await c.onMailbox(1),'result-received');assert.deepEqual(f.calls,[['export',1,'local']]);
});

test('attention deduplicates exact verified notices, defers local wake, clears only accepted task and stopped operator key',async t=>{
 const {remoteAttentionLines,clearRemoteAttention}=require('../dist/remote-host-controller');
 const f=fixture(t);f.health(false);f.add(1,'alice');f.add(2,'bob');
 let permitted=false,answer=false;const notifications=[];
 f.adapter.current=async r=>r.seq!==3;
 f.adapter.discover=async r=>({candidates:answer&&r.seq===1?[{repoId:1,issueId:2,commentId:19}]:[],attention:[{commentId:r.seq+20,reason:r.seq===1?'edited':'import_held'}]});
 f.adapter.canNotify=async()=>permitted;
 f.adapter.notify=async n=>{notifications.push(n);if(n.seq===2)throw Error('unknown local outcome');};
 f.adapter.import=async()=> 'result-shared';
 const c=f.open();await c.onMailbox(1);await c.onMailbox(2);await c.tick();
 let lines=remoteAttentionLines(f.membership.root);assert.ok(lines.some(l=>l.includes('task 1 for alice - edited')));
 assert.ok(lines.some(l=>l.includes('task 2 for bob - import_held')));assert.equal(notifications.length,0);
 const file=path.join(f.membership.root,'.ai-bus','runtime','remote-attention.json');
 let d=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(d.rows.length,2);
 assert.throws(()=>clearRemoteAttention(f.membership.root,d.rows[0].key),/EEXIST/);
 permitted=true;f.advance(60000);await c.tick();assert.equal(notifications.length,2);
 await c.tick();assert.equal(notifications.filter(n=>n.reason==='edited'||n.reason==='import_held').length,2);
 answer=true;await c.onComment({repoId:1,issueId:2,commentId:19,assignmentId:'assignment-1'});
 lines=remoteAttentionLines(f.membership.root);assert.ok(!lines.some(l=>l.includes('alice - edited')));assert.ok(lines.some(l=>l.includes('bob - import_held')));
 f.add(3,'carol');await c.onMailbox(3);await c.tick();
 assert.ok(remoteAttentionLines(f.membership.root).some(l=>l.includes('carol - assignment_not_current')));
 f.advance(300001);await c.tick();
 assert.ok(remoteAttentionLines(f.membership.root).some(l=>l.includes('bob - expired')));
 d=JSON.parse(fs.readFileSync(file,'utf8'));const key=d.rows.find(n=>n.sender==='bob'&&n.reason==='import_held').key;
 await f.close();assert.equal(clearRemoteAttention(f.membership.root,key).status,'cleared');
 assert.ok(!remoteAttentionLines(f.membership.root).some(l=>l.includes('bob - import_held')));
 assert.ok(remoteAttentionLines(f.membership.root).some(l=>l.includes('bob - expired')));
});
