const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
require('./helpers/require-fresh-dist')();
const {TalentDirectory}=require('../dist/talent-directory'),{MailboxStore}=require('../dist/mailbox'),{RewardAccounts}=require('../dist/reward-accounts'),{SpecialistJobs}=require('../dist/specialist-jobs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
async function fixture(t,reviewers,useHome=false){
 const tmp=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'specialist-job-')));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:30}));
 const root=path.join(tmp,'project');fs.mkdirSync(root);
 if(useHome){
  const originalHome=process.env.HOME,originalProfile=process.env.USERPROFILE;
  process.env.HOME=tmp;process.env.USERPROFILE=tmp;
  t.after(()=>{if(originalHome===undefined)delete process.env.HOME;else process.env.HOME=originalHome;if(originalProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=originalProfile;});
 }
 const talent=useHome?new TalentDirectory():new TalentDirectory(path.join(tmp,'catalog'));
 if(useHome)assert.equal(talent.directory,path.join(tmp,'.portable-ai-bus','talent-v1'));
 const bytes=JSON.stringify({schemaVersion:1,id:'cinema-critic',name:'Cinema Critic',role:'cinema',skills:['continuity']});
 const file=path.join(tmp,'template.json');fs.writeFileSync(file,bytes);talent.enroll(file,hash(bytes),true);
 const bus=new MailboxStore(root);await bus.ensureInitialized(['lead','host','reviewer']);
 const rewards=new RewardAccounts(root);if(reviewers)await rewards.configure({active:reviewers!=='off',reviewers:reviewers==='off'?'all-registered':reviewers,confirm:true});
 const jobs=new SpecialistJobs(root,talent),hire={id:'job-a',talentId:'cinema-critic',profileId:'critic',issuer:'lead',host:'host',localReviewers:['lead','reviewer'],role:'Check continuity against current approved scene.',confirm:true};
 const content='fixture output';fs.writeFileSync(path.join(root,'clip.txt'),content);
 const report={id:'job-a',reviewer:'reviewer',disposition:'accepted',rubric:{outcome:35,evidence:25,quality:18,efficiency:12},reason:'Checked actual continuity.',lesson:'Repeat frame boundary checks.'};
 return {root,bus,rewards,jobs,hire,report,talent,artifactSha:hash(content)};
}
test('hire is idempotent; selected independent reviewer not issuer settles exact artifact once',async t=>{
 const f=await fixture(t,['reviewer']);const first=await f.jobs.hire(f.hire);assert.equal(first.status,'hired');assert.equal((await f.jobs.hire(f.hire)).workId,first.workId);
 const hand=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);assert.equal(hand.reviewer,'reviewer');assert.equal((await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha)).reviewRequest,hand.reviewRequest);
 await assert.rejects(f.jobs.review({...f.report,reviewer:'host'}),/independent_reviewer/);
 const settled=await f.jobs.review(f.report);assert.equal(settled.status,'settled');assert.equal((await f.rewards.show('specialist:critic')).balance,90);
 assert.equal((await f.jobs.review(f.report)).status,'already-settled');
});
test('no approved independent reviewer: keep pending, do not reward',async t=>{
 const f=await fixture(t,['host']);await f.jobs.hire(f.hire);const a=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);assert.equal(a.status,'pending-independent-reviewer');assert.equal((await f.rewards.show('specialist:critic')).balance,0);
});
test('booking remains off, owner prompt persisted, changed file refused',async t=>{
 const f=await fixture(t,'off');const a=await f.jobs.hire(f.hire);assert.equal(a.bookingStatus,'explicit-credits-off-preserved');assert.equal(f.rewards.policyStatus().policy.active,false);
 const hand=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);fs.writeFileSync(path.join(f.root,'clip.txt'),'changed');
 await assert.rejects(f.jobs.review({...f.report,reviewer:hand.reviewer}),/artifact_changed/);assert.equal((await f.rewards.show('specialist:critic')).balance,0);
 fs.writeFileSync(path.join(f.root,'clip.txt'),'fixture output');assert.equal((await f.jobs.review({...f.report,reviewer:hand.reviewer})).status,'review-recorded-booking-off');assert.equal(f.rewards.policyStatus().policy.active,false);
});

test('first owner hire provisions credits and demerits once; existing explicit demerit off preserved',async t=>{
 const f=await fixture(t);const a=await f.jobs.hire(f.hire);const p=f.rewards.policyStatus();assert.equal(p.policy.active,true);assert.equal(p.policy.demeritsEnabled,true);assert.deepEqual(p.policy.accountKinds,['specialist']);assert.deepEqual(p.policy.hireOrigin,{jobId:'job-a',talentId:'cinema-critic'});assert.equal((await f.jobs.hire(f.hire)).policySha256,p.sha256);
 const g=await fixture(t,['reviewer']);const prev=g.rewards.policyStatus();const b=await g.jobs.hire(g.hire);assert.equal(b.bookingStatus,'explicit-demerits-off-preserved');assert.equal(g.rewards.policyStatus().sha256,prev.sha256);
});

