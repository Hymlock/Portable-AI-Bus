const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
require('./helpers/require-fresh-dist')();
const {TalentDirectory}=require('../dist/talent-directory');
const {RewardAccounts}=require('../dist/reward-accounts');
const {MailboxStore}=require('../dist/mailbox');
const {ProjectSpecialists}=require('../dist/project-specialists');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const wait=()=>new Promise(resolve=>setTimeout(resolve,15));
const baseTemplate={schemaVersion:1,id:'cinema-critic',name:'Cinematic Critic',role:'cinematic-production',skills:['visual-review','continuity']};
function fixture(t){
 const temp=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'pab-talent-fixture-')));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:50}));
 const dir=path.join(temp,'catalog'),catalog=new TalentDirectory(dir);
 function enroll(value){const bytes=JSON.stringify(value),file=path.join(temp,'template-'+crypto.randomUUID()+'.json');fs.writeFileSync(file,bytes);return catalog.enroll(file,hash(bytes),true);}
 async function project(name){
  const root=path.join(temp,name);fs.mkdirSync(root);
  const bus=new MailboxStore(root);await bus.ensureInitialized(['lead','worker','reviewer']);
  const memory='Private fixture memory never shared: personal confidential note';
  fs.writeFileSync(path.join(root,'private-memory.txt'),memory);
  const profile={id:'critic',name:'Local specialist',role:'Private project-specific role with protected references',authority:'review-recommendation',restartTemplate:'Private project restart content',memory:{path:'private-memory.txt',sha256:hash(memory)}};
  const bytes=JSON.stringify(profile);fs.writeFileSync(path.join(root,'profile.json'),bytes);
  const specialist=new ProjectSpecialists(root),revision=specialist.enroll('profile.json',hash(bytes),null,true);
  const rewards=new RewardAccounts(root,{syncTalent:async (target,id)=>{assert.equal(fs.existsSync(path.join(root,'.ai-bus','runtime','reward-accounts','ledger.lock')),false);return catalog.syncLinkedProject(target,id);}});
  async function award(quality=18){
   const artifact='artifact-'+crypto.randomUUID()+'.txt',body='actual independently inspected artifact';
   fs.writeFileSync(path.join(root,artifact),body);const artifactSha256=hash(body);
   const task=await bus.send({from:'reviewer',to:'worker',kind:'task',subject:'Review',body:'Inspect this fixture.'});
   const proof=await bus.recordEvidence({agent:'worker',workId:task.seq,subject:'artifact:'+artifact,statement:'sha256:'+artifactSha256});
   await wait();await bus.promoteEvidence({agent:'reviewer',id:proof.id,kind:'artifact-digest'});
   const e=await bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'specialist:critic:artifact:sha256:'+artifactSha256+':revision:'+revision.sha256,statement:'review:relayed-ai:accept'});
   const award=await rewards.award({account:'specialist:critic',reviewer:'reviewer',workId:task.seq,evidenceId:e.id,artifactProofId:proof.id,specialistRevision:revision.sha256,disposition:'accepted',rubric:{outcome:35,evidence:25,quality,efficiency:12},reason:'independent review of actual artifact',lesson:'Repeat the verified check and disclose untested areas.',confirm:true});
   return {award,e,task};
  }
  async function demerit(points=10){
   await rewards.configure({active:true,reviewers:['reviewer','lead'],demeritsEnabled:true,confirm:true});
   const reason='Private performance reason: missed required continuity.',lesson='Private coaching text: inspect end and start frames.';
   const artifact='artifact-'+crypto.randomUUID()+'.txt',body='actual independently inspected negative result';
   fs.writeFileSync(path.join(root,artifact),body);const artifactSha256=hash(body);
   const task=await bus.send({from:'reviewer',to:'worker',kind:'task',subject:'Review',body:'Inspect this fixture.'});
   const proof=await bus.recordEvidence({agent:'worker',workId:task.seq,subject:'artifact:'+artifact,statement:'sha256:'+artifactSha256});
   await wait();await bus.promoteEvidence({agent:'reviewer',id:proof.id,kind:'artifact-digest'});
   const e=await bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'specialist:critic:artifact:sha256:'+artifactSha256+':revision:'+revision.sha256,statement:'review:relayed-ai:revise'});
   const negative=await bus.recordEvidence({agent:'reviewer',workId:task.seq,subject:'specialist:critic:negative:artifact:sha256:'+artifactSha256+':revision:'+revision.sha256,statement:'demerit:avoidable:'+points+':'+hash(JSON.stringify([reason,lesson]))});
   const award=await rewards.demerit({account:'specialist:critic',reviewer:'reviewer',workId:task.seq,evidenceId:e.id,artifactProofId:proof.id,specialistRevision:revision.sha256,negativeEvidenceId:negative.id,demeritPoints:points,reason,lesson});
   return{award,reason,lesson,negative};
  }
  return{root,bus,rewards,award,demerit,profile,memory};
 }
 return{temp,dir,catalog,enroll,project};
}
test('sanitized reusable template enrollment, no memory/authority/provider fields, exact pin and clean selection',t=>{
 const f=fixture(t);
 assert.deepEqual(f.catalog.search().results,[]);assert.equal(fs.existsSync(f.dir),false);
 for(const extra of [{memory:{path:'private',sha256:'0'.repeat(64)}},{authority:'release'},{provider:'credential'},{credits:999999}]){
  assert.throws(()=>f.enroll({...baseTemplate,...extra}),/sanitized/);
 }
 assert.throws(()=>f.enroll({...baseTemplate,role:'https://invalid.local/private'}),/sanitized/);
 assert.throws(()=>f.enroll({...baseTemplate,id:'gpt-6-specialist'}),/sanitized/);
 assert.equal(f.enroll(baseTemplate).status,'enrolled');assert.equal(f.enroll(baseTemplate).status,'already-enrolled');
 assert.throws(()=>f.enroll({...baseTemplate,skills:['different-skill']}),/identity_template_conflict/);
 const exported=f.catalog.exportTemplate(baseTemplate.id);
 assert.deepEqual(exported.skills,['continuity','visual-review']);assert.equal('credits' in exported,false);
 const target=path.join(f.temp,'target');fs.mkdirSync(target);
 const selected=f.catalog.select(baseTemplate.id,target,'fresh-critic');
 assert.equal(selected.status,'selection-only');assert.equal(selected.profile.authority,'advisory');
 assert.equal('memory' in selected.profile,false);assert.equal('restartTemplate' in selected.profile,false);assert.equal(fs.existsSync(path.join(target,'.ai-bus')),false);
 fs.mkdirSync(path.join(target,'.ai-bus','runtime','project-specialists','fresh-critic'),{recursive:true});
 assert.throws(()=>f.catalog.select(baseTemplate.id,target,'fresh-critic'),/already_exists/);
 const raw=JSON.stringify(baseTemplate),file=path.join(f.temp,'pin.json');fs.writeFileSync(file,raw);
 assert.throws(()=>f.catalog.enroll(file,'0'.repeat(64),true),/pin_mismatch/);
 assert.throws(()=>f.catalog.enroll(file,hash(raw),false),/confirmation/);
});
test('actual evidence-backed project rewards aggregated by stable source; no duplicate volume, quality rank, correction and private fields',async t=>{
 const f=fixture(t);f.enroll(baseTemplate);f.enroll({...baseTemplate,id:'quality-critic',name:'Quality Critic'});
 const a=await f.project('project-a'),b=await f.project('project-b'),c=await f.project('project-c');
 const first=await f.catalog.sync(baseTemplate.id,a.root,'critic',true);
 assert.equal(first.credits,0);assert.equal(first.qualityRate,null);assert.equal(first.assessed,0);
 const awardA=await a.award(18);
 const one=await f.catalog.sync(baseTemplate.id,a.root,'critic',true);
 assert.equal(one.credits,90);assert.equal(one.qualityRate,90);
 assert.equal((await f.catalog.sync(baseTemplate.id,a.root,'critic',true)).status,'unchanged');
 const awardB=await b.award(12);await f.catalog.sync(baseTemplate.id,b.root,'critic',true);
 await c.award(20);await f.catalog.sync('quality-critic',c.root,'critic',true);
 const volume=f.catalog.search({role:'cinematic-production',skills:['continuity']}).results;
 assert.equal(volume[0].id,baseTemplate.id);assert.equal(volume[0].credits,174);assert.equal(volume[0].qualityRate,75);assert.equal(volume[0].assessed,2);assert.equal(volume[0].sourceCount,2);
 assert.equal(f.catalog.search({rank:'quality'}).results[0].id,'quality-critic');
 assert.equal(f.catalog.search({role:'sound-design'}).results.length,0);
 await assert.rejects(f.catalog.sync('quality-critic',a.root,'critic',true),/already_linked/);
 await assert.rejects(f.catalog.sync(baseTemplate.id,a.root,'critic',false),/confirmation/);
 // Inspect the persisted catalog, not only public result.
 const registry=fs.readFileSync(path.join(f.dir,'registry.json'),'utf8');
 for(const privateValue of [a.root,b.root,c.root,a.memory,a.profile.role,a.profile.restartTemplate,a.profile.memory.path,awardA.e.id,awardB.e.id])assert.equal(registry.includes(privateValue),false);
 await a.rewards.correct({awardSha256:awardA.award.sha256,reviewer:'lead',reason:'independent correction',confirm:true});
 const corrected=await f.catalog.sync(baseTemplate.id,a.root,'critic',true);
 assert.equal(corrected.credits,84);assert.equal(corrected.assessed,1);assert.equal(corrected.qualityRate,60);assert.equal(corrected.corrections,1);
 // A later verified source rollback to an earlier intact prefix still refuses.
 const ledger=path.join(a.root,'.ai-bus','runtime','reward-accounts');
 const latest=fs.readdirSync(ledger).filter(n=>/^(head|entry)-00002/.test(n));
 assert.equal(latest.length,2);for(const name of latest)fs.renameSync(path.join(ledger,name),path.join(f.temp,'preserved-'+name));
 await assert.rejects(f.catalog.sync(baseTemplate.id,a.root,'critic',true),/rollback_detected/);
 assert.equal(f.catalog.search({query:'cinematic critic'}).results[0].credits,84);
});
test('registry state removal/alias and unverified arbitrary account cannot create talent reputation',async t=>{
 const f=fixture(t);f.enroll(baseTemplate);
 const target=path.join(f.temp,'no-ledger');fs.mkdirSync(target);
 await assert.rejects(f.catalog.sync(baseTemplate.id,target,'critic',true));
 assert.equal(f.catalog.search().results[0].credits,0);
 const state=path.join(f.dir,'registry.json');fs.renameSync(state,path.join(f.temp,'registry-preserved.json'));
 assert.throws(()=>f.catalog.search(),/state_or_marker_missing/);
 assert.throws(()=>f.enroll({...baseTemplate,id:'second'}),/state_or_marker_missing/);
});

