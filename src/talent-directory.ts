/** Owner-local, project-neutral talent metadata; no provider, memory or tool grants. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {credentialWorkspaceKey} from './workspace-key';
import {assertPrivateActivationDirectory} from './relay-activate';
import {execFileSync} from 'node:child_process';

type Template={schemaVersion:1;id:string;name:string;role:string;skills:string[]};
type Reputation={specialistId:string;credits:number;grossCredits:number;demerits:number;demeritCount:number;netScore:number;assessed:number;accepted:number;qualityRate:number|null;acceptedRate:number|null;validRejections:number;validHolds:number;corrections:number;ledgerSha256:string;ledgerSequence:number;ledgerGenerationSha256:string|null};
type Source=Omit<Reputation,'specialistId'>&{key:string;talentId:string};
type Talent={template:Template;templateSha256:string;enrolledAt:string};
type LinkPin={key:string;talentId:string;policySha256:string;active:boolean};
type ProjectLink={version:1;workspace:string;profileId:string;talentId:string;activationId:string};
type Registry={version:1;talents:Talent[];sources:Source[];links?:LinkPin[]};
/** Where a talent's role came from. A note for people: the bus never opens the address and never keeps the source text. */
export type Origin={kind:'own'|'online'|'import';title:string|null;address:string|null;author:string|null;licence:string|null;ideas:string[];sourceSha256:string|null;claims:Origin|null};
type OriginEntry={talentId:string;templateSha256:string;origin:Origin;recordedAt:string;previousSha256:string|null};
type Row=Record<string,unknown>;
const MAX_TALENTS=2000,MAX_SOURCES=10000,MAX_DB=16*1024*1024;
const slug=(x:unknown):x is string=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x);
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const count=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=1_000_000_000;
const hash=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
const obviousProvider=/\b(?:openai|anthropic|chatgpt|deepseek|gpt[- ]?\d|claude[- ]?\d|gemini[- ]?\d|grok[- ]?\d|llama[- ]?\d|sk-[A-Za-z0-9]+|gh[pousr]_|github_pat_)\b/i;
function need(x:unknown,code:string):asserts x{if(!x)throw new Error(code);}
function obj(x:unknown):Row{need(x!==null&&typeof x==='object'&&!Array.isArray(x),'talent_invalid_record');return x as Row;}
function exact(x:Row,fields:string[]){return Object.keys(x).sort().join('|')===fields.slice().sort().join('|');}
function canonical(x:unknown):string{
 if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
 if(x&&typeof x==='object')return '{'+Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
 return JSON.stringify(x);
}
function same(x:unknown,y:unknown){return canonical(x)===canonical(y);}
function date(x:unknown){return typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;}
function safeTag(x:unknown):x is string{return slug(x)&&!obviousProvider.test(x);}
function template(value:unknown):Template{
 const x=obj(value);
 need(exact(x,['schemaVersion','id','name','role','skills'])&&x.schemaVersion===1&&safeTag(x.id)&&typeof x.name==='string'&&/^[A-Za-z0-9][A-Za-z0-9 .'-]{0,63}$/.test(x.name)&&x.name.trim()===x.name&&!obviousProvider.test(x.name)&&safeTag(x.role)&&Array.isArray(x.skills)&&x.skills.length>0&&x.skills.length<=24&&x.skills.every(safeTag)&&new Set(x.skills).size===x.skills.length,'talent_template_must_be_sanitized');
 return{schemaVersion:1,id:x.id,name:x.name,role:x.role,skills:[...x.skills].sort()};
}
const line=(x:unknown,max:number):string|null=>{if(x===undefined||x===null)return null;need(typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=max&&!/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(x),'talent_origin_text_invalid');return x;};
function webAddress(x:unknown):string|null{
 const s=line(x,500);if(s===null)return null;
 let u:URL;try{u=new URL(s);}catch{throw new Error('talent_origin_address_invalid');}
 need(/^https:\/\//.test(s)&&!/[?#@\s\\]/.test(s)&&u.protocol==='https:'&&!u.username&&!u.password,'talent_origin_address_invalid');return s;
}
/** Only a hash of the page that was read, never a file name: a proposal may come from any seat, and the bus must not read files for it. */
export function normalizeOrigin(value:unknown,nested=false):Origin{
 const x=obj(value),allowed=['kind','title','address','author','licence','ideas','sourceSha256','claims'];
 need(Object.keys(x).every(k=>allowed.includes(k))&&(x.kind==='own'||x.kind==='online'||x.kind==='import'&&!nested),'talent_origin_invalid');
 const ideas=x.ideas===undefined?[]:x.ideas;need(Array.isArray(ideas)&&ideas.length<=12,'talent_origin_invalid');
 const sha=x.sourceSha256??null;need(sha===null||digest(sha),'talent_origin_invalid');
 const o:Origin={kind:x.kind,title:line(x.title,120),address:webAddress(x.address),author:line(x.author,120),licence:line(x.licence,80),ideas:ideas.map(i=>{const s=line(i,200);need(s,'talent_origin_invalid');return s;}),sourceSha256:sha as string|null,claims:x.claims===undefined||x.claims===null?null:normalizeOrigin(x.claims,true)};
 need(o.kind!=='online'||o.address&&o.licence&&o.ideas.length>0,'talent_origin_online_needs_address_licence_and_ideas');
 need(o.kind==='import'||o.claims===null,'talent_origin_invalid');
 return o;
}
export const normalizeTemplate=(value:unknown)=>template(value);
function quality(x:unknown):x is number|null{return x===null||(typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=100&&Math.abs(Math.round(x*100)-x*100)<1e-7);}
const legacyReputationFields=['specialistId','credits','assessed','accepted','qualityRate','acceptedRate','validRejections','validHolds','corrections','ledgerSha256','ledgerSequence','ledgerGenerationSha256'];
const debitFields=['grossCredits','demerits','demeritCount','netScore'];
function verifiedSummary(value:unknown,profileId:string):Reputation{
 const raw=obj(value);
 // Old snapshots predate demerits; normalize only the exact legacy schema.
 // A partial new schema or arbitrary extra fields are never silently accepted.
 const x=exact(raw,legacyReputationFields)?{...raw,grossCredits:raw.credits,demerits:0,demeritCount:0,netScore:raw.credits}:raw;
 need(exact(x,[...legacyReputationFields,...debitFields])&&x.specialistId===profileId&&slug(x.specialistId)&&count(x.credits)&&count(x.grossCredits)&&count(x.demerits)&&count(x.demeritCount)&&count(x.netScore)&&count(x.assessed)&&count(x.accepted)&&count(x.validRejections)&&count(x.validHolds)&&count(x.corrections)&&count(x.ledgerSequence)&&digest(x.ledgerSha256)&&(x.ledgerGenerationSha256===null||digest(x.ledgerGenerationSha256))&&quality(x.qualityRate)&&quality(x.acceptedRate),'talent_unverified_reputation_schema');
 const awards=x.accepted+x.validRejections+x.validHolds;
 need(awards+x.demeritCount===x.assessed&&x.grossCredits<=100*awards&&x.demerits>=x.demeritCount&&x.demerits<=25*x.demeritCount&&x.netScore===Math.max(0,x.grossCredits-x.demerits)&&x.credits===x.netScore&&x.ledgerSequence>=x.assessed+x.corrections,'talent_reputation_inconsistent');
 need((x.ledgerSequence===0||x.ledgerGenerationSha256!==null)&&(x.assessed===0?x.qualityRate===null&&x.acceptedRate===null:x.qualityRate!==null&&x.qualityRate<=Math.round(10000*awards/x.assessed)/100&&x.acceptedRate===Math.round(10000*x.accepted/x.assessed)/100),'talent_reputation_rate_inconsistent');
 return x as Reputation;
}
function missing(e:unknown){return(e as NodeJS.ErrnoException)?.code==='ENOENT';}
function exists(p:string){try{fs.lstatSync(p);return true;}catch(e){if(missing(e))return false;throw e;}}
function read(p:string,max:number):Buffer{
 const s=fs.lstatSync(p);
 need(s.isFile()&&!s.isSymbolicLink()&&s.size>0&&s.size<=max,'talent_unsafe_local_file');
 const fd=fs.openSync(p,'r');try{const b=Buffer.alloc(s.size),n=fs.readSync(fd,b,0,b.length,0);need(n===s.size&&fs.fstatSync(fd).size===s.size,'talent_file_changed');return b;}finally{fs.closeSync(fd);}
}
function realDir(p:string){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink(),'talent_unsafe_directory');return fs.realpathSync.native(p);}
function fsyncDir(p:string){if(process.platform==='win32')return;const fd=fs.openSync(p,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function writeNew(p:string,data:string){const fd=fs.openSync(p,'wx',0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function secureNewDirectory(p:string){
 if(process.platform!=='win32')return;
 const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=[
 "$ErrorActionPreference='Stop'",
 "$p=$env:PAB_TALENT_NEW_DIRECTORY",
 "$a=[System.IO.Directory]::GetAccessControl($p)",
 "$a.SetAccessRuleProtection($true,$false)",
 "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User",
 "$r=New-Object Security.AccessControl.FileSystemAccessRule($me,'FullControl','ContainerInherit, ObjectInherit','None','Allow')",
 "$a.SetAccessRule($r)",
 "[System.IO.Directory]::SetAccessControl($p,$a)"
 ].join(';');
 try{execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:7000,maxBuffer:4096,env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:process.env.PATH,PAB_TALENT_NEW_DIRECTORY:p}});}
 catch{throw new Error('talent_registry_acl_creation_failed');}
}
function strictDirectory(p:string,create:boolean):string|undefined{
 let made=false;
 if(!exists(p)){if(!create)return;try{fs.mkdirSync(p,{mode:0o700});made=true;}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}}
 const real=realDir(p);need(path.relative(real,p)==='','talent_unsafe_directory_alias');
 if(made)secureNewDirectory(real);
 try{assertPrivateActivationDirectory(real);}catch{throw new Error('talent_registry_not_owner_private');}
 return real;
}
/**
 * No serialized reputation import. Only call the local verifier compiled from
 * the bus reward ledger module; this deliberately fails closed in an older,
 * partially upgraded distribution. No alternate provider or injected score.
 */
async function localReputation(root:string,profileId:string):Promise<Reputation>{
 let api:{verifiedReputation?: (root:string,id:string)=>Promise<unknown>};
 try{api=require('./reward-accounts');}catch{throw new Error('talent_reward_verifier_missing_upgrade_required');}
 need(typeof api.verifiedReputation==='function','talent_reward_verifier_missing_upgrade_required');
 return verifiedSummary(await api.verifiedReputation(root,profileId),profileId);
}
function aggregate(t:Talent,sources:Source[]){
 const mine=sources.filter(s=>s.talentId===t.template.id),sum=(f:(s:Source)=>number)=>mine.reduce((n,s)=>n+f(s),0);
 const assessed=sum(s=>s.assessed),grossCredits=sum(s=>s.grossCredits),demerits=sum(s=>s.demerits),demeritCount=sum(s=>s.demeritCount),accepted=sum(s=>s.accepted);
 const netScore=Math.max(0,grossCredits-demerits);
 return{...t.template,credits:netScore,grossCredits,demerits,demeritCount,netScore,demeritRate:assessed?Math.round(10000*demeritCount/assessed)/100:null,assessed,accepted,qualityRate:assessed?Math.round(100*sum(s=>(s.qualityRate??0)*s.assessed)/assessed)/100:null,
 acceptedRate:assessed?Math.round(10000*accepted/assessed)/100:null,validRejections:sum(s=>s.validRejections),validHolds:sum(s=>s.validHolds),corrections:sum(s=>s.corrections),sourceCount:mine.length,unit:'virtual production points; no money/quota/authority'};
}
export class TalentDirectory{
 readonly directory:string;
 constructor(directory=path.join(os.homedir(),'.portable-ai-bus','talent-v1')){
  this.directory=path.resolve(directory);
 }
 private verify(db:Registry){
  const x=obj(db);need((exact(x,['version','talents','sources'])||exact(x,['version','talents','sources','links']))&&x.version===1&&Array.isArray(x.talents)&&x.talents.length<=MAX_TALENTS&&Array.isArray(x.sources)&&x.sources.length<=MAX_SOURCES,'talent_registry_invalid');
  const ids=new Set<string>(),keys=new Set<string>();
  for(const raw of db.talents){const r=obj(raw);need(exact(r,['template','templateSha256','enrolledAt'])&&digest(r.templateSha256)&&date(r.enrolledAt),'talent_registry_invalid');const t=template(r.template);need(same(t,r.template)&&!ids.has(t.id),'talent_registry_duplicate_or_noncanonical');ids.add(t.id);}
  for(const [index,raw] of db.sources.entries()){
   const x=obj(raw);
   need(digest(x.key)&&slug(x.talentId)&&ids.has(x.talentId)&&!keys.has(x.key),'talent_registry_source_invalid');
   keys.add(x.key);
   const {key,talentId,...reputation}=x;
   need(!Object.hasOwn(reputation,'specialistId'),'talent_registry_source_invalid');
   const {specialistId:_id,...normalized}=verifiedSummary({specialistId:'valid-id',...reputation},'valid-id');
   db.sources[index]={key,talentId,...normalized};
  }
  const linked=new Set<string>();
  need(db.links===undefined||(Array.isArray(db.links)&&db.links.length<=MAX_SOURCES),'talent_link_registry_invalid');
  for(const raw of db.links??[]){const r=obj(raw);need(exact(r,['key','talentId','policySha256','active'])&&digest(r.key)&&slug(r.talentId)&&ids.has(r.talentId)&&digest(r.policySha256)&&typeof r.active==='boolean'&&!linked.has(r.key),'talent_link_registry_invalid');linked.add(r.key);need(!db.sources.some(s=>s.key===r.key&&s.talentId!==r.talentId),'talent_link_account_conflict');}
 }
 private transact<T>(f:(db:Registry)=>T,write=false):T{
  // One owner-local state file. Reads don't create directories or markers.
  const directory=this.directory,marker=directory+'.initialized',tag='portable-ai-bus talent registry v1\n';
  if(!exists(directory)&&!write){need(!exists(marker),'talent_established_registry_missing');return f({version:1,talents:[],sources:[]});}
  const parentPath=path.dirname(directory);
  if(!exists(parentPath)){need(write,'talent_registry_parent_missing');fs.mkdirSync(parentPath,{mode:0o700});}
  const parent=realDir(parentPath);need(path.relative(parent,parentPath)==='','talent_registry_parent_alias');
  const real=strictDirectory(directory,write);need(real,'talent_established_registry_missing');
  const lock=path.join(real,'registry.lock'),owner=path.join(real,'owner-'+randomUUID()+'.tmp');
  // A read of an existing registry takes the same short lock; it cannot see
  // half a transaction. No stale lock is automatically stolen.
  writeNew(owner,JSON.stringify({pid:process.pid,at:Date.now()}));
  let held=false;
  try{
   try{fs.linkSync(owner,lock);held=true;}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new Error('talent_registry_lock_held_reconcile_manually');throw e;}
   const file=path.join(real,'registry.json'),hasState=exists(file),established=exists(marker);
   if(established)need(read(marker,128).toString('utf8')===tag,'talent_registry_marker_invalid');
   need(established===hasState,'talent_registry_state_or_marker_missing');
   let db:Registry=hasState?JSON.parse(read(file,MAX_DB).toString('utf8')):{version:1,talents:[],sources:[]};
   this.verify(db);
   const result=f(db);
   if(write){
    this.verify(db);
    const data=JSON.stringify(db)+'\n';need(Buffer.byteLength(data)<=MAX_DB,'talent_registry_size_limit');
    if(!established){writeNew(marker,tag);fsyncDir(parent);}
    const tmp=path.join(real,'registry-'+randomUUID()+'.tmp');
    writeNew(tmp,data);try{fs.renameSync(tmp,file);fsyncDir(real);}finally{if(exists(tmp))fs.unlinkSync(tmp);}
   }
   return result;
  }finally{if(held)fs.unlinkSync(lock);fs.unlinkSync(owner);}
 }
 private find(db:Registry,id:string){
  need(slug(id),'talent_invalid_id');const t=db.talents.find(t=>t.template.id===id);need(t,'talent_not_enrolled');return t;
 }
 enroll(templatePath:string,expectedSha256:string,confirmed:boolean){
  need(confirmed===true&&digest(expectedSha256)&&path.isAbsolute(templatePath),'talent_enrollment_confirmation_required');
  const bytes=read(templatePath,8192);need(hash(bytes)===expectedSha256,'talent_template_pin_mismatch');
  const t=template(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')));
  return this.transact(db=>{
   const prior=db.talents.find(x=>x.template.id===t.id);
   if(prior){need(same(prior.template,t),'talent_identity_template_conflict');return{status:'already-enrolled',id:t.id};}
   need(db.talents.length<MAX_TALENTS,'talent_registry_limit');
   // A note left by an unfinished creation belongs to that talent only, never to another one with the same ID.
   const note=this.readOrigins(this.directory).find(e=>e.talentId===t.id);need(!note||note.templateSha256===hash(canonical(t)),'talent_origin_conflict');
   db.talents.push({template:t,templateSha256:expectedSha256,enrolledAt:new Date().toISOString()});
   return{status:'enrolled',id:t.id};
  },true);
 }
 private readOrigins(dir:string):OriginEntry[]{
  const file=path.join(dir,'origins.json');if(!exists(file))return[];
  const x=obj(JSON.parse(read(file,MAX_DB).toString('utf8')));need(exact(x,['version','entries'])&&x.version===1&&Array.isArray(x.entries)&&x.entries.length<=MAX_TALENTS,'talent_origins_invalid');
  let previous:string|null=null;const seen=new Set<string>();
  for(const raw of x.entries){const e=obj(raw);need(exact(e,['talentId','templateSha256','origin','recordedAt','previousSha256'])&&digest(e.templateSha256)&&slug(e.talentId)&&!seen.has(e.talentId)&&date(e.recordedAt)&&e.previousSha256===previous&&same(normalizeOrigin(e.origin),e.origin),'talent_origins_invalid');seen.add(e.talentId);previous=hash(canonical(e));}
  return x.entries as OriginEntry[];
 }
 /** Creates a talent together with the note of where it came from. The note is written first, so a crash never leaves a
  * new talent without one; repeating the same call finishes it. A talent enrolled earlier without a note can get one here. */
 create(templateValue:unknown,originValue:unknown,confirmed:boolean){
  need(confirmed===true,'talent_enrollment_confirmation_required');
  const t=template(templateValue),origin=normalizeOrigin(originValue);
  return this.transact(db=>{
   const prior=db.talents.find(x=>x.template.id===t.id);need(!prior||same(prior.template,t),'talent_identity_template_conflict');
   need(prior||db.talents.length<MAX_TALENTS,'talent_registry_limit');
   const entries=this.readOrigins(this.directory),known=entries.find(e=>e.talentId===t.id);
   need(!known||same(known.origin,origin)&&known.templateSha256===hash(canonical(t)),'talent_origin_conflict');
   if(!known){
    entries.push({talentId:t.id,templateSha256:hash(canonical(t)),origin,recordedAt:new Date().toISOString(),previousSha256:entries.length?hash(canonical(entries[entries.length-1])):null});
    const tmp=path.join(this.directory,'origins-'+randomUUID()+'.tmp'),data=JSON.stringify({version:1,entries})+'\n';need(Buffer.byteLength(data)<=MAX_DB,'talent_registry_size_limit');
    writeNew(tmp,data);try{fs.renameSync(tmp,path.join(this.directory,'origins.json'));fsyncDir(this.directory);}finally{if(exists(tmp))fs.unlinkSync(tmp);}
   }
   if(!prior)db.talents.push({template:t,templateSha256:hash(canonical(t)),enrolledAt:new Date().toISOString()});
   return{status:prior?(known?'already-created':'origin-added'):'created',id:t.id};
  },true);
 }
 /** Undefined talent refuses; a talent without a note says so instead of guessing. */
 origin(id:string){return this.transact(db=>{const t=this.find(db,id);const e=this.readOrigins(this.directory).find(e=>e.talentId===id);need(!e||e.templateSha256===hash(canonical(t.template)),'talent_origin_conflict');return e?{talentId:id,status:'recorded',recordedAt:e.recordedAt,origin:e.origin}:{talentId:id,status:'unknown',notice:'Nothing was noted when this specialist was added.'};});}
 has(id:string):Template|undefined{return this.transact(db=>db.talents.find(t=>t.template.id===id)?.template);}
 /** Role and origin for another computer. What the file says about its origin stays a claim there. */
 exportCard(id:string){const o=this.origin(id);return{format:'specialist-card-1',template:this.exportTemplate(id),origin:o.status==='recorded'?(o as {origin:Origin}).origin:null};}
 importCard(file:string,expectedSha256:string,confirmed:boolean){
  need(confirmed===true&&digest(expectedSha256)&&path.isAbsolute(file),'talent_enrollment_confirmation_required');
  const bytes=read(file,32768);need(hash(bytes)===expectedSha256,'talent_template_pin_mismatch');
  const x=obj(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')));need(exact(x,['format','template','origin'])&&x.format==='specialist-card-1','talent_card_invalid');
  // A card that was itself imported passes on the claim it carries, never a chain of them.
  const c=x.origin===null?null:normalizeOrigin(x.origin),claims=c?.kind==='import'?c.claims:c;
  return this.create(x.template,{kind:'import',sourceSha256:expectedSha256,...(claims?{claims}:{})},true);
 }
 exportTemplate(id:string){return this.transact(db=>this.find(db,id).template);}
 async sync(talentId:string,projectRoot:string,profileId:string,confirmed:boolean){
  need(confirmed===true,'talent_reputation_sync_confirmation_required');
  return this.syncAccount(talentId,projectRoot,profileId);
 }
 private async syncAccount(talentId:string,projectRoot:string,profileId:string,pinned?:string){
  need(slug(profileId)&&path.isAbsolute(projectRoot),'talent_reputation_sync_confirmation_required');
  this.transact(db=>this.find(db,talentId));
  const root=realDir(projectRoot),key=hash('talent-project-account-v1\0'+credentialWorkspaceKey(root)+'\0'+profileId);
  // Do not copy ProjectSpecialists profile roles, memory, source IDs or paths.
  const summary=await localReputation(root,profileId);
  const {specialistId:_id,...reputation}=summary;
  return this.transact(db=>{
   this.find(db,talentId);
   if(pinned){const link=db.links?.find(x=>x.key===key);need(link?.active&&link.talentId===talentId&&link.policySha256===pinned&&this.readLink(root,profileId)?.sha===pinned,'talent_link_changed_or_revoked');}
   const prior=db.sources.find(s=>s.key===key);
   const record:Source={key,talentId,...reputation};
   if(prior){
    need(prior.talentId===talentId,'talent_project_account_already_linked');
    // A linked zero-credit profile can predate the first policy/ledger initialization.
    // Accept only the exact workspace-specific uninitialized sentinel to the first
    // empty ledger generation, with no invented assessments or changed aggregates.
    const sentinel=hash('uninitialized:'+credentialWorkspaceKey(root));
    const firstEmpty=prior.ledgerSequence===0&&record.ledgerSequence===0&&prior.ledgerGenerationSha256===sentinel&&record.ledgerGenerationSha256!==sentinel&&
      prior.ledgerSha256===hash('empty:'+sentinel)&&record.ledgerSha256===hash('empty:'+record.ledgerGenerationSha256)&&
      same({...prior,ledgerGenerationSha256:record.ledgerGenerationSha256,ledgerSha256:record.ledgerSha256},record);
    need(prior.ledgerGenerationSha256===record.ledgerGenerationSha256||(prior.ledgerSequence===0&&record.ledgerSequence>0)||firstEmpty,'talent_source_generation_changed_reconcile');
    need(record.ledgerSequence>=prior.ledgerSequence,'talent_source_rollback_detected');
    if(record.ledgerSequence===prior.ledgerSequence&&!firstEmpty){
     need(same(prior,record),'talent_source_receipt_conflict');
     return{status:'unchanged',...aggregate(this.find(db,talentId),db.sources)};
    }
    db.sources[db.sources.indexOf(prior)]=record;
   }else{need(db.sources.length<MAX_SOURCES,'talent_sources_limit');db.sources.push(record);}
   return{status:'synced',...aggregate(this.find(db,talentId),db.sources)};
  },true);
 }
 private linkDirectory(root:string,create=false){
  let current=realDir(root);
  for(const segment of ['.ai-bus','runtime','talent-links']){
   const next=path.join(current,segment);
   if(!exists(next)){
    if(!create)return;
    // A verified enrolled profile already ensures the first two parents exist.
    need(segment==='talent-links','talent_project_runtime_missing');
    try{fs.mkdirSync(next,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
   }
   const real=realDir(next);need(path.relative(real,next)==='','talent_link_directory_alias');current=real;
  }
  return current;
 }
 private accountKey(root:string,profileId:string){return hash('talent-project-account-v1\0'+credentialWorkspaceKey(root)+'\0'+profileId);}
 private readLink(root:string,profileId:string){
  need(slug(profileId),'talent_link_invalid_profile');
  const dir=this.linkDirectory(root);
  if(!dir)return;
  const file=path.join(dir,profileId+'.json');
  if(!exists(file))return;
  const bytes=read(file,4096),value=obj(JSON.parse(bytes.toString('utf8')));
  need(exact(value,['version','workspace','profileId','talentId','activationId'])&&value.version===1&&value.workspace===credentialWorkspaceKey(root)&&value.profileId===profileId&&slug(value.talentId)&&typeof value.activationId==='string'&&/^[a-f0-9-]{36}$/.test(value.activationId),'talent_link_invalid_policy');
  return{value:value as ProjectLink,sha:hash(bytes)};
 }
 /** Read-only identity check; revoked links retain the original account binding. */
 projectLinkMatches(talentId:string,projectRoot:string,profileId:string):boolean{
  need(path.isAbsolute(projectRoot)&&slug(profileId)&&slug(talentId),'talent_link_invalid_profile');
  const root=realDir(projectRoot),key=this.accountKey(root,profileId);
  return this.transact(db=>{
   this.find(db,talentId);
   const pin=db.links?.find(x=>x.key===key),local=this.readLink(root,profileId);
   if(!pin&&!local)return false;
   need(pin&&local&&local.sha===pin.policySha256&&local.value.talentId===pin.talentId,'talent_link_policy_conflict');
   return pin.talentId===talentId;
  });
 }
 /** Owner approves a single exact project/account link; later verified payouts reuse it. */
 async linkProject(talentId:string,projectRoot:string,profileId:string,confirmed:boolean,preserveRevoked=false){
  need(confirmed===true&&path.isAbsolute(projectRoot)&&slug(profileId),'talent_link_confirmation_required');
  const root=realDir(projectRoot),key=this.accountKey(root,profileId);
  this.transact(db=>this.find(db,talentId));
  await localReputation(root,profileId); // exact enrolled and verified account, not arbitrary scores
  const result=this.transact(db=>{
   this.find(db,talentId);const prior=db.links?.find(x=>x.key===key),local=this.readLink(root,profileId);
   need(!db.sources.some(s=>s.key===key&&s.talentId!==talentId),'talent_link_account_conflict');
   if(prior){need(prior.talentId===talentId&&local?.sha===prior.policySha256,'talent_link_policy_conflict');if(prior.active)return{status:'already-linked',policySha256:prior.policySha256};if(preserveRevoked)return{status:'revoked-preserved',policySha256:prior.policySha256};prior.active=true;return{status:'reactivated',policySha256:prior.policySha256};}
   need(!local,'talent_link_unpinned_local_policy');
   const dir=this.linkDirectory(root,true);need(dir,'talent_project_runtime_missing');
   const policy:ProjectLink={version:1,workspace:credentialWorkspaceKey(root),profileId,talentId,activationId:randomUUID()};
   const data=JSON.stringify(policy)+'\n',sha=hash(data);
   db.links??=[];need(db.links.length<MAX_SOURCES,'talent_link_limit');
   // A crash before catalog commit leaves an unpinned policy, never active by itself.
   writeNew(path.join(dir,profileId+'.json'),data);fsyncDir(dir);
   db.links.push({key,talentId,policySha256:sha,active:true});
   return{status:'linked',policySha256:sha};
  },true);
  return result.status==='revoked-preserved'?result:{...result,sync:await this.syncLinkedProject(root,profileId)};
 }
 revokeProjectLink(projectRoot:string,profileId:string,confirmed:boolean){
  need(confirmed===true&&path.isAbsolute(projectRoot)&&slug(profileId),'talent_link_confirmation_required');
  const root=realDir(projectRoot),key=this.accountKey(root,profileId);
  return this.transact(db=>{const prior=db.links?.find(x=>x.key===key);if(!prior||!prior.active)return{status:'already-inactive'};prior.active=false;return{status:'revoked',policySha256:prior.policySha256};},true);
 }
 async syncLinkedProject(projectRoot:string,profileId?:string){
  need(path.isAbsolute(projectRoot)&&(profileId===undefined||slug(profileId)),'talent_link_invalid_project');
  const root=realDir(projectRoot),dir=this.linkDirectory(root);
  const profiles=profileId?[profileId]:dir?fs.readdirSync(dir).filter(n=>n.endsWith('.json')&&slug(n.slice(0,-5))).map(n=>n.slice(0,-5)).sort():[];
  const results=[];
  for(const id of profiles){
   const key=this.accountKey(root,id),pin=this.transact(db=>db.links?.find(x=>x.key===key));
   if(!pin?.active){results.push({profileId:id,status:'skipped',reason:'no-active-link'});continue;}
   const local=this.readLink(root,id);need(local&&local.sha===pin.policySha256&&local.value.talentId===pin.talentId,'talent_link_changed_or_revoked');
   const outcome=await this.syncAccount(pin.talentId,root,id,pin.policySha256);
   results.push({profileId:id,...outcome});
  }
  return{status:results.some(x=>x.status!=='skipped')?'checked':'skipped',results};
 }
 search(filter:{role?:string;skills?:string[];query?:string;rank?:'credits'|'quality'}={}){
  const rank=filter.rank??'credits';
  need(['credits','quality'].includes(rank)&&(filter.role===undefined||safeTag(filter.role))&&(filter.skills===undefined||(Array.isArray(filter.skills)&&filter.skills.length<=24&&filter.skills.every(safeTag)))&&(filter.query===undefined||(typeof filter.query==='string'&&/^[A-Za-z0-9 .'-]{1,64}$/.test(filter.query))),'talent_invalid_search');
  const q=filter.query?.toLowerCase(),skills=filter.skills??[];
  return this.transact(db=>{
   const results=db.talents.filter(({template:t})=>(!filter.role||t.role===filter.role)&&skills.every(s=>t.skills.includes(s))&&(!q||[t.id,t.name,t.role,...t.skills].some(v=>v.toLowerCase().includes(q)))).map(t=>aggregate(t,db.sources));
   const qualitySort=(a:typeof results[number],b:typeof results[number])=>(b.qualityRate??-1)-(a.qualityRate??-1);
   results.sort((a,b)=>(rank==='credits'?(b.credits-a.credits||qualitySort(a,b)):(qualitySort(a,b)||b.credits-a.credits))||b.assessed-a.assessed||a.id.localeCompare(b.id));
   return{rankBy:rank,notice:'Credits rank net cumulative gross awards minus demerits (floor zero across all linked sources); qualityRate is sample-weighted percent over active assessments, with demerits counted as zero quality. Neither proves future quality. Consider assessed count and matching role.',results};
  });
 }
 select(talentId:string,targetRoot:string,newProfileId:string){
  need(path.isAbsolute(targetRoot)&&slug(newProfileId),'talent_target_project_required');
  const root=realDir(targetRoot),workspace=credentialWorkspaceKey(root);
  // Confirm only exact target metadata directories; do not read target memory.
  let candidate=root;
  for(const segment of ['.ai-bus','runtime','project-specialists']){
   const next=path.join(candidate,segment);if(!exists(next)){candidate=next;continue;}
   const real=realDir(next);need(path.relative(real,next)==='','talent_target_unsafe_directory');candidate=real;
  }
  need(!exists(path.join(candidate,newProfileId)),'talent_target_profile_already_exists');
  return this.transact(db=>{
   const t=this.find(db,talentId).template;
   return{status:'selection-only',talentId,targetWorkspace:workspace,profile:{id:newProfileId,name:t.name,
    role:'Provide '+t.role+' assistance for the current approved project. Focus on '+t.skills.join(', ')+'. Report bounded findings and evidence; follow current project scope and owner direction.',
    authority:'advisory'},notice:'Fresh project profile template only. No memory, provider identity, restart prompt, privileges or automatic enrollment.'};
  });
 }
}
export async function syncLinkedProject(root:string,profileId?:string){return new TalentDirectory().syncLinkedProject(root,profileId);}
function args(argv:string[],allowed:string[],flags:string[]=[]){
 const out:Record<string,string|boolean>={};
 for(let i=0;i<argv.length;i++){const k=argv[i];need(allowed.includes(k)&&!Object.hasOwn(out,k),'talent_cli_invalid_option');if(flags.includes(k)){out[k]=true;continue;}const v=argv[++i];need(v&&!v.startsWith('--'),'talent_cli_missing_value');out[k]=v;}
 return out;
}
async function cli(){
 const [cmd,...rest]=process.argv.slice(2),directory=new TalentDirectory();let result:unknown;
 if(cmd==='enroll'||cmd==='import-template'){
  const x=args(rest,['--template','--template-sha256','--confirm'],['--confirm']);
  need(typeof x['--template']==='string'&&typeof x['--template-sha256']==='string','talent_cli_template_required');
  result=directory.enroll(x['--template'],x['--template-sha256'],x['--confirm']===true);
 }else if(cmd==='export-template'){
  const x=args(rest,['--id']);need(typeof x['--id']==='string','talent_cli_id_required');result=directory.exportTemplate(x['--id']);
 }else if(cmd==='origin'||cmd==='export-card'){
  const x=args(rest,['--id']);need(typeof x['--id']==='string','talent_cli_id_required');result=cmd==='origin'?directory.origin(x['--id']):directory.exportCard(x['--id']);
 }else if(cmd==='import-card'){
  const x=args(rest,['--card','--card-sha256','--confirm'],['--confirm']);need(typeof x['--card']==='string'&&typeof x['--card-sha256']==='string','talent_cli_template_required');
  result=directory.importCard(x['--card'],x['--card-sha256'],x['--confirm']===true);
 }else if(cmd==='sync'){
  const x=args(rest,['--id','--root','--profile-id','--confirm'],['--confirm']);
  need(typeof x['--id']==='string'&&typeof x['--root']==='string'&&typeof x['--profile-id']==='string','talent_cli_sync_required');
  result=await directory.sync(x['--id'],x['--root'],x['--profile-id'],x['--confirm']===true);
 }else if(cmd==='link'||cmd==='revoke-link'||cmd==='sync-linked'){
  const x=args(rest,cmd==='link'?['--id','--root','--profile-id','--confirm']:cmd==='revoke-link'?['--root','--profile-id','--confirm']:['--root','--profile-id'],['--confirm']);
  need(typeof x['--root']==='string','talent_cli_target_required');
  if(cmd==='sync-linked')result=await directory.syncLinkedProject(x['--root'],x['--profile-id'] as string|undefined);
  else{need(typeof x['--profile-id']==='string','talent_cli_target_required');if(cmd==='link'){need(typeof x['--id']==='string','talent_cli_id_required');result=await directory.linkProject(x['--id'],x['--root'],x['--profile-id'],x['--confirm']===true);}else result=directory.revokeProjectLink(x['--root'],x['--profile-id'],x['--confirm']===true);}
 }else if(cmd==='search'){
  const x=args(rest,['--role','--skills','--query','--rank']);
  result=directory.search({role:x['--role'] as string|undefined,skills:typeof x['--skills']==='string'?x['--skills'].split(','):undefined,query:x['--query'] as string|undefined,rank:x['--rank'] as 'credits'|'quality'|undefined});
 }else if(cmd==='select'){
  const x=args(rest,['--id','--root','--profile-id']);
  need(typeof x['--id']==='string'&&typeof x['--root']==='string'&&typeof x['--profile-id']==='string','talent_cli_target_required');
  result=directory.select(x['--id'],x['--root'],x['--profile-id']);
 }else throw new Error('talent-directory.js enroll|import-template|export-template|origin|export-card|import-card|sync|link|revoke-link|sync-linked|search|select (see docs/TALENT-DIRECTORY.md)');
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
if(require.main===module)cli().catch(e=>{process.stderr.write((e instanceof Error&&/^talent_[a-z_]+$/.test(e.message)?e.message:'talent_directory_refused')+'\n');process.exitCode=1;});
