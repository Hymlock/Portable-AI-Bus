const test=require('node:test');
const assert=require('node:assert/strict');
require('./helpers/require-fresh-dist')();
const {parseHostArgs,runRemoteHost}=require('../dist/remote-host-cli');
const hash='a'.repeat(64),assignment='b'.repeat(64),now=1700000000000;
const args={manifestPath:'owner.json',activationSha256:hash};
test('CLI requires single pinned activation digest; no arbitrary knobs or operation injection',()=>{
 assert.deepEqual(parseHostArgs(['run','--activation-sha256',hash,'--manifest','owner.json']),args);
 for(const bad of [['run','--manifest','owner.json'],['run','--manifest','owner.json','--activation-sha256','bad'],['run','--manifest','owner.json','--manifest','duplicate'],['run','--manifest','owner.json','--activation-sha256',hash,'--poll-ms','1']])assert.throws(()=>parseHostArgs(bad));
});
test('host adapter re-reads authenticated exact task, exports only approved sender and routes verified replies correctly',async()=>{
 const rows=[{seq:1,from:'alice',createdAt:new Date(now).toISOString()},{seq:2,from:'unapproved',createdAt:new Date(now).toISOString()}];
 const calls=[],shared=[],acknowledged=[];
 let active=true;
 const dispatcher={
  readActivationRouting:()=>{if(!active)throw Error('paused');return {activationId:'activation',project:'p',root:'fixture',remoteSeat:'duet',approvedAt:new Date(now).toISOString(),repoId:10,issueId:20,senders:['alice']};},
  validateDispatchTask:(_p,_sha,_id,sender,m)=>({assignmentSha256:assignment,seq:m.seq,project:'p',from:sender}),
  dispatchRelay:async req=>{calls.push(req);if(req.operation==='export')return {status:'exported'};if(req.operation==='discover')return {status:'discovered',candidates:[{commentId:99,kind:'progress'},{commentId:100,kind:'result'},{commentId:101,kind:'result'}],truncated:false};return {status:'imported',kind:req.commentId===99?'progress':'result',commentId:req.commentId,mailSeq:101};}
 };
 await runRemoteHost(args,{dispatcher,now:()=>now,share:async(root,repoId,commentId)=>{shared.push([root,repoId,commentId]);return {status:'shared',commentId,mailSeq:101,requester:'alice'};},call:async(o,name,input,requestId)=>{assert.equal(o.seat,'duet');if(name==='mailbox_read'){acknowledged.push([input,requestId]);return {result:{messages:[rows[0]]}};}if(name==='mailbox_status')return {result:{brief:true,halted:false,agents:['duet','alice'],unread:{alice:0},queue:{unread:{alice:0},maxUnreadPerSeat:200}}};assert.equal(name,'mailbox_inbox');assert.equal(input.all,false);return {result:{messages:rows}};},
 controller:(membership,a)=>({run:async opts=>{
  assert.equal(opts.seat,'duet');assert.equal(a.eventHealthy(),false);assert.equal(membership.pollMs,300000);
  assert.equal(await a.select(2),undefined);const r=await a.select(1);assert.equal(r.sender,'alice');
  const signal=new AbortController().signal;
  assert.equal(await a.export(r,signal),'outstanding');const comments=await a.discover(r,signal);assert.equal(comments[0].assignmentId,assignment);
  assert.equal(await a.import(r,99,signal),'outstanding');assert.equal(await a.import(r,100,signal),'result-shared');assert.equal(await a.import(r,101,signal),'result-shared');
  assert.equal(acknowledged.length,0);assert.equal(await a.complete({...r,matchedCommentIds:[99,100,101],sharedResultCommentId:100},signal),'acknowledged');
  active=false;assert.equal((await a.membership()).state,'paused');await assert.rejects(a.export(r,signal));
 }})});
 assert.equal(calls.length,5);for(const c of calls){assert.equal(c.expectedAssignmentSha256,assignment);assert.equal(c.sender,'alice');assert.equal(c.seq,1);assert.equal(c.activationSha256,hash);}
 assert.deepEqual(shared,[['fixture',10,100],['fixture',10,101]]);assert.equal(acknowledged.length,1);assert.deepEqual(acknowledged[0][0],{agent:'duet',seqs:[1]});assert.match(acknowledged[0][1],/^terminal-ack-[a-f0-9]{64}$/);
});

