const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {RewardAccounts}=require('../dist/reward-accounts');
const {MailboxStore}=require('../dist/mailbox');
const {ProjectSpecialists}=require('../dist/project-specialists');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const delay=()=>new Promise(r=>setTimeout(r,15));
async function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pab-rewards-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const bus=new MailboxStore(root);await bus.ensureInitialized(['lead','worker','reviewer','remote']);
 const reward=new RewardAccounts(root);
 async function work(disposition='accepted',owner='worker',subject='proof-'+Math.random()){
  const task=await bus.send({from:'lead',to:owner,kind:'task',subject:'work',body:'complete work'});
  const e=await bus.recordEvidence({agent:'reviewer',workId:task.seq,subject,statement:'reward:'+disposition+': independent review'});
  await delay();
  const complete=await bus.complete({scope:'step',actor:owner,summary:'specific result',evidence:['#'+task.seq]});
  await bus.promoteEvidence({agent:'reviewer',id:e.id,kind:'lifecycle-transition',transition:complete.id});
  return {account:'seat:'+owner,reviewer:'reviewer',workId:task.seq,evidenceId:e.id,disposition,rubric:{outcome:35,evidence:25,quality:18,efficiency:12},reason:'Independent reviewed work',confirm:true};
 }
 return {root,bus,reward,work};
}
test('zero accounts derive from roster and named specialist; verified award and correction append, no duplicate credit',async t=>{
 const f=await fixture(t);const p={id:'critic',name:'Critic',role:'Independent quality review',authority:'review-recommendation'};fs.writeFileSync(path.join(f.root,'profile.json'),JSON.stringify(p));
 new ProjectSpecialists(f.root).enroll('profile.json',hash(JSON.stringify(p)),null,true);
 const initial=await f.reward.list();assert.ok(initial.some(x=>x.account==='specialist:critic'&&x.balance===0));assert.ok(initial.some(x=>x.account==='seat:remote'&&x.balance===0));
 const input=await f.work(),award=await f.reward.award(input);
 assert.equal(award.entry.event.points,90);assert.equal((await f.reward.show('seat:worker')).qualityRate,90);
 await assert.rejects(f.reward.award(input),/duplicate_reward/);
 await assert.rejects(f.reward.correct({awardSha256:award.sha256,reviewer:'worker',reason:'self correction',confirm:true}),/invalid_or_duplicate/);
 await f.reward.correct({awardSha256:award.sha256,reviewer:'lead',reason:'independent correction',confirm:true});
 const account=await f.reward.show('seat:worker');assert.equal(account.balance,0);assert.equal(account.awardCount,0);assert.equal(account.corrections,1);assert.equal(account.history.length,2);
 await assert.rejects(f.reward.award(input),/duplicate_reward/);
});
test('valid rejection and hold are not mere volume; verified independent scoped evidence required',async t=>{
 const f=await fixture(t),input=await f.work('valid-rejection','remote');await f.reward.award(input);
 const a=await f.reward.show('seat:remote');assert.equal(a.validRejectionCount,1);assert.equal(a.acceptedRate,0);
 const next=await f.work('valid-hold','remote');await f.reward.award(next);assert.equal((await f.reward.show('seat:remote')).validHoldCount,1);
 const unverified=await f.bus.recordEvidence({agent:'reviewer',workId:next.workId,subject:'unverified',statement:'reward:accepted: claim'});
 await assert.rejects(f.reward.award({...next,evidenceId:unverified.id,disposition:'accepted'}),/current_verified/);
 await assert.rejects(f.reward.award({...next,reviewer:'remote'}),/invalid_award|independent/);
 await assert.rejects(f.reward.award({...next,account:'seat:worker'}),/seat_work/);
 await assert.rejects(f.reward.award({...next,rubric:{...next.rubric,quality:21}}),/rubric_out/);
 const other=await fixture(t);await assert.rejects(other.reward.award(input),/work|evidence/);
});
test('superseded work refuses award and missing/tampered entry fails closed',async t=>{
 const f=await fixture(t),input=await f.work();
 const replacement=await f.bus.send({from:'lead',to:'worker',kind:'task',subject:'replacement',body:'updated',supersedes:input.workId});
 await assert.rejects(f.reward.award(input),/work_not_current/);
 const fresh=await f.work();await f.reward.award(fresh);
 const folder=path.join(f.root,'.ai-bus','runtime','reward-accounts'),name=fs.readdirSync(folder).find(x=>x.startsWith('entry-')),file=path.join(folder,name);
 const original=fs.readFileSync(file);const changed=JSON.parse(original);changed.event.reason='tampered';fs.writeFileSync(file,JSON.stringify(changed)+'\n');
 await assert.rejects(f.reward.list(),/integrity_failed/);
 fs.writeFileSync(file,original);fs.unlinkSync(file);await assert.rejects(f.reward.list(),/missing_entry_or_anchor/);
});
test('generic lifecycle transition unrelated to exact assignment cannot be awarded',async t=>{
 const f=await fixture(t),task=await f.bus.send({from:'lead',to:'worker',kind:'task',subject:'work',body:'specific'});
 const e=await f.bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'other',statement:'reward:accepted: independent claim'});
 await delay();const c=await f.bus.complete({scope:'step',actor:'lead',summary:'other',evidence:['#'+task.seq]});await f.bus.promoteEvidence({agent:'reviewer',id:e.id,kind:'lifecycle-transition',transition:c.id});
 await assert.rejects(f.reward.award({account:'seat:worker',reviewer:'reviewer',workId:task.seq,evidenceId:e.id,disposition:'accepted',rubric:{outcome:20,evidence:20,quality:10,efficiency:10},reason:'claim',confirm:true}),/lifecycle_evidence_not_bound/);
});
test('named specialist award requires current identity revision and exact independently verified specialist review; export aggregate only',async t=>{
 const f=await fixture(t),specialists=new ProjectSpecialists(f.root);
 const profile={id:'critic',name:'Critic',role:'Review quality',authority:'review-recommendation'};
 fs.writeFileSync(path.join(f.root,'profile.json'),JSON.stringify(profile));
 const rev=specialists.enroll('profile.json',hash(JSON.stringify(profile)),null,true);
 fs.writeFileSync(path.join(f.root,'artifact.txt'),'artifact');const artifactSha256=hash('artifact');
 const task=await f.bus.send({from:'lead',to:'worker',kind:'task',subject:'Review',body:'Review actual artifact'});
 const e=await f.bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'specialist:critic:artifact:sha256:'+artifactSha256+':revision:'+rev.sha256,statement:'review:relayed-ai:accept'});
 await delay();const c=await f.bus.complete({scope:'step',actor:'worker',summary:'review complete',evidence:['#'+task.seq]});
 await f.bus.promoteEvidence({agent:'reviewer',id:e.id,kind:'lifecycle-transition',transition:c.id});
 const input={account:'specialist:critic',reviewer:'reviewer',workId:task.seq,evidenceId:e.id,specialistRevision:rev.sha256,disposition:'accepted',rubric:{outcome:35,evidence:25,quality:18,efficiency:12},reason:'independent review',confirm:true};
 await assert.rejects(f.reward.award(input),/specialist_review_evidence_not_bound/);
 await specialists.recordReview({id:'critic',revisionSha256:rev.sha256,artifactPath:'artifact.txt',artifactSha256,workId:task.seq,evidenceId:e.id,recordedBy:'reviewer',source:'relayed-ai',recommendation:'accept',confirm:true});
 await f.reward.award(input);
 const value=await require('../dist/reward-accounts').verifiedReputation(f.root,'critic');
 assert.equal(value.credits,90);assert.equal(value.assessed,1);assert.equal(value.accepted,1);assert.equal(value.qualityRate,90);assert.match(value.ledgerSha256,/^[a-f0-9]{64}$/);
 assert.equal(JSON.stringify(value).includes(e.id),false);assert.equal(JSON.stringify(value).includes(f.root),false);
});
test('superseded evidence and non-current review disposition cannot earn points',async t=>{
 const f=await fixture(t),input=await f.work('accepted','worker','same-subject');
 const e=await f.bus.recordEvidence({agent:'reviewer',workId:input.workId,subject:'same-subject',statement:'reward:accepted: replacement'});
 await delay();const c=await f.bus.complete({scope:'step',actor:'worker',summary:'updated finding',evidence:['#'+input.workId]});
 await f.bus.promoteEvidence({agent:'reviewer',id:e.id,kind:'lifecycle-transition',transition:c.id});
 await assert.rejects(f.reward.award(input),/current_verified/);
 await assert.rejects(f.reward.award({...input,evidenceId:e.id,disposition:'valid-hold'}),/seat_work_or_disposition/);
});
