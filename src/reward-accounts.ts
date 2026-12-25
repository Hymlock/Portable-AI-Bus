import { isSeatName } from './seat-name';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {MailboxStore} from './mailbox';
import {EvidenceStore, observeArtifactDigest} from './evidence';
import {ProjectSpecialists} from './project-specialists';
import {credentialWorkspaceKey} from './workspace-key';
import {takeLock,writeWhole} from './lock-owner';
export type Account=string;
export type Rubric={outcome:number;evidence:number;quality:number;efficiency:number};
export type Disposition='accepted'|'valid-rejection'|'valid-hold';
type AssessmentInput={account:Account;reviewer:string;workId:number;evidenceId:string;specialistRevision?:string;artifactProofId?:string;disposition:Disposition;rubric:Rubric;reason:string;lesson?:string};
type DemeritInput=Omit<AssessmentInput,'disposition'|'rubric'> & {demeritPoints:number;negativeEvidenceId:string;lesson:string};
type AccountKind='specialist'|'seat';
type Policy={schemaVersion:1;workspace:string;generation:string;revision:number;previous:string|null;active:boolean;reviewers:'all-registered'|string[];accountKinds?:AccountKind[];demeritsEnabled?:boolean;hireOrigin?:{jobId:string;talentId:string};approvedAt:string};
type Award={type:'award';account:Account;reviewer:string;workerSeat:string;workId:number;evidenceId:string;evidenceRefSha256:string;specialistRevision?:string;artifactProofId?:string;artifactProofRefSha256?:string;artifactSha256?:string;disposition:Disposition;rubric:Rubric;points:number;reason:string;lesson?:string;policySha256?:string};
type Demerit=Omit<Award,'type'|'disposition'|'rubric'> & {type:'demerit';disposition:'needs-improvement';negativeEvidenceId:string;negativeEvidenceRefSha256:string;lesson:string};
type AssessmentEvent=Award|Demerit;
type Correction={type:'correction';account:Account;reviewer:string;reverses:string;points:number;reason:string};
type Entry={schemaVersion:1;workspace:string;generation:string;sequence:number;previous:string|null;at:string;event:AssessmentEvent|Correction};
type Stored={sha256:string;entry:Entry};
type Row=Record<string,unknown>;
const caps={outcome:40,evidence:25,quality:20,efficiency:15};
const maxEntries=10000;
const specialistOnly:AccountKind[]=['specialist'];
const kinds=(p?:Policy):AccountKind[]=>p?.accountKinds??specialistOnly;
const validKinds=(v:unknown):v is AccountKind[]=>Array.isArray(v)&&v.length>=1&&v.length<=2&&v.includes('specialist')&&v.every(x=>x==='specialist'||x==='seat')&&new Set(v).size===v.length;
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const seat=isSeatName;
const account=(x:unknown):x is Account=>typeof x==='string'&&(x.startsWith('seat:')?isSeatName(x.slice(5)):/^specialist:[a-z][a-z0-9-]{0,47}$/.test(x));
const pos=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const text=(x:unknown):x is string=>typeof x==='string'&&!!x.trim()&&Buffer.byteLength(x)<=1024&&!/[\x00-\x1f]/.test(x);
const date=(x:unknown)=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
function req(x:unknown,msg:string):asserts x{if(!x)throw Error(msg);}
function obj(x:unknown):Row{req(x&&typeof x==='object'&&!Array.isArray(x),'invalid_ledger_record');return x as Row;}
function exact(x:Row,fields:string[]){req(Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k)),'invalid_ledger_fields');}
function dir(parent:string,name:string,create=false):string|undefined{
 const p=path.join(parent,name);
 if(create){try{fs.mkdirSync(p);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}}
 try{const st=fs.lstatSync(p);req(st.isDirectory()&&!st.isSymbolicLink()&&path.dirname(fs.realpathSync(p))===parent,'unsafe_ledger_directory');return fs.realpathSync(p);}
 catch(e){if(!create&&(e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
}
function read(p:string,max=16384):Buffer{const st=fs.lstatSync(p);req(st.isFile()&&!st.isSymbolicLink()&&st.size<=max,'unsafe_ledger_file');const b=fs.readFileSync(p);req(b.length===st.size,'file_changed');return b;}
function exists(p:string){try{fs.lstatSync(p);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
function write(p:string,x:unknown){writeWhole(p,JSON.stringify(x)+'\n');}
function score(x:unknown):number{
 const r=obj(x);exact(r,Object.keys(caps));
 let total=0;
 for(const [k,max] of Object.entries(caps)){const v=r[k];req(typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max,'rubric_out_of_range');total+=v;}
 req(Number(r.outcome)>0&&Number(r.evidence)>0,'no_credit_for_unsubstantiated_volume');
 return total;
}
function event(x:unknown):AssessmentEvent|Correction{
 const r=obj(x);
 req(account(r.account)&&seat(r.reviewer)&&text(r.reason)&&r.account!=='seat:'+r.reviewer,'invalid_or_self_review');
 if(r.type==='award'){
  exact(r,['type','account','reviewer','workerSeat','workId','evidenceId','evidenceRefSha256',...(r.specialistRevision===undefined?[]:['specialistRevision']),...(r.artifactProofId===undefined?[]:['artifactProofId','artifactProofRefSha256','artifactSha256']),'disposition','rubric','points','reason',...(r.lesson===undefined?[]:['lesson']),...(r.policySha256===undefined?[]:['policySha256'])]);
  req((r.lesson===undefined||text(r.lesson))&&(r.artifactProofId===undefined||(String(r.account).startsWith('specialist:')&&uuid(r.artifactProofId)&&r.artifactProofId!==r.evidenceId&&hex(r.artifactProofRefSha256)&&hex(r.artifactSha256)))&&(r.policySha256===undefined||hex(r.policySha256))&&seat(r.workerSeat)&&r.workerSeat!==r.reviewer&&pos(r.workId)&&uuid(r.evidenceId)&&hex(r.evidenceRefSha256)&&['accepted','valid-rejection','valid-hold'].includes(String(r.disposition))&&r.points===score(r.rubric)&&((String(r.account).startsWith('specialist:')&&hex(r.specialistRevision))||(String(r.account).startsWith('seat:')&&r.specialistRevision===undefined)),'invalid_award');
 }else if(r.type==='demerit'){
  exact(r,['type','account','reviewer','workerSeat','workId','evidenceId','evidenceRefSha256','specialistRevision','artifactProofId','artifactProofRefSha256','artifactSha256','disposition','points','reason','policySha256','negativeEvidenceId','negativeEvidenceRefSha256','lesson']);
  req(String(r.account).startsWith('specialist:')&&seat(r.workerSeat)&&r.workerSeat!==r.reviewer&&pos(r.workId)&&uuid(r.evidenceId)&&uuid(r.artifactProofId)&&uuid(r.negativeEvidenceId)&&new Set([r.evidenceId,r.artifactProofId,r.negativeEvidenceId]).size===3&&hex(r.evidenceRefSha256)&&hex(r.specialistRevision)&&hex(r.artifactProofRefSha256)&&hex(r.artifactSha256)&&hex(r.policySha256)&&hex(r.negativeEvidenceRefSha256)&&r.disposition==='needs-improvement'&&typeof r.points==='number'&&Number.isSafeInteger(r.points)&&r.points<=-1&&r.points>=-25&&text(r.lesson),'invalid_demerit');
 }else{exact(r,['type','account','reviewer','reverses','points','reason']);req(r.type==='correction'&&hex(r.reverses)&&typeof r.points==='number'&&Number.isSafeInteger(r.points)&&r.points!==0&&r.points>=-100&&r.points<=25,'invalid_correction');}
 return r as AssessmentEvent|Correction;
}
export class RewardAccounts{
 readonly root:string;readonly workspace:string;
 constructor(root:string,private readonly options:{syncTalent?:(root:string,id:string)=>Promise<{status:string}>}={}){this.root=fs.realpathSync(path.resolve(root));req(fs.statSync(this.root).isDirectory(),'project_root_required');this.workspace=credentialWorkspaceKey(this.root);}
 private runtime(create=false){const p=dir(this.root,'.ai-bus',create);return p&&dir(p,'runtime',create);}
 private ledger(create=false){
  const runtime=this.runtime(create);if(!runtime)return;
  const marker=path.join(runtime,'reward-accounts.initialized.json'),folder=path.join(runtime,'reward-accounts');
  if(!exists(marker)&&!exists(folder)){if(!create)return;const generation=randomUUID();write(marker,{schemaVersion:1,workspace:this.workspace,generation});const d=dir(runtime,'reward-accounts',true)!;write(path.join(d,'initialized.json'),{schemaVersion:1,workspace:this.workspace,generation});}
  req(exists(marker)&&exists(folder),'ledger_generation_missing_hold');
  const d=dir(runtime,'reward-accounts')!,m=obj(JSON.parse(read(marker).toString('utf8'))),inner=obj(JSON.parse(read(path.join(d,'initialized.json')).toString('utf8')));
  exact(m,['schemaVersion','workspace','generation']);
  req(m.schemaVersion===1&&m.workspace===this.workspace&&uuid(m.generation)&&JSON.stringify(m)===JSON.stringify(inner),'ledger_generation_mismatch_hold');
  return {dir:d,generation:m.generation};
 }
 /** A writer adds the anchor and then the entry. Who looks in between looks once more. */
 private entries():Stored[]{
  try{return this.readEntries();}catch(e){if((e as Error).message!=='ledger_missing_entry_or_anchor')throw e;}
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
  return this.readEntries();
 }
 private readEntries():Stored[]{
  const l=this.ledger();if(!l)return [];
  const files=fs.readdirSync(l.dir),names=files.filter(n=>/^entry-\d{5}-[a-f0-9]{64}\.json$/.test(n)).sort(),anchors=files.filter(n=>/^head-\d{5}\.json$/.test(n)).sort();
  req(names.length===anchors.length&&names.length<=maxEntries,'ledger_missing_entry_or_anchor');
  let previous:string|null=null;const usedEvidence=new Set<string>(),usedWork=new Set<string>(),awards=new Map<string,AssessmentEvent>(),reversed=new Set<string>();
  return names.map((name,index)=>{
   const seq=String(index+1).padStart(5,'0');
   const bytes=read(path.join(l.dir,name)),sha256=hash(bytes),e=obj(JSON.parse(bytes.toString('utf8')));
   const anchor=obj(JSON.parse(read(path.join(l.dir,anchors[index])).toString('utf8')));
   exact(anchor,['sha256']);exact(e,['schemaVersion','workspace','generation','sequence','previous','at','event']);
   req(name==='entry-'+seq+'-'+sha256+'.json'&&anchors[index]==='head-'+seq+'.json'&&anchor.sha256===sha256&&e.schemaVersion===1&&e.workspace===this.workspace&&e.generation===l.generation&&e.sequence===index+1&&e.previous===previous&&date(e.at),'ledger_integrity_failed');
   const a=event(e.event);
   if(a.type!=='correction'){
    const work=a.account+'#'+a.workId,ids=[a.evidenceId,a.artifactProofId,...(a.type==='demerit'?[a.negativeEvidenceId]:[])].filter((x):x is string=>typeof x==='string');req(ids.every(id=>!usedEvidence.has(id))&&!usedWork.has(work),'duplicate_reward');
    ids.forEach(id=>usedEvidence.add(id));usedWork.add(work);awards.set(sha256,a);
   }else{const old=awards.get(a.reverses);req(old&&old.account===a.account&&old.workerSeat!==a.reviewer&&old.points===-a.points&&!reversed.has(a.reverses),'invalid_or_duplicate_correction');reversed.add(a.reverses);}
   previous=sha256;return {sha256,entry:e as Entry};
  });
 }
 private policies(){
  const l=this.ledger();if(!l)return [];
  const files=fs.readdirSync(l.dir),names=files.filter(n=>/^policy-\d{5}-[a-f0-9]{64}\.json$/.test(n)).sort(),anchors=files.filter(n=>/^policy-head-\d{5}\.json$/.test(n)).sort();req(names.length===anchors.length&&names.length<=1000,'reward_policy_missing_or_limit');
  let previous:string|null=null;
  return names.map((name,i)=>{
   const bytes=read(path.join(l.dir,name)),sha256=hash(bytes),p=obj(JSON.parse(bytes.toString('utf8'))),anchor=obj(JSON.parse(read(path.join(l.dir,anchors[i])).toString('utf8')));
   exact(anchor,['sha256']);req(anchors[i]==='policy-head-'+String(i+1).padStart(5,'0')+'.json'&&anchor.sha256===sha256,'reward_policy_anchor_mismatch');
   exact(p,['schemaVersion','workspace','generation','revision','previous','active','reviewers','approvedAt',...(p.accountKinds===undefined?[]:['accountKinds']),...(p.demeritsEnabled===undefined?[]:['demeritsEnabled']),...(p.hireOrigin===undefined?[]:['hireOrigin'])]);
   if(p.hireOrigin!==undefined){const o=obj(p.hireOrigin);exact(o,['jobId','talentId']);req(i===0&&typeof o.jobId==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(o.jobId)&&typeof o.talentId==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(o.talentId),'invalid_hire_origin');}
   req(p.schemaVersion===1&&p.workspace===this.workspace&&p.generation===l.generation&&p.revision===i+1&&p.previous===previous&&typeof p.active==='boolean'&&(p.demeritsEnabled===undefined||typeof p.demeritsEnabled==='boolean')&&(p.accountKinds===undefined||validKinds(p.accountKinds))&&(p.reviewers==='all-registered'||(Array.isArray(p.reviewers)&&p.reviewers.length>0&&p.reviewers.length<=64&&p.reviewers.every(seat)&&new Set(p.reviewers).size===p.reviewers.length))&&date(p.approvedAt)&&name==='policy-'+String(i+1).padStart(5,'0')+'-'+sha256+'.json','reward_policy_integrity_failed');
   previous=sha256;return {sha256,policy:p as Policy};
  });
 }
 policyStatus(){const current=this.policies().at(-1);return current?{sha256:current.sha256,policy:{...current.policy,accountKinds:kinds(current.policy),demeritsEnabled:current.policy.demeritsEnabled===true}}:{sha256:null,policy:{active:false,reviewers:[],accountKinds:specialistOnly,demeritsEnabled:false}};}
 async configure(input:{active:boolean;reviewers?:'all-registered'|string[];accountKinds?:AccountKind[];demeritsEnabled?:boolean;expectedPolicySha256?:string;confirm:boolean;hireOrigin?:{jobId:string;talentId:string}}){
  req(input.confirm===true&&typeof input.active==='boolean'&&(input.expectedPolicySha256===undefined||hex(input.expectedPolicySha256)),'explicit_operator_policy_approval_required');
  return this.withLock(async()=>{
   const prior=this.policies().at(-1);
   req(prior?.sha256===input.expectedPolicySha256,'reward_policy_changed_or_pin_missing');
   if(input.hireOrigin)req(!prior&&input.active&&input.demeritsEnabled===true&&input.reviewers==='all-registered'&&JSON.stringify(input.accountKinds)==='["specialist"]'&&/^[a-z][a-z0-9-]{0,47}$/.test(input.hireOrigin.jobId)&&/^[a-z][a-z0-9-]{0,47}$/.test(input.hireOrigin.talentId),'hire_policy_initial_only');
   const reviewers=input.reviewers??prior?.policy.reviewers;
   const accountKinds=input.accountKinds??specialistOnly;req(input.demeritsEnabled===undefined||typeof input.demeritsEnabled==='boolean','invalid_demerit_policy');req(validKinds(accountKinds),'invalid_reward_account_kinds');
   req(reviewers==='all-registered'||(Array.isArray(reviewers)&&reviewers.length>0&&reviewers.length<=64&&reviewers.every(seat)&&new Set(reviewers).size===reviewers.length),'approved_reviewers_required');
   if(Array.isArray(reviewers)){const r=await this.roster();req(reviewers.every(x=>r.seats.includes(x)),'reviewer_not_registered');}
   const l=this.ledger()!,p:Policy={schemaVersion:1,workspace:this.workspace,generation:l.generation,revision:(prior?.policy.revision??0)+1,previous:prior?.sha256??null,active:input.active,reviewers,accountKinds:[...accountKinds].sort(),demeritsEnabled:input.demeritsEnabled??prior?.policy.demeritsEnabled??false,...(input.hireOrigin?{hireOrigin:input.hireOrigin}:{}),approvedAt:new Date().toISOString()};
   req(p.revision<=1000,'reward_policy_limit');const sha256=hash(JSON.stringify(p)+'\n');write(path.join(l.dir,'policy-head-'+String(p.revision).padStart(5,'0')+'.json'),{sha256});write(path.join(l.dir,'policy-'+String(p.revision).padStart(5,'0')+'-'+sha256+'.json'),p);
   return {sha256,policy:p};
  });
 }
 /** Harness-only entry: caller supplies the reviewer from the authenticated
  * seat principal, never from an untrusted reviewer name in the request. */
 async assess(input:AssessmentInput){
  const p=this.policies().at(-1);
  req(p?.policy.active,'automatic_reward_settlement_disabled');
  return this.awardUnderPolicy({...input,confirm:true},p.sha256);
 }
 /** Authenticated independent reviewer explicitly submits avoidable specialist
  * failure feedback, distinct from a justified rejection or hold. */
 async demerit(input:DemeritInput){
  const p=this.policies().at(-1);
  req(p?.policy.active&&p.policy.demeritsEnabled===true,'automatic_demerits_disabled');
  return this.awardUnderPolicy({...input,confirm:true},p.sha256);
 }
 private async roster(){
  const runtime=this.runtime(),mailbox=runtime&&dir(runtime,'mailbox');
  if(!mailbox)return {seats:[] as string[],specialists:new ProjectSpecialists(this.root).list()};
  if(!exists(path.join(mailbox,'state.json')))return {seats:[] as string[],specialists:new ProjectSpecialists(this.root).list()};
  read(path.join(mailbox,'state.json'),4*1024*1024);
  const state=await new MailboxStore(this.root).snapshot();
  req(Array.isArray(state.agents)&&state.agents.every(seat),'invalid_roster');
  return {seats:state.agents,specialists:new ProjectSpecialists(this.root).list()};
 }
 private async withLock<T>(fn:()=>Promise<T>):Promise<T>{
  const l=this.ledger(true)!;const release=await takeLock(path.join(l.dir,'ledger.lock'),'reward_ledger_locked');
  try{return await fn();}finally{release();}
 }
 private append(a:AssessmentEvent|Correction,rows:Stored[]){
  const l=this.ledger()!;req(rows.length<maxEntries,'ledger_limit');
  const e:Entry={schemaVersion:1,workspace:this.workspace,generation:l.generation,sequence:rows.length+1,previous:rows.at(-1)?.sha256??null,at:new Date().toISOString(),event:a};
  const digest=hash(JSON.stringify(e)+'\n'),seq=String(e.sequence).padStart(5,'0');
  // Write the independent anchor first. An interruption fails closed; no duplicate payout.
  write(path.join(l.dir,'head-'+seq+'.json'),{sha256:digest});
  write(path.join(l.dir,'entry-'+seq+'-'+digest+'.json'),e);
  return {sha256:digest,entry:e};
 }
 async list(){return this.balances(false);}
 private async balances(includeHistoricalSeats:boolean){
  const accounts=new Map<string,{account:string;balance:number;grossCredits:number;demerits:number;demeritCount:number;awardCount:number;acceptedCount:number;validRejectionCount:number;validHoldCount:number;qualityPoints:number;corrections:number;enrolled:boolean}>();
  const ensure=(id:string)=>{let a=accounts.get(id);if(!a){a={account:id,balance:0,grossCredits:0,demerits:0,demeritCount:0,awardCount:0,acceptedCount:0,validRejectionCount:0,validHoldCount:0,qualityPoints:0,corrections:0,enrolled:false};accounts.set(id,a);}return a;};
  const roster=await this.roster(),includeSeats=kinds(this.policies().at(-1)?.policy).includes('seat');if(includeSeats)for(const s of roster.seats)ensure('seat:'+s).enrolled=true;for(const s of roster.specialists)ensure('specialist:'+s.id).enrolled=true;
  const rows=this.entries(),reversed=new Set(rows.filter(r=>r.entry.event.type==='correction').map(r=>(r.entry.event as Correction).reverses));
  for(const r of rows){const e=r.entry.event;if(e.account.startsWith('seat:')&&!includeSeats&&!includeHistoricalSeats)continue;const a=ensure(e.account);a.balance+=e.points;if(e.type==='correction'){a.corrections++;continue;}if(reversed.has(r.sha256))continue;if(e.type==='demerit'){a.demerits+=-e.points;a.demeritCount++;continue;}a.grossCredits+=e.points;a.awardCount++;a.qualityPoints+=e.rubric.quality;if(e.disposition==='accepted')a.acceptedCount++;if(e.disposition==='valid-rejection')a.validRejectionCount++;if(e.disposition==='valid-hold')a.validHoldCount++;}
  return [...accounts.values()].sort((a,b)=>a.account.localeCompare(b.account)).map(({qualityPoints,...a})=>({...a,netScore:Math.max(0,a.balance),assessedCount:a.awardCount+a.demeritCount,qualityRate:a.awardCount+a.demeritCount?Math.round(10000*qualityPoints/(20*(a.awardCount+a.demeritCount)))/100:null,acceptedRate:a.awardCount+a.demeritCount?Math.round(10000*a.acceptedCount/(a.awardCount+a.demeritCount))/100:null,unit:'virtual production points; no money/quota/authority'}));
 }
 async show(id:Account){req(account(id),'invalid_account');const a=(await this.balances(true)).find(x=>x.account===id);req(a,'unknown_account');return {...a,history:this.entries().filter(x=>x.entry.event.account===id)};}
 /** Durable local feedback for the actual specialist host/liaison. A specialist
  * is not a seat; do not infer a delivery route from the task recipient. */
 async feedback(id:Account,reviewer?:string,limit=20){
  req(account(id)&&id.startsWith('specialist:')&&Number.isSafeInteger(limit)&&limit>=1&&limit<=50,'invalid_specialist_feedback_request');
  if(reviewer!==undefined){const roster=await this.roster(),p=this.policies().at(-1);req(roster.seats.includes(reviewer)&&p?.policy.active&&(p.policy.reviewers==='all-registered'||p.policy.reviewers.includes(reviewer)),'specialist_feedback_not_authorized');}
  const a=await this.show(id),rows=a.history,rev=new Set(rows.filter(r=>r.entry.event.type==='correction').map(r=>(r.entry.event as Correction).reverses));
  const history=rows.slice(-limit).reverse().map(r=>{
   const e=r.entry.event;
   return {recordSha256:r.sha256,at:r.entry.at,type:e.type,points:e.points,reason:e.reason,
    ...(e.type==='correction'?{reverses:e.reverses,lesson:'The earlier assessment was reversed; retain the correction when rehydrating.'}:{workId:e.workId,revisionSha256:e.specialistRevision,disposition:e.disposition,reversed:rev.has(r.sha256),lesson:e.lesson??'Repeat the verified strengths identified in this positive assessment.'})};
  });
  return {account:id,grossCredits:a.grossCredits,demerits:a.demerits,netScore:a.netScore,history,hasMore:rows.length>limit,notice:'Local specialist feedback; reviewer judgment, not verified human identity or cross-project playbook authority.'};
 }
 async reputation(id:string){
  const before=this.entries(),generation=this.ledger()?.generation;
  const a=await this.show('specialist:'+id);
  const after=this.entries(),afterGeneration=this.ledger()?.generation;
  req(a.enrolled&&before.length===after.length&&before.at(-1)?.sha256===after.at(-1)?.sha256&&generation===afterGeneration,'specialist_not_enrolled_or_ledger_changed');
  const ledgerGenerationSha256=hash(generation??('uninitialized:'+this.workspace));
  return {specialistId:id,credits:a.netScore,grossCredits:a.grossCredits,demerits:a.demerits,demeritCount:a.demeritCount,netScore:a.netScore,assessed:a.assessedCount,accepted:a.acceptedCount,qualityRate:a.qualityRate,acceptedRate:a.acceptedRate,validRejections:a.validRejectionCount,validHolds:a.validHoldCount,corrections:a.corrections,ledgerSequence:after.length,ledgerGenerationSha256,ledgerSha256:after.at(-1)?.sha256??hash('empty:'+ledgerGenerationSha256)};
 }
 private async afterCommit(result:Stored){
  const id=result.entry.event.account;
  if(!id.startsWith('specialist:'))return {...result,talentSync:'skipped'};
  const profile=id.slice(11);
  // No local standing link means no global catalog access. The catalog itself
  // authenticates the standing link against the owner-private registry.
  try{
   const runtime=this.runtime(),links=runtime&&dir(runtime,'talent-links');
   if(!links||!exists(path.join(links,profile+'.json')))return {...result,talentSync:'skipped'};
   const sync=this.options.syncTalent??(require('./talent-directory') as {syncLinkedProject:(root:string,id:string)=>Promise<{status:string}>}).syncLinkedProject;
   const outcome=await sync(this.root,profile);
   return {...result,talentSync:outcome.status==='skipped'?'skipped':'synced'};
  }catch{return {...result,talentSync:'pending-sync'};}
 }
 async award(input:AssessmentInput & {confirm:boolean}){return this.awardUnderPolicy(input);}
 private async awardUnderPolicy(input:(AssessmentInput|DemeritInput) & {confirm:boolean},policySha256?:string){
  req(input.confirm===true,'operator_confirmation_required');
  const common={account:input.account,reviewer:input.reviewer,workerSeat:'',workId:input.workId,evidenceId:input.evidenceId,evidenceRefSha256:'0'.repeat(64),...(input.specialistRevision===undefined?{}:{specialistRevision:input.specialistRevision}),reason:input.reason,...(input.lesson===undefined?{}:{lesson:input.lesson}),...(policySha256===undefined?{}:{policySha256})};
  const a:AssessmentEvent='demeritPoints' in input?{...common,type:'demerit',disposition:'needs-improvement',points:-input.demeritPoints,negativeEvidenceId:input.negativeEvidenceId,negativeEvidenceRefSha256:'0'.repeat(64),lesson:input.lesson}:{...common,type:'award',disposition:input.disposition,rubric:{...input.rubric},points:score(input.rubric)};
  req(account(a.account)&&seat(a.reviewer)&&a.account!=='seat:'+a.reviewer&&pos(a.workId)&&uuid(a.evidenceId)&&text(a.reason),'invalid_award_input');
  if(a.type==='demerit')req(a.account.startsWith('specialist:')&&hex(policySha256)&&Number.isSafeInteger(a.points)&&a.points>=-25&&a.points<=-1&&uuid(a.negativeEvidenceId)&&text(a.lesson)&&a.negativeEvidenceId!==a.evidenceId&&a.negativeEvidenceId!==input.artifactProofId,'invalid_demerit_input');
  else {
   req(['accepted','valid-rejection','valid-hold'].includes(a.disposition)&&(a.lesson===undefined||text(a.lesson)),'invalid_award_input');
   if(a.account.startsWith('specialist:')){
    req(a.rubric.evidence>=15,'substantial_specialist_evidence_required');
    req(text(a.lesson),'constructive_specialist_feedback_required');
   }
  }
  const result=await this.withLock(async()=>{
   const roster=await this.roster();req(roster.seats.includes(a.reviewer),'independent_registered_reviewer_required');
   if(a.account.startsWith('seat:')){const p=this.policies().at(-1);req(p?.policy.active&&kinds(p.policy).includes('seat'),'general_seat_rewards_not_enabled');}
   if(policySha256){const p=this.policies().at(-1);req(p?.sha256===policySha256&&p.policy.active&&(p.policy.reviewers==='all-registered'||p.policy.reviewers.includes(a.reviewer))&&(a.type!=='demerit'||p.policy.demeritsEnabled===true),'automatic_reward_policy_inactive_or_reviewer_out_of_scope');}
   const runtime=this.runtime(),mailbox=runtime&&dir(runtime,'mailbox');req(mailbox,'local_mailbox_required');
   const inbox=dir(mailbox,'inbox');req(inbox,'current_work_inbox_required');
   const prefix=String(a.workId).padStart(6,'0')+'-',matches=fs.readdirSync(inbox).filter(n=>n.startsWith(prefix));
   req(matches.length===1,'current_unarchived_work_required');read(path.join(inbox,matches[0]),4*1024*1024);
   const work=await new MailboxStore(this.root).show(a.workId);
   req(work.seq===a.workId&&['task','handoff'].includes(work.kind)&&!work.archivedIn&&!work.supersededBy&&!work.expiredAt&&roster.seats.includes(work.to)&&work.to!==a.reviewer,'work_not_current_or_independent');
   await new MailboxStore(this.root).assertIndependentReviewer(a.workId,a.reviewer);
   a.workerSeat=work.to;
   read(path.join(mailbox,'evidence.json'),8*1024*1024);
   const store=new EvidenceStore(this.root),e=await store.get(a.evidenceId),current=await store.current(a.workId,e.subject);
   req(e.workId===a.workId&&e.recordedBy===a.reviewer&&!e.supersededBy&&!e.invalidateReason&&current?.id===e.id,'current_independent_evidence_required');
   const rows=this.entries();
   const ids=[a.evidenceId,input.artifactProofId,...(a.type==='demerit'?[a.negativeEvidenceId]:[])].filter((x):x is string=>typeof x==='string');
   req(!rows.some(r=>r.entry.event.type!=='correction'&&([r.entry.event.evidenceId,r.entry.event.artifactProofId,...(r.entry.event.type==='demerit'?[r.entry.event.negativeEvidenceId]:[])].some(x=>typeof x==='string'&&ids.includes(x))||(r.entry.event.account===a.account&&r.entry.event.workId===a.workId))),'duplicate_reward');
   let proofSubject:string|undefined,negativeSubject:string|undefined;
   if(a.account.startsWith('seat:')){
    req(a.type==='award'&&input.artifactProofId===undefined&&e.trust==='verified'&&e.verifier,'current_verified_independent_evidence_required');
    if(e.verifier.kind==='lifecycle-transition'){
      const observed=obj(e.verifier.observed),snapshot=await new MailboxStore(this.root).snapshot();
      req(snapshot.completions.some(c=>c.id===observed.eventId&&c.actor===work.to&&c.evidence.includes('#'+a.workId)),'lifecycle_evidence_not_bound_to_work');
    }
    if(e.verifier.kind==='runner-result'){
      const id=(e.verifier.observed as {capabilityId?:unknown}).capabilityId;
      req(typeof id==='string'&&id&&`${work.subject}\n${work.body}`.split(/[^A-Za-z0-9._:-]+/).some(word=>word===id||word.replace(/[.:]+$/,'')===id),'check_not_named_in_the_task');
    }
    req(a.account==='seat:'+work.to&&roster.seats.includes(a.account.slice(5))&&e.statement.startsWith('reward:'+a.disposition+':'),'seat_work_or_disposition_not_bound');
   }else{
    const id=a.account.slice(11),s=roster.specialists.find(x=>x.id===id);
    req(s&&hex(a.specialistRevision),'current_approved_specialist_revision_required');
    req(uuid(input.artifactProofId)&&input.artifactProofId!==e.id&&e.trust==='untrusted'&&!e.verifier,'separate_artifact_proof_and_subjective_review_required');
    const proof=await store.get(input.artifactProofId),latestProof=await store.current(a.workId,proof.subject),v=proof.verifier;
    req(proof.workId===a.workId&&proof.recordedBy===work.to&&proof.trust==='verified'&&!proof.supersededBy&&!proof.invalidateReason&&latestProof?.id===proof.id&&v&&String(v.kind)==='artifact-digest','current_verified_artifact_proof_required');
    const observed=obj(v.observed);
    if(a.type==='award')req(!this.earnedWith(a.account,String(observed.sha256),rows),'duplicate_artifact');
    req(s.sha256===a.specialistRevision||(require('./specialist-jobs') as typeof import('./specialist-jobs')).delegatedArtifactReviewer(this.root,a.workId,a.reviewer,proof,{id,revision:a.specialistRevision!}),'current_approved_specialist_revision_required');
    req(observed.recordId===proof.id&&observed.workId===a.workId&&observed.reviewer===a.reviewer&&(require('./specialist-jobs') as typeof import('./specialist-jobs')).artifactReviewerAuthorized(this.root,a.workId,a.reviewer,work.from,proof,{id,revision:a.specialistRevision!})&&typeof observed.relativePath==='string'&&hex(observed.sha256)&&typeof observed.bytes==='number'&&Number.isSafeInteger(observed.bytes)&&observed.bytes>=0&&date(observed.observedAt)&&proof.subject==='artifact:'+observed.relativePath&&proof.statement==='sha256:'+observed.sha256,'artifact_proof_not_bound_to_work_reviewer_or_hash');
    // Re-observe the exact bytes now. Stored proof is point-in-time and cannot stand in for current artifact identity.
    const freshArtifact=obj((await observeArtifactDigest(this.root,proof,a.reviewer)).observed);
    req(freshArtifact.recordId===proof.id&&freshArtifact.workId===a.workId&&freshArtifact.reviewer===a.reviewer&&freshArtifact.relativePath===observed.relativePath&&freshArtifact.sha256===observed.sha256&&freshArtifact.bytes===observed.bytes,'artifact_bytes_changed_since_proof');
    const statement=/^review:(relayed-ai|operator-recorded):(accept|revise|reject|hold)$/.exec(e.statement);
    const expectedSubject='specialist:'+id+':artifact:sha256:'+observed.sha256+':revision:'+a.specialistRevision;
    req(statement&&e.subject===expectedSubject&&(a.disposition==='accepted'?statement[2]==='accept':a.disposition==='valid-hold'?statement[2]==='hold':['reject','revise'].includes(statement[2])),'specialist_review_evidence_not_bound');
    if(a.type==='demerit'){
     const negative=await store.get(a.negativeEvidenceId),latestNegative=await store.current(a.workId,negative.subject);
     const subject='specialist:'+id+':negative:artifact:sha256:'+observed.sha256+':revision:'+a.specialistRevision;
     const fingerprint=hash(JSON.stringify([a.reason,a.lesson]));
     req(negative.workId===a.workId&&negative.recordedBy===a.reviewer&&negative.trust==='untrusted'&&!negative.verifier&&!negative.supersededBy&&!negative.invalidateReason&&latestNegative?.id===negative.id&&negative.subject===subject&&negative.statement==='demerit:avoidable:'+(-a.points)+':'+fingerprint,'independent_avoidable_failure_assessment_required');
     a.negativeEvidenceRefSha256=hash(JSON.stringify([negative.id,negative.workId,negative.subject,negative.statement,negative.recordedBy,negative.createdAt]));
     negativeSubject=subject;
    }
    const specialists=new ProjectSpecialists(this.root);
    // The existing reviewer metadata path re-hashes the local artifact and
    // checks the exact current review record. On an identical existing record,
    // the exclusive append reports EEXIST after those checks; verify identity.
    try {
     await specialists.recordReview({id,revisionSha256:a.specialistRevision,artifactPath:observed.relativePath,artifactSha256:observed.sha256,workId:a.workId,evidenceId:e.id,recordedBy:a.reviewer,source:statement[1] as 'relayed-ai'|'operator-recorded',recommendation:statement[2] as 'accept'|'revise'|'reject'|'hold',confirm:true});
    }catch(error){
     if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
     req(specialists.reviews(id).some(r=>r.revisionSha256===a.specialistRevision&&r.artifactSha256===observed.sha256&&r.workId===a.workId&&r.evidenceId===e.id&&r.recordedBy===a.reviewer&&r.source===statement[1]&&r.recommendation===statement[2]),'specialist_review_existing_record_mismatch');
    }
    a.artifactProofId=proof.id;a.artifactSha256=observed.sha256;
    a.artifactProofRefSha256=hash(JSON.stringify([proof.id,proof.workId,proof.subject,proof.recordedBy,proof.createdAt,v]));
    proofSubject=proof.subject;
   }
   a.evidenceRefSha256=hash(JSON.stringify([e.id,e.workId,e.subject,e.statement,e.recordedBy,e.createdAt,e.verifier]));
   event(a);
   // Recheck cross-store authority and current work immediately before the local ledger append.
   const fresh=await new MailboxStore(this.root).show(a.workId),latest=await store.current(a.workId,e.subject);
   req(!fresh.archivedIn&&!fresh.supersededBy&&!fresh.expiredAt&&fresh.to===a.workerSeat&&latest?.id===e.id&&latest.trust===e.trust&&!latest.invalidateReason&&!latest.supersededBy,'work_or_evidence_changed_before_award');
   if(proofSubject){const proof=await store.current(a.workId,proofSubject);req(proof&&proof.id===a.artifactProofId&&proof.trust==='verified'&&!proof.supersededBy&&!proof.invalidateReason,'artifact_proof_changed_before_award');}
   if(negativeSubject&&a.type==='demerit'){const negative=await store.current(a.workId,negativeSubject);req(negative&&negative.id===a.negativeEvidenceId&&negative.trust==='untrusted'&&!negative.invalidateReason&&!negative.supersededBy,'negative_assessment_changed_before_settlement');}
   if(policySha256){const p=this.policies().at(-1);req(p?.sha256===policySha256&&p.policy.active&&(a.type!=='demerit'||p.policy.demeritsEnabled===true),'automatic_reward_policy_changed');}
   await new MailboxStore(this.root).assertIndependentReviewer(a.workId,a.reviewer);
   return this.append(a,rows);
  });
  return this.afterCommit(result);
 }
 /** The entry of one review, when it was booked already. A program that ended right after booking finds it here. */
 bookedReview(id:Account,workId:number,evidenceId:string):Stored|undefined{
  return this.entries().find(r=>r.entry.event.type!=='correction'&&r.entry.event.account===id&&r.entry.event.workId===workId&&r.entry.event.evidenceId===evidenceId);
 }
 /** One unchanged file earns once for an account, however many tasks deliver it. A corrected award doesn't count. */
 earnedWith(id:Account,artifactSha256:string,rows=this.entries()):boolean{
  const reversed=new Set(rows.map(r=>r.entry.event.type==='correction'?r.entry.event.reverses:undefined));
  return rows.some(r=>r.entry.event.type==='award'&&r.entry.event.account===id&&r.entry.event.artifactSha256===artifactSha256&&!reversed.has(r.sha256));
 }
 async correct(input:{awardSha256:string;reviewer:string;reason:string;confirm:boolean}){
  req(input.confirm===true&&hex(input.awardSha256)&&seat(input.reviewer)&&text(input.reason),'operator_confirmation_required');
  const result=await this.withLock(async()=>{
   const roster=await this.roster();req(roster.seats.includes(input.reviewer),'registered_reviewer_required');
   const rows=this.entries(),old=rows.find(r=>r.sha256===input.awardSha256)?.entry.event;
   req(old&&old.type!=='correction'&&old.account!=='seat:'+input.reviewer&&old.workerSeat!==input.reviewer&&!rows.some(r=>r.entry.event.type==='correction'&&r.entry.event.reverses===input.awardSha256),'invalid_or_duplicate_correction');
   await new MailboxStore(this.root).assertIndependentReviewer(old.workId,input.reviewer);
   return this.append({type:'correction',account:old.account,reviewer:input.reviewer,reverses:input.awardSha256,points:-old.points,reason:input.reason},rows);
  });
  return this.afterCommit(result);
 }
}
/** A deliberately narrow owner-local reputation export. The catalog receives
 * only aggregates and an opaque digest, never work/evidence IDs or memory. */
export async function verifiedReputation(root:string,id:string){
 return new RewardAccounts(root).reputation(id);
}
async function cli(argv:string[]){
 const cmd=argv[0],v:Record<string,string>={};let confirm=false;
 for(let i=1;i<argv.length;i++){const k=argv[i];if(k==='--confirm'&&!confirm){confirm=true;continue;}req(/^--[a-z-]+$/.test(k)&&!(k in v)&&argv[i+1]&&!argv[i+1].startsWith('--'),'invalid_option');v[k]=argv[++i];}
 const fields:Record<string,string[]>={list:['--root'],policy:['--root'],configure:['--root','--active','--previous',...(v['--reviewers']===undefined?[]:['--reviewers']),...(v['--account-kinds']===undefined?[]:['--account-kinds']),...(v['--demerits']===undefined?[]:['--demerits'])],show:['--root','--account'],feedback:['--root','--account',...(v['--limit']===undefined?[]:['--limit'])],award:['--root','--account','--reviewer','--work-id','--evidence-id','--disposition','--outcome','--evidence','--quality','--efficiency','--reason',...(v['--specialist-revision']?['--specialist-revision']:[]),...(v['--artifact-proof-id']?['--artifact-proof-id']:[]),...(v['--lesson']===undefined?[]:['--lesson'])],correct:['--root','--award-sha256','--reviewer','--reason']};
 req(fields[cmd]&&confirm===['award','correct','configure'].includes(cmd),'invalid_command_or_confirmation');exact(v,fields[cmd]);const s=new RewardAccounts(v['--root']);
 if(cmd==='list')return s.list();if(cmd==='show')return s.show(v['--account']);
 if(cmd==='policy')return s.policyStatus();
 if(cmd==='feedback')return s.feedback(v['--account'],undefined,v['--limit']===undefined?20:Number(v['--limit']));
 if(cmd==='configure'){req(['true','false'].includes(v['--active']),'explicit_active_boolean_required');req(v['--demerits']===undefined||['true','false'].includes(v['--demerits']),'invalid_demerit_policy');return s.configure({demeritsEnabled:v['--demerits']===undefined?undefined:v['--demerits']==='true',active:v['--active']==='true',reviewers:v['--reviewers']===undefined?undefined:v['--reviewers']==='all-registered'?'all-registered':v['--reviewers'].split(','),accountKinds:v['--account-kinds']===undefined?undefined:v['--account-kinds'].split(',') as AccountKind[],expectedPolicySha256:v['--previous']==='none'?undefined:v['--previous'],confirm});}
 if(cmd==='correct')return s.correct({awardSha256:v['--award-sha256'],reviewer:v['--reviewer'],reason:v['--reason'],confirm});
 return s.award({account:v['--account'],reviewer:v['--reviewer'],workId:Number(v['--work-id']),evidenceId:v['--evidence-id'],specialistRevision:v['--specialist-revision'],artifactProofId:v['--artifact-proof-id'],disposition:v['--disposition'] as Disposition,rubric:{outcome:Number(v['--outcome']),evidence:Number(v['--evidence']),quality:Number(v['--quality']),efficiency:Number(v['--efficiency'])},reason:v['--reason'],lesson:v['--lesson'],confirm});
}
if(require.main===module)cli(process.argv.slice(2)).then(x=>console.log(JSON.stringify(x,null,2))).catch(()=>{console.error('reward-accounts: refused; verify current independent evidence, approved account, owner confirmation and ledger integrity');process.exitCode=1;});
