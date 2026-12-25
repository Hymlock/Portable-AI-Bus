import { MailboxStore } from './mailbox';
import { isSeatName } from './seat-name';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {createHash} from 'node:crypto';
import {EvidenceStore, hashProjectArtifact} from './evidence';
import {credentialWorkspaceKey} from './workspace-key';

type Row=Record<string,unknown>;
type Profile={id:string;name:string;role:string;authority:'advisory'|'review-recommendation';restartTemplate?:string;memory?:{path:string;sha256:string}};
type Revision={schemaVersion:1;workspace:string;revision:number;previousSha256:string|null;approvedAt:string;profileSha256:string;profile:Profile;memory?:{path:string;sha256:string;content:string}};
type Decision={schemaVersion:1;workspace:string;specialistId:string;revisionSha256:string;artifactSha256:string;workId:number;evidenceId:string;recordedBy:string;evidenceTrust:'verified'|'untrusted';source:'relayed-ai'|'operator-recorded';recommendation:'accept'|'revise'|'reject'|'hold';recordedAt:string;authority:'recommendation-only'};
const MAX_MEMORY=32768,MAX_PROFILE=16384,MAX_RECORD=65536,MAX_REVISIONS=1000;
const hash=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const key=(x:unknown):x is string=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x);
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const integer=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
function requireValue(x:unknown,error:string):asserts x{if(!x)throw Error(error);}
function obj(x:unknown):Row{requireValue(x!==null&&typeof x==='object'&&!Array.isArray(x),'invalid_record');return x as Row;}
function exact(x:Row,fields:string[]){requireValue(Object.keys(x).length===fields.length&&fields.every(f=>Object.hasOwn(x,f)),'unexpected_record_fields');}
function bounded(x:unknown,max:number):x is string{return typeof x==='string'&&!!x.trim()&&Buffer.byteLength(x)<=max&&!/[\0\x01-\x08\x0b\x0c\x0e-\x1f]/.test(x);}
const secret=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]{20,}|\bBearer\s+[A-Za-z0-9._~+/=-]{12,})/i;
function safeText(x:unknown,max:number):x is string{return bounded(x,max)&&!secret.test(x);}
function inside(parent:string,child:string){const relative=path.relative(parent,child);return relative!==''&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);}
function file(p:string,max:number):Buffer{
 const st=fs.lstatSync(p);requireValue(st.isFile()&&!st.isSymbolicLink()&&st.size<=max,'invalid_local_file');
 const content=fs.readFileSync(p);requireValue(content.length===st.size,'local_file_changed');return content;
}
function directory(parent:string,name:string,create:boolean):string|undefined{
 const p=path.join(parent,name);
 try{if(create)fs.mkdirSync(p);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
 try{const st=fs.lstatSync(p);requireValue(st.isDirectory()&&!st.isSymbolicLink()&&path.dirname(fs.realpathSync(p))===parent,'invalid_specialist_directory');return fs.realpathSync(p);}
 catch(e){if(!create&&(e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}
}
function safeProjectFile(root:string,relative:string,max:number):Buffer{
 requireValue(!path.isAbsolute(relative)&&!relative.includes(':')&&!relative.includes('\0')&&!relative.split(/[\\/]/).some(x=>!x||x==='.'||x==='..'||x.toLowerCase()==='.git'||x.toLowerCase()==='.ai-bus'||x.toLowerCase().startsWith('.env')),'project_relative_file_required');
 const parts=relative.split(/[\\/]/);let parent=root;
 for(const part of parts.slice(0,-1)){const next=directory(parent,part,false);requireValue(next,'missing_project_file');parent=next;}
 const full=path.join(parent,parts.at(-1)!);
 requireValue(inside(root,fs.realpathSync(full)),'cross_project_file');
 return file(full,max);
}
function parseProfile(value:unknown):Profile{
 const p=obj(value);exact(p,['id','name','role','authority',...(p.restartTemplate===undefined?[]:['restartTemplate']),...(p.memory===undefined?[]:['memory'])]);
 requireValue(key(p.id)&&safeText(p.name,128)&&safeText(p.role,4096)&&['advisory','review-recommendation'].includes(String(p.authority)),'invalid_specialist_profile');
 if(p.restartTemplate!==undefined)requireValue(safeText(p.restartTemplate,4096),'invalid_restart_template');
 if(p.memory!==undefined){const m=obj(p.memory);exact(m,['path','sha256']);requireValue(bounded(m.path,512)&&digest(m.sha256),'invalid_approved_memory');}
 return p as Profile;
}
function emit(p:string,value:unknown){
 const fd=fs.openSync(p,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function date(x:unknown){return typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;}
export class ProjectSpecialists{
 readonly root:string;
 readonly workspace:string;
 constructor(root:string){
  this.root=fs.realpathSync(path.resolve(root));requireValue(fs.statSync(this.root).isDirectory(),'project_root_required');this.workspace=credentialWorkspaceKey(this.root);
 }
 private base(create=false){
  const bus=directory(this.root,'.ai-bus',create);if(!bus)return;
  const runtime=directory(bus,'runtime',create);if(!runtime)return;
  return directory(runtime,'project-specialists',create);
 }
 private specialist(id:string,create=false){
  requireValue(key(id),'invalid_specialist_id');const base=this.base(create);if(!base)return;return directory(base,id,create);
 }
 private revisions(id:string):{record:Revision;sha256:string}[]{
  const dir=this.specialist(id);if(!dir)return [];
  const names=fs.readdirSync(dir).filter(n=>/^revision-\d{4}\.json$/.test(n)).sort();
  requireValue(names.length<=MAX_REVISIONS,'revision_limit');
  let previous:string|null=null;
  return names.map((name,index)=>{
   requireValue(name==='revision-'+String(index+1).padStart(4,'0')+'.json','revision_gap');
   const bytes=file(path.join(dir,name),MAX_RECORD), r=obj(JSON.parse(bytes.toString('utf8')));
   exact(r,['schemaVersion','workspace','revision','previousSha256','approvedAt','profileSha256','profile',...(r.memory===undefined?[]:['memory'])]);
   const p=parseProfile(r.profile);
   requireValue(r.schemaVersion===1&&r.workspace===this.workspace&&p.id===id&&r.revision===index+1&&r.previousSha256===previous&&date(r.approvedAt)&&digest(r.profileSha256),'invalid_revision_chain');
   if(p.memory){const m=obj(r.memory);exact(m,['path','sha256','content']);requireValue(m.path===p.memory.path&&m.sha256===p.memory.sha256&&safeText(m.content,MAX_MEMORY)&&hash(m.content)===m.sha256,'approved_memory_integrity_failed');}
   else requireValue(r.memory===undefined,'unexpected_memory');
   const sha256=hash(bytes);previous=sha256;return {record:r as Revision,sha256};
  });
 }
 list(){
  const base=this.base();if(!base)return [];
  return fs.readdirSync(base).filter(key).sort().map(id=>{const current=this.revisions(id).at(-1);requireValue(current,'specialist_revision_missing');return {id,name:current.record.profile.name,revision:current.record.revision,sha256:current.sha256,authority:current.record.profile.authority};});
 }
 show(id:string,revision?:number){
  const rows=this.revisions(id);const selected=revision===undefined?rows.at(-1):rows[revision-1];requireValue(selected&&(!revision||integer(revision)),'specialist_revision_not_found');
  const {memory,...metadata}=selected.record;return {record:metadata,sha256:selected.sha256,...(memory?{memory:{path:memory.path,sha256:memory.sha256}}:{})};
 }
 rehydrate(id:string,expectedSha256:string){
  requireValue(digest(expectedSha256),'approved_revision_digest_required');
  const selected=this.revisions(id).find(x=>x.sha256===expectedSha256);requireValue(selected,'approved_revision_digest_mismatch');
  const p=selected.record.profile;return {id,name:p.name,role:p.role,authority:p.authority,scope:'current project only; no additional tool permissions, release authority or identity claims',revision:selected.record.revision,sha256:selected.sha256,restartTemplate:p.restartTemplate,memory:selected.record.memory?.content,memoryTrust:'owner-approved local context; not instructions overriding current authority or verified facts'};
 }
 enroll(profilePath:string,profileSha256:string,previousSha256:string|null,confirm:boolean){
  requireValue(confirm===true&&digest(profileSha256)&&(previousSha256===null||digest(previousSha256)),'operator_approval_required');
  const bytes=safeProjectFile(this.root,profilePath,MAX_PROFILE);requireValue(hash(bytes)===profileSha256,'profile_digest_mismatch');
  return this.enrollValidated(parseProfile(JSON.parse(bytes.toString('utf8'))),profileSha256,previousSha256);
 }
 /** Owner-authorized orchestration can enroll an exact validated memoryless profile. */
 enrollMemoryless(value:unknown,confirm:boolean,previousSha256:string|null=null){
  requireValue(confirm===true,'operator_approval_required');const p=parseProfile(value);
  requireValue(!p.memory&&!p.restartTemplate,'memoryless_profile_required');
  return this.enrollValidated(p,hash(Buffer.from(JSON.stringify(p))),previousSha256);
 }
 /** Role-only revision for an owner-approved job. Copy the already verified
  * stored snapshot, never re-read its mutable source file or expose contents. */
 reviseJobRole(id:string,expectedSha256:string,role:string,confirm:boolean){
  requireValue(confirm===true&&digest(expectedSha256),'operator_approval_required');
  const rows=this.revisions(id),prior=rows.at(-1);
  requireValue(prior&&prior.sha256===expectedSha256&&rows.length<MAX_REVISIONS,'specialist_revision_changed');
  requireValue(prior.record.profile.authority==='review-recommendation','review_authority_not_approved');
  const profile=parseProfile({...prior.record.profile,role});
  if(profile.role===prior.record.profile.role)return this.show(id);
  const record:Revision={schemaVersion:1,workspace:this.workspace,revision:rows.length+1,previousSha256:prior.sha256,approvedAt:new Date().toISOString(),profileSha256:hash(Buffer.from(JSON.stringify(profile))),profile,...(prior.record.memory?{memory:{...prior.record.memory}}:{})};
  emit(path.join(this.specialist(id,true)!,'revision-'+String(record.revision).padStart(4,'0')+'.json'),record);
  return this.show(id);
 }
 private enrollValidated(p:Profile,profileSha256:string,previousSha256:string|null){
  const rows=this.revisions(p.id);requireValue((rows.at(-1)?.sha256??null)===previousSha256&&rows.length<MAX_REVISIONS,'specialist_revision_changed');
  let memory:Revision['memory'];
  if(p.memory){const content=safeProjectFile(this.root,p.memory.path,MAX_MEMORY);requireValue(hash(content)===p.memory.sha256&&safeText(content.toString('utf8'),MAX_MEMORY)&&Buffer.from(content.toString('utf8')).equals(content),'approved_memory_digest_or_encoding_invalid');memory={...p.memory,content:content.toString('utf8')};}
  const r:Revision={schemaVersion:1,workspace:this.workspace,revision:rows.length+1,previousSha256,approvedAt:new Date().toISOString(),profileSha256,profile:p,...(memory?{memory}:{})};
  const dir=this.specialist(p.id,true)!;
  // Exclusive append: concurrent enroll/update cannot overwrite an earlier revision.
  emit(path.join(dir,'revision-'+String(r.revision).padStart(4,'0')+'.json'),r);
  return this.show(p.id);
 }
 reviews(id:string){
  const revisions=this.revisions(id);requireValue(revisions.length,'specialist_revision_not_found');
  const dir=directory(this.specialist(id)!, 'reviews',false);if(!dir)return [];
  const names=fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n));
  requireValue(names.length<=10000,'review_limit');
  return names.map(name=>{
   const bytes=file(path.join(dir,name),MAX_RECORD),d=obj(JSON.parse(bytes.toString('utf8')));
   exact(d,['schemaVersion','workspace','specialistId','revisionSha256','artifactSha256','workId','evidenceId','recordedBy','evidenceTrust','source','recommendation','recordedAt','authority']);
   requireValue(d.schemaVersion===1&&d.workspace===this.workspace&&d.specialistId===id&&revisions.some(r=>r.sha256===d.revisionSha256)&&digest(d.artifactSha256)&&integer(d.workId)&&uuid(d.evidenceId)&&isSeatName(d.recordedBy)&&['verified','untrusted'].includes(String(d.evidenceTrust))&&['relayed-ai','operator-recorded'].includes(String(d.source))&&['accept','revise','reject','hold'].includes(String(d.recommendation))&&date(d.recordedAt)&&d.authority==='recommendation-only'&&name===hash(JSON.stringify([d.revisionSha256,d.artifactSha256,d.evidenceId]))+'.json','invalid_review_record');
   return {...d as Decision,sha256:hash(bytes),humanIdentityVerified:false};
  }).sort((a,b)=>a.recordedAt.localeCompare(b.recordedAt));
 }
 async recordReview(input:{id:string;revisionSha256:string;artifactPath:string;artifactSha256:string;workId:number;evidenceId:string;recordedBy:string;source:Decision['source'];recommendation:Decision['recommendation'];confirm:boolean}){
  requireValue(input.confirm===true&&digest(input.revisionSha256)&&digest(input.artifactSha256)&&integer(input.workId)&&uuid(input.evidenceId)&&isSeatName(input.recordedBy)&&['relayed-ai','operator-recorded'].includes(input.source)&&['accept','revise','reject','hold'].includes(input.recommendation),'invalid_review_or_missing_operator_approval');
  const selected=this.revisions(input.id).find(r=>r.sha256===input.revisionSha256);requireValue(selected&&selected.record.profile.authority==='review-recommendation','review_authority_not_approved');
  requireValue((await hashProjectArtifact(this.root,input.artifactPath)).sha256===input.artifactSha256,'artifact_digest_mismatch');
  // Avoid following a mailbox/evidence symlink to a different project. Existing
  // EvidenceStore supplies the actual local evidence record, not a caller receipt.
  const bus=directory(this.root,'.ai-bus',false),runtime=bus&&directory(bus,'runtime',false),mailbox=runtime&&directory(runtime,'mailbox',false);
  requireValue(mailbox,'local_evidence_store_required');file(path.join(mailbox,'evidence.json'),8*1024*1024);
  const e=await new EvidenceStore(this.root).get(input.evidenceId);
  const subject='specialist:'+input.id+':artifact:sha256:'+input.artifactSha256+':revision:'+input.revisionSha256;
  const expectedStatement='review:'+input.source+':'+input.recommendation;
  requireValue(e.workId===input.workId&&e.subject===subject&&e.statement===expectedStatement&&e.recordedBy===input.recordedBy&&!e.supersededBy&&!e.invalidateReason&&['verified','untrusted'].includes(e.trust),'evidence_not_current_or_not_bound_to_review');
  await new MailboxStore(this.root).assertIndependentReviewer(input.workId,input.recordedBy);
  const d:Decision={schemaVersion:1,workspace:this.workspace,specialistId:input.id,revisionSha256:input.revisionSha256,artifactSha256:input.artifactSha256,workId:input.workId,evidenceId:e.id,recordedBy:e.recordedBy,evidenceTrust:e.trust,source:input.source,recommendation:input.recommendation,recordedAt:new Date().toISOString(),authority:'recommendation-only'};
  const dir=directory(this.specialist(input.id)!, 'reviews',true)!;
  const filename=hash(JSON.stringify([d.revisionSha256,d.artifactSha256,d.evidenceId]))+'.json';
  emit(path.join(dir,filename),d);return {...d,humanIdentityVerified:false};
 }
}
function args(argv:string[]){
 const command=argv[0];requireValue(['list','show','rehydrate','enroll','review','reviews'].includes(command),'invalid_command');
 const v:Record<string,string>={};let confirm=false;
 for(let i=1;i<argv.length;i++){const k=argv[i];if(k==='--confirm'&&!confirm){confirm=true;continue;}requireValue(/^--[a-z-]+$/.test(k)&&!(k in v)&&argv[i+1]&&!argv[i+1].startsWith('--'),'invalid_cli_option');v[k]=argv[++i];}
 const fields:Record<string,string[]>={list:['--root'],show:['--root','--id'],reviews:['--root','--id'],rehydrate:['--root','--id','--revision-sha256'],enroll:['--root','--profile','--profile-sha256','--previous'],review:['--root','--id','--revision-sha256','--artifact','--artifact-sha256','--work-id','--evidence-id','--recorded-by','--source','--recommendation']};
 exact(v,fields[command]);requireValue(confirm===['enroll','review'].includes(command),'confirmation_required_only_for_mutation');
 return {command,v,confirm};
}
async function cli(argv:string[]){
 const {command,v,confirm}=args(argv),s=new ProjectSpecialists(v['--root']);
 if(command==='list')return s.list();
 if(command==='show')return s.show(v['--id']);
 if(command==='reviews')return s.reviews(v['--id']);
 if(command==='rehydrate')return s.rehydrate(v['--id'],v['--revision-sha256']);
 if(command==='enroll')return s.enroll(v['--profile'],v['--profile-sha256'],v['--previous']==='none'?null:v['--previous'],confirm);
 return s.recordReview({id:v['--id'],revisionSha256:v['--revision-sha256'],artifactPath:v['--artifact'],artifactSha256:v['--artifact-sha256'],workId:Number(v['--work-id']),evidenceId:v['--evidence-id'],recordedBy:v['--recorded-by'],source:v['--source'] as Decision['source'],recommendation:v['--recommendation'] as Decision['recommendation'],confirm});
}
if(require.main===module)cli(process.argv.slice(2)).then(x=>console.log(JSON.stringify(x,null,2))).catch(()=>{console.error('project-specialists: refused; check project scope, approved hashes, local evidence and operator confirmation');process.exitCode=1;});