test('seat cannot hire or activate unset reward policy through authenticated harness',async t=>{
 const f=await fixture(t);fs.writeFileSync(path.join(f.root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[]}));
 const {HarnessServer}=require('../dist/harness');const server=new HarnessServer(f.root,{token:'owner-test',seatTokens:{lead:'lead-test',host:'host-test',reviewer:'reviewer-test'},credentialsDir:path.join(f.root,'.credentials')});
 const endpoint=await server.start(0);
 try{
  const r=await fetch('http://127.0.0.1:'+endpoint.port+'/v1/tool',{method:'POST',headers:{authorization:'Bearer host-test','content-type':'application/json'},body:JSON.stringify({requestId:'hire-denied-fixture',name:'specialist_job_hire',input:f.hire})});
  assert.equal(r.status,403);assert.equal(f.rewards.policyStatus().sha256,null);
 }finally{await server.stop();}
});
test('separate explicit avoidable-failure review settles existing demerit gate, no fabricated penalty',async t=>{
 const f=await fixture(t);await f.jobs.hire(f.hire);const d=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);
 const r=await f.jobs.review({...f.report,reviewer:d.reviewer,disposition:'needs-improvement',demeritPoints:5,reason:'Found an avoidable boundary error.',lesson:'Compare start and end frame.'});
 assert.equal(r.result.entry.event.type,'demerit');assert.equal(r.result.entry.event.points,-5);
});

test('second job same specialist creates pinned new revision; first remains payable; preserves baton and revocation',async t=>{
 const f=await fixture(t,['reviewer']);const initial=(await f.bus.snapshot()).baton;
 const first=await f.jobs.hire(f.hire);assert.deepEqual((await f.bus.snapshot()).baton,initial);
 const d=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);
 f.talent.revokeProjectLink(f.root,'critic',true);
 const second=await f.jobs.hire({...f.hire,id:'job-b',role:'Inspect timing on next scene.'});
 assert.notEqual(first.revision,second.revision);assert.equal(second.talentLinkStatus,'revoked-preserved');
 assert.equal((await f.jobs.review(f.report)).status,'settled');assert.equal((await f.rewards.show('specialist:critic')).balance,90);
});
test('unclassified and custom configured remote seat never receive artifact; live known local reviewer preferred',async t=>{
 const f=await fixture(t);await f.bus.registerAgents(['stranger','cloud-artist']);
 const folder=path.join(f.root,'.ai-bus','runtime','shared-relay-results');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'policy.json'),JSON.stringify({remoteSeat:'cloud-artist'}));
 await f.jobs.hire({...f.hire,localReviewers:['lead','reviewer','cloud-artist']});
 const d=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha,['stranger','cloud-artist','reviewer']);
 assert.equal(d.reviewer,'reviewer');assert.equal(d.reviewerKnownAwake,true);
 assert.equal((await f.bus.read('cloud-artist',true)).length,0);assert.equal((await f.bus.read('stranger',true)).length,0);
});
test('operator replacement revokes first unanswered reviewer; new reviewer settles on pinned evidence',async t=>{
 const f=await fixture(t);await f.jobs.hire(f.hire);let d=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);
 assert.equal(d.reviewer,'lead');assert.equal(d.reviewerKnownAwake,false);
 await assert.rejects(f.jobs.reassign('job-a','reviewer',false),/operator_reassignment_required/);
 d=await f.jobs.reassign('job-a','reviewer',true,['reviewer']);assert.equal(d.reviewerKnownAwake,true);
 await assert.rejects(f.jobs.review({...f.report,reviewer:'lead'}),/only_selected_independent_reviewer/);
 assert.equal((await f.jobs.review(f.report)).status,'settled');await assert.rejects(f.jobs.reassign('job-a','lead',true),/review_already_answered/);
});