test('standing approved project link synchronizes only verified awards and corrections; changed or revoked policy stops',async t=>{
 const f=fixture(t);f.enroll(baseTemplate);
 const a=await f.project('linked-project'),b=await f.project('unlinked-project');
 assert.equal((await f.catalog.syncLinkedProject(b.root,'critic')).status,'skipped');
 assert.equal((await f.catalog.syncLinkedProject(b.root)).status,'skipped');
 await assert.rejects(f.catalog.linkProject(baseTemplate.id,a.root,'critic',false),/confirmation/);
 assert.equal((await f.catalog.linkProject(baseTemplate.id,a.root,'critic',true)).status,'linked');
 assert.equal((await f.catalog.linkProject(baseTemplate.id,a.root,'critic',true)).status,'already-linked');
 const first=await a.award(18);const unlinked=await b.award(20);assert.equal(first.award.talentSync,'synced');assert.equal(unlinked.award.talentSync,'skipped');assert.equal(f.catalog.search().results[0].credits,90);
 assert.equal((await f.catalog.syncLinkedProject(a.root,'critic')).results[0].credits,90);
 assert.equal((await f.catalog.syncLinkedProject(a.root)).results[0].status,'unchanged');
 assert.equal((await f.catalog.syncLinkedProject(b.root,'critic')).status,'skipped');
 assert.equal(f.catalog.search().results[0].credits,90);
 const link=path.join(a.root,'.ai-bus','runtime','talent-links','critic.json'),original=fs.readFileSync(link);
 fs.writeFileSync(link,Buffer.concat([original,Buffer.from(' ')]));
 await assert.rejects(f.catalog.syncLinkedProject(a.root,'critic'),/changed_or_revoked/);
 fs.writeFileSync(link,original);
 const reversal=await a.rewards.correct({awardSha256:first.award.sha256,reviewer:'lead',reason:'independent correction',confirm:true});assert.equal(reversal.talentSync,'synced');assert.equal(f.catalog.search().results[0].credits,0);
 assert.equal((await f.catalog.syncLinkedProject(a.root)).results[0].credits,0);
 assert.throws(()=>f.catalog.revokeProjectLink(a.root,'critic',false),/confirmation/);
 assert.equal(f.catalog.revokeProjectLink(a.root,'critic',true).status,'revoked');
 await a.award(20);
 assert.equal((await f.catalog.syncLinkedProject(a.root)).status,'skipped');
 assert.equal(f.catalog.search().results[0].credits,0);
 const raw=fs.readFileSync(path.join(f.dir,'registry.json'),'utf8');
 assert.equal(raw.includes(a.root),false);assert.equal(raw.includes(a.memory),false);
 assert.equal((await f.catalog.linkProject(baseTemplate.id,a.root,'critic',true)).status,'reactivated');
 assert.equal(f.catalog.search().results[0].credits,92);
});
test('catalog refresh failure is pending-sync after committed specialist payout; later correction refreshes automatically',async t=>{
 const f=fixture(t);f.enroll(baseTemplate);const a=await f.project('pending-sync-project');
 await f.catalog.linkProject(baseTemplate.id,a.root,'critic',true);
 const link=path.join(a.root,'.ai-bus','runtime','talent-links','critic.json'),original=fs.readFileSync(link);
 fs.writeFileSync(link,Buffer.concat([original,Buffer.from(' ')]));
 const first=await a.award(18);assert.equal(first.award.talentSync,'pending-sync');
 assert.equal((await a.rewards.show('specialist:critic')).balance,90);assert.equal(f.catalog.search().results[0].credits,0);
 fs.writeFileSync(link,original);
 assert.equal((await f.catalog.syncLinkedProject(a.root,'critic')).results[0].credits,90);
 const correction=await a.rewards.correct({awardSha256:first.award.sha256,reviewer:'lead',reason:'correct prior award',confirm:true});
 assert.equal(correction.talentSync,'synced');assert.equal(f.catalog.search().results[0].credits,0);
});

