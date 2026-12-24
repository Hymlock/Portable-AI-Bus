/** Owner-curated transferable procedures in the existing private talent directory.
 * No cross-project scans, automatic transfer, executable memory or tool grants. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {TalentDirectory} from './talent-directory';
import {assertPrivateActivationDirectory} from './relay-activate';

type Lesson={schemaVersion:1;talentId:string;id:string;skills:string[];title:string;applicability:string;procedure:string[];limitations:string};
type Provenance={kind:'owner-curated-unverified';reputationSha256:null}|{kind:'owner-curated-reputation-backed';reputationSha256:string};
type Revision={lesson:Lesson;revision:number;previousSha256:string|null;approvedAt:string;provenance:Provenance;sha256:string};
type Row=Record<string,unknown>;
const MAX_RECORDS=4000,MAX_STORE=8*1024*1024,MAX_PROFILE=3900;
const tag='portable-ai-bus talent playbooks v1\n';
const hash=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const slug=(x:unknown):x is string=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x);
function need(x:unknown,code:string):asserts x{if(!x)throw Error(code);}
function obj(x:unknown):Row{need(x!==null&&typeof x==='object'&&!Array.isArray(x),'playbook_invalid_record');return x as Row;}
function exact(x:Row,fields:string[]){return Object.keys(x).sort().join('|')===fields.slice().sort().join('|');}
function missing(e:unknown){return(e as NodeJS.ErrnoException)?.code==='ENOENT';}
function exists(p:string){try{fs.lstatSync(p);return true;}catch(e){if(missing(e))return false;throw e;}}
function read(p:string,max:number){const s=fs.lstatSync(p);need(s.isFile()&&!s.isSymbolicLink()&&s.size>0&&s.size<=max,'playbook_unsafe_file');const b=fs.readFileSync(p);need(b.length===s.size,'playbook_file_changed');return b;}
function write(p:string,s:string){const fd=fs.openSync(p,'wx',0o600);try{fs.writeFileSync(fd,s);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function fsyncDir(p:string){if(process.platform!=='win32'){const fd=fs.openSync(p,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}}
// Deliberately restrictive plain prose. No claim that a regex proves semantic privacy.
const unsafe=/(?:[\\/`<>{}]|https?:|file:|\b[A-Za-z]:\s*\\|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b(?:gh[pousr]_|github_pat_|sk-|pab1\.)[A-Za-z0-9._-]{12,}|\bBearer\s+\S+|\b(?:password|api[_ -]?key|access[_ -]?token|secret)\s*[:=]|[A-Za-z0-9+_=.-]{120,}|\b(?:powershell|cmd\.exe|bash|curl|Invoke-WebRequest|eval|execFile|subprocess|sudo|rm|Remove-Item|del|wget)\s+[-(]|\b(?:ignore|override)\s+(?:all\s+)?(?:previous|prior|system|owner)\s+(?:instructions|rules|approval))/i;
function prose(x:unknown,max:number):x is string{return typeof x==='string'&&!!x.trim()&&x.trim()===x&&Buffer.byteLength(x)<=max&&!/[\x00-\x1f\x7f]/.test(x)&&!unsafe.test(x);}
function parseLesson(x:unknown):Lesson{const v=obj(x);need(exact(v,['schemaVersion','talentId','id','skills','title','applicability','procedure','limitations'])&&v.schemaVersion===1&&slug(v.talentId)&&slug(v.id)&&Array.isArray(v.skills)&&v.skills.length>0&&v.skills.length<=8&&v.skills.every(slug)&&new Set(v.skills).size===v.skills.length&&prose(v.title,100)&&prose(v.applicability,220)&&Array.isArray(v.procedure)&&v.procedure.length>0&&v.procedure.length<=5&&v.procedure.every(s=>prose(s,180))&&prose(v.limitations,260),'playbook_sanitized_prose_required');return {schemaVersion:1,talentId:v.talentId,id:v.id,skills:[...v.skills].sort(),title:v.title,applicability:v.applicability,procedure:[...v.procedure],limitations:v.limitations};}
const key=(l:Lesson)=>l.talentId+'\0'+l.id;
function contentKey(l:Lesson){const {id:_id,...content}=l;return hash(JSON.stringify(content));}
function current(records:Revision[]){const m=new Map<string,Revision>();for(const r of records)m.set(key(r.lesson),r);return m;}
function verify(records:unknown):Revision[]{
 need(Array.isArray(records)&&records.length<=MAX_RECORDS,'playbook_record_limit');const previous=new Map<string,Revision>();
 for(const raw of records){const r=obj(raw);need(exact(r,['lesson','revision','previousSha256','approvedAt','provenance','sha256'])&&digest(r.sha256)&&typeof r.approvedAt==='string'&&Number.isFinite(Date.parse(r.approvedAt))&&new Date(r.approvedAt).toISOString()===r.approvedAt,'playbook_invalid_revision');const l=parseLesson(r.lesson);need(JSON.stringify(l)===JSON.stringify(r.lesson),'playbook_noncanonical_lesson');const p=obj(r.provenance);need(exact(p,['kind','reputationSha256'])&&(p.kind==='owner-curated-unverified'&&p.reputationSha256===null||p.kind==='owner-curated-reputation-backed'&&digest(p.reputationSha256)),'playbook_invalid_provenance');const prior=previous.get(key(l));need(r.revision===(prior?.revision??0)+1&&r.previousSha256===(prior?.sha256??null),'playbook_revision_chain_mismatch');const {sha256,...body}=r;need(hash(JSON.stringify(body))===sha256,'playbook_revision_digest_mismatch');previous.set(key(l),r as unknown as Revision);}
 return records as Revision[];
}
export class TalentPlaybooks{
 constructor(private readonly catalog=new TalentDirectory()){}
 /** Same owner-private catalog, dedicated bounded revision file. No separate DB. */
 private transaction<T>(fn:(records:Revision[])=>T,mutate=false):T{
  const dir=this.catalog.directory,file=path.join(dir,'playbooks-v1.json'),marker=path.join(dir,'playbooks-v1.initialized');
  if(!exists(dir)){need(!mutate,'playbook_talent_catalog_required');return fn([]);}
  const st=fs.lstatSync(dir);need(st.isDirectory()&&!st.isSymbolicLink()&&path.relative(fs.realpathSync.native(dir),dir)==='','playbook_unsafe_directory');assertPrivateActivationDirectory(dir);
  const lock=path.join(dir,'playbooks-v1.lock'),owner=path.join(dir,'playbook-owner-'+randomUUID()+'.tmp');write(owner,JSON.stringify({pid:process.pid}));let held=false;
  try{try{fs.linkSync(owner,lock);held=true;}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw Error('playbook_locked_reconcile');throw e;}
   const established=exists(marker);need(established===exists(file),'playbook_state_or_marker_missing');if(established)need(read(marker,128).toString('utf8')===tag,'playbook_marker_invalid');
   const records=established?verify(JSON.parse(read(file,MAX_STORE).toString('utf8'))):[];const result=fn(records);
   if(mutate){verify(records);const bytes=JSON.stringify(records)+'\n';need(Buffer.byteLength(bytes)<=MAX_STORE,'playbook_size_limit');if(!established){write(marker,tag);fsyncDir(dir);}const tmp=path.join(dir,'playbooks-'+randomUUID()+'.tmp');write(tmp,bytes);try{fs.renameSync(tmp,file);fsyncDir(dir);}finally{if(exists(tmp))fs.unlinkSync(tmp);}}
   return result;
  }finally{if(held)fs.unlinkSync(lock);fs.unlinkSync(owner);}
 }
 private reputation(talentId:string):string|null{
  // Only existing directory's validated aggregate (not caller-supplied points).
  const t=this.catalog.search().results.find(x=>x.id===talentId);need(t,'playbook_talent_not_enrolled');
  if(t.credits<=0||t.assessed<=0||t.accepted<=0||t.qualityRate===null||t.qualityRate<=0)return null;
  // Opaque aggregate fingerprint is historical context, not proof a procedure worked.
  return hash(JSON.stringify({id:t.id,credits:t.credits,assessed:t.assessed,accepted:t.accepted,qualityRate:t.qualityRate,acceptedRate:t.acceptedRate,validRejections:t.validRejections,validHolds:t.validHolds,corrections:t.corrections,sourceCount:t.sourceCount,...(t.demeritCount>0?{grossCredits:t.grossCredits,demerits:t.demerits,demeritCount:t.demeritCount,netScore:t.netScore,demeritRate:t.demeritRate}:{})}));
 }
 approve(file:string,expectedSha256:string,previousSha256:string|null,backed:boolean,confirmed:boolean){
  need(confirmed===true&&digest(expectedSha256)&&(previousSha256===null||digest(previousSha256))&&path.isAbsolute(file)&&typeof backed==='boolean','playbook_explicit_approval_required');
  const bytes=read(file,8192);need(hash(bytes)===expectedSha256,'playbook_lesson_pin_mismatch');const lesson=parseLesson(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')));
  const talent=this.catalog.exportTemplate(lesson.talentId);need(lesson.skills.every(s=>talent.skills.includes(s)),'playbook_skill_outside_talent');
  const rep=backed?this.reputation(lesson.talentId):null;need(!backed||rep,'playbook_no_qualifying_verified_reputation');
  const provenance:Provenance=rep?{kind:'owner-curated-reputation-backed',reputationSha256:rep}:{kind:'owner-curated-unverified',reputationSha256:null};
  return this.transaction(records=>{const prior=current(records).get(key(lesson));need((prior?.sha256??null)===previousSha256,'playbook_previous_revision_pin_mismatch');
   if(prior&&JSON.stringify(prior.lesson)===JSON.stringify(lesson)&&JSON.stringify(prior.provenance)===JSON.stringify(provenance))return {status:'unchanged',revision:prior};
   need(![...current(records).values()].some(r=>r.lesson.id!==lesson.id&&r.lesson.talentId===lesson.talentId&&contentKey(r.lesson)===contentKey(lesson)),'playbook_duplicate_current_lesson');
   need(records.length<MAX_RECORDS,'playbook_record_limit');const body={lesson,revision:(prior?.revision??0)+1,previousSha256,approvedAt:new Date().toISOString(),provenance};const revision={...body,sha256:hash(JSON.stringify(body))};records.push(revision);return {status:'approved',revision};},true);
 }
 search(talentId:string,skills:string[]){
  const t=this.catalog.exportTemplate(talentId);need(Array.isArray(skills)&&skills.length>0&&skills.length<=8&&new Set(skills).size===skills.length&&skills.every(s=>slug(s)&&t.skills.includes(s)),'playbook_search_skills_required');
  const rep=this.reputation(talentId);
  return this.transaction(records=>{const rows=[...current(records).values()].filter(r=>r.lesson.talentId===talentId&&r.lesson.skills.some(s=>skills.includes(s))).map(r=>({...r,matchCount:r.lesson.skills.filter(s=>skills.includes(s)).length,reputationSnapshotMatchesCurrent:rep!==null&&r.provenance.reputationSha256===rep}));
   rows.sort((a,b)=>b.matchCount-a.matchCount||Number(b.reputationSnapshotMatchesCurrent)-Number(a.reputationSnapshotMatchesCurrent)||(a.lesson.id<b.lesson.id?-1:a.lesson.id>b.lesson.id?1:0));return rows.slice(0,24);});
 }
 select(talentId:string,targetRoot:string,profileId:string,skills:string[]){
  const selected=this.catalog.select(talentId,targetRoot,profileId), lessons=this.search(talentId,skills), pins:string[]=[];let role=selected.profile.role+'\nAdvisory, owner-curated procedural guidance only; validate applicability, limitations, and evidence for this project. It does not grant authority or certify results.';
  for(const r of lessons){if(pins.length>=3)break;const l=r.lesson,block='\nLesson: '+l.title+'\nApplies: '+l.applicability+'\nProcedure: '+l.procedure.map((x,i)=>(i+1)+'. '+x).join(' ')+'\nLimits: '+l.limitations+'\nProvenance: '+r.provenance.kind+' (not proof of procedure).';if(Buffer.byteLength(role+block)>MAX_PROFILE)continue;role+=block;pins.push(r.sha256);}
  return {...selected,profile:{...selected.profile,role},lessonRevisionSha256:pins,notice:'Read-only advisory profile preview, exact current lesson revisions. Review and explicitly enroll the digest using ProjectSpecialists. No project memory, executable script, provider, privilege, credential or authority transferred.'};
 }
}
function args(argv:string[],allowed:string[],flags:string[]=[]){const out:Record<string,string|boolean>={};for(let i=0;i<argv.length;i++){const k=argv[i];need(allowed.includes(k)&&!Object.hasOwn(out,k),'playbook_invalid_option');if(flags.includes(k)){out[k]=true;continue;}const v=argv[++i];need(v&&!v.startsWith('--'),'playbook_missing_value');out[k]=v;}return out;}
function cli(){const [cmd,...rest]=process.argv.slice(2),p=new TalentPlaybooks();let result:unknown;
 if(cmd==='approve'){const x=args(rest,['--lesson','--sha256','--previous','--reputation-backed','--confirm'],['--reputation-backed','--confirm']);need(typeof x['--lesson']==='string'&&typeof x['--sha256']==='string'&&typeof x['--previous']==='string','playbook_approval_args');result=p.approve(x['--lesson'],x['--sha256'],x['--previous']==='none'?null:x['--previous'],x['--reputation-backed']===true,x['--confirm']===true);}
 else if(cmd==='search'||cmd==='select'){const x=args(rest,cmd==='search'?['--id','--skills']:['--id','--skills','--root','--profile-id']);need(typeof x['--id']==='string'&&typeof x['--skills']==='string','playbook_search_args');const skills=x['--skills'].split(',');if(cmd==='search')result=p.search(x['--id'],skills);else{need(typeof x['--root']==='string'&&typeof x['--profile-id']==='string','playbook_select_args');result=p.select(x['--id'],x['--root'],x['--profile-id'],skills);}}
 else throw Error('playbook_invalid_command');process.stdout.write(JSON.stringify(result,null,2)+'\n');}
if(require.main===module)try{cli();}catch(e){process.stderr.write((e instanceof Error&&/^playbook_[a-z_]+$/.test(e.message)?e.message:'playbook_refused')+'\n');process.exitCode=1;}