test('hand-enrolled linked account may be hired with new role, balance and revoked link retained',async t=>{
 const f=await fixture(t,['reviewer']);const {ProjectSpecialists}=require('../dist/project-specialists');
 const specialists=new ProjectSpecialists(f.root);
 const original=specialists.enrollMemoryless({id:'critic',name:'Cinema Critic',role:'Original project review role.',authority:'review-recommendation'},true);
 const work=await f.bus.send({from:'reviewer',to:'host',kind:'task',subject:'Manual work',body:'Review the original fixture.'});
 const proof=await f.bus.recordEvidence({agent:'host',workId:work.seq,subject:'artifact:clip.txt',statement:'sha256:'+f.artifactSha});
 await new Promise(r=>setTimeout(r,10));
 await f.bus.promoteEvidence({agent:'reviewer',id:proof.id,kind:'artifact-digest'});
 const e=await f.bus.recordEvidence({agent:'reviewer',workId:work.seq,subject:'specialist:critic:artifact:sha256:'+f.artifactSha+':revision:'+original.sha256,statement:'review:relayed-ai:accept'});
 await f.rewards.assess({account:'specialist:critic',reviewer:'reviewer',workId:work.seq,evidenceId:e.id,specialistRevision:original.sha256,artifactProofId:proof.id,disposition:'accepted',rubric:f.report.rubric,reason:f.report.reason,lesson:f.report.lesson});
 assert.equal((await f.rewards.show('specialist:critic')).balance,90);
 await f.talent.linkProject('cinema-critic',f.root,'critic',true);
 const first=await f.jobs.hire(f.hire);assert.notEqual(first.revision,original.sha256);assert.equal(first.talentLinkStatus,'already-linked');
 assert.equal((await f.rewards.show('specialist:critic')).balance,90);
 f.talent.revokeProjectLink(f.root,'critic',true);
 const second=await f.jobs.hire({...f.hire,id:'job-b',role:'Next scene timing review.'});
 assert.equal(second.talentLinkStatus,'revoked-preserved');assert.equal((await f.rewards.show('specialist:critic')).balance,90);
});
test('unlinked roles and reserved IDs refuse; linked memory/restart snapshot retained without disk reread',async t=>{
 const f=await fixture(t);const {ProjectSpecialists}=require('../dist/project-specialists');const specialists=new ProjectSpecialists(f.root);
 specialists.enrollMemoryless({id:'critic',name:'Cinema Critic',role:'Original hand-enrolled role.',authority:'review-recommendation'},true);
 await assert.rejects(f.jobs.hire(f.hire),/existing_specialist_profile_conflict/);
 await assert.rejects(f.jobs.hire({...f.hire,id:'work-1'}),/invalid_job_id/);
 const memory='original approved private snapshot';fs.writeFileSync(path.join(f.root,'memory.txt'),memory);
 const raw=JSON.stringify({id:'memory-critic',name:'Cinema Critic',role:'Protected existing role.',authority:'review-recommendation',restartTemplate:'Use original context.',memory:{path:'memory.txt',sha256:hash(memory)}});
 fs.writeFileSync(path.join(f.root,'profile.json'),raw);specialists.enroll('profile.json',hash(raw),null,true);
 await f.talent.linkProject('cinema-critic',f.root,'memory-critic',true);
 fs.writeFileSync(path.join(f.root,'memory.txt'),'changed on disk - not approved');
 const job=await f.jobs.hire({...f.hire,id:'job-memory',profileId:'memory-critic'});
 const snap=specialists.rehydrate('memory-critic',job.revision);assert.equal(snap.restartTemplate,'Use original context.');assert.equal(snap.memory,memory);
 assert.deepEqual(specialists.show('memory-critic').memory,{path:'memory.txt',sha256:hash(memory)});
 const mail=await f.bus.show(job.workId);assert.ok(!mail.body.includes(memory)&&!mail.body.includes('Use original context.')&&!mail.body.includes('memory.txt'));
});

test('interrupted hire with exact profile but no earlier job or link reuses revision; private context never bypasses identity',async t=>{
 const f=await fixture(t);const {ProjectSpecialists}=require('../dist/project-specialists'),specialists=new ProjectSpecialists(f.root);
 const profile={id:'critic',name:'Cinema Critic',role:f.hire.role+'\nTalent skills: continuity. Owner-curated guidance only, no privileges.',authority:'review-recommendation'};
 const first=specialists.enrollMemoryless(profile,true);
 assert.equal(f.talent.projectLinkMatches(f.hire.talentId,f.root,'critic'),false);
 const hired=await f.jobs.hire(f.hire);assert.equal(hired.revision,first.sha256);assert.equal(specialists.show('critic').record.revision,1);
 const other={...profile,id:'private-critic',restartTemplate:'Protected private restart context.'};
 const raw=JSON.stringify(other);fs.writeFileSync(path.join(f.root,'private-profile.json'),raw);
 const privateRevision=specialists.enroll('private-profile.json',hash(raw),null,true);
 await assert.rejects(f.jobs.hire({...f.hire,id:'job-private',profileId:'private-critic'}),/existing_specialist_profile_conflict/);
 assert.equal(specialists.show('private-critic').sha256,privateRevision.sha256);
 assert.equal(f.talent.projectLinkMatches(f.hire.talentId,f.root,'private-critic'),false);
});

