const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
require('./helpers/require-fresh-dist')();
const {TalentDirectory}=require('../dist/talent-directory'),{MailboxStore}=require('../dist/mailbox'),{RewardAccounts}=require('../dist/reward-accounts'),{SpecialistJobs}=require('../dist/specialist-jobs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
async function fixture(t,reviewers){
 const tmp=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'specialist-job-')));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:30}));
 const root=path.join(tmp,'project');fs.mkdirSync(root);
 const talent=new TalentDirectory(path.join(tmp,'catalog'));
 const bytes=JSON.stringify({schemaVersion:1,id:'cinema-critic',name:'Cinema Critic',role:'cinema',skills:['continuity']});
 const file=path.join(tmp,'template.json');fs.writeFileSync(file,bytes);talent.enroll(file,hash(bytes),true);
 const bus=new MailboxStore(root);await bus.ensureInitialized(['lead','host','reviewer']);
 const rewards=new RewardAccounts(root);if(reviewers)await rewards.configure({active:reviewers!=='off',reviewers:reviewers==='off'?'all-registered':reviewers,confirm:true});
 const jobs=new SpecialistJobs(root,talent),hire={id:'job-a',talentId:'cinema-critic',profileId:'critic',issuer:'lead',host:'host',localReviewers:['lead','reviewer'],role:'Check continuity against current approved scene.',confirm:true};
 const content='fixture output';fs.writeFileSync(path.join(root,'clip.txt'),content);
 const report={id:'job-a',reviewer:'reviewer',disposition:'accepted',rubric:{outcome:35,evidence:25,quality:18,efficiency:12},reason:'Checked actual continuity.',lesson:'Repeat frame boundary checks.'};
 return {root,bus,rewards,jobs,hire,report,talent,artifactSha:hash(content)};
}

test('8 job artifact proof survives close',async t=>{
 const f=await fixture(t,['reviewer']);const a=await f.jobs.hire(f.hire);
 await f.bus.openRecovery('host',a.workId,'synthetic job');
 for(let i=0;i<2;i++)await f.bus.recordEvidence({agent:'host',workId:a.workId,subject:'observation '+i,statement:'fixture'});
 const h=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);
 await f.bus.acknowledge('host',[a.workId]);await f.bus.closeRecovery('host',a.workId,'done');
 const records=await f.bus.listEvidence(a.workId);let settled,error;try{settled=await f.jobs.review(f.report)}catch(e){error=e.message}
 assert.equal(settled?.status,'settled');
});
test('9 identical artifact should not earn two awards for same account',async t=>{
 const f=await fixture(t,['reviewer']);await f.jobs.hire(f.hire);await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);await f.jobs.review(f.report);
 await f.jobs.hire({...f.hire,id:'job-b',role:'Different synthetic check'});await f.jobs.handoff('job-b','host','clip.txt',f.artifactSha);
 let second,error;try{second=await f.jobs.review({...f.report,id:'job-b'})}catch(e){error=e.message}
 const balance=(await f.rewards.show('specialist:critic')).balance;
 assert.ok(balance<=90);
});
test('10 queue refusal before review send must permit safe retry',async t=>{
 const f=await fixture(t,['reviewer']);await f.jobs.hire(f.hire);await f.bus.configureRetention({maxUnreadPerSeat:1});
 const fill=await f.bus.send({from:'lead',to:'reviewer',kind:'task',subject:'filler',body:'synthetic'});
 let first,retry;try{await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha)}catch(e){first=e.message}
 await f.bus.acknowledge('reviewer',[fill.seq]);let result;try{result=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha)}catch(e){retry=e.message}
 assert.ok(result&&!retry);
});
