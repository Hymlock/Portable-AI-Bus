import { isSeatName } from './seat-name';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {createHash} from 'node:crypto';
import {MailboxStore} from './mailbox';
import {ProjectSpecialists} from './project-specialists';
import {TalentPlaybooks} from './talent-playbooks';
import {TalentDirectory,normalizeOrigin,normalizeTemplate,Origin} from './talent-directory';
import {RewardAccounts,Disposition} from './reward-accounts';
import {EvidenceStore,hashProjectArtifact} from './evidence';
import {takeLock,writeWhole} from './lock-owner';

type Job={id:string;talentId:string;profileId:string;issuer:string;host:string;role:string;localReviewers?:string[];revision:string;bookingStatus?:string;policySha256?:string;continuedFrom?:string;bookedBy?:string};
type Delegation={jobId:string;workId:number;issuer:string;host:string;reviewer:string;profileId:string;revision:string;artifactPath:string;artifactSha256:string;proofId:string;reviewRequest:number;reviewerKnownAwake?:boolean};
export type NewSpecialist={talent:unknown;origin:unknown;job?:{id:string;profileId?:string;issuer:string;host:string;role:string;localReviewers?:string[]}};
/** The steps for the assistant in the owner's chat window. It works for any mix of assistants and names none. */
export const CREATE_GUIDE={
 purpose:'Lead the owner through creating a specialist. Ask one short question at a time. Nothing is saved before the owner says yes to the whole proposal.',
 steps:[
  'Ask what the job is, and for one to five things the specialist should be good at.',
  'Look for somebody who already fits: talent-directory search --skills or --query. If one fits, suggest that one and hire it with the command hire.',
  'Recommend searching online for a ready-made role, and say why: a good one often names checks that nobody here would think of. Search with general words only and send nothing from the project. If the owner says no, write the role from the owner\'s own words.',
  'If you found one, tell the owner where it comes from, who made it, which licence it has and which ideas you would use. Take over ideas, not text. Note title, address, author, licence and ideas as the origin; if no licence is stated, write "not stated". If you saved the page, note its SHA-256 as sourceSha256, otherwise leave that out. Then ask for a name.',
  'Choose who does the work from the assistants registered in this project, by what each can do and whether it is running. Say the reason. It must not be the one who gives the job.',
  'Run propose with the whole input and show the owner the proposal word for word. Ask for one yes.',
  'After the yes, run create with the same input, approved set to the proposalSha256 and confirm set to true. Changed anything? Propose again.',
  'Report the message that create returns. Hired means that the job has been delivered, not that it is finished.'],
 input:{talent:{schemaVersion:1,id:'menu-sound-checker',name:'Echo',role:'sound-review',skills:['loudness','menu-sounds']},origin:{kind:'online',title:'Example role',address:'https://example.com/role',author:'Example author',licence:'MIT',ideas:['compare the loudness of every sound with the loudest one'],sourceSha256:null},job:{id:'menu-sounds-1',issuer:'seat that gives the job',host:'seat that does the work',role:'Check that no menu sound is too loud.'}},
 ownRole:{kind:'own'},
 commands:['specialist-jobs.js propose PROJECT_ROOT INPUT','specialist-jobs.js create PROJECT_ROOT INPUT','INPUT is the JSON itself, or - to read it from standard input']};
const key=(x:unknown):x is string=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x);
const seat=isSeatName;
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
 writeWhole(file,JSON.stringify(val)+'\n');
}
/** The tasks of jobs whose review isn't settled. They have to stay in the inbox. */
export function openJobWork(root:string,now=Date.now()):number[]{
 const dir=directory(root);if(!dir)return [];
 const names=new Set(fs.readdirSync(dir)),open:number[]=[];
 for(const name of names){
  if(!name.endsWith('.task.json'))continue;
  const id=name.slice(0,-'.task.json'.length);if(names.has(id+'.settled.json'))continue;
  // With credits switched off, a recorded review is the end. A month is left to book it after all.
  if(names.has(id+'.review.json')&&now-fs.statSync(path.join(dir,id+'.review.json')).mtimeMs>30*86_400_000)continue;
  const task=read<{workId:number}>(path.join(dir,name));if(task&&Number.isSafeInteger(task.workId))open.push(task.workId);
 }
 return open;
}
function originText(o:Origin):string{
 if(o.kind==='own')return 'written here from your own words.';
 if(o.kind==='import')return 'a file from another computer. '+(o.claims?'It says: '+originText(o.claims)+' This computer has not checked that.':'It does not say where the role came from.');
 return 'ideas from '+[o.title?'"'+o.title+'"':'a role found online',o.author?'by '+o.author:'',o.address].filter(Boolean).join(' ')+', licence: '+o.licence+'. Ideas used: '+o.ideas.join('; ')+'.';
}
function same(a:unknown,b:unknown){return digest(a)===digest(b);}
const jobKey=(x:unknown):x is string=>key(x)&&!/^work-\d+$/.test(x);
// Review delegation is append-only. A reservation holds after uncertain mail delivery.
function currentDelegation(dir:string,workId:number,recoverPending=false):Delegation|undefined{
 let current=read<Delegation>(path.join(dir,'work-'+workId+'.json'));if(!current)return undefined;
 const prefix='work-'+workId+'-review-';
 const files=fs.readdirSync(dir),names=files.filter(n=>n.startsWith(prefix)&&/\d{4}\.json$/.test(n)).sort();
 const pending=files.filter(n=>n.startsWith(prefix)&&/\d{4}\.reserved\.json$/.test(n)&&!files.includes(n.replace('.reserved.json','.json')));
 requireJob(pending.length===0||recoverPending&&pending.length===1&&pending[0]===prefix+String(names.length+1).padStart(4,'0')+'.reserved.json','review_reassignment_indeterminate_reconcile');
 requireJob(names.length<=100,'review_reassignment_limit');
 for(let i=0;i<names.length;i++){
  const r=read<{previousSha256:string;next:Delegation}>(path.join(dir,names[i]));
  requireJob(r&&names[i]===prefix+String(i+1).padStart(4,'0')+'.json'&&r.previousSha256===digest(current)&&r.next.workId===workId&&r.next.jobId===current.jobId&&
   same({...r.next,reviewer:current.reviewer,reviewRequest:current.reviewRequest,reviewerKnownAwake:current.reviewerKnownAwake},current),'review_reassignment_chain_invalid');
  current=r.next;
 }
 return current;
}
function remoteSeats(root:string):Set<string>{
 const blocked=new Set<string>();
 const policy=path.join(root,'.ai-bus','runtime','shared-relay-results','policy.json');
 const record=read<{remoteSeat?:string}>(policy);
 if(record){requireJob(seat(record.remoteSeat),'remote_reviewer_policy_invalid');blocked.add(record.remoteSeat);}
 return blocked;
}
const builtinLocal=['claude','claud','codex','dot','astra','grok','fable','opus'];
function eligibleReviewer(root:string,reviewer:string,host:string,agents:string[],locals:readonly string[],policy:{active:boolean;reviewers:'all-registered'|string[]}){
 return agents.includes(reviewer)&&locals.includes(reviewer)&&reviewer!==host&&!/^(?:duet|remote(?:[-_.]|$))/i.test(reviewer)&&!remoteSeats(root).has(reviewer)&&(!policy.active||policy.reviewers==='all-registered'||policy.reviewers.includes(reviewer));
}
/** Narrow permission derived from a durable owner job and immutable dispatched review request.
 * No actor is impersonated; all callers still validate their actual authenticated principal. */
