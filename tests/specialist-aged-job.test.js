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

test('aged closed task with pending independent specialist review must remain reviewable under pressure',async t=>{
 const f=await fixture(t,['reviewer']); const job=await f.jobs.hire(f.hire);await f.bus.openRecovery('host',job.workId,'synthetic');const hand=await f.jobs.handoff('job-a','host','clip.txt',f.artifactSha);await f.bus.acknowledge('host',[job.workId]);await f.bus.closeRecovery('host',job.workId,'done');
 const later=new MailboxStore(f.root,{now:()=>Date.now()+2*86400000});await later.configureRetention({keepRecent:0,minAgeHours:0,pinnedAllowance:0,maxUnreadPerSeat:1});
 const archive=await later.archive({pressure:true, maxBatches:1});const work=await later.show(job.workId); const proof=(await later.listEvidence(job.workId)).find(x=>x.id===hand.proofId);
 let result,error;try{result=await f.jobs.review(f.report)}catch(e){error=e.message}
 assert.ok(result?.status==='settled','pending job artifact proof must remain independently reviewable even after aging');
});