test('event callback requires exact pinned metadata and writes no raw payload',async t=>{
 const {submitEventHint}=require('../dist/remote-host-cli');const fs=require('fs'),os=require('os'),path=require('path');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pab-hint-cli-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dispatcher={readActivationRouting:(manifest,digest)=>{assert.equal(manifest,'owner.json');assert.equal(digest,hash);return {activationId:'activation',project:'p',root,remoteSeat:'duet',approvedAt:new Date(now).toISOString(),repoId:10,issueId:20,senders:['alice']};}};
 const a=['hint','--manifest','owner.json','--activation-sha256',hash,'--repo-id','10','--issue-id','20','--comment-id','42'];
 assert.equal(submitEventHint(a,{dispatcher}).status,'queued');assert.equal(submitEventHint(a,{dispatcher}).status,'already-queued');
 assert.throws(()=>submitEventHint([...a.slice(0,-1),'42.5'],{dispatcher}),/invalid_hint_id/);
 assert.throws(()=>submitEventHint([...a.slice(0,-3),'99','--comment-id','43'],{dispatcher}),/outside_approved_route/);
 const dir=path.join(root,'.ai-bus','runtime','remote-hints');const p=path.join(dir,fs.readdirSync(dir)[0],'hint-42.json');assert.deepEqual(JSON.parse(fs.readFileSync(p,'utf8')),{repoId:10,issueId:20,commentId:42});
});

test('only published terminal result acknowledges exact unread task; failures and ambiguity leave it for reconciliation',async()=>{
 for(const mode of ['already-shared','blocked','progress','ack','share-error','inactive','share-mismatch','paused','changed-task','already-read','ack-error','import-error']){
  let active=true,digest=assignment,reads=0,imports=0,shares=0;const acks=[];
  const original={seq:7,from:'alice',createdAt:new Date(now).toISOString()};
  const dispatcher={readActivationRouting:()=>{if(!active)throw Error('paused');return {activationId:'activation',project:'p',root:'fixture',remoteSeat:'duet',approvedAt:new Date(now).toISOString(),repoId:10,issueId:20,senders:['alice']};},validateDispatchTask:(_p,_sha,_id,sender,m)=>({assignmentSha256:digest,seq:m.seq,project:'p',from:sender}),dispatchRelay:async()=>{imports++;if(mode==='import-error')throw Error('uncertain');return {status:'imported',commentId:71,mailSeq:81,kind:['blocked','ack','progress'].includes(mode)?mode:'result'};}};
  await runRemoteHost(args,{dispatcher,now:()=>now,share:async()=>{shares++;if(mode==='share-error')throw Error('failed');if(mode==='paused')active=false;if(mode==='changed-task')digest='c'.repeat(64);return {status:mode==='inactive'?'inactive':mode==='already-shared'?'already-shared':'shared',commentId:mode==='share-mismatch'?72:71,mailSeq:81,requester:'alice'};},call:async(_o,name,input,requestId)=>{if(name==='mailbox_inbox'){reads++;return {result:{messages:mode==='already-read'&&reads>1?[]:[original]}};}if(name==='mailbox_status')return {result:{brief:true,halted:false,agents:['duet','alice'],unread:{alice:0},queue:{unread:{alice:0},maxUnreadPerSeat:200}}};assert.equal(name,'mailbox_read');acks.push({input,requestId});if(mode==='ack-error')throw Error('uncertain receipt');return {result:{messages:[original]}};},controller:(_m,a)=>({run:async()=>{
    const r=await a.select(7);const signal=new AbortController().signal;
    if(mode==='import-error'){await assert.rejects(a.import(r,71,signal));return;}
    const state=await a.import(r,71,signal);
    const sharedResult=!['blocked','ack','progress','share-error','inactive','share-mismatch'].includes(mode);
    assert.equal(state,mode==='blocked'?'blocked':['ack','progress'].includes(mode)?'outstanding':sharedResult?'result-shared':'result-received');
    assert.equal(acks.length,0,'no early read');
    if(state==='result-shared')await a.complete({...r,matchedCommentIds:[71],sharedResultCommentId:71},signal);
  }})});
  assert.equal(imports,1);assert.equal(shares,['ack','progress','import-error'].includes(mode)?0:1);
  assert.equal(acks.length,['already-shared','ack-error'].includes(mode)?1:0,mode);
  if(acks.length)assert.deepEqual(acks[0].input,{agent:'duet',seqs:[7]});
 }
});