test('shared exact-case seat names: dotted authenticated reviewer actually settles; case collision atomic',async t=>{
 const f=await fixture(t);await f.bus.registerAgents(['helper.2','Ada']);
 const before=await f.bus.snapshot();
 await assert.rejects(f.bus.ensureInitialized([...before.agents,'ada']),/Case-only seat collision/);
 await assert.rejects(f.bus.registerAgents(['x'.repeat(65)]),/Invalid seat name/);
 assert.deepEqual(await f.bus.snapshot(),before);
 const {ProjectSpecialists}=require('../dist/project-specialists'),profiles=new ProjectSpecialists(f.root);
 assert.throws(()=>profiles.enrollMemoryless({id:'helper.2',name:'Wrong ID',role:'Review',authority:'review-recommendation'},true));
 const revision=profiles.enrollMemoryless({id:'critic',name:'Cinema Critic',role:'Review exact artifact',authority:'review-recommendation'},true);
 await f.rewards.configure({active:true,reviewers:['helper.2'],confirm:true});
 const job=await f.bus.send({from:'helper.2',to:'host',kind:'task',subject:'Fixture review',body:'Actual artifact review'});
 const proof=await f.bus.recordEvidence({agent:'host',workId:job.seq,subject:'artifact:clip.txt',statement:'sha256:'+f.artifactSha});
 await new Promise(r=>setTimeout(r,10));await f.bus.promoteEvidence({agent:'helper.2',id:proof.id,kind:'artifact-digest'});
 const e=await f.bus.recordEvidence({agent:'helper.2',workId:job.seq,subject:'specialist:critic:artifact:sha256:'+f.artifactSha+':revision:'+revision.sha256,statement:'review:relayed-ai:accept'});
 fs.writeFileSync(path.join(f.root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[]}));
 const {HarnessServer}=require('../dist/harness'),server=new HarnessServer(f.root,{token:'owner-test',seatTokens:{'helper.2':'helper-test'},credentialsDir:path.join(f.root,'.credentials')});
 const endpoint=await server.start(0);
 try{
  const r=await fetch('http://127.0.0.1:'+endpoint.port+'/v1/tool',{method:'POST',headers:{authorization:'Bearer helper-test','content-type':'application/json'},body:JSON.stringify({requestId:'dotted-helper-settlement',name:'reward_assess',input:{account:'specialist:critic',workId:job.seq,evidenceId:e.id,specialistRevision:revision.sha256,artifactProofId:proof.id,disposition:'accepted',rubric:f.report.rubric,reason:f.report.reason,lesson:f.report.lesson}})});
  const result=await r.json();assert.equal(r.status,200,JSON.stringify(result));assert.equal(result.result.entry.event.reviewer,'helper.2');
 }finally{await server.stop();}
 assert.equal(profiles.reviews('critic')[0].recordedBy,'helper.2');assert.equal((await f.rewards.show('specialist:critic')).balance,90);
});

test('shared independence excludes every indexed maker, including former maker, across review/reward/correction',async t=>{
 const f=await fixture(t);await f.bus.registerAgents(['former-maker']);
 const job=await f.jobs.hire({...f.hire,localReviewers:['lead','reviewer','former-maker']});
 // A synthetic historic assignment/index models actual immutable work provenance;
 // no stand-in command or producer action is invented by this fixture.
 const former=await f.bus.send({from:'lead',to:'former-maker',kind:'task',subject:'Earlier task fixture',body:'Earlier assignment'});
 const dir=path.join(f.root,'.ai-bus','runtime','specialist-jobs');
 fs.writeFileSync(path.join(dir,'work-'+former.seq+'.job.json'),JSON.stringify({id:'job-a'}));
 const d=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha,['former-maker','reviewer']);
 assert.equal(d.reviewer,'reviewer');
 assert.deepEqual(new Set(await f.bus.reviewMakerSeats(job.workId)),new Set(['host','former-maker']));
 await assert.rejects(f.bus.assertIndependentReviewer(job.workId,'host'),/self_review_or_former_maker_refused/);
 await assert.rejects(f.bus.assertIndependentReviewer(job.workId,'former-maker'),/self_review_or_former_maker_refused/);
 await assert.rejects(f.jobs.reassign('job-a','former-maker',true),/self_review_or_former_maker_refused/);
 await assert.rejects(f.jobs.review({...f.report,reviewer:'former-maker'}),/only_selected_independent_reviewer/);
 const e=await f.bus.recordEvidence({agent:'former-maker',workId:job.workId,subject:'specialist:critic:artifact:sha256:'+f.artifactSha+':revision:'+job.revision,statement:'review:relayed-ai:accept'});
 const {ProjectSpecialists}=require('../dist/project-specialists'),profiles=new ProjectSpecialists(f.root);
 await assert.rejects(profiles.recordReview({id:'critic',revisionSha256:job.revision,artifactPath:'clip.txt',artifactSha256:f.artifactSha,workId:job.workId,evidenceId:e.id,recordedBy:'former-maker',source:'relayed-ai',recommendation:'accept',confirm:true}),/self_review_or_former_maker_refused/);
 const assessment={account:'specialist:critic',reviewer:'former-maker',workId:job.workId,evidenceId:e.id,specialistRevision:job.revision,artifactProofId:d.proofId,disposition:'accepted',rubric:f.report.rubric,reason:f.report.reason,lesson:f.report.lesson};
 await assert.rejects(f.rewards.assess(assessment),/self_review_or_former_maker_refused/);
 await assert.rejects(f.rewards.award({...assessment,confirm:true}),/self_review_or_former_maker_refused/);
 await assert.rejects(f.rewards.demerit({...assessment,demeritPoints:5,negativeEvidenceId:crypto.randomUUID()}),/self_review_or_former_maker_refused/);
 const settled=await f.jobs.review(f.report);assert.equal(settled.status,'settled');
 await assert.rejects(f.rewards.correct({awardSha256:settled.result.sha256,reviewer:'former-maker',reason:'Fixture correction',confirm:true}),/self_review_or_former_maker_refused/);
 fs.writeFileSync(path.join(dir,'work-999.job.json'),JSON.stringify({id:'job-a'}));
 await assert.rejects(f.bus.assertIndependentReviewer(job.workId,'reviewer'),/message #999 does not exist/);
});