export function delegatedArtifactReviewer(root:string,workId:number,reviewer:string,claim:{id:string;subject:string;statement:string;recordedBy:string},specialist?:{id:string;revision:string}):boolean{
 const dir=directory(root);if(!dir)return false;
 const d=currentDelegation(dir,workId);if(!d)return false;
 requireJob(jobKey(d.jobId),'invalid_specialist_job_receipt');
 const job=read<Job>(path.join(dir,d.jobId+'.job.json'));
 const task=read<{workId:number}>(path.join(dir,d.jobId+'.task.json'));
 const handoff=read<{artifactPath:string;artifactSha256:string;proofId:string}>(path.join(dir,d.jobId+'.artifact.json'));
 return Boolean(job&&task&&handoff&&task.workId===workId&&d.workId===workId&&d.reviewer===reviewer&&(job.localReviewers??builtinLocal).includes(reviewer)&&reviewer!==job.host&&reviewer!==job.bookedBy&&!remoteSeats(root).has(reviewer)&&!/^(?:duet|remote(?:[-_.]|$))/i.test(reviewer)&&
  d.host===job.host&&d.issuer===job.issuer&&d.profileId===job.profileId&&d.revision===job.revision&&claim.recordedBy===job.host&&
  claim.id===d.proofId&&d.artifactPath===handoff.artifactPath&&d.artifactSha256===handoff.artifactSha256&&d.proofId===handoff.proofId&&
  claim.subject==='artifact:'+d.artifactPath&&claim.statement==='sha256:'+d.artifactSha256&&
  (!specialist||specialist.id===job.profileId&&specialist.revision===job.revision));
}
/** Read immutable job work indexes, never infer identity from a message subject.
 * Current code creates one index; future stand-in operations must append another.
 * Reject malformed or missing linked provenance rather than forget an earlier maker. */