test('host preflight defers exact recipient and accepts only exact verified deferred child',async()=>{
 let halted=true,unread=0,attempts=0,reason='queue_full',comment=71;
 const original={seq:7,from:'alice',createdAt:new Date(now).toISOString()};
 const dispatcher={readActivationRouting:()=>({activationId:'activation',project:'p',root:'fixture',remoteSeat:'duet',approvedAt:new Date(now).toISOString(),repoId:10,issueId:20,senders:['alice']}),validateDispatchTask:()=>({assignmentSha256:assignment,seq:7,project:'p',from:'alice'}),dispatchRelay:async()=>{attempts++;return {status:'deferred',commentId:comment,reason};}};
 await runRemoteHost(args,{dispatcher,now:()=>now,call:async(_o,name)=>{
   if(name==='mailbox_inbox')return {result:{messages:[original]}};
   assert.equal(name,'mailbox_status');return {result:{brief:true,halted,agents:['duet','alice'],unread:{alice:unread},queue:{unread:{alice:unread},maxUnreadPerSeat:1}}};
 },controller:(_m,a)=>({run:async()=>{
   const r=await a.select(7),signal=new AbortController().signal;
   assert.equal(await a.import(r,71,signal),'deferred');assert.equal(attempts,0);
   halted=false;unread=1;assert.equal(await a.import(r,71,signal),'deferred');assert.equal(attempts,0);
   unread=0;assert.equal(await a.import(r,71,signal),'deferred');assert.equal(attempts,1);
   comment=72;await assert.rejects(a.import(r,71,signal),/invalid_deferred_receipt/);
   comment=71;reason='raw failure';await assert.rejects(a.import(r,71,signal),/invalid_deferred_receipt/);
 }})});
});

test('attention adapter routes exact metadata and only one scoped informational notice when allowed',async()=>{
 let halted=true,unread=0,missing=false;const calls=[];
 const original={seq:7,from:'alice',createdAt:new Date(now).toISOString()};
 const dispatcher={readActivationRouting:()=>({activationId:'activation',project:'p',root:'fixture',remoteSeat:'duet',approvedAt:new Date(now).toISOString(),repoId:10,issueId:20,senders:['alice']}),validateDispatchTask:()=>({assignmentSha256:assignment,seq:7,project:'p',from:'alice'}),dispatchRelay:async()=>({status:'discovered',assignment,candidates:[],heldCommentIds:[71],rejected:[{commentId:72,reason:'edited'}],truncated:false})};
 await runRemoteHost(args,{dispatcher,now:()=>now,call:async(_o,name,input,id)=>{
   if(name==='mailbox_inbox')return {result:{messages:missing?[]:[original]}};
   if(name==='mailbox_status')return {result:{brief:true,halted,agents:['duet','alice'],unread:{alice:unread},queue:{unread:{alice:unread},maxUnreadPerSeat:1}}};
   assert.equal(name,'mailbox_send');calls.push({input,id});return {result:{seq:8}};
 },controller:(_m,a)=>({run:async()=>{
   const r=await a.select(7),signal=new AbortController().signal;assert.equal(await a.current(r),true);
   const d=await a.discover(r,signal);assert.deepEqual(d.attention,[{commentId:71,reason:'import_held'},{commentId:72,reason:'edited'}]);
   const n={key:'f'.repeat(64),sender:'alice',seq:7,reason:'edited',commentId:72};
   assert.equal(await a.canNotify(n),false);await a.notify(n);assert.equal(calls.length,0);
   halted=false;unread=1;assert.equal(await a.canNotify(n),false);await a.notify(n);assert.equal(calls.length,0);
   unread=0;assert.equal(await a.canNotify(n),true);await a.notify(n);
   assert.equal(calls.length,1);assert.deepEqual(calls[0].input,{from:'duet',to:'alice',kind:'note',preserveBaton:true,subject:'REMOTE-HELD task 7',body:'Local remote attention: edited comment 72. Inspect the local receipt; no external content attached.'});
   assert.equal(calls[0].id,'remote-attention:'+n.key);
   await assert.rejects(a.notify({...n,sender:'other'}),/attention_outside_scope/);
   missing=true;assert.equal(await a.current(r),false);
 }})});
});

