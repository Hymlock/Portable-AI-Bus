const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
require('./helpers/require-fresh-dist')();
const {RewardAccounts}=require('../dist/reward-accounts');
const {MailboxStore}=require('../dist/mailbox');
const {ProjectSpecialists}=require('../dist/project-specialists');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const delay=()=>new Promise(r=>setTimeout(r,15));
async function fixture(t,legacySeat=false){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pab-rewards-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const bus=new MailboxStore(root);await bus.ensureInitialized(['lead','worker','reviewer','remote']);
 const reward=new RewardAccounts(root);if(legacySeat)await reward.configure({active:true,reviewers:'all-registered',accountKinds:['specialist','seat'],confirm:true});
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
 const f=await fixture(t,true);const p={id:'critic',name:'Critic',role:'Independent quality review',authority:'review-recommendation'};fs.writeFileSync(path.join(f.root,'profile.json'),JSON.stringify(p));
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
 const f=await fixture(t,true),input=await f.work('valid-rejection','remote');await f.reward.award(input);
 const a=await f.reward.show('seat:remote');assert.equal(a.validRejectionCount,1);assert.equal(a.acceptedRate,0);
 const next=await f.work('valid-hold','remote');await f.reward.award(next);assert.equal((await f.reward.show('seat:remote')).validHoldCount,1);
 const pending=await f.work('accepted','remote');const unverified=await f.bus.recordEvidence({agent:'reviewer',workId:pending.workId,subject:'unverified',statement:'reward:accepted: claim'});
 await assert.rejects(f.reward.award({...pending,evidenceId:unverified.id,disposition:'accepted'}),/current_verified/);
 await assert.rejects(f.reward.award({...next,reviewer:'remote'}),/invalid_award|independent/);
 await assert.rejects(f.reward.award({...pending,account:'seat:worker'}),/seat_work/);
 await assert.rejects(f.reward.award({...next,rubric:{...next.rubric,quality:21}}),/rubric_out/);
 const other=await fixture(t,true);await assert.rejects(other.reward.award(input),/work|evidence/);
});
test('superseded work refuses award and missing/tampered entry fails closed',async t=>{
 const f=await fixture(t,true),input=await f.work();
 const replacement=await f.bus.send({from:'lead',to:'worker',kind:'task',subject:'replacement',body:'updated',supersedes:input.workId});
 await assert.rejects(f.reward.award(input),/work_not_current/);
 const fresh=await f.work();await f.reward.award(fresh);
 const folder=path.join(f.root,'.ai-bus','runtime','reward-accounts'),name=fs.readdirSync(folder).find(x=>x.startsWith('entry-')),file=path.join(folder,name);
 const original=fs.readFileSync(file);const changed=JSON.parse(original);changed.event.reason='tampered';fs.writeFileSync(file,JSON.stringify(changed)+'\n');
 await assert.rejects(f.reward.list(),/integrity_failed/);
 fs.writeFileSync(file,original);fs.unlinkSync(file);await assert.rejects(f.reward.list(),/missing_entry_or_anchor/);
});
test('generic lifecycle transition unrelated to exact assignment cannot be awarded',async t=>{
 const f=await fixture(t,true),task=await f.bus.send({from:'lead',to:'worker',kind:'task',subject:'work',body:'specific'});
 const e=await f.bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'other',statement:'reward:accepted: independent claim'});
 await delay();const c=await f.bus.complete({scope:'step',actor:'lead',summary:'other',evidence:['#'+task.seq]});await f.bus.promoteEvidence({agent:'reviewer',id:e.id,kind:'lifecycle-transition',transition:c.id});
 await assert.rejects(f.reward.award({account:'seat:worker',reviewer:'reviewer',workId:task.seq,evidenceId:e.id,disposition:'accepted',rubric:{outcome:20,evidence:20,quality:10,efficiency:10},reason:'claim',confirm:true}),/lifecycle_evidence_not_bound/);
});
test('specialist settlement separates actual verified artifact proof from subjective review and creates identical review idempotently',async t=>{
 const f=await fixture(t),specialists=new ProjectSpecialists(f.root);
 const profile={id:'critic',name:'Critic',role:'Review quality',authority:'review-recommendation'};
 fs.writeFileSync(path.join(f.root,'profile.json'),JSON.stringify(profile));
 const rev=specialists.enroll('profile.json',hash(JSON.stringify(profile)),null,true);
 fs.writeFileSync(path.join(f.root,'artifact.txt'),'artifact');const artifactSha256=hash('artifact');
 const task=await f.bus.send({from:'reviewer',to:'worker',kind:'task',subject:'Review',body:'Review actual artifact'});
 const proof=await f.bus.recordEvidence({agent:'worker',workId:task.seq,subject:'artifact:artifact.txt',statement:'sha256:'+artifactSha256});
 await delay();await f.bus.promoteEvidence({agent:'reviewer',id:proof.id,kind:'artifact-digest'});
 const e=await f.bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'specialist:critic:artifact:sha256:'+artifactSha256+':revision:'+rev.sha256,statement:'review:relayed-ai:accept'});
 const input={account:'specialist:critic',reviewer:'reviewer',workId:task.seq,evidenceId:e.id,specialistRevision:rev.sha256,artifactProofId:proof.id,disposition:'accepted',rubric:{outcome:35,evidence:25,quality:18,efficiency:12},reason:'independent review of actual artifact',lesson:'Repeat the verified check and disclose untested areas.'};
 await f.reward.configure({active:true,reviewers:['reviewer'],confirm:true});
 await assert.rejects(f.reward.assess({...input,artifactProofId:undefined}),/separate_artifact_proof/);
 await assert.rejects(f.reward.assess({...input,artifactProofId:e.id}),/separate_artifact_proof/);
 await assert.rejects(f.reward.assess({...input,rubric:{...input.rubric,evidence:5}}),/substantial_specialist_evidence_required/);
 await assert.rejects(f.reward.assess({...input,lesson:undefined}),/constructive_specialist_feedback_required/);
 fs.writeFileSync(path.join(f.root,'artifact.txt'),'tampered');
 await assert.rejects(f.reward.assess(input),/artifact|digest/);
 fs.writeFileSync(path.join(f.root,'artifact.txt'),'artifact');
 assert.deepEqual(specialists.reviews('critic'),[]);
 const actual=await f.reward.assess(input);
 assert.equal(actual.entry.event.artifactProofId,proof.id);assert.equal(actual.entry.event.artifactSha256,artifactSha256);
 assert.equal(specialists.reviews('critic').length,1);
 assert.equal((await f.bus.listEvidence(task.seq)).find(x=>x.id===e.id).trust,'untrusted');
 await assert.rejects(f.reward.assess(input),/duplicate_reward/);
 const value=await require('../dist/reward-accounts').verifiedReputation(f.root,'critic');
 assert.equal(value.credits,90);assert.equal(value.assessed,1);assert.equal(value.accepted,1);assert.equal(value.qualityRate,90);assert.match(value.ledgerSha256,/^[a-f0-9]{64}$/);
 assert.equal(JSON.stringify(value).includes(e.id),false);assert.equal(JSON.stringify(value).includes(f.root),false);
 // A prior identical review can survive a blocked payout. The next authenticated
 // assessment must revalidate it and settle once without appending a duplicate.
 fs.writeFileSync(path.join(f.root,'artifact.txt'),'artifact two');const sha2=hash('artifact two');
 const task2=await f.bus.send({from:'reviewer',to:'worker',kind:'task',subject:'Review follow-up',body:'Review updated artifact'});
 const proof2=await f.bus.recordEvidence({agent:'worker',workId:task2.seq,subject:'artifact:artifact.txt',statement:'sha256:'+sha2});
 await delay();await f.bus.promoteEvidence({agent:'reviewer',id:proof2.id,kind:'artifact-digest'});
 const e2=await f.bus.recordEvidence({agent:'reviewer',workId:task2.seq,subject:'specialist:critic:artifact:sha256:'+sha2+':revision:'+rev.sha256,statement:'review:relayed-ai:accept'});
 await specialists.recordReview({id:'critic',revisionSha256:rev.sha256,artifactPath:'artifact.txt',artifactSha256:sha2,workId:task2.seq,evidenceId:e2.id,recordedBy:'reviewer',source:'relayed-ai',recommendation:'accept',confirm:true});
 fs.writeFileSync(path.join(f.root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[]}));
 const {HarnessServer}=require('../dist/harness');const server=new HarnessServer(f.root,{token:'owner-specialist',seatTokens:{lead:'lead-specialist',worker:'worker-specialist',reviewer:'reviewer-specialist',remote:'remote-specialist'},credentialsDir:path.join(f.root,'.credentials')});
 const endpoint=await server.start(0);
 try{
  const {reviewer,...payload}=input;
  const response=await fetch('http://127.0.0.1:'+endpoint.port+'/v1/tool',{method:'POST',headers:{authorization:'Bearer reviewer-specialist','content-type':'application/json'},body:JSON.stringify({requestId:'specialist-proof-second',name:'reward_assess',input:{...payload,workId:task2.seq,evidenceId:e2.id,artifactProofId:proof2.id}})});
  assert.equal(response.status,200);assert.equal((await response.json()).result.entry.event.artifactProofId,proof2.id);
 }finally{await server.stop();}
 assert.equal(specialists.reviews('critic').length,2);assert.equal((await f.reward.show('specialist:critic')).balance,180);
});
test('superseded evidence and non-current review disposition cannot earn points',async t=>{
 const f=await fixture(t,true),input=await f.work('accepted','worker','same-subject');
 const e=await f.bus.recordEvidence({agent:'reviewer',workId:input.workId,subject:'same-subject',statement:'reward:accepted: replacement'});
 await delay();const c=await f.bus.complete({scope:'step',actor:'worker',summary:'updated finding',evidence:['#'+input.workId]});
 await f.bus.promoteEvidence({agent:'reviewer',id:e.id,kind:'lifecycle-transition',transition:c.id});
 await assert.rejects(f.reward.award(input),/current_independent|current_verified/);
 await assert.rejects(f.reward.award({...input,evidenceId:e.id,disposition:'valid-hold'}),/seat_work_or_disposition/);
});
test('authenticated normal harness assessment auto-settles only under standing operator activation; replay, spoof, pause and default-off',async t=>{
 const f=await fixture(t),{HarnessServer}=require('../dist/harness');
 fs.writeFileSync(path.join(f.root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[]}));
 const server=new HarnessServer(f.root,{token:'owner-token',seatTokens:{lead:'lead-token',worker:'worker-token',reviewer:'reviewer-token',remote:'remote-token'},credentialsDir:path.join(f.root,'.credentials')});
 const endpoint=await server.start(0);t.after(()=>server.stop());
 let serial=0;
 async function tool(token,name,input,requestId='reward-case-'+(++serial)){
  const r=await fetch('http://127.0.0.1:'+endpoint.port+'/v1/tool',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({requestId,name,input})});
  return {status:r.status,body:await r.json()};
 }
 const first=await f.work(),{reviewer,confirm,...assessment}=first;
 assert.notEqual((await tool('reviewer-token','reward_assess',assessment)).status,200);
 assert.equal((await tool('reviewer-token','reward_configure',{active:true,reviewers:'all-registered',confirm:true})).status,403);
 const enabled=await tool('owner-token','reward_configure',{active:true,reviewers:['reviewer'],accountKinds:['specialist','seat'],confirm:true});
 assert.equal(enabled.status,200);const policyHash=enabled.body.result.sha256;
 assert.equal((await tool('worker-token','reward_assess',{...assessment,agent:'reviewer'})).status,403);
 assert.notEqual((await tool('worker-token','reward_assess',assessment)).status,200);
 assert.notEqual((await tool('owner-token','reward_assess',assessment)).status,200);
 const result=await tool('reviewer-token','reward_assess',assessment,'same-assessment');
 assert.equal(result.status,200);assert.equal(result.body.result.entry.event.policySha256,policyHash);
 const repeat=await tool('reviewer-token','reward_assess',assessment,'same-assessment');
 assert.equal(repeat.status,200);assert.equal(repeat.body.result.sha256,result.body.result.sha256);
 assert.notEqual((await tool('reviewer-token','reward_assess',assessment)).status,200);
 const status=await tool('reviewer-token','reward_status',{});
 assert.equal(status.status,200);assert.equal(status.body.result.accounts.find(x=>x.account==='seat:worker').balance,90);
 const second=await f.work();const {reviewer:_,confirm:__,...next}=second;
 assert.notEqual((await tool('owner-token','reward_configure',{active:false,confirm:true})).status,200);
 const paused=await tool('owner-token','reward_configure',{active:false,expectedPolicySha256:policyHash,confirm:true});
 assert.equal(paused.status,200);
 assert.notEqual((await tool('reviewer-token','reward_assess',next)).status,200);
 assert.equal((await f.reward.show('seat:worker')).balance,90);
 // Stop before fixture cleanup (registered earlier).
 await server.stop();
});
test('missing newest policy file cannot roll back a paused policy',async t=>{
 const f=await fixture(t),active=await f.reward.configure({active:true,reviewers:'all-registered',confirm:true});
 await f.reward.configure({active:false,expectedPolicySha256:active.sha256,confirm:true});
 const dir=path.join(f.root,'.ai-bus','runtime','reward-accounts'),name=fs.readdirSync(dir).find(x=>x.startsWith('policy-00002-'));
 fs.unlinkSync(path.join(dir,name));assert.throws(()=>f.reward.policyStatus(),/policy_missing/);
});
test('normal reward policy only exposes named specialists; general seats require separate deliberate owner scope and history is preserved',async t=>{
 const f=await fixture(t),input=await f.work();
 assert.deepEqual(await f.reward.list(),[]);
 assert.deepEqual(f.reward.policyStatus().policy.accountKinds,['specialist']);
 await assert.rejects(f.reward.award(input),/general_seat_rewards_not_enabled/);
 const enabled=await f.reward.configure({active:true,reviewers:'all-registered',confirm:true});
 assert.deepEqual(enabled.policy.accountKinds,['specialist']);
 const {confirm,...assessment}=input;
 await assert.rejects(f.reward.assess(assessment),/general_seat_rewards_not_enabled/);
 assert.deepEqual(await f.reward.list(),[]);
 const legacy=await f.reward.configure({active:true,accountKinds:['specialist','seat'],expectedPolicySha256:enabled.sha256,confirm:true});
 const actual=await f.reward.assess(assessment);assert.equal(actual.entry.event.points,90);
 assert.ok((await f.reward.list()).some(x=>x.account==='seat:worker'));
 await f.reward.configure({active:true,accountKinds:['specialist'],expectedPolicySha256:legacy.sha256,confirm:true});
 assert.deepEqual(await f.reward.list(),[]);
 assert.equal((await f.reward.show('seat:worker')).balance,90);
 await f.reward.correct({awardSha256:actual.sha256,reviewer:'lead',reason:'historical correction',confirm:true});
 assert.equal((await f.reward.show('seat:worker')).balance,0);
});
test('named specialist avoidable performance demerit under standing policy; independent proof, justified rejection/hold protected, feedback readable and correction/sync',async t=>{
 const f=await fixture(t),specialists=new ProjectSpecialists(f.root);
 const profile={id:'critic',name:'Critic',role:'Review quality',authority:'review-recommendation'};
 fs.writeFileSync(path.join(f.root,'profile.json'),JSON.stringify(profile));
 const rev=specialists.enroll('profile.json',hash(JSON.stringify(profile)),null,true);
 const reason='Missed a clearly specified continuity requirement despite available evidence.';
 const lesson='Compare the end frame against the approved next-shot start before accepting.';
 async function assignment(recommendation,points=10){
  const name='artifact-'+crypto.randomUUID()+'.txt',content='actual independently checked result '+name;
  fs.writeFileSync(path.join(f.root,name),content);const artifactSha256=hash(content);
  const task=await f.bus.send({from:'reviewer',to:'worker',kind:'task',subject:'Assess specialist work',body:'Inspect exact specialist result'});
  const proof=await f.bus.recordEvidence({agent:'worker',workId:task.seq,subject:'artifact:'+name,statement:'sha256:'+artifactSha256});
  await delay();await f.bus.promoteEvidence({agent:'reviewer',id:proof.id,kind:'artifact-digest'});
  const e=await f.bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'specialist:critic:artifact:sha256:'+artifactSha256+':revision:'+rev.sha256,statement:'review:relayed-ai:'+recommendation});
  const negative=await f.bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'specialist:critic:negative:artifact:sha256:'+artifactSha256+':revision:'+rev.sha256,statement:'demerit:avoidable:'+points+':'+hash(JSON.stringify([reason,lesson]))});
  return {account:'specialist:critic',reviewer:'reviewer',workId:task.seq,evidenceId:e.id,specialistRevision:rev.sha256,artifactProofId:proof.id,negativeEvidenceId:negative.id,demeritPoints:points,reason,lesson};
 }
 let policy=await f.reward.configure({active:true,reviewers:['reviewer'],confirm:true});
 const negative=await assignment('revise');
 await assert.rejects(f.reward.demerit(negative),/automatic_demerits_disabled/);
 policy=await f.reward.configure({active:true,demeritsEnabled:true,expectedPolicySha256:policy.sha256,confirm:true});
 const {negativeEvidenceId,demeritPoints,lesson:_,...positive}=await assignment('reject');
 await f.reward.assess({...positive,disposition:'valid-rejection',rubric:{outcome:30,evidence:25,quality:18,efficiency:12},lesson:'Keep stating scene continuity objections clearly.'});
 const hold=await assignment('hold');
 await assert.rejects(f.reward.demerit(hold),/specialist_review_evidence_not_bound/);
 const {negativeEvidenceId:__,demeritPoints:___,lesson:____,...positiveHold}=hold;
 await f.reward.assess({...positiveHold,disposition:'valid-hold',rubric:{outcome:30,evidence:25,quality:18,efficiency:12},lesson:'Keep the justified hold and rerun the missing check.'});
 await assert.rejects(f.reward.demerit({...negative,reviewer:'worker'}),/reviewer|independent/);
 await assert.rejects(f.reward.demerit({...negative,artifactProofId:negative.evidenceId}),/separate_artifact/);
 await assert.rejects(f.reward.demerit({...negative,lesson:'Different unbound lesson'}),/avoidable_failure/);
 await assert.rejects(f.reward.demerit({...negative,demeritPoints:26}),/invalid_demerit/);
 // Use actual harness seat authentication to settle negative feedback.
 fs.writeFileSync(path.join(f.root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[]}));
 const {HarnessServer}=require('../dist/harness');const server=new HarnessServer(f.root,{token:'owner-demerit',seatTokens:{lead:'lead-demerit',worker:'worker-demerit',reviewer:'reviewer-demerit',remote:'remote-demerit'},credentialsDir:path.join(f.root,'.credentials')});
 const endpoint=await server.start(0);
 const {reviewer,...payload}=negative;
 async function tool(token,name,input,requestId){const r=await fetch('http://127.0.0.1:'+endpoint.port+'/v1/tool',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({requestId,name,input})});return {status:r.status,body:await r.json()};}
 let record;
 try{
  assert.equal((await tool('worker-demerit','reward_demerit',{...payload,agent:'reviewer'},'spoof-negative')).status,403);
  const actual=await tool('reviewer-demerit','reward_demerit',payload,'negative-valid');
  assert.equal(actual.status,200);record=actual.body.result;assert.equal(record.entry.event.points,-10);
  const replay=await tool('reviewer-demerit','reward_demerit',payload,'negative-valid');assert.equal(replay.body.result.sha256,record.sha256);
  assert.notEqual((await tool('reviewer-demerit','reward_demerit',payload,'negative-duplicate')).status,200);
  const feedback=await tool('reviewer-demerit','reward_feedback',{account:'specialist:critic'},'negative-feedback');
  assert.equal(feedback.status,200);assert.equal(feedback.body.result.history[0].lesson,lesson);assert.equal(feedback.body.result.history[0].reason,reason);
  assert.ok(feedback.body.result.history.some(x=>x.type==='award'&&x.disposition==='valid-hold'));assert.ok(feedback.body.result.history.some(x=>x.lesson==='Keep stating scene continuity objections clearly.'));
  assert.notEqual((await tool('worker-demerit','reward_feedback',{account:'specialist:critic'},'forbidden-feedback')).status,200);
 }finally{await server.stop();}
 const current=await f.reward.show('specialist:critic');
 assert.equal(current.grossCredits,170);assert.equal(current.demerits,10);assert.equal(current.netScore,160);assert.equal(current.demeritCount,1);assert.equal(current.assessedCount,3);assert.equal(current.qualityRate,60);
 const linked=path.join(f.root,'.ai-bus','runtime','talent-links');fs.mkdirSync(linked);fs.writeFileSync(path.join(linked,'critic.json'),'fixture only');
 let synced;
 const injected=new RewardAccounts(f.root,{syncTalent:async(root,id)=>{assert.equal(fs.existsSync(path.join(root,'.ai-bus','runtime','reward-accounts','ledger.lock')),false);synced=await require('../dist/reward-accounts').verifiedReputation(root,id);return {status:'checked'};}});
 const correction=await injected.correct({awardSha256:record.sha256,reviewer:'lead',reason:'Independent correction after root cause clarified',confirm:true});
 assert.equal(correction.entry.event.points,10);assert.equal(correction.talentSync,'synced');assert.equal(synced.demerits,0);assert.equal(synced.credits,170);assert.equal(synced.grossCredits,170);assert.equal(synced.demeritCount,0);assert.equal(synced.assessed,2);assert.equal(JSON.stringify(synced).includes(lesson),false);
 assert.notEqual((await injected.feedback('specialist:critic')).history.find(x=>x.type==='demerit').reversed,false);
 await assert.rejects(f.reward.demerit(negative),/duplicate_reward/);
 const additional=await assignment('reject',5),debit=await injected.demerit(additional);assert.equal(debit.talentSync,'synced');assert.equal(synced.demerits,5);assert.equal(synced.credits,165);
});