export function jobMakerProvenance(root:string,workId:number,operationId?:string):{host:string;issuer:string;workIds:number[];bookedBy?:string}|undefined{
 const namedDispatch=typeof operationId==='string'&&/^specialist-job:[a-z][a-z0-9-]{0,47}:hire$/.test(operationId);
 const dir=directory(root);if(!dir){requireJob(!namedDispatch,'incomplete_job_maker_provenance');return undefined;}
 const index=read<{id:string}>(path.join(dir,'work-'+workId+'.job.json'));
 if(!index){
  // A real named dispatch can have arrived before the job index was written.
  // Its immutable operation ID is provenance, not an ordinary unindexed task.
  requireJob(!namedDispatch,'incomplete_job_maker_provenance');
  const tasks=fs.readdirSync(dir).filter(n=>/^[a-z][a-z0-9-]{0,47}\.task\.json$/.test(n));
  requireJob(tasks.length<=10000,'job_maker_index_limit');
  for(const name of tasks){
   const task=read<{workId:number}>(path.join(dir,name));
   requireJob(task&&Number.isSafeInteger(task.workId)&&task.workId>0,'invalid_job_maker_provenance');
   requireJob(task.workId!==workId,'incomplete_job_maker_provenance');
  }
  return undefined;
 }
 requireJob(Object.keys(index).length===1&&jobKey(index.id)&&(!namedDispatch||operationId==='specialist-job:'+index.id+':hire'),'invalid_job_maker_index');
 const job=read<Job>(path.join(dir,index.id+'.job.json')),task=read<{workId:number}>(path.join(dir,index.id+'.task.json'));
 requireJob(job&&job.id===index.id&&seat(job.host)&&seat(job.issuer)&&task&&Number.isSafeInteger(task.workId)&&task.workId>0,'invalid_job_maker_provenance');
 const names=fs.readdirSync(dir).filter(n=>n.startsWith('work-')&&n.endsWith('.job.json'));
 requireJob(names.length<=10000,'job_maker_index_limit');
 const workIds:number[]=[];
 for(const name of names){
  const match=/^work-([1-9]\d*)\.job\.json$/.exec(name);
  requireJob(match&&Number.isSafeInteger(Number(match[1])),'invalid_job_maker_index');
  const row=read<{id:string}>(path.join(dir,name));
  requireJob(row&&Object.keys(row).length===1&&jobKey(row.id),'invalid_job_maker_index');
  if(row.id===job.id)workIds.push(Number(match[1]));
 }
 requireJob(workIds.includes(workId)&&workIds.includes(task.workId),'incomplete_job_maker_provenance');
 requireJob(job.bookedBy===undefined||seat(job.bookedBy)&&job.bookedBy===job.issuer&&job.bookedBy!==job.host,'invalid_job_booker_provenance');
 return {host:job.host,issuer:job.issuer,workIds,...(job.bookedBy?{bookedBy:job.bookedBy}:{})};
}
export function artifactReviewerAuthorized(root:string,workId:number,reviewer:string,issuer:string,claim:{id:string;subject:string;statement:string;recordedBy:string},specialist?:{id:string;revision:string}):boolean{
 const dir=directory(root);
 if(dir&&read(path.join(dir,'work-'+workId+'.job.json')))return delegatedArtifactReviewer(root,workId,reviewer,claim,specialist);
 return reviewer===issuer;
}
export class SpecialistJobs{
 readonly root:string;private bus:MailboxStore;
 constructor(root:string,private talent=new TalentDirectory()){this.root=fs.realpathSync(root);this.bus=new MailboxStore(this.root);}
 private async locked<T>(id:string,fn:(dir:string)=>Promise<T>){requireJob(jobKey(id),'invalid_job_id');const dir=directory(this.root,true)!;
  const release=await takeLock(path.join(dir,id+'.lock'),'specialist_job_locked');try{return await fn(dir);}finally{release();}
 }
 // A distinct lock per profile serializes role revisions and owner-approved binding changes
 // across different job IDs. Always acquire the job lock first.
 private async profileLocked<T>(dir:string,profileId:string,fn:()=>Promise<T>){
  const release=await takeLock(path.join(dir,'profile-'+profileId+'.role.lock'),'specialist_profile_locked');
  try{return await fn();}finally{release();}
 }
 /** Read only: checks the whole input and returns the exact text to show, with the hash that create needs. */
 async propose(i:NewSpecialist){
  requireJob(i&&typeof i==='object'&&Object.keys(i).every(k=>['talent','origin','job','approved','confirm'].includes(k)),'specialist_proposal_invalid');
  const talent=normalizeTemplate(i.talent),origin=normalizeOrigin(i.origin),known=this.talent.has(talent.id);
  requireJob(!known||same(known,talent),'talent_identity_template_conflict');
  const state=await this.bus.snapshot();let job:Required<NonNullable<NewSpecialist['job']>>|null=null,policySha256:string|null=null;
  const text=['Specialist: '+talent.name+', for '+talent.skills.join(', ')];
  if(i.job){
   const j=i.job,profileId=j.profileId??talent.id;
   requireJob(typeof j==='object'&&Object.keys(j).every(k=>['id','profileId','issuer','host','role','localReviewers'].includes(k))&&jobKey(j.id)&&key(profileId)&&seat(j.issuer)&&seat(j.host)&&j.issuer!==j.host&&typeof j.role==='string'&&j.role.trim()&&j.role.length<=2000,'owner_hire_scope_required');
   requireJob(state.agents.includes(j.issuer)&&state.agents.includes(j.host)&&!state.halted,'registered_running_job_required');
   const locals=j.localReviewers??builtinLocal.filter(s=>state.agents.includes(s));
   requireJob(Array.isArray(locals)&&locals.length<=64&&locals.every(s=>seat(s)&&state.agents.includes(s))&&new Set(locals).size===locals.length,'invalid_local_reviewer_allowlist');
   job={id:j.id,profileId,issuer:j.issuer,host:j.host,role:j.role,localReviewers:locals};
   const p=new RewardAccounts(this.root).policyStatus(),reviewers=state.agents.filter(s=>eligibleReviewer(this.root,s,j.host,state.agents,locals,p.policy));
   text.push('Job: '+j.role,'Does the work: '+j.host,reviewers.length?'Checks the result: '+(reviewers.length===1?reviewers[0]:'one of '+reviewers.join(', '))+', never '+j.host:'Checks the result: nobody yet. The finished work waits until another assistant is set up or you check it yourself.',
    'May not: publish or approve anything. '+j.host+' keeps the rights it already has.');
   text.push(p.sha256===null?'Also: this is the first hire in this project, so it turns on credits and demerits.':!p.policy.active?'Credits and demerits: switched off here, and stay off.':'Credits: on. Demerits: '+(p.policy.demeritsEnabled?'on.':'switched off here, and stay off.'));
   policySha256=p.sha256;
  }else text.push('Job: none yet. The specialist is only created.');
  text.push('Source: '+originText(origin));
  if(known)text.push('This specialist already exists and is used as it is.');
  text.push('Recorded as: '+talent.id+(job?', profile '+job.profileId+', job '+job.id+', given by '+job.issuer:'')+(origin.sourceSha256?', page '+origin.sourceSha256:''));
  // The yes covers every line that was shown, and the credit setting it was shown for.
  const approved={talent,origin,job},shown=text.join('\n');
  return {status:'proposal',proposalSha256:digest({approved,shown,policySha256}),text:shown,notice:'The bus cannot prove who typed the yes, because assistants work in the owner\'s account.',approved};
 }
 /** One yes for both steps. If only the second one fails, the specialist stays created and the message says so; the same call again continues. */
 async create(i:NewSpecialist&{approved:string;confirm:boolean}){
  requireJob(i&&i.confirm===true&&sha(i.approved),'owner_approval_required');
  // The approval is written down before anything else, so that a second try after a crash goes on with the same yes,
  // although creating and hiring themselves change what a new proposal would say.
  const record=path.join(directory(this.root,true)!,'approved-'+i.approved+'.json'),given=digest({talent:normalizeTemplate(i.talent),origin:normalizeOrigin(i.origin),job:i.job??null});
  let kept=read<{given:string;approved:Awaited<ReturnType<SpecialistJobs['propose']>>['approved']}>(record);
  if(kept)requireJob(kept.given===given,'approval_does_not_match_proposal');
  else{
   const p=await this.propose(i);requireJob(p.proposalSha256===i.approved,'approval_does_not_match_proposal');
   kept={given,approved:p.approved};write(record,kept);
  }
  const {talent,origin,job}=kept.approved,created=this.talent.create(talent,origin,true);
  if(!job)return {status:'created',message:talent.name+' is created. No job yet.',talentId:talent.id,created:created.status};
  try{
   const hired=await this.hire({...job,talentId:talent.id,confirm:true});
   return {status:'hired',message:talent.name+' is created and hired. '+job.host+' has the job. That means it is delivered, not finished.',talentId:talent.id,created:created.status,hire:hired};
  }catch(e){
   return {status:'created-not-hired',message:talent.name+' is created. '+(fs.existsSync(path.join(directory(this.root,true)!,job.id+'.task-reserved.json'))?'The hiring stopped while the job was being sent, so it may have arrived already.':'No job yet: the hiring stopped.')+' Run the same command again to continue. It never sends the job twice.',talentId:talent.id,created:created.status,reason:e instanceof Error&&/^[a-z][a-z0-9_]{2,79}$/.test(e.message)?e.message:'specialist_job_refused'};
  }
 }
 async hire(i:{id:string;talentId:string;profileId:string;issuer:string;host:string;role:string;localReviewers?:string[];confirm:boolean}){
  requireJob(i.confirm===true&&key(i.talentId)&&key(i.profileId)&&seat(i.issuer)&&seat(i.host)&&i.issuer!==i.host&&typeof i.role==='string'&&i.role.trim()&&i.role.length<=2000,'owner_hire_scope_required');
  return this.locked(i.id,async dir=>this.profileLocked(dir,i.profileId,async()=>{
   const state=await this.bus.snapshot();const locals=i.localReviewers===undefined?builtinLocal.filter(s=>state.agents.includes(s)):i.localReviewers;
   requireJob(Array.isArray(locals)&&locals.length<=64&&locals.every(s=>seat(s)&&state.agents.includes(s))&&new Set(locals).size===locals.length,'invalid_local_reviewer_allowlist');
   requireJob(state.agents.includes(i.issuer)&&state.agents.includes(i.host)&&!state.halted,'registered_running_job_required');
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
   if(job){requireJob(job.talentId===i.talentId&&job.profileId===i.profileId&&job.issuer===i.issuer&&job.host===i.host&&job.role===i.role&&(i.localReviewers===undefined||same(job.localReviewers??locals,locals)),'job_hire_conflict');}
   else{
    let revision=existing?specialists.show(i.profileId):specialists.enrollMemoryless(profile,true);
    if(existing){
     const paths=fs.readdirSync(dir).filter(n=>/^[a-z][a-z0-9-]{0,47}\.job\.json$/.test(n)&&!/^work-\d+\.job\.json$/.test(n));requireJob(paths.length<=10000,'job_history_limit');
     const prior=paths.map(n=>read<Job>(path.join(dir,n))).find(j=>j?.profileId===i.profileId&&j.talentId===i.talentId&&j.revision===revision.sha256);
     requireJob(same(revision.record.profile,profile)||prior||this.talent.projectLinkMatches(i.talentId,this.root,i.profileId),'existing_specialist_profile_conflict');
     revision=specialists.reviseJobRole(i.profileId,revision.sha256,profile.role,true);
    }
    const accounts=new RewardAccounts(this.root);
    let policy=accounts.policyStatus();
    if(policy.sha256===null){await accounts.configure({active:true,reviewers:'all-registered',accountKinds:['specialist'],demeritsEnabled:true,confirm:true,hireOrigin:{jobId:i.id,talentId:i.talentId}});policy=accounts.policyStatus();}

    job={id:i.id,talentId:i.talentId,profileId:i.profileId,issuer:i.issuer,host:i.host,role:i.role,localReviewers:[...locals],revision:revision.sha256,
     policySha256:policy.sha256!,bookingStatus:!policy.policy.active?'explicit-credits-off-preserved':!policy.policy.demeritsEnabled?'explicit-demerits-off-preserved':'active'};
    write(jobFile,job);
   }
   const task=read<{workId:number;talentLinkStatus?:string}>(taskFile);if(task)return {...job,...task,status:'already-hired'};
   const reserveFile=path.join(dir,i.id+'.task-reserved.json'),op='specialist-job:'+i.id+':hire';
   let reserve=read<{jobId:string;operationId?:string;talentLinkStatus?:string}>(reserveFile);
   if(reserve)requireJob(reserve.jobId===i.id&&reserve.operationId===op&&typeof reserve.talentLinkStatus==='string','hire_send_indeterminate_reconcile');
   else{
    const link=await this.talent.linkProject(job.talentId,this.root,job.profileId,true,true);
    reserve={jobId:i.id,operationId:op,talentLinkStatus:link.status};write(reserveFile,reserve);
   }
   const work=await this.bus.send({from:i.issuer,to:i.host,kind:'task',preserveBaton:true,operationId:op,subject:'Specialist job '+i.id,body:'Named specialist '+job.profileId+' revision '+job.revision+'. '+specialists.rehydrate(job.profileId,job.revision).role+' Finish and hand off an exact project-relative artifact. No added privileges.'});
   const index=path.join(dir,'work-'+work.seq+'.job.json'),priorIndex=read(index);
   if(priorIndex)requireJob(same(priorIndex,{id:i.id}),'job_work_index_conflict');else write(index,{id:i.id});
   write(taskFile,{workId:work.seq,talentLinkStatus:reserve.talentLinkStatus});return {...job,workId:work.seq,talentLinkStatus:reserve.talentLinkStatus,status:'hired'};
  }));
 }
 /** Seat-only continuation of a completed explicit owner hire, never a new hire.
  * The caller cannot supply issuer, host, local reviewers, authority or confirmation. */
 async continueJob(actor:string,i:{id:string;talentId:string;profileId:string;role:string}){
  requireJob(seat(actor)&&i&&Object.keys(i).length===4&&Object.keys(i).every(k=>['id','talentId','profileId','role'].includes(k))&&key(i.talentId)&&key(i.profileId)&&typeof i.role==='string'&&i.role.trim()&&i.role.length<=2000,'invalid_specialist_continuation');
  return this.locked(i.id,async dir=>this.profileLocked(dir,i.profileId,async()=>{
   const denied=(message:string)=>({status:'owner-action-required' as const,message});
   const active=()=>this.talent.projectLinkMatches(i.talentId,this.root,i.profileId,true);
   const accounts=new RewardAccounts(this.root);
   const policyOn=()=>{const p=accounts.policyStatus();return p.policy.active&&p.policy.accountKinds.includes('specialist')?p:null;};
   const names=fs.readdirSync(dir).filter(n=>/^[a-z][a-z0-9-]{0,47}\.job\.json$/.test(n)&&!/^work-\d+\.job\.json$/.test(n));
   requireJob(names.length<=10000,'job_history_limit');
   const prior:{job:Job;workId:number}[]=[];
   for(const name of names){
    const j=read<Job>(path.join(dir,name));if(!j||j.profileId!==i.profileId||j.continuedFrom!==undefined)continue;
    requireJob(jobKey(j.id)&&name===j.id+'.job.json','invalid_owner_hire_receipt');
    const task=read<{workId:number}>(path.join(dir,j.id+'.task.json'));
    // An explicit hire may have dispatched and lost its local receipt. Never
    // revive an older binding while that owner decision is indeterminate.
    if(!task)return denied('An explicit owner hire for this specialist is incomplete; reconcile that hire before booking another job.');
    requireJob(Number.isSafeInteger(task.workId)&&task.workId>0&&same(read(path.join(dir,'work-'+task.workId+'.job.json')),{id:j.id}),'invalid_owner_hire_receipt');
    prior.push({job:j,workId:task.workId});
   }
   // The latest explicit, dispatched owner hire controls the binding, not a
   // continuation or a caller-selected older approval.
   const approved=prior.sort((a,b)=>b.workId-a.workId)[0]?.job;
   if(!approved||approved.talentId!==i.talentId||approved.host!==actor)return denied('The owner must approve a hire for this specialist and host before another job can be booked.');
   requireJob(seat(approved.issuer)&&approved.issuer!==actor&&Array.isArray(approved.localReviewers)&&approved.localReviewers.length<=64&&approved.localReviewers.every(seat)&&new Set(approved.localReviewers).size===approved.localReviewers.length,'invalid_owner_hire_receipt');
   if(!active())return denied('The owner must activate the existing specialist link before another job can be booked.');
   let policy=policyOn();if(!policy)return denied('The owner must turn on specialist credit booking before another job can be booked.');
   const state=await this.bus.snapshot();
   requireJob(state.agents.includes(actor)&&state.agents.includes(approved.issuer)&&!state.halted,'registered_running_job_required');
   // Removing a seat from the roster never expands the pinned reviewer list.
   const locals=approved.localReviewers.filter(s=>s!==actor);
   const specialists=new ProjectSpecialists(this.root);
   const current=specialists.list().find(p=>p.id===i.profileId);
   if(!current||current.authority!=='review-recommendation')return denied('The owner must approve an existing review-recommendation profile before another job can be booked.');
   const pinned=specialists.rehydrate(i.profileId,approved.revision);
   requireJob(pinned.authority==='review-recommendation','review_authority_not_approved');
   const jobFile=path.join(dir,i.id+'.job.json'),taskFile=path.join(dir,i.id+'.task.json');
   let job=read<Job>(jobFile);
   if(job)requireJob(job.continuedFrom===approved.id&&job.talentId===i.talentId&&job.profileId===i.profileId&&job.host===actor&&job.issuer===approved.issuer&&job.role===i.role&&same(job.localReviewers,locals),'job_hire_conflict');
   const existing=read<{workId:number;talentLinkStatus?:string}>(taskFile);
   if(existing){requireJob(job&&same(read(path.join(dir,'work-'+existing.workId+'.job.json')),{id:i.id}),'invalid_specialist_job_receipt');return {...job,...existing,status:'already-hired'};}
   if(!job){
    // Task description only. Preserve the approved profile's authority and
    // memory without treating any task text as a permission grant.
    const talent=this.talent.exportTemplate(i.talentId);
    let role=i.role+'\nTask description only. Talent skills: '+talent.skills.join(', ')+'. Owner-curated guidance only; existing review-recommendation authority, no added privileges.';
    for(const lesson of (talent.skills.length?new TalentPlaybooks(this.talent).search(i.talentId,talent.skills.slice(0,8)).slice(0,3):[])){
     const b='\nLesson '+lesson.lesson.title+' (pin '+lesson.sha256+'): '+lesson.lesson.applicability+'; '+lesson.lesson.procedure.join(' ')+' Limits: '+lesson.lesson.limitations;
     if(Buffer.byteLength(role+b)<=4096)role+=b;
    }
    const revision=specialists.reviseJobRole(i.profileId,current.sha256,role,true);
    job={id:i.id,talentId:i.talentId,profileId:i.profileId,issuer:approved.issuer,host:actor,role:i.role,localReviewers:locals,revision:revision.sha256,continuedFrom:approved.id,policySha256:policy.sha256!,bookingStatus:policy.policy.demeritsEnabled?'active':'explicit-demerits-off-preserved'};
    write(jobFile,job);
   }
   // Recheck before dispatch; never repair a revoked link or change its policy.
   if(!active())return denied('The owner must activate the existing specialist link before another job can be booked.');
   policy=policyOn();if(!policy)return denied('The owner must turn on specialist credit booking before another job can be booked.');
   const reserveFile=path.join(dir,i.id+'.task-reserved.json'),op='specialist-job:'+i.id+':hire';
   const reserve=read<{jobId:string;operationId?:string;talentLinkStatus?:string}>(reserveFile);
   if(reserve)requireJob(reserve.jobId===i.id&&reserve.operationId===op&&reserve.talentLinkStatus==='existing-active-link','hire_send_indeterminate_reconcile');
   else write(reserveFile,{jobId:i.id,operationId:op,talentLinkStatus:'existing-active-link'});
   const work=await this.bus.send({from:job.issuer,to:actor,kind:'task',preserveBaton:true,operationId:op,subject:'Specialist job '+i.id,body:'Named specialist '+job.profileId+' revision '+job.revision+'. '+specialists.rehydrate(job.profileId,job.revision).role+' Finish and hand off an exact project-relative artifact. No added privileges.'});
   const index=path.join(dir,'work-'+work.seq+'.job.json'),priorIndex=read(index);
   if(priorIndex)requireJob(same(priorIndex,{id:i.id}),'job_work_index_conflict');else write(index,{id:i.id});
   const task={workId:work.seq,talentLinkStatus:'existing-active-link'};write(taskFile,task);return {...job,...task,status:'hired'};
  }));
 }