test('specialist hire, handoff and replacement resume lost local send receipt without duplicate mail',async t=>{
 const f=await fixture(t),bus=f.jobs.bus,send=bus.send.bind(bus);
 let failure=true;bus.send=async i=>{const m=await send(i);if(failure){failure=false;throw new Error('fixture lost job receipt');}return m;};
 await assert.rejects(f.jobs.hire(f.hire),/fixture lost job receipt/);
 const first=await f.jobs.hire(f.hire);assert.equal((await f.bus.inbox('host')).length,1);
 assert.equal((await f.jobs.hire(f.hire)).workId,first.workId);
 failure=true;await assert.rejects(f.jobs.handoff('job-a','host','clip.txt',f.artifactSha),/fixture lost job receipt/);
 const d=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha,['reviewer']);assert.equal(d.reviewer,'lead');assert.equal((await f.bus.inbox('lead')).length,1);
 failure=true;await assert.rejects(f.jobs.reassign('job-a','reviewer',true),/fixture lost job receipt/);
 await assert.rejects(f.jobs.review({...f.report,reviewer:'lead'}),/review_reassignment_indeterminate_reconcile/);
 const replacement=await f.jobs.reassign('job-a','reviewer',true);assert.equal(replacement.reviewer,'reviewer');assert.equal((await f.bus.inbox('reviewer')).length,1);
 assert.equal((await f.jobs.reassign('job-a','reviewer',true)).reviewRequest,replacement.reviewRequest);
 assert.equal((await f.jobs.review(f.report)).status,'settled');
});


