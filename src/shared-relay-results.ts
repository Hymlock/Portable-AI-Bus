/**
 * Local shared result board for one owner-activated remote project relay.
 * No fetch, remote credentials, task submission, replay, mailbox mutation or
 * action authority. The originating result note remains the source of truth.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { MailboxStore } from './mailbox';
import { credentialWorkspaceKey } from './workspace-key';
import { noLocalDisclosure } from './relay-dispatch';

type Row=Record<string,unknown>;
type Principal={kind:'seat'|'operator';id:string};
type Policy={schemaVersion:1;rootKey:string;manifest:string;activationSha256:string;activationId:string;remoteSeat:string;audience:'current-registered'};
type SenderPolicy={configSha256:string;contentCategories:string[];workKinds:string[];capabilities:string[]};
type Activation={activationId:string;repoId:number;issue:number;maxTaskBytes:number;configs:Map<string,SenderPolicy>};
type RecordRef={schemaVersion:1;activationId:string;activationSha256:string;repoId:number;commentId:number;requester:string;relaySeat:string;assignmentSeq:number;mailSeq:number;kind:'result'|'blocked';importDigest:string;assignmentDigest:string;requestFingerprint:string;receiptHash:string;noteHash?:string};
const MAX_RECEIPT=256*1024;
const MAX_MANIFEST=128*1024;
const MAX_BOARD=10_000;
const MAX_PAGE=10;
const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const object=(x:unknown):Row|undefined=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:undefined;
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const seat=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_.-]{1,64}$/.test(x);
const activationId=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,64}$/.test(x);
function need(x:unknown,code:string):asserts x{if(!x)throw new Error(code);}
function exact(x:Row,keys:string[]){return Object.keys(x).sort().join('|')===keys.slice().sort().join('|');}
function canonical(value:unknown):string{
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value);
}
function equal(a:unknown,b:unknown){return canonical(a)===canonical(b);}
function missing(e:unknown){return(e as NodeJS.ErrnoException)?.code==='ENOENT';}
function exists(p:string){try{fs.lstatSync(p);return true;}catch(e){if(missing(e))return false;throw e;}}
function below(parent:string,child:string){const r=path.relative(parent,child);return r!==''&&!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);}
function same(a:string,b:string){return path.relative(a,b)==='';}
function realFile(p:string){const s=fs.lstatSync(p);need(s.isFile()&&!s.isSymbolicLink(),'shared_result_unsafe_file');return fs.realpathSync.native(p);}
function read(p:string,max=MAX_RECEIPT,expectedPath?:string):{row:Row;digest:string}{
  const actual=realFile(p);
  need(expectedPath===undefined||same(actual,expectedPath),'shared_result_file_path_mismatch');
  const fd=fs.openSync(actual,'r');
  try{
    const s=fs.fstatSync(fd);need(s.isFile()&&s.size>0&&s.size<=max,'shared_result_file_size');
    const buf=Buffer.alloc(s.size),n=fs.readSync(fd,buf,0,buf.length,0);
    need(n===s.size&&fs.fstatSync(fd).size===s.size,'shared_result_file_changed');
    const row=object(JSON.parse(buf.toString('utf8').replace(/^\uFEFF/,'')));
    need(row,'shared_result_invalid_json');return{row,digest:hash(buf)};
  }finally{fs.closeSync(fd);}
}
function writeImmutable(p:string,value:unknown){
  const tmp=p+'.tmp-'+randomUUID();const fd=fs.openSync(tmp,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{
    try{fs.linkSync(tmp,p);return true;}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    need(equal(read(p,MAX_RECEIPT,p).row,value),'shared_result_record_conflict');
    return false;
  }finally{fs.unlinkSync(tmp);}
}
function directory(root:string,segments:string[],create=false):string|undefined{
  let current=root;
  for(const segment of segments){
    const next=path.join(current,segment);
    if(!exists(next)){
      if(!create)return undefined;
      try{fs.mkdirSync(next,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    }
    const stat=fs.lstatSync(next),real=fs.realpathSync.native(next);
    need(stat.isDirectory()&&!stat.isSymbolicLink()&&below(root,real)&&same(real,next),'shared_result_unsafe_directory');
    current=real;
  }
  return current;
}
function instant(x:unknown){
  need(typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x),'shared_result_invalid_activation_time');
  const n=Date.parse(x);need(Number.isFinite(n)&&[x,x.replace('Z','.000Z')].includes(new Date(n).toISOString()),'shared_result_invalid_activation_time');return n;
}
function activation(root:string,p:string,expected:string):Activation{
  need(path.isAbsolute(p)&&digest(expected),'shared_result_activation_pin');
  const actual=realFile(p);need(!below(root,actual)&&!same(root,actual),'shared_result_manifest_must_be_outside_project');
  const file=read(actual,MAX_MANIFEST,actual);
  need(file.digest===expected,'shared_result_activation_changed_or_revoked');
  const a=file.row,now=Date.now();
  need(exact(a,['schemaVersion','activationId','active','approvedAt','project',...(a.expiresAt===undefined?[]:['expiresAt'])])&&a.schemaVersion===1&&activationId(a.activationId)&&a.active===true&&now>=instant(a.approvedAt)&&(a.expiresAt===undefined||now<instant(a.expiresAt)),'shared_result_activation_inactive');
  const project=object(a.project);
  need(project&&typeof project.root==='string'&&path.isAbsolute(project.root)&&credentialWorkspaceKey(project.root)===credentialWorkspaceKey(root)&&positive(project.repoId)&&positive(project.issue)&&positive(project.issueId)&&positive(project.maxTaskBytes)&&project.maxTaskBytes<=16*1024&&Array.isArray(project.senders)&&project.senders.length>0&&project.senders.length<=64,'shared_result_project_mismatch');
  const configs=new Map<string,SenderPolicy>();
  for(const raw of project.senders){
    const s=object(raw);need(s&&seat(s.sender)&&digest(s.configSha256)&&!configs.has(s.sender),'shared_result_sender_policy');
    const senderPolicy=object(s.policy);
    const validSet=(v:unknown):v is string[]=>Array.isArray(v)&&v.length>0&&v.length<=64&&new Set(v).size===v.length&&v.every(x=>typeof x==='string'&&/^[a-z0-9-]{1,64}$/.test(x));
    need(senderPolicy&&exact(senderPolicy,['contentCategories','workKinds','capabilities'])&&validSet(senderPolicy.contentCategories)&&validSet(senderPolicy.workKinds)&&validSet(senderPolicy.capabilities),'shared_result_sender_policy');
    configs.set(s.sender,{configSha256:s.configSha256,contentCategories:senderPolicy.contentCategories,workKinds:senderPolicy.workKinds,capabilities:senderPolicy.capabilities});
  }
  return{activationId:a.activationId,repoId:project.repoId,issue:project.issue,maxTaskBytes:project.maxTaskBytes,configs};
}
function board(root:string,create=false){return directory(root,['.ai-bus','runtime','shared-relay-results'],create);}
function policy(root:string):{p:Policy;a:Activation;dir:string}|undefined{
  const dir=board(root);if(!dir)return undefined;
  const file=path.join(dir,'policy.json');if(!exists(file))return undefined;
  const x=read(file,MAX_MANIFEST,file).row;
  need(exact(x,['schemaVersion','rootKey','manifest','activationSha256','activationId','remoteSeat','audience'])&&x.schemaVersion===1&&x.rootKey===credentialWorkspaceKey(root)&&typeof x.manifest==='string'&&digest(x.activationSha256)&&activationId(x.activationId)&&seat(x.remoteSeat)&&x.audience==='current-registered','shared_result_policy_invalid');
  const p=x as unknown as Policy;
  const a=activation(root,p.manifest,p.activationSha256);
  need(a.activationId===p.activationId&&!a.configs.has(p.remoteSeat),'shared_result_activation_identity');
  return{p,a,dir};
}
/** Internal one-time operator operation as part of the approved bus activation. */
export async function activateSharedResults(rootPath:string,manifestPath:string,manifestSha:string,remoteSeat:string,confirmed:boolean){
  need(confirmed===true&&seat(remoteSeat),'shared_result_explicit_activation_required');
  const root=fs.realpathSync.native(rootPath);
  const manifest=realFile(manifestPath),a=activation(root,manifest,manifestSha);
  const state=await new MailboxStore(root).snapshot();
  need(state.agents.includes(remoteSeat)&&!a.configs.has(remoteSeat)&&[...a.configs.keys()].every(s=>state.agents.includes(s)),'shared_result_activation_roster_mismatch');
  const dir=board(root,true)!;
  const p:Policy={schemaVersion:1,rootKey:credentialWorkspaceKey(root),manifest,activationSha256:manifestSha,activationId:a.activationId,remoteSeat,audience:'current-registered'};
  const created=writeImmutable(path.join(dir,'policy.json'),p);
  return{status:created?'activated':'already-activated',activationId:a.activationId,audience:p.audience};
}
function importRow(x:Row){
  need(exact(x,['schemaVersion','config','assignment','seq','commentId','digest','requestId'])&&x.schemaVersion===1&&digest(x.config)&&digest(x.assignment)&&positive(x.seq)&&positive(x.commentId)&&digest(x.digest)&&typeof x.requestId==='string','shared_result_import_receipt_invalid');
}
async function verify(root:string,p:Policy,a:Activation,repoId:number,commentId:number,prior?:Row){
  need(repoId===a.repoId&&positive(repoId)&&positive(commentId),'shared_result_transport_mismatch');
  const relay=directory(root,['.ai-bus','runtime','remote-relay']);
  const reqDir=directory(root,['.ai-bus','runtime','harness','requests']);
  need(relay,'shared_result_existing_import_required');
  if(prior)need(prior.activationId===p.activationId&&prior.activationSha256===p.activationSha256&&prior.repoId===repoId&&prior.commentId===commentId&&digest(prior.receiptHash)&&digest(prior.requestFingerprint)&&(prior.noteHash===undefined||digest(prior.noteHash)),'shared_result_board_record_mismatch');
  const guard=path.join(path.dirname(relay),'remote-relay.initialized.json'),marker=path.join(relay,'initialized.json');
  const g=read(guard,2000,guard).row,m=read(marker,2000,marker).row;
  need(exact(g,['schemaVersion','generation'])&&g.schemaVersion===1&&typeof g.generation==='string'&&/^[0-9a-f-]{36}$/.test(g.generation)&&equal(g,m),'shared_result_journal_generation');
  const name='import-'+repoId+'-'+commentId;
  const reservePath=path.join(relay,name+'.json'),donePath=path.join(relay,name+'-done.json');
  const reserve=read(reservePath,8192,reservePath).row,done=read(donePath,8192,donePath).row;
  importRow(reserve);
  const rid='relay:'+hash(JSON.stringify([repoId,commentId]));
  need(reserve.commentId===commentId&&reserve.requestId===rid&&positive(done.mailSeq)&&equal(done,{...reserve,mailSeq:done.mailSeq}),'shared_result_import_receipt_mismatch');
  const principal='seat:'+p.remoteSeat,reqPath=reqDir&&path.join(reqDir,hash(principal+'\0'+rid)+'.json');
  // A first publication always requires its live completed authenticated receipt.
  // Only an existing immutable board pin may survive ordinary receipt pruning.
  // Any present, malformed, mismatching or unsafe receipt is an error, not fallback.
  const request=reqPath&&exists(reqPath)?read(reqPath,MAX_RECEIPT,reqPath):undefined;
  need(request||prior,'shared_result_existing_harness_receipt_required');
  const mailbox=new MailboxStore(root);
  const r=request?.row;
  if(request)need(r&&r.schemaVersion===1&&r.principal===principal&&r.requestId===rid&&r.tool==='mailbox_send'&&r.state==='completed'&&digest(r.fingerprint),'shared_result_harness_receipt_invalid');
  const msg=object(request?r?.result:await mailbox.show(done.mailSeq));
  need(msg&&msg.schema===1&&msg.seq===done.mailSeq&&msg.from===p.remoteSeat&&seat(msg.to)&&msg.kind==='note'&&typeof msg.subject==='string'&&typeof msg.body==='string'&&typeof msg.createdAt==='string','shared_result_harness_receipt_invalid');
  const senderPolicy=a.configs.get(msg.to);
  need(senderPolicy&&senderPolicy.configSha256===reserve.config,'shared_result_requester_outside_activation');
  // Preserve-baton must have been part of the exact original authenticated request.
  const input={from:msg.from,to:msg.to,kind:'note',subject:msg.subject,body:msg.body,preserveBaton:true};
  const fingerprint=hash(canonical({principal,request:{requestId:rid,name:'mailbox_send',input}}));
  need((request?r?.fingerprint:prior?.requestFingerprint)===fingerprint,'shared_result_request_fingerprint_mismatch');
  const subj=/^\[remote relay: unverified (result|blocked)\] assignment #([1-9]\d*)$/.exec(msg.subject);
  need(subj&&Number(subj[2])===reserve.seq,'shared_result_not_result_or_blocked');
  const kind=subj[1] as 'result'|'blocked';
  const prefix=/^Remote GitHub actor ([1-9]\d*); issue ([1-9]\d*); immutable comment ([1-9]\d*)\.\nThis is an externally supplied report, not approval or verified evidence\. Review it independently\.\n\n/.exec(msg.body);
  need(prefix&&positive(Number(prefix[1]))&&Number(prefix[2])===a.issue&&Number(prefix[3])===commentId&&Buffer.byteLength(msg.body)<=32*1024,'shared_result_report_prefix_or_scope');
  need(positive(reserve.seq)&&done.mailSeq>reserve.seq,'shared_result_sequence_mismatch');
  const original=await mailbox.show(reserve.seq),note=await mailbox.show(done.mailSeq);
  need(original.schema===1&&original.seq===reserve.seq&&original.from===msg.to&&original.to===p.remoteSeat&&['task','handoff'].includes(original.kind)&&typeof original.createdAt==='string'&&typeof original.subject==='string'&&typeof original.body==='string','shared_result_origin_task_mismatch');
  need(hash(JSON.stringify([reserve.config,reserve.seq,original.createdAt,original.subject,original.body]))===reserve.assignment,'shared_result_assignment_digest_mismatch');
  const tag='PAB-REMOTE-TASK/1\n';
  need(original.body.startsWith(tag)&&Buffer.byteLength(original.subject)+Buffer.byteLength(original.body)<=a.maxTaskBytes,'shared_result_task_outside_activation');
  let task:Row|undefined;try{task=object(JSON.parse(original.body.slice(tag.length)));}catch{throw new Error('shared_result_task_outside_activation');}
  need(task&&exact(task,['schemaVersion','activationId','contentCategory','workKind','capabilities','body'])&&task.schemaVersion===1&&task.activationId===a.activationId&&task.workKind===original.kind&&senderPolicy.workKinds.includes(original.kind)&&typeof task.contentCategory==='string'&&senderPolicy.contentCategories.includes(task.contentCategory)&&Array.isArray(task.capabilities)&&task.capabilities.length>0&&new Set(task.capabilities).size===task.capabilities.length&&task.capabilities.every(c=>typeof c==='string'&&senderPolicy.capabilities.includes(c))&&typeof task.body==='string'&&!!task.body.trim(),'shared_result_task_outside_activation');
  need(noLocalDisclosure(original.subject)&&noLocalDisclosure(task.body as string),'shared_result_local_or_sensitive_reference_held');
  need(note.schema===1&&note.seq===msg.seq&&note.from===msg.from&&note.to===msg.to&&note.kind===msg.kind&&note.subject===msg.subject&&note.body===msg.body&&note.createdAt===msg.createdAt,'shared_result_local_note_mismatch');
  const ref:RecordRef={schemaVersion:1,activationId:p.activationId,activationSha256:p.activationSha256,repoId,commentId,requester:msg.to,relaySeat:p.remoteSeat,assignmentSeq:reserve.seq,mailSeq:done.mailSeq,kind,importDigest:reserve.digest as string,assignmentDigest:reserve.assignment as string,requestFingerprint:fingerprint,receiptHash:request?.digest??prior!.receiptHash as string};
  // New pins include the immutable note fields, including timestamp. Legacy pins
  // already bind the exact note content via request fingerprint and sequence.
  if(!prior||prior.noteHash!==undefined)ref.noteHash=hash(canonical({schema:note.schema,seq:note.seq,from:note.from,to:note.to,kind:note.kind,subject:note.subject,body:note.body,createdAt:note.createdAt}));
  if(prior)need(equal(prior,ref),'shared_result_board_record_mismatch');
  if(!request&&reqPath&&exists(reqPath))throw new Error('shared_result_harness_receipt_changed_retry');
  return{ref,body:msg.body,originCurrent:!original.supersededBy&&!original.expiredAt&&!original.parkedAt};
}
async function authorized(root:string,p:Policy,principal:Principal){
  const agents=(await new MailboxStore(root).snapshot()).agents;
  need(agents.includes(p.remoteSeat),'shared_result_remote_seat_not_registered');
  need(principal.kind==='operator'||(principal.kind==='seat'&&agents.includes(principal.id)),'shared_result_not_registered');
}
function recordName(repoId:number,commentId:number){return 'result-'+repoId+'-'+commentId+'.json';}
export async function shareImportedResult(rootPath:string,repoId:number,commentId:number){
  const root=fs.realpathSync.native(rootPath),active=policy(root);
  if(!active)return{status:'inactive'};
  const {p,a,dir}=active;
  await authorized(root,p,{kind:'operator',id:'operator'});
  const destination=path.join(dir,recordName(repoId,commentId));
  const prior=exists(destination)?read(destination,8192,destination).row:undefined;
  const verified=await verify(root,p,a,repoId,commentId,prior);
  await authorized(root,p,{kind:'seat',id:verified.ref.requester});
  const current=policy(root);need(current&&equal(current.p,p),'shared_result_activation_changed');
  need(exists(destination)||fs.readdirSync(dir).filter(n=>/^result-[1-9]\d*-[1-9]\d*\.json$/.test(n)).length<MAX_BOARD,'shared_result_board_size_limit');
  const isNew=writeImmutable(destination,verified.ref);
  return{status:isNew?'shared':'already-shared',commentId,mailSeq:verified.ref.mailSeq,requester:verified.ref.requester};
}
async function getVerified(root:string,active:NonNullable<ReturnType<typeof policy>>,commentId:number){
  const {p,a,dir}=active;
  need(positive(commentId),'shared_result_invalid_comment_id');
  const file=path.join(dir,recordName(a.repoId,commentId));
  need(exists(file),'shared_result_not_shared');
  const prior=read(file,8192,file).row;
  const verified=await verify(root,p,a,a.repoId,commentId,prior);
  return verified;
}
export async function readSharedResult(rootPath:string,principal:Principal,commentId:number){
  const root=fs.realpathSync.native(rootPath),active=policy(root);
  need(active,'shared_result_board_inactive');
  await authorized(root,active.p,principal);
  const verified=await getVerified(root,active,commentId);
  await authorized(root,active.p,principal);
  const current=policy(root);need(current&&equal(current.p,active.p),'shared_result_activation_changed');
  return{...verified.ref,originCurrent:verified.originCurrent,externalUnverified:true,body:verified.body};
}
export async function listSharedResults(rootPath:string,principal:Principal,afterCommentId=0,limit=MAX_PAGE){
  need(Number.isSafeInteger(afterCommentId)&&afterCommentId>=0&&positive(limit)&&limit<=MAX_PAGE,'shared_result_invalid_page');
  const root=fs.realpathSync.native(rootPath),active=policy(root);
  need(active,'shared_result_board_inactive');
  await authorized(root,active.p,principal);
  const names=fs.readdirSync(active.dir);
  need(names.length<=MAX_BOARD+100,'shared_result_board_size_limit');
  const prefix='result-'+active.a.repoId+'-';
  const ids=names.filter(n=>n.startsWith(prefix)&&/^result-[1-9]\d*-[1-9]\d*\.json$/.test(n)).map(n=>Number(n.slice(prefix.length,-5))).filter(n=>positive(n)&&n>afterCommentId).sort((a,b)=>a-b);
  const records=[],unavailable:{commentId:number;status:'unavailable'}[]=[];
  let unclassifiedUnavailable=0;
  const page=ids.slice(0,limit);
  for(const id of page){
    const file=path.join(active.dir,recordName(active.a.repoId,id));
    let prior:Row;
    try{prior=read(file,8192,file).row;}catch{unclassifiedUnavailable++;continue;}
    // Do not return old activation history, even when it still occupies this
    // folder. A malformed/unknown identity contributes only an opaque count.
    if(prior.activationId!==active.p.activationId||prior.activationSha256!==active.p.activationSha256){
      if(!activationId(prior.activationId)||!digest(prior.activationSha256))unclassifiedUnavailable++;
      continue;
    }
    try{
      const x=await verify(root,active.p,active.a,active.a.repoId,id,prior);
      records.push({...x.ref,externalUnverified:true,originCurrent:x.originCurrent});
    }catch{unavailable.push({commentId:id,status:'unavailable'});}
  }
  await authorized(root,active.p,principal);
  const current=policy(root);need(current&&equal(current.p,active.p),'shared_result_activation_changed');
  return{records,unavailable,unclassifiedUnavailable,hasMore:ids.length>limit,nextAfterCommentId:page.at(-1)??afterCommentId};
}
function options(args:string[],allow:string[],flags:string[]=[]){
  const out:Record<string,string|boolean>={};
  for(let i=0;i<args.length;i++){
    const k=args[i];need(allow.includes(k)&&!Object.hasOwn(out,k),'shared_result_cli_bad_option');
    if(flags.includes(k)){out[k]=true;continue;}
    const v=args[++i];need(v&&!v.startsWith('--'),'shared_result_cli_missing_value');out[k]=v;
  }
  return out;
}
async function cli(){
  const [cmd,...rest]=process.argv.slice(2);let result:unknown;
  if(cmd==='activate'){
    const x=options(rest,['--root','--manifest','--activation-sha256','--seat','--audience','--confirm'],['--confirm']);
    need(typeof x['--root']==='string'&&typeof x['--manifest']==='string'&&typeof x['--activation-sha256']==='string'&&typeof x['--seat']==='string'&&x['--audience']==='current-registered','shared_result_cli_activation_options');
    result=await activateSharedResults(x['--root'],x['--manifest'],x['--activation-sha256'],x['--seat'],x['--confirm']===true);
  }else if(cmd==='share'){
    const x=options(rest,['--root','--repo-id','--comment-id']);
    need(typeof x['--root']==='string','shared_result_root_required');result=await shareImportedResult(x['--root'],Number(x['--repo-id']),Number(x['--comment-id']));
  }else throw new Error('shared-relay-results.js activate|share --root <project> ... (see docs/SHARED-RELAY-RESULTS.md)');
  process.stdout.write(JSON.stringify(result)+'\n');
}
if(require.main===module)cli().catch(e=>{process.stderr.write((e instanceof Error?e.message:String(e))+'\n');process.exitCode=1;});