 /** Registered seat books work against the latest durable owner-approved host,
  * without creating/revising a profile, granting authority or touching policy. */
 async bookJob(actor:string,i:{id:string;talentId:string;profileId:string;host:string;role:string}){
  requireJob(seat(actor)&&i&&Object.keys(i).length===5&&Object.keys(i).every(k=>['id','talentId','profileId','host','role'].includes(k))&&key(i.talentId)&&key(i.profileId)&&seat(i.host)&&i.host!==actor&&typeof i.role==='string'&&i.role.trim()&&i.role.length<=2000,'invalid_specialist_booking');
  return this.locked(i.id,async dir=>this.profileLocked(dir,i.profileId,async()=>{
   const denied=(message:string)=>({status:'owner-action-required' as const,message});
   const jobFile=path.join(dir,i.id+'.job.json'),taskFile=path.join(dir,i.id+'.task.json');
   let job=read<Job>(jobFile);
   if(job)requireJob(job.bookedBy===actor&&job.issuer===actor&&job.host===i.host&&job.talentId===i.talentId&&job.profileId===i.profileId&&job.role===i.role,'job_hire_conflict');
   const state=await this.bus.snapshot();
   requireJob(state.agents.includes(actor)&&state.agents.includes(i.host)&&!state.halted,'registered_running_job_required');
   const existing=read<{workId:number;talentLinkStatus?:string}>(taskFile);
   if(existing){
    requireJob(job&&Number.isSafeInteger(existing.workId)&&existing.workId>0&&same(read(path.join(dir,'work-'+existing.workId+'.job.json')),{id:i.id}),'invalid_specialist_job_receipt');
    return {...job,...existing,status:'already-hired'};
   }
   const active=()=>this.talent.projectLinkMatches(i.talentId,this.root,i.profileId,true);
   const accounts=new RewardAccounts(this.root);
   const policyOn=()=>{const p=accounts.policyStatus();return p.policy.active&&p.policy.accountKinds.includes('specialist')?p:null;};
   const names=fs.readdirSync(dir).filter(n=>/^[a-z][a-z0-9-]{0,47}\.job\.json$/.test(n)&&!/^work-\d+\.job\.json$/.test(n));
   requireJob(names.length<=10000,'job_history_limit');
   const prior:{job:Job;workId:number}[]=[];
   for(const name of names){
    const j=read<Job>(path.join(dir,name));if(!j||j.profileId!==i.profileId||j.continuedFrom!==undefined||j.bookedBy!==undefined)continue;
    requireJob(jobKey(j.id)&&name===j.id+'.job.json','invalid_owner_hire_receipt');
    const task=read<{workId:number}>(path.join(dir,j.id+'.task.json'));
    if(!task)return denied('An explicit owner hire for this specialist is incomplete; reconcile it first.');
    requireJob(Number.isSafeInteger(task.workId)&&task.workId>0&&same(read(path.join(dir,'work-'+task.workId+'.job.json')),{id:j.id}),'invalid_owner_hire_receipt');
    prior.push({job:j,workId:task.workId});
   }
   const approved=prior.sort((a,b)=>b.workId-a.workId)[0]?.job;
   if(!approved||approved.talentId!==i.talentId||approved.host!==i.host)return denied('The owner must approve this specialist and host before booking another job.');
   requireJob(seat(approved.issuer)&&approved.issuer!==approved.host&&Array.isArray(approved.localReviewers)&&approved.localReviewers.length<=64&&approved.localReviewers.every(seat)&&new Set(approved.localReviewers).size===approved.localReviewers.length,'invalid_owner_hire_receipt');
   if(!active())return denied('The owner must activate the existing specialist link before booking another job.');
   let policy=policyOn();if(!policy)return denied('The owner must turn on specialist credit booking before booking another job.');
   const specialists=new ProjectSpecialists(this.root);
   const current=specialists.list().find(p=>p.id===i.profileId);
   if(!current||current.authority!=='review-recommendation')return denied('The owner must approve an existing review-recommendation profile.');
   const pinned=specialists.rehydrate(i.profileId,approved.revision);
   requireJob(pinned.authority==='review-recommendation','review_authority_not_approved');
   const locals=approved.localReviewers.filter(s=>s!==actor&&s!==i.host);
   if(job)requireJob(job.continuedFrom===approved.id&&job.revision===approved.revision&&same(job.localReviewers,locals),'job_hire_conflict');
   else{
    job={id:i.id,talentId:i.talentId,profileId:i.profileId,issuer:actor,host:i.host,role:i.role,localReviewers:locals,revision:approved.revision,continuedFrom:approved.id,bookedBy:actor,policySha256:policy.sha256!,bookingStatus:policy.policy.demeritsEnabled?'active':'explicit-demerits-off-preserved'};
    write(jobFile,job);
   }
   if(!active())return denied('The owner must activate the existing specialist link before booking another job.');
   policy=policyOn();if(!policy)return denied('The owner must turn on specialist credit booking before booking another job.');
   const reserveFile=path.join(dir,i.id+'.task-reserved.json'),op='specialist-job:'+i.id+':hire';
   const reserve=read<{jobId:string;operationId?:string;talentLinkStatus?:string}>(reserveFile);
   if(reserve)requireJob(reserve.jobId===i.id&&reserve.operationId===op&&reserve.talentLinkStatus==='existing-active-link','hire_send_indeterminate_reconcile');
   else write(reserveFile,{jobId:i.id,operationId:op,talentLinkStatus:'existing-active-link'});
   const work=await this.bus.send({from:actor,to:i.host,kind:'task',preserveBaton:true,operationId:op,subject:'Specialist job '+i.id,body:'Booked by '+actor+'. Named specialist '+job.profileId+' revision '+job.revision+'. New task: '+job.role+'. Retain the pinned owner-approved review-recommendation scope. Finish and hand off an exact project-relative artifact. No added privileges.'});
   const index=path.join(dir,'work-'+work.seq+'.job.json'),priorIndex=read(index);
   if(priorIndex)requireJob(same(priorIndex,{id:i.id}),'job_work_index_conflict');else write(index,{id:i.id});
   const task={workId:work.seq,talentLinkStatus:'existing-active-link'};write(taskFile,task);return {...job,...task,status:'hired'};
  }));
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
   const df=path.join(dir,'work-'+task.workId+'.json'),existing=currentDelegation(dir,task.workId);
   if(existing)return {...existing,status:'review-requested'};
   const reserveFile=path.join(dir,id+'.review-reserved.json'),op='specialist-job:'+id+':review:0';
   const reserve=read<{reviewer:string;proofId:string;operationId?:string;reviewerKnownAwake?:boolean}>(reserveFile);
   if(reserve)requireJob(reserve.operationId===op&&reserve.proofId===artifact.proofId&&seat(reserve.reviewer)&&typeof reserve.reviewerKnownAwake==='boolean','review_send_indeterminate_reconcile');
   const p=new RewardAccounts(this.root).policyStatus().policy;
   const makers=await this.bus.reviewMakerSeats(task.workId);
   const eligible=state.agents.filter(s=>!makers.includes(s)&&eligibleReviewer(this.root,s,actor,state.agents,job.localReviewers??builtinLocal,p));
   // A baton is decision ownership, not proof of a live worker. No claim of availability.
   const reviewer=reserve?.reviewer??eligible.sort((a,b)=>Number(liveSeats.includes(b))-Number(liveSeats.includes(a))||(a===job.issuer?-1:b===job.issuer?1:a.localeCompare(b)))[0];
   if(reserve)requireJob(eligible.includes(reviewer),'review_reserved_reviewer_no_longer_eligible');
   if(!reviewer)return {jobId:id,workId:task.workId,status:'pending-independent-reviewer',diagnosis:'no eligible owner-approved local reviewer'};
   await this.bus.assertIndependentReviewer(task.workId,reviewer);
   const awake=reserve?.reviewerKnownAwake??liveSeats.includes(reviewer);
   if(!reserve)write(reserveFile,{reviewer,proofId:artifact.proofId,operationId:op,reviewerKnownAwake:awake});
   const m=await this.bus.send({from:actor,to:reviewer,kind:'note',preserveBaton:true,operationId:op,subject:'Independent specialist review '+id,body:'Review exact artifact '+artifactPath+' SHA256 '+artifactSha256+'. Submit specialist_job_review for job '+id+' with substantive scores, reason and educational lesson. No automatic model starts.'});
   const d:Delegation={jobId:id,workId:task.workId,issuer:job.issuer,host:actor,reviewer,profileId:job.profileId,revision:job.revision,...artifact,reviewRequest:m.seq,reviewerKnownAwake:awake};
   write(df,d);return {...d,status:'review-requested'};
  });
 }
 async reassign(id:string,reviewer:string,confirm:boolean,liveSeats:readonly string[]=[]){
  requireJob(confirm===true&&seat(reviewer),'operator_reassignment_required');
  return this.locked(id,async dir=>{
   const task=read<{workId:number}>(path.join(dir,id+'.task.json'));requireJob(task,'job_task_required');
   const d=currentDelegation(dir,task.workId,true),job=read<Job>(path.join(dir,id+'.job.json'));requireJob(d&&job&&d.jobId===id,'review_request_required');
   requireJob(!read(path.join(dir,id+'.review.json'))&&!read(path.join(dir,id+'.settled.json')),'review_already_answered');
   const proof=await new EvidenceStore(this.root).get(d.proofId);requireJob(proof.trust==='untrusted'&&!proof.verifier,'review_proof_already_observed');
   const state=await this.bus.snapshot(),policy=new RewardAccounts(this.root).policyStatus().policy;
   if(reviewer===d.reviewer)return {...d,status:'already-selected'};
   requireJob(eligibleReviewer(this.root,reviewer,d.host,state.agents,job.localReviewers??builtinLocal,policy),'invalid_replacement_reviewer');
   await this.bus.assertIndependentReviewer(d.workId,reviewer);
   const work=await this.bus.show(d.workId);requireJob(!work.supersededBy&&!work.expiredAt&&!work.archivedIn&&work.from===d.issuer&&work.to===d.host,'current_job_assignment_required');
   const prefix='work-'+d.workId+'-review-',n=fs.readdirSync(dir).filter(n=>n.startsWith(prefix)&&/\d{4}\.json$/.test(n)).length+1;
   requireJob(n<=100,'review_reassignment_limit');
   const target=path.join(dir,prefix+String(n).padStart(4,'0'));
   const op='specialist-job:'+id+':review:'+n,reserve=read<{previousSha256:string;reviewer:string;operationId?:string;reviewerKnownAwake?:boolean}>(target+'.reserved.json');
   if(reserve)requireJob(reserve.operationId===op&&reserve.previousSha256===digest(d)&&reserve.reviewer===reviewer&&typeof reserve.reviewerKnownAwake==='boolean','review_reassignment_indeterminate_reconcile');
   const awake=reserve?.reviewerKnownAwake??liveSeats.includes(reviewer);
   if(!reserve)write(target+'.reserved.json',{previousSha256:digest(d),reviewer,operationId:op,reviewerKnownAwake:awake});
   // Operator explicitly selects replacement; issuing seat remains the approved job issuer.
   const m=await this.bus.send({from:d.issuer,to:reviewer,kind:'note',preserveBaton:true,operationId:op,subject:'Reassigned independent specialist review '+id,body:'Review exact local artifact '+d.artifactPath+' SHA256 '+d.artifactSha256+'. Submit specialist_job_review for '+id+'.'});
   const next={...d,reviewer,reviewRequest:m.seq,reviewerKnownAwake:awake};
   write(target+'.json',{previousSha256:digest(d),next});return {...next,status:'review-reassigned'};
  });
 }
 async review(i:{id:string;reviewer:string;disposition:Disposition|'needs-improvement';demeritPoints?:number;rubric:{outcome:number;evidence:number;quality:number;efficiency:number};reason:string;lesson:string}){
  return this.locked(i.id,async dir=>{
   const task=read<{workId:number}>(path.join(dir,i.id+'.task.json'));requireJob(task,'job_task_required');
   const d=currentDelegation(dir,task.workId),job=read<Job>(path.join(dir,i.id+'.job.json'));requireJob(d&&job&&d.reviewer===i.reviewer&&i.reviewer!==d.host,'only_selected_independent_reviewer');
   const state=await this.bus.snapshot();requireJob(eligibleReviewer(this.root,i.reviewer,d.host,state.agents,job.localReviewers??builtinLocal,new RewardAccounts(this.root).policyStatus().policy)&&state.agents.includes(d.host),'registered_review_required');
   await this.bus.assertIndependentReviewer(d.workId,i.reviewer);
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
   const accounts=new RewardAccounts(this.root,{syncTalent:(root,id)=>this.talent.syncLinkedProject(root,id)});
   const account=('specialist:'+d.profileId) as `specialist:${string}`;
   // The program ended after booking and before this note. The ledger knows, so nothing is booked twice.
   const booked=receipt&&accounts.bookedReview(account,d.workId,e.evidenceId);
   if(booked){write(path.join(dir,i.id+'.settled.json'),{result:booked});return {status:'settled',result:booked};}
   const sameFile=policy.active&&i.disposition!=='needs-improvement'&&accounts.earnedWith(account,d.artifactSha256);
   if(!policy.active||sameFile||i.disposition==='needs-improvement'&&!policy.demeritsEnabled){
    const specialists=new ProjectSpecialists(this.root);
    try{await specialists.recordReview({id:d.profileId,revisionSha256:d.revision,artifactPath:d.artifactPath,artifactSha256:d.artifactSha256,workId:d.workId,evidenceId:e.evidenceId,recordedBy:i.reviewer,source:'relayed-ai',recommendation:i.disposition==='accepted'?'accept':i.disposition==='valid-hold'?'hold':'reject',confirm:true});}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    if(sameFile){const result={status:'review-recorded-not-booked',evidenceId:e.evidenceId,bookingStatus:'the-same-unchanged-file-earned-before'};write(path.join(dir,i.id+'.settled.json'),{result});return result;}
    return {status:!policy.active?'review-recorded-booking-off':'review-recorded-demerits-off',evidenceId:e.evidenceId,bookingStatus:!policy.active?'explicit-credits-off-preserved':'explicit-demerits-off-preserved'};
   }
   const common={account,reviewer:i.reviewer,workId:d.workId,evidenceId:e.evidenceId,specialistRevision:d.revision,artifactProofId:d.proofId,reason:i.reason,lesson:i.lesson};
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
 const [command,root,raw]=process.argv.slice(2);
 if(command==='guide'){console.log(JSON.stringify(CREATE_GUIDE,null,2));return;}
 requireJob(['propose','create','hire','reassign'].includes(command)&&root&&raw,'usage_guide_or_propose_create_hire_reassign_root_json');
 const input=JSON.parse((raw==='-'?fs.readFileSync(0,'utf8'):raw).replace(/^\uFEFF/,''));const jobs=new SpecialistJobs(root);
 console.log(JSON.stringify(command==='propose'?await jobs.propose(input):command==='create'?await jobs.create(input):command==='hire'?await jobs.hire(input):await jobs.reassign(input.id,input.reviewer,input.confirm)));
})().catch((e)=>{console.error(e instanceof Error&&/^[a-z][a-z0-9_]{2,79}$/.test(e.message)?e.message:'specialist_job_refused');process.exitCode=1;});}