test('authenticated host continuation requires existing completed owner hire, active link and policy; exact replay and independent review',async t=>{
 // Use the real default catalog path under an isolated temporary home, including
 // its normal creation and private ACL/marker; never copy a live registry.
 const f=await fixture(t,['reviewer'],true);
 const {HarnessServer}=require('../dist/harness'),{ProjectSpecialists}=require('../dist/project-specialists');
 const first=await f.jobs.hire(f.hire),catalog=new TalentDirectory();
 assert.equal(catalog.directory,f.talent.directory);
 fs.writeFileSync(path.join(f.root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[]}));
 const server=new HarnessServer(f.root,{token:'owner-test',seatTokens:{lead:'lead-test',host:'host-test',reviewer:'reviewer-test'},credentialsDir:path.join(f.root,'.credentials')});
 const endpoint=await server.start(0);let n=0;
 const call=async(token,input,name='specialist_job_continue')=>{
  const response=await fetch('http://127.0.0.1:'+endpoint.port+'/v1/tool',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({requestId:'continuation-'+(++n),name,input})});
  return {status:response.status,...await response.json()};
 };
 const job={id:'job-b',talentId:f.hire.talentId,profileId:f.hire.profileId,role:'Check the next scene timing.'};
 try{
  const before=await f.bus.snapshot(),policy=f.rewards.policyStatus(),specialists=new ProjectSpecialists(f.root);
  assert.equal((await call('owner-test',job)).status,403);
  assert.equal((await call('lead-test',job)).result.status,'owner-action-required');
  assert.equal((await call('reviewer-test',job)).result.status,'owner-action-required');
  assert.equal((await call('host-test',{...job,host:'host'})).status,400);
  assert.equal((await call('host-test',{...job,issuer:'reviewer'})).status,400);
  assert.equal((await call('host-test',{...job,localReviewers:['host']})).status,400);
  assert.equal((await call('host-test',{...job,confirm:true})).status,400);
  assert.equal((await call('host-test',{...job,authority:'publish'})).status,400);
  assert.equal((await call('host-test',{...job,role:'a'.repeat(2001)})).status,400);
  assert.equal((await call('host-test',{...job,profileId:'new-critic'})).result.status,'owner-action-required');
  assert.equal(specialists.show('critic').sha256,first.revision);
  const both=await Promise.all([call('host-test',job),call('host-test',job)]);
  assert.ok(both.every(r=>r.status===200),JSON.stringify(both));
  assert.deepEqual(both.map(r=>r.result.status).sort(),['already-hired','hired']);
  const b=both[0].result;
  assert.equal(both[1].result.workId,b.workId);
  assert.equal(b.continuedFrom,'job-a');assert.equal(b.issuer,'lead');assert.equal(b.host,'host');
  assert.deepEqual(b.localReviewers,['lead','reviewer']);assert.notEqual(b.revision,first.revision);
  assert.equal(specialists.show('critic').record.profile.authority,'review-recommendation');
  assert.deepEqual(await f.rewards.policyStatus(),policy);
  assert.deepEqual((await f.bus.snapshot()).baton,before.baton);
  const mail=await f.bus.show(b.workId);assert.equal(mail.from,'lead');assert.equal(mail.to,'host');
  const clash=await call('host-test',{...job,role:'Different task.'});assert.notEqual(clash.status,200);
  const hand=await call('host-test',{id:job.id,artifactPath:'clip.txt',artifactSha256:f.artifactSha},'specialist_job_handoff');
  assert.equal(hand.result.reviewer,'reviewer');
  const {reviewer,...report}=f.report;
  assert.notEqual((await call('host-test',{...report,id:job.id},'specialist_job_review')).status,200);
  assert.equal((await call('reviewer-test',{...report,id:job.id},'specialist_job_review')).result.status,'settled');
  assert.equal((await f.rewards.show('specialist:critic')).balance,90);
  const next={...job,id:'job-c'};
  await f.rewards.configure({active:false,confirm:true,expectedPolicySha256:policy.sha256});
  const off=await call('host-test',next);assert.equal(off.result.status,'owner-action-required');assert.match(off.result.message,/turn on specialist credit/);
  assert.equal(f.rewards.policyStatus().policy.active,false);
  await f.rewards.configure({active:true,reviewers:['reviewer'],confirm:true,expectedPolicySha256:f.rewards.policyStatus().sha256});
  catalog.revokeProjectLink(f.root,'critic',true);
  const revoked=await call('host-test',next);assert.equal(revoked.result.status,'owner-action-required');assert.match(revoked.result.message,/activate the existing specialist link/);
  assert.equal(catalog.projectLinkMatches(job.talentId,f.root,job.profileId,true),false);
  assert.equal(specialists.show('critic').sha256,b.revision);
  assert.equal(fs.existsSync(path.join(f.root,'.ai-bus','runtime','specialist-jobs','job-c.job.json')),false);
 }finally{await server.stop();}
});

test('most recent explicit owner hire controls continuation; globally serialized role revisions & no new authorization',async t=>{
 const f=await fixture(t);
 const {ProjectSpecialists}=require('../dist/project-specialists'),profiles=new ProjectSpecialists(f.root);
 const input={id:'job-b',talentId:f.hire.talentId,profileId:f.hire.profileId,role:'Next approved specialist job'};
 assert.equal((await f.jobs.continueJob('host',input)).status,'owner-action-required');
 await f.jobs.hire(f.hire);
 const results=await Promise.all([f.jobs.continueJob('host',input),f.jobs.continueJob('host',{...input,id:'job-c',role:'Other independent job'})]);
 assert.ok(results.every(r=>r.status==='hired'));assert.notEqual(results[0].revision,results[1].revision);
 assert.equal(profiles.show('critic').record.revision,3);
 await f.bus.registerAgents(['new-host']);
 const owner=await f.jobs.hire({...f.hire,id:'job-d',host:'new-host',localReviewers:['reviewer'],role:'New owner-approved host'});
 assert.equal((await f.jobs.continueJob('host',{...input,id:'job-e'})).status,'owner-action-required');
 const e=await f.jobs.continueJob('new-host',{...input,id:'job-e',role:'Follow-up'});
 assert.equal(e.continuedFrom,owner.id);assert.deepEqual(e.localReviewers,['reviewer']);
});