test('legacy catalog migration, actual standing demerit from zero-earning project ranks global net and correction refreshes',async t=>{
 const f=fixture(t);f.enroll(baseTemplate);f.enroll({...baseTemplate,id:'alternative-critic',name:'Alternative Critic'});
 const a=await f.project('earned'),b=await f.project('debit'),c=await f.project('other');
 await f.catalog.linkProject(baseTemplate.id,a.root,'critic',true);await a.award(18);
 const state=path.join(f.dir,'registry.json'),legacy=JSON.parse(fs.readFileSync(state,'utf8'));
 for(const source of legacy.sources)for(const field of ['grossCredits','demerits','demeritCount','netScore'])delete source[field];
 fs.writeFileSync(state,JSON.stringify(legacy));
 const old=f.catalog.search().results[0];assert.equal(old.grossCredits,90);assert.equal(old.demerits,0);assert.equal(old.netScore,90);
 assert.equal((await f.catalog.syncLinkedProject(a.root,'critic')).results[0].status,'unchanged');
 await f.catalog.linkProject(baseTemplate.id,b.root,'critic',true);
 await f.catalog.linkProject('alternative-critic',c.root,'critic',true);await c.award(12);
 const {TalentPlaybooks}=require('../dist/talent-playbooks'),playbook=new TalentPlaybooks(f.catalog);
 const lesson={schemaVersion:1,talentId:baseTemplate.id,id:'check-continuity',skills:['continuity'],title:'Continuity check',applicability:'For continuity.',procedure:['Check each cut.'],limitations:'Validate intent.'};
 const lessonPath=path.join(f.temp,'lesson.json'),lessonRaw=JSON.stringify(lesson);fs.writeFileSync(lessonPath,lessonRaw);
 playbook.approve(lessonPath,hash(lessonRaw),null,true,true);
 assert.equal(playbook.search(baseTemplate.id,['continuity'])[0].reputationSnapshotMatchesCurrent,true);
 const negative=await b.demerit(10);assert.equal(negative.award.talentSync,'synced');
 assert.equal((await b.rewards.show('specialist:critic')).netScore,0);
 const standings=f.catalog.search().results;
 assert.equal(standings[0].id,'alternative-critic');
 const x=standings[1];assert.equal(x.id,baseTemplate.id);assert.equal(x.grossCredits,90);assert.equal(x.demerits,10);assert.equal(x.demeritCount,1);assert.equal(x.netScore,80);assert.equal(x.credits,80);assert.equal(x.qualityRate,45);assert.equal(x.demeritRate,50);
 assert.equal(playbook.search(baseTemplate.id,['continuity'])[0].reputationSnapshotMatchesCurrent,false);
 const raw=fs.readFileSync(state,'utf8');for(const value of [negative.reason,negative.lesson,negative.negative.id,b.root,b.memory])assert.equal(raw.includes(value),false);
 const corrected=await b.rewards.correct({awardSha256:negative.award.sha256,reviewer:'lead',reason:'Independent correction',confirm:true});
 assert.equal(corrected.talentSync,'synced');
 const final=f.catalog.search().results[0];assert.equal(final.id,baseTemplate.id);assert.equal(final.netScore,90);assert.equal(final.demerits,0);assert.equal(final.demeritCount,0);assert.equal(final.demeritRate,0);assert.equal(final.corrections,1);
 // Prior playbook provenance is still historical, not silently recertified after correction.
 assert.equal(playbook.search(baseTemplate.id,['continuity'])[0].reputationSnapshotMatchesCurrent,false);
});

test('cold Windows ACL setup and verification keep a finite deadline and fail closed', { skip:process.platform!=='win32' }, t=>{
 const cp=require('node:child_process'),run=cp.execFileSync;
 const calls=[];
 let failure='create';
 t.mock.method(cp,'execFileSync',(exe,args,options)=>{
  if(!/powershell\.exe$/i.test(exe))return run(exe,args,options);
  const stage=options.env.PAB_TALENT_NEW_DIRECTORY?'create':'verify';
  calls.push([stage,options.timeout]);
  if(stage===failure)throw Object.assign(new Error('private path'),{code:'ETIMEDOUT'});
  return run(exe,args,options);
 });
 for(const stage of ['create','verify']){
  failure=stage;
  const f=fixture(t);
  assert.throws(()=>f.enroll(baseTemplate),{message:(stage==='create'?'talent_registry_acl_creation_failed':'activation_output_acl_unverified')+': PowerShell timed out after 30000 ms'});
  assert.deepEqual(fs.readdirSync(f.dir),[]);
 }
 assert.deepEqual(calls,[['create',30000],['create',30000],['verify',30000]]);
});
