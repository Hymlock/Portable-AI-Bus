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
 const calls=[],shared=[];
 let active=true;
 const dispatcher={
  readActivationRouting:()=>{if(!active)throw Error('paused');return {activationId:'activation',project:'p',root:'fixture',remoteSeat:'duet',approvedAt:new Date(now).toISOString(),repoId:10,issueId:20,senders:['alice']};},
  validateDispatchTask:(_p,_sha,_id,sender,m)=>({assignmentSha256:assignment,seq:m.seq,project:'p',from:sender}),
  dispatchRelay:async req=>{calls.push(req);if(req.operation==='export')return {status:'exported'};if(req.operation==='discover')return {status:'discovered',candidates:[{commentId:99,kind:'progress'},{commentId:100,kind:'result'}],truncated:false};return {status:'imported',kind:req.commentId===99?'progress':'result'};}
 };
 await runRemoteHost(args,{dispatcher,now:()=>now,share:async(root,repoId,commentId)=>{shared.push([root,repoId,commentId]);return {status:'shared'};},call:async(o,name,input)=>{assert.equal(o.seat,'duet');assert.equal(name,'mailbox_inbox');assert.equal(input.all,false);return {result:{messages:rows}};},
 controller:(membership,a)=>({run:async opts=>{
  assert.equal(opts.seat,'duet');assert.equal(a.eventHealthy(),false);assert.equal(membership.pollMs,300000);
  assert.equal(await a.select(2),undefined);const r=await a.select(1);assert.equal(r.sender,'alice');
  const signal=new AbortController().signal;
  assert.equal(await a.export(r,signal),'outstanding');const comments=await a.discover(r,signal);assert.equal(comments[0].assignmentId,assignment);
  assert.equal(await a.import(r,99,signal),'outstanding');assert.equal(await a.import(r,100,signal),'result-received');
  active=false;assert.equal((await a.membership()).state,'paused');await assert.rejects(a.export(r,signal));
 }})});
 assert.equal(calls.length,4);for(const c of calls){assert.equal(c.expectedAssignmentSha256,assignment);assert.equal(c.sender,'alice');assert.equal(c.seq,1);assert.equal(c.activationSha256,hash);}
 assert.deepEqual(shared,[['fixture',10,100]]);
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