test('interrupted explicit takeover blocks either host until receipt replay, but old assigned work may finish',async t=>{
 const f=await fixture(t),bus=f.jobs.bus,send=bus.send.bind(bus);
 const initial=await f.jobs.hire(f.hire);
 const input={id:'job-b',talentId:f.hire.talentId,profileId:f.hire.profileId,role:'An honestly assigned prior job'};
 const prior=await f.jobs.continueJob('host',input);assert.equal(prior.status,'hired');
 await f.bus.registerAgents(['new-host']);
 const takeover={...f.hire,id:'job-d',host:'new-host',localReviewers:['reviewer'],role:'New owner-approved host'};
 let lost=true;
 bus.send=async i=>{const m=await send(i);if(lost&&i.operationId==='specialist-job:job-d:hire'){lost=false;throw new Error('fixture lost explicit takeover receipt');}return m;};
 await assert.rejects(f.jobs.hire(takeover),/fixture lost explicit takeover receipt/);
 assert.equal((await f.bus.inbox('new-host')).length,1,'real dispatched owner task before local receipt');
 const dir=path.join(f.root,'.ai-bus','runtime','specialist-jobs');
 assert.equal(fs.existsSync(path.join(dir,'job-d.task.json')),false);
 const blocked={...input,id:'job-e',role:'Must not book until takeover is reconciled'};
 for(const host of ['host','new-host']){
  const denied=await f.jobs.continueJob(host,blocked);
  assert.equal(denied.status,'owner-action-required');assert.match(denied.message,/reconcile that hire/);
 }
 assert.equal(fs.existsSync(path.join(dir,'job-e.job.json')),false,'no new role, reservation or task');
 assert.equal((await f.bus.inbox('new-host')).length,1,'no duplicate dispatch');
 // Retry the original owner-authorized hire, not another confirmation or a fresh job.
 const restored=await f.jobs.hire(takeover);
 assert.equal(restored.status,'hired');assert.equal((await f.bus.inbox('new-host')).length,1);
 assert.equal((await f.jobs.hire(takeover)).workId,restored.workId);
 const old=await f.jobs.continueJob('host',blocked);assert.equal(old.status,'owner-action-required');
 const next=await f.jobs.continueJob('new-host',blocked);assert.equal(next.status,'hired');assert.equal(next.continuedFrom,restored.id);
 // Takeover changes new-work binding only; previously assigned job retains pinned handoff.
 const hand=await f.jobs.handoff(prior.id,'host','clip.txt',f.artifactSha);
 assert.equal(hand.status,'review-requested');assert.equal(hand.reviewer,'lead');
 assert.notEqual(initial.workId,next.workId);
});
test('authenticated seat books existing approved specialist without changing profile; booker and host cannot review, credit settles once',async t=>{
 const f=await fixture(t,undefined,true),{HarnessServer}=require('../dist/harness'),{ProjectSpecialists}=require('../dist/project-specialists');
 fs.writeFileSync(path.join(f.root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[]}));
 const server=new HarnessServer(f.root,{token:'owner-test',seatTokens:{lead:'lead-test',host:'host-test',reviewer:'reviewer-test'},credentialsDir:path.join(f.root,'.credentials')});
 const endpoint=await server.start(0);let n=0;
 const call=async(token,input,name='specialist_job_book')=>{
  const response=await fetch('http://127.0.0.1:'+endpoint.port+'/v1/tool',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({requestId:'book-'+(++n),name,input})});
  return {status:response.status,...await response.json()};
 };
 const job={id:'book-b',talentId:f.hire.talentId,profileId:f.hire.profileId,host:'host',role:'Check four new illustrations.'};
 try{
  assert.equal((await call('lead-test',job)).result.status,'owner-action-required');
  assert.equal((await call('owner-test',job)).status,403);
  assert.equal(f.rewards.policyStatus().sha256,null);
  const first=await f.jobs.hire(f.hire),before=await f.bus.snapshot(),policy=f.rewards.policyStatus(),specialists=new ProjectSpecialists(f.root);
  for(const bad of [{...job,issuer:'reviewer'},{...job,confirm:true},{...job,localReviewers:['lead']},{...job,authority:'publish'}])assert.equal((await call('lead-test',bad)).status,400);
  assert.equal((await call('lead-test',{...job,host:'reviewer'})).result.status,'owner-action-required');
  assert.equal((await call('lead-test',{...job,profileId:'unapproved'})).result.status,'owner-action-required');
  assert.notEqual((await call('host-test',job)).status,200);
  const both=await Promise.all([call('lead-test',job),call('lead-test',job)]);
  assert.deepEqual(both.map(x=>x.result.status).sort(),['already-hired','hired']);
  const b=both[0].result;assert.equal(both[1].result.workId,b.workId);assert.equal(b.bookedBy,'lead');assert.equal(b.issuer,'lead');assert.equal(b.host,'host');assert.deepEqual(b.localReviewers,['reviewer']);
  assert.equal(b.revision,first.revision);assert.equal(specialists.show('critic').sha256,first.revision);
  assert.deepEqual(f.rewards.policyStatus(),policy);assert.equal((await f.bus.snapshot()).baton,before.baton);
  const mail=await f.bus.show(b.workId);assert.equal(mail.from,'lead');assert.equal(mail.to,'host');assert.match(mail.body,/Booked by lead/);
  assert.deepEqual((await f.bus.reviewMakerSeats(b.workId)).sort(),['host','lead']);
  assert.notEqual((await call('reviewer-test',job)).status,200);
  assert.notEqual((await call('lead-test',{...job,role:'Changed'})).status,200);
  const hand=await call('host-test',{id:job.id,artifactPath:'clip.txt',artifactSha256:f.artifactSha},'specialist_job_handoff');
  assert.equal(hand.result.reviewer,'reviewer');
  const {reviewer,...report}=f.report;
  for(const seat of ['lead','host'])assert.notEqual((await call(seat+'-test',{...report,id:job.id},'specialist_job_review')).status,200);
  assert.notEqual((await call('owner-test',{id:job.id,reviewer:'lead',confirm:true},'specialist_job_reassign')).status,200);
  assert.equal((await call('reviewer-test',{...report,id:job.id},'specialist_job_review')).result.status,'settled');
  assert.equal((await f.rewards.show('specialist:critic')).balance,90);
  assert.equal((await call('reviewer-test',{...report,id:job.id},'specialist_job_review')).result.status,'already-settled');
  const next={...job,id:'book-c'};
  await f.rewards.configure({active:false,confirm:true,expectedPolicySha256:policy.sha256});
  assert.equal((await call('lead-test',next)).result.status,'owner-action-required');
  assert.equal((await call('lead-test',job)).result.workId,b.workId,'idempotent read is not a new booking');
  await f.rewards.configure({active:true,reviewers:'all-registered',confirm:true,expectedPolicySha256:f.rewards.policyStatus().sha256});
  f.talent.revokeProjectLink(f.root,'critic',true);
  assert.equal((await call('lead-test',next)).result.status,'owner-action-required');
  assert.equal(f.talent.projectLinkMatches(job.talentId,f.root,job.profileId,true),false);
  assert.equal(specialists.show('critic').sha256,first.revision);
  assert.equal(fs.existsSync(path.join(f.root,'.ai-bus','runtime','specialist-jobs','book-c.job.json')),false);
 }finally{await server.stop();}
});