test('the sender of a task outside the approval is told once, without the text of the task',async()=>{
 let halted=true,code='task_outside_approved_activation_policy',kind='task',broken=false,race=false;const failed=new Set(),again=[];const sent=[];
 const row=seq=>({seq,kind,from:'alice',createdAt:new Date(now).toISOString(),subject:'private subject',body:'private body'});
 const dispatcher={readActivationRouting:()=>({activationId:'activation',project:'p',root:'fixture',remoteSeat:'duet',approvedAt:new Date(now).toISOString(),repoId:10,issueId:20,senders:['alice']}),
  validateDispatchTask:()=>{throw Error(code);}};
 await runRemoteHost(args,{dispatcher,now:()=>now,later:run=>again.push(run),call:async(_o,name,input,id)=>{
   if(name==='mailbox_inbox')return {result:{messages:[row(input.afterSeq+1)]}};
   if(name==='mailbox_status')return {result:{brief:true,halted,agents:['duet','alice'],unread:{alice:0},queue:{unread:{alice:0},maxUnreadPerSeat:1}}};
   if(broken)throw Error('no connection');
   if(failed.has(id))throw Object.assign(Error('Harness request failed (409 recorded_failure): the bus is halted'),{code:'recorded_failure'});
   if(race){failed.add(id);throw Error('the bus is halted');}
   sent.push({name,input,id});return {result:{seq:99}};
 },controller:(_m,a)=>({run:async()=>{
   assert.equal(await a.select(7),undefined);assert.equal(sent.length,0,'a paused bus gets no note');
   assert.equal(again.length,1,'it is tried again later');
   halted=false;broken=true;assert.equal(await a.select(7),undefined);broken=false;
   // Paused exactly between the look and the note: that id has failed for good, the next one goes through.
   race=true;await a.select(7);race=false;assert.equal(sent.length,0);assert.equal(again.length,1,'one later look for each task');
   again.at(-1)();await new Promise(resolve=>setTimeout(resolve,50));
   assert.equal(await a.select(7),undefined);assert.equal(await a.select(7),undefined);
   assert.equal(sent.length,1);assert.equal(sent[0].name,'mailbox_send');
   assert.equal(sent[0].input.to,'alice');assert.equal(sent[0].input.kind,'note');assert.equal(sent[0].input.preserveBaton,true);
   assert.match(sent[0].input.body,/not in the owner's approval/);assert.doesNotMatch(JSON.stringify(sent),/private/);
   code='activation_disabled_expired_or_not_yet_valid';await a.select(8);
   code='task_outside_approved_activation_policy';kind='note';await a.select(9);
   assert.equal(sent.length,1,'a passing trouble or a plain note is no refused task');
 }})});
});
