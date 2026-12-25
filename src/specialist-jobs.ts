import * as fs from 'node:fs';
import * as path from 'node:path';
import {createHash} from 'node:crypto';
import {MailboxStore} from './mailbox';
import {ProjectSpecialists} from './project-specialists';
import {TalentPlaybooks} from './talent-playbooks';
import {TalentDirectory} from './talent-directory';
import {RewardAccounts,Disposition} from './reward-accounts';
import {EvidenceStore,hashProjectArtifact} from './evidence';

type Job={id:string;talentId:string;profileId:string;issuer:string;host:string;role:string;revision:string;bookingStatus?:string;policySha256?:string};
type Delegation={jobId:string;workId:number;issuer:string;host:string;reviewer:string;profileId:string;revision:string;artifactPath:string;artifactSha256:string;proofId:string;reviewRequest:number};
const key=(x:unknown):x is string=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x);
const seat=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_.-]{1,64}$/.test(x);
const sha=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const digest=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function requireJob(x:unknown,e:string):asserts x{if(!x)throw Error(e);}
function directory(root:string,create=false):string|undefined{
 let cursor=fs.realpathSync(root);
 for(const part of ['.ai-bus','runtime','specialist-jobs']){
  const next=path.join(cursor,part);
  if(create){try{fs.mkdirSync(next);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}}
  if(!fs.existsSync(next))return undefined;
  const stat=fs.lstatSync(next);requireJob(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(next)===next,'unsafe_specialist_job_directory');cursor=next;
 }
 return cursor;
}
function read<T>(file:string):T|undefined{
 if(!fs.existsSync(file))return undefined;
 const stat=fs.lstatSync(file);requireJob(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=16384,'unsafe_specialist_job_record');
 return JSON.parse(fs.readFileSync(file,'utf8')) as T;
}
function write(file:string,val:unknown){
 const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(val)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function same(a:unknown,b:unknown){return digest(a)===digest(b);}
/** Narrow permission derived from a durable owner job and immutable dispatched review request.
 * No actor is impersonated; all callers still validate their actual authenticated principal. */
export function delegatedArtifactReviewer(root:string,workId:number,reviewer:string,claim:{id:string;subject:string;statement:string;recordedBy:string},specialist?:{id:string;revision:string}):boolean{
 const dir=directory(root);if(!dir)return false;
 const d=read<Delegation>(path.join(dir,'work-'+workId+'.json'));if(!d)return false;
 requireJob(key(d.jobId),'invalid_specialist_job_receipt');
 const job=read<Job>(path.join(dir,d.jobId+'.job.json'));
 const task=read<{workId:number}>(path.join(dir,d.jobId+'.task.json'));
 const handoff=read<{artifactPath:string;artifactSha256:string;proofId:string}>(path.join(dir,d.jobId+'.artifact.json'));
 return Boolean(job&&task&&handoff&&task.workId===workId&&d.workId===workId&&d.reviewer===reviewer&&reviewer!==job.host&&
  d.host===job.host&&d.issuer===job.issuer&&d.profileId===job.profileId&&d.revision===job.revision&&claim.recordedBy===job.host&&
  claim.id===d.proofId&&d.artifactPath===handoff.artifactPath&&d.artifactSha256===handoff.artifactSha256&&d.proofId===handoff.proofId&&
  claim.subject==='artifact:'+d.artifactPath&&claim.statement==='sha256:'+d.artifactSha256&&
  (!specialist||specialist.id===job.profileId&&specialist.revision===job.revision));
}
export function artifactReviewerAuthorized(root:string,workId:number,reviewer:string,issuer:string,claim:{id:string;subject:string;statement:string;recordedBy:string},specialist?:{id:string;revision:string}):boolean{
 const dir=directory(root);
 if(dir&&read(path.join(dir,'work-'+workId+'.job.json')))return delegatedArtifactReviewer(root,workId,reviewer,claim,specialist);
 return reviewer===issuer;
}
export class SpecialistJobs{
 readonly root:string;private bus:MailboxStore;
 constructor(root:string,private talent=new TalentDirectory()){this.root=fs.realpathSync(root);this.bus=new MailboxStore(this.root);}
 private async locked<T>(id:string,fn:(dir:string)=>Promise<T>){requireJob(key(id),'invalid_job_id');const dir=directory(this.root,true)!;
  const lock=path.join(dir,id+'.lock');write(lock,{pid:process.pid});try{return await fn(dir);}finally{fs.unlinkSync(lock);}
 }
 async hire(i:{id:string;talentId:string;profileId:string;issuer:string;host:string;role:string;confirm:boolean}){
  requireJob(i.confirm===true&&key(i.talentId)&&key(i.profileId)&&seat(i.issuer)&&seat(i.host)&&i.issuer!==i.host&&typeof i.role==='string'&&i.role.trim()&&i.role.length<=2000,'owner_hire_scope_required');
  return this.locked(i.id,async dir=>{
   const state=await this.bus.snapshot();requireJob(state.agents.includes(i.issuer)&&state.agents.includes(i.host)&&!state.halted,'registered_running_job_required');
   const talent=this.talent.exportTemplate(i.talentId),specialists=new ProjectSpecialists(this.root);
   let role=i.role+'\nTalent skills: '+talent.skills.join(', ')+'. Owner-curated guidance only, no privileges.';
   for(const lesson of (talent.skills.length?new TalentPlaybooks(this.talent).search(i.talentId,talent.skills.slice(0,8)).slice(0,3):[])){
    const b='\nLesson '+lesson.lesson.title+' (pin '+lesson.sha256+'): '+lesson.lesson.applicability+'; '+lesson.lesson.procedure.join(' ')+' Limits: '+lesson.lesson.limitations;
    if(Buffer.byteLength(role+b)<=4096)role+=b;
   }
   const profile={id:i.profileId,name:talent.name,role,authority:'review-recommendation'};
   const existing=specialists.list().find(p=>p.id===i.profileId);
   const jobFile=path.join(dir,i.id+'.job.json'),taskFile=path.join(dir,i.id+'.task.json');
   let job=read<Job>(jobFile);
   if(job){requireJob(job.talentId===i.talentId&&job.profileId===i.profileId&&job.issuer===i.issuer&&job.host===i.host&&job.role===i.role,'job_hire_conflict');}
   else{
    const revision=existing?specialists.show(i.profileId):specialists.enrollMemoryless(profile,true);
    requireJob(same(revision.record.profile,profile),'existing_specialist_profile_conflict');
    const accounts=new RewardAccounts(this.root);
    let policy=accounts.policyStatus();
    if(policy.sha256===null){await accounts.configure({active:true,reviewers:'all-registered',accountKinds:['specialist'],demeritsEnabled:true,confirm:true,hireOrigin:{jobId:i.id,talentId:i.talentId}});policy=accounts.policyStatus();}

    job={id:i.id,talentId:i.talentId,profileId:i.profileId,issuer:i.issuer,host:i.host,role:i.role,revision:revision.sha256,
     policySha256:policy.sha256!,bookingStatus:!policy.policy.active?'explicit-credits-off-preserved':!policy.policy.demeritsEnabled?'explicit-demerits-off-preserved':'active'};
    write(jobFile,job);
   }
   const task=read<{workId:number}>(taskFile);if(task)return {...job,...task,status:'already-hired'};
   requireJob(!read(path.join(dir,i.id+'.task-reserved.json')),'hire_send_indeterminate_reconcile');
   await this.talent.linkProject(job.talentId,this.root,job.profileId,true);
   write(path.join(dir,i.id+'.task-reserved.json'),{jobId:i.id});
   const work=await this.bus.send({from:i.issuer,to:i.host,kind:'task',subject:'Specialist job '+i.id,body:'Named specialist '+job.profileId+' revision '+job.revision+'. '+specialists.show(job.profileId).record.profile.role+' Finish and hand off an exact project-relative artifact. No added privileges.'});
   write(path.join(dir,'work-'+work.seq+'.job.json'),{id:i.id});write(taskFile,{workId:work.seq});return {...job,workId:work.seq,status:'hired'};
  });
 }
 async handoff(id:string,actor:string,artifactPath:string,artifactSha256:string,liveSeats:readonly string[]=[]){
  return this.locked(id,async dir=>{
   const job=read<Job>(path.join(dir,id+'.job.json')),task=read<{workId:number}>(path.join(dir,id+'.task.json'));
   requireJob(job&&task&&actor===job.host&&sha(artifactSha256),'only_job_host_may_handoff');
   const w=await this.bus.show(task.workId),state=await this.bus.snapshot();
   requireJob(w.to===actor&&w.from===job.issuer&&!w.archivedIn&&!w.supersededBy&&!w.expiredAt&&state.agents.includes(actor),'current_job_assignment_required');
   requireJob((await hashProjectArtifact(this.root,artifactPath)).sha256===artifactSha256,'artifact_digest_mismatch');
   const af=path.join(dir,id+'.artifact.json'),prior=read<{artifactPath:string;artifactSha256:string;proofId:string}>(af);
   let artifact=prior;
   if(artifact)requireJob(artifact.artifactPath===artifactPath&&artifact.artifactSha256===artifactSha256,'immutable_artifact_handoff');
   else{
    const proof=await this.bus.recordEvidence({agent:actor,workId:task.workId,subject:'artifact:'+artifactPath,statement:'sha256:'+artifactSha256});
    artifact={artifactPath,artifactSha256,proofId:proof.id};write(af,artifact);
   }
   const df=path.join(dir,'work-'+task.workId+'.json'),existing=read<Delegation>(df);
   if(existing)return {...existing,status:'review-requested'};
   requireJob(!read(path.join(dir,id+'.review-reserved.json')),'review_send_indeterminate_reconcile');
   const p=new RewardAccounts(this.root).policyStatus().policy;
   const eligible=state.agents.filter(s=>s!==actor&&(!p.active||p.reviewers==='all-registered'||(p.reviewers as string[]).includes(s)));
   // A baton is decision ownership, not proof of a live worker. No claim of availability.
   const reviewer=eligible.sort((a,b)=>Number(liveSeats.includes(b))-Number(liveSeats.includes(a))||(a===job.issuer?-1:b===job.issuer?1:a.localeCompare(b)))[0];
   if(!reviewer)return {jobId:id,workId:task.workId,status:'pending-independent-reviewer'};
   write(path.join(dir,id+'.review-reserved.json'),{reviewer,proofId:artifact.proofId});
   const m=await this.bus.send({from:actor,to:reviewer,kind:'note',preserveBaton:true,subject:'Independent specialist review '+id,body:'Review exact artifact '+artifactPath+' SHA256 '+artifactSha256+'. Submit specialist_job_review for job '+id+' with substantive scores, reason and educational lesson. No automatic model starts.'});
   const d:Delegation={jobId:id,workId:task.workId,issuer:job.issuer,host:actor,reviewer,profileId:job.profileId,revision:job.revision,...artifact,reviewRequest:m.seq};
   write(df,d);return {...d,status:'review-requested'};
  });
 }
 async review(i:{id:string;reviewer:string;disposition:Disposition|'needs-improvement';demeritPoints?:number;rubric:{outcome:number;evidence:number;quality:number;efficiency:number};reason:string;lesson:string}){
  return this.locked(i.id,async dir=>{
   const task=read<{workId:number}>(path.join(dir,i.id+'.task.json'));requireJob(task,'job_task_required');
   const d=read<Delegation>(path.join(dir,'work-'+task.workId+'.json'));requireJob(d&&d.reviewer===i.reviewer&&i.reviewer!==d.host,'only_selected_independent_reviewer');
   const state=await this.bus.snapshot();requireJob(state.agents.includes(i.reviewer)&&state.agents.includes(d.host),'registered_review_required');
   requireJob((await hashProjectArtifact(this.root,d.artifactPath)).sha256===d.artifactSha256,'artifact_changed_before_review');
   const proof=await new EvidenceStore(this.root).get(d.proofId);requireJob(delegatedArtifactReviewer(this.root,d.workId,i.reviewer,proof,{id:d.profileId,revision:d.revision}),'review_delegation_mismatch');
   const policy=new RewardAccounts(this.root).policyStatus().policy;
   requireJob((['accepted','valid-rejection','valid-hold'].includes(i.disposition)&&i.demeritPoints===undefined||i.disposition==='needs-improvement'&&Number.isSafeInteger(i.demeritPoints)&&i.demeritPoints!>=1&&i.demeritPoints!<=25)&&Object.values(i.rubric).every(Number.isSafeInteger)&&i.rubric.outcome>=0&&i.rubric.outcome<=40&&i.rubric.evidence>=15&&i.rubric.evidence<=25&&i.rubric.quality>=0&&i.rubric.quality<=20&&i.rubric.efficiency>=0&&i.rubric.efficiency<=15&&typeof i.reason==='string'&&i.reason.trim()&&i.reason.length<=1024&&typeof i.lesson==='string'&&i.lesson.trim()&&i.lesson.length<=1024,'substantive_review_required');
   const rf=path.join(dir,i.id+'.review.json'),receipt=read<{inputSha256:string;evidenceId:string}>(rf),inputSha256=digest(i);
   if(receipt)requireJob(receipt.inputSha256===inputSha256,'review_already_recorded_different_payload');
   const done=read<{result:unknown}>(path.join(dir,i.id+'.settled.json'));if(done)return {status:'already-settled',...done};
   if(proof.trust!=='verified')await this.bus.promoteEvidence({agent:i.reviewer,id:proof.id,kind:'artifact-digest'});
   const e=receipt??{inputSha256,evidenceId:(await this.bus.recordEvidence({agent:i.reviewer,workId:d.workId,subject:'specialist:'+d.profileId+':artifact:sha256:'+d.artifactSha256+':revision:'+d.revision,statement:'review:relayed-ai:'+(i.disposition==='accepted'?'accept':i.disposition==='valid-hold'?'hold':'reject')})).id};
   if(!receipt)write(rf,e);
   if(!policy.active||i.disposition==='needs-improvement'&&!policy.demeritsEnabled){
    const specialists=new ProjectSpecialists(this.root);
    try{await specialists.recordReview({id:d.profileId,revisionSha256:d.revision,artifactPath:d.artifactPath,artifactSha256:d.artifactSha256,workId:d.workId,evidenceId:e.evidenceId,recordedBy:i.reviewer,source:'relayed-ai',recommendation:i.disposition==='accepted'?'accept':i.disposition==='valid-hold'?'hold':'reject',confirm:true});}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    return {status:!policy.active?'review-recorded-booking-off':'review-recorded-demerits-off',evidenceId:e.evidenceId,bookingStatus:!policy.active?'explicit-credits-off-preserved':'explicit-demerits-off-preserved'};
   }
   const accounts=new RewardAccounts(this.root,{syncTalent:(root,id)=>this.talent.syncLinkedProject(root,id)});
   const common={account:'specialist:'+d.profileId,reviewer:i.reviewer,workId:d.workId,evidenceId:e.evidenceId,specialistRevision:d.revision,artifactProofId:d.proofId,reason:i.reason,lesson:i.lesson};
   let result;
   if(i.disposition==='needs-improvement'){
    if(!policy.demeritsEnabled)return {status:'review-recorded-demerits-off',evidenceId:e.evidenceId,bookingStatus:'explicit-demerits-off-preserved'};
    const nf=path.join(dir,i.id+'.negative.json');let negative=read<{id:string}>(nf);
    if(!negative){negative=await this.bus.recordEvidence({agent:i.reviewer,workId:d.workId,subject:'specialist:'+d.profileId+':negative:artifact:sha256:'+d.artifactSha256+':revision:'+d.revision,statement:'demerit:avoidable:'+i.demeritPoints+':'+digest([i.reason,i.lesson])});write(nf,negative);}
    result=await accounts.demerit({...common,negativeEvidenceId:negative.id,demeritPoints:i.demeritPoints!});
   }else result=await accounts.assess({...common,disposition:i.disposition,rubric:i.rubric});
   write(path.join(dir,i.id+'.settled.json'),{result});return {status:'settled',result};
  });
 }
}
if(require.main===module){(async()=>{
 const [command,root,raw]=process.argv.slice(2);requireJob(command==='hire'&&root&&raw,'usage: specialist-jobs hire ROOT JSON (owner explicit confirm=true)');
 const input=JSON.parse(raw);console.log(JSON.stringify(await new SpecialistJobs(root).hire(input)));
})().catch(()=>{console.error('specialist_job_refused');process.exitCode=1;});}