test('booking fails closed for interrupted owner takeover and replays its own interrupted send exactly once',async t=>{
 const f=await fixture(t),bus=f.jobs.bus,send=bus.send.bind(bus);
 await f.jobs.hire(f.hire);await f.bus.registerAgents(['new-host']);
 const input={id:'book-b',talentId:f.hire.talentId,profileId:f.hire.profileId,host:'host',role:'Review current designs'};
 const takeover={...f.hire,id:'job-d',host:'new-host',localReviewers:['lead','reviewer'],role:'New owner-approved host'};
 let fail='specialist-job:job-d:hire';
 bus.send=async i=>{const m=await send(i);if(i.operationId===fail){fail='';throw new Error('lost dispatch receipt');}return m;};
 await assert.rejects(f.jobs.hire(takeover),/lost dispatch receipt/);
 for(const host of ['host','new-host'])assert.equal((await f.jobs.bookJob('lead',{...input,host})).status,'owner-action-required');
 const first=await f.jobs.hire(takeover);assert.equal(first.status,'hired');
 assert.equal((await f.jobs.bookJob('lead',input)).status,'owner-action-required');
 fail='specialist-job:book-b:hire';
 const changed={...input,host:'new-host'};
 await assert.rejects(f.jobs.bookJob('lead',changed),/lost dispatch receipt/);
 const receipts=await f.bus.inbox('new-host');assert.equal(receipts.filter(m=>m.subject==='Specialist job book-b').length,1);
 const pending=receipts.find(m=>m.subject==='Specialist job book-b');
 await assert.rejects(f.bus.reviewMakerSeats(pending.seq),/incomplete_job_maker_provenance/);
 await assert.rejects(f.bus.assertIndependentReviewer(pending.seq,'lead'),/incomplete_job_maker_provenance/);
 await assert.rejects(f.bus.assertIndependentReviewer(pending.seq,'reviewer'),/incomplete_job_maker_provenance/);
 await assert.rejects(f.bus.assertIndependentReviewer(pending.seq,'new-host'),/incomplete_job_maker_provenance/);
 await assert.rejects(f.jobs.bookJob('lead',{...changed,role:'Forged changed payload'}),/job_hire_conflict/);
 await assert.rejects(f.jobs.bookJob('reviewer',changed),/job_hire_conflict/);
 const proof=await f.bus.recordEvidence({agent:'new-host',workId:pending.seq,subject:'artifact:clip.txt',statement:'sha256:'+f.artifactSha});
 await assert.rejects(f.bus.promoteEvidence({agent:'lead',id:proof.id,kind:'artifact-digest'}),/incomplete_job_maker_provenance/);
 const next=await f.jobs.bookJob('lead',changed);assert.equal(next.status,'hired');assert.equal(next.revision,first.revision);
 assert.equal((await f.jobs.bookJob('lead',changed)).workId,next.workId);assert.equal((await f.bus.inbox('new-host')).filter(m=>m.subject==='Specialist job book-b').length,1);
});
