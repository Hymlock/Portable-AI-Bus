/**
 * Explicit, outbound-only private GitHub issue-comment relay. The local process
 * retains the remote seat's bus credential; the remote actor sees only an
 * operator-approved assignment, never the harness endpoint or credential.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { callSeatTool } from './worker-client';

type Row = Record<string, unknown>;
export type RelayConfig = {
  schemaVersion: 1; bridge: string; repo: string; repoId: number; issue: number;
  issueId: number; workerId: number; workerLogin: string; operatorId: number; operatorLogin: string;
  tokenKind: 'user' | 'installation'; seat: string; recipient: string;
};
type Runtime = {fetch?: typeof fetch; call?: typeof callSeatTool};
const API='https://api.github.com';
const TAG='PAB-RELAY/1\n';
const MAX_TEXT=16*1024;
const MAX_API=256*1024;
const MAX_CONFIG=8*1024;
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const hash=(x:string)=>createHash('sha256').update(x).digest('hex');
const obj=(x:unknown):Row|undefined=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:undefined;
const seat=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_.-]{1,64}$/.test(x);
const login=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9-]{1,39}(?:\[bot\])?$/.test(x);
function invariant(x:unknown, code:string):asserts x { if(!x) throw new Error(code); }
function exact(x:Row, keys:string[]):boolean { return Object.keys(x).sort().join('|')===keys.slice().sort().join('|'); }
function text(x:unknown, maximum=MAX_TEXT):x is string {
  return typeof x==='string'&&!!x.trim()&&Buffer.byteLength(x)<=maximum&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(x);
}
const obviousSecret=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|pab1\.[\w.-]{16,}|sk-[A-Za-z0-9_-]{25,})|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|\b(?:password|api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\s"'<>]{12,})/i;
function safePlain(s:unknown,max=MAX_TEXT):asserts s is string {
  invariant(text(s,max)&&!obviousSecret.test(s),'unsafe_or_oversized_text');
}
export function parseRelayConfig(x:unknown):RelayConfig {
  const c=obj(x);
  invariant(c&&exact(c,['schemaVersion','bridge','repo','repoId','issue','issueId','workerId','workerLogin','operatorId','operatorLogin','tokenKind','seat','recipient']),'invalid_config_fields');
  invariant(c.schemaVersion===1&&typeof c.bridge==='string'&&/^[a-zA-Z0-9_-]{16,64}$/.test(c.bridge)&&typeof c.repo==='string'&&/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(c.repo)&&!c.repo.endsWith('/.')&&!c.repo.endsWith('/..'),'invalid_config_repo_or_bridge');
  invariant(positive(c.repoId)&&positive(c.issue)&&positive(c.issueId)&&positive(c.workerId)&&positive(c.operatorId)&&c.workerId!==c.operatorId&&login(c.workerLogin)&&login(c.operatorLogin)&&['user','installation'].includes(String(c.tokenKind))&&seat(c.seat)&&seat(c.recipient)&&c.seat!==c.recipient,'invalid_config_identity');
  return {schemaVersion:1,bridge:c.bridge,repo:c.repo,repoId:c.repoId,issue:c.issue,issueId:c.issueId,workerId:c.workerId,workerLogin:c.workerLogin,operatorId:c.operatorId,operatorLogin:c.operatorLogin,tokenKind:c.tokenKind,seat:c.seat,recipient:c.recipient} as RelayConfig;
}
function inside(root:string,p:string):boolean{
  const rel=path.relative(root,p);return rel===''||(rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel));
}
function safeRead(p:string,limit=MAX_CONFIG):unknown {
  const stat=fs.lstatSync(p);invariant(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=limit,'invalid_local_record');
  const fd=fs.openSync(p,'r');try{
    const s=fs.fstatSync(fd);invariant(s.isFile()&&s.size<=limit,'oversized_local_record');
    const bytes=Buffer.alloc(s.size);const count=fs.readSync(fd,bytes,0,bytes.length,0);
    invariant(count===s.size&&fs.fstatSync(fd).size===s.size,'record_changed');return JSON.parse(bytes.toString('utf8'));
  }finally{fs.closeSync(fd);}
}
class Journal {
  readonly dir:string;
  constructor(root:string){
    const real=fs.realpathSync(root);
    // Verify each ancestor before creating a descendant: never follow a
    // reparse-point escape out of the user's selected workspace.
    let parent=real;
    for(const name of ['.ai-bus','runtime']){
      const child=path.join(parent,name);
      if(!fs.existsSync(child))fs.mkdirSync(child);
      const stat=fs.lstatSync(child);const actual=fs.realpathSync(child);
      invariant(stat.isDirectory()&&!stat.isSymbolicLink()&&inside(real,actual),'unsafe_journal_path');
      parent=actual;
    }
    const directory=path.join(parent,'remote-relay');
    const guard=path.join(parent,'remote-relay.initialized.json');
    const marker=path.join(directory,'initialized.json');
    const exists=(p:string)=>{try{fs.lstatSync(p);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw new Error('journal_guard_unreadable');}};
    const writeMarker=(p:string,record:Row)=>{const fd=fs.openSync(p,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
    // Reserve the sibling marker first. If initialization is interrupted at
    // any point or the existing journal is lost, this durable marker refuses
    // recreation and requires operator reconciliation.
    if(!exists(guard)&&!exists(directory)){
      const record={schemaVersion:1,generation:randomUUID()};
      writeMarker(guard,record);
      fs.mkdirSync(directory);
      writeMarker(marker,record);
    }
    invariant(exists(guard)&&exists(directory)&&exists(marker),'journal_generation_missing_hold');
    const stat=fs.lstatSync(directory),actual=fs.realpathSync(directory);
    invariant(stat.isDirectory()&&!stat.isSymbolicLink()&&inside(real,actual),'unsafe_journal_path');
    const outer=obj(safeRead(guard)),inner=obj(safeRead(marker));
    invariant(outer?.schemaVersion===1&&typeof outer.generation==='string'&&/^[0-9a-f-]{36}$/.test(outer.generation)&&equalRecord(inner,outer),'journal_generation_mismatch_hold');
    this.dir=actual;
  }
  read(name:string):Row|undefined {
    const p=path.join(this.dir,name);
    try{const r=obj(safeRead(p));invariant(r&&r.schemaVersion===1,'invalid_journal_record');return r;}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw new Error('invalid_journal_record');}
  }
  // Exclusive immutable metadata record. An interrupted/partial record fails
  // closed rather than permitting a duplicate remote/local side effect.
  create(name:string,record:Row):boolean {
    const p=path.join(this.dir,name);
    let fd:number;
    try{fd=fs.openSync(p,'wx',0o600);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return false;throw new Error('journal_write_failed');}
    try{fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    return true;
  }
}
type Data={assignment:string;originKey:string;seq:number;subject:string;body:string};
type ExportRecord={schemaVersion:1;config:string;assignment:string;seq:number;digest:string};
function equalRecord(actual:Row|undefined,expected:Row):boolean{
  return !!actual&&Object.keys(actual).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>actual[k]===v);
}

export class RemoteRelay {
  private readonly cfg:RelayConfig;
  private readonly configHash:string;
  private readonly senderBase:string;
  private readonly issueUrl:string;
  private readonly client:typeof fetch;
  private readonly bus:typeof callSeatTool;
  constructor(private readonly root:string,config:unknown,private readonly token:string,runtime:Runtime={}){
    this.cfg=parseRelayConfig(config);
    invariant(typeof token==='string'&&token.trim()===token&&token.length>=12&&token.length<=4096&&!/[\r\n]/.test(token),'missing_or_invalid_token');
    this.configHash=hash(JSON.stringify(this.cfg));
    this.senderBase='/repos/'+this.cfg.repo;
    this.issueUrl=API+this.senderBase+'/issues/'+this.cfg.issue;
    this.client=runtime.fetch??fetch;this.bus=runtime.call??callSeatTool;
  }
  private async github(route:string,method:'GET'|'POST'='GET',body?:Row):Promise<Row>{
    // Fixed GitHub API host and version; never follow redirects or URLs in
    // comments/response links. Bound bytes and elapsed time, no raw errors.
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),20_000);
    try{
      const response=await this.client(API+route,{method,redirect:'error',signal:controller.signal,headers:{
        Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10',
        Authorization:'Bearer '+this.token,...(method==='POST'?{'Content-Type':'application/json'}:{})
      },...(body?{body:JSON.stringify(body)}:{})});
      invariant(response.status===(method==='POST'?201:200),'github_request_refused_'+String(response.status));
      const size=response.headers.get('content-length');
      invariant(size===null||(+size>=0&&+size<=MAX_API),'github_response_too_large');
      const reader=response.body?.getReader();invariant(reader,'github_response_empty');
      const pieces:Buffer[]=[];let total=0;
      try{
        while(true){const r=await reader.read();if(r.done)break;
          total+=r.value.byteLength;
          invariant(total<=MAX_API,'github_response_too_large');pieces.push(Buffer.from(r.value));
        }
      }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      const result=obj(JSON.parse(Buffer.concat(pieces).toString('utf8')));invariant(result,'github_invalid_response');return result;
    }catch(e){
      const m=(e as Error)?.message;
      if(typeof m==='string'&&/^github_(request_refused_\d{3}|response_too_large|response_empty|invalid_response)$/.test(m))throw e;
      throw new Error('github_request_indeterminate');
    }finally{clearTimeout(timer);}
  }
  private async verifyDestination():Promise<void>{
    const repo=await this.github(this.senderBase);
    invariant(repo.id===this.cfg.repoId&&typeof repo.full_name==='string'&&repo.full_name.toLowerCase()===this.cfg.repo.toLowerCase()&&repo.private===true&&repo.visibility==='private','repo_identity_or_private_visibility_mismatch');
    const issue=await this.github(this.senderBase+'/issues/'+this.cfg.issue);
    invariant(issue.id===this.cfg.issueId&&issue.number===this.cfg.issue&&issue.url===this.issueUrl&&issue.state==='open'&&!issue.pull_request&&issue.locked!==true,'issue_identity_or_status_mismatch');
  }
  private async verifyOperator():Promise<void>{
    const op=await this.github(this.cfg.tokenKind==='user'?'/user':'/users/'+encodeURIComponent(this.cfg.operatorLogin));
    invariant(op.id===this.cfg.operatorId&&typeof op.login==='string'&&op.login.toLowerCase()===this.cfg.operatorLogin.toLowerCase(),'operator_identity_mismatch');
  }
  private async verifyWorker():Promise<void>{
    const permission=await this.github(this.senderBase+'/collaborators/'+encodeURIComponent(this.cfg.workerLogin)+'/permission');
    const user=obj(permission.user);
    invariant(user?.id===this.cfg.workerId&&typeof user.login==='string'&&user.login.toLowerCase()===this.cfg.workerLogin.toLowerCase()&&['write','maintain','admin'].includes(String(permission.permission)),'worker_permission_or_identity_mismatch');
  }
  private async pending(seq:number):Promise<Data>{
    invariant(positive(seq),'invalid_assignment_sequence');
    const result=await this.bus({root:this.root,seat:this.cfg.seat},'mailbox_inbox',{agent:this.cfg.seat,all:true,afterSeq:seq-1});
    const inbox=obj(result.result);
    invariant(inbox&&Array.isArray(inbox.messages),'invalid_mailbox_response');
    const m=inbox.messages.map(obj).find(x=>x?.seq===seq);
    invariant(m&&m.schema===1&&m.from===this.cfg.recipient&&m.to===this.cfg.seat&&m.read===false&&!m.supersededBy&&!m.parkedAt&&!m.expiredAt&&['task','handoff'].includes(String(m.kind))&&typeof m.createdAt==='string'&&Number.isFinite(Date.parse(m.createdAt)),'assignment_not_current_or_not_permitted');
    safePlain(m.subject,1024);safePlain(m.body);
    const assignment=hash(JSON.stringify([this.configHash,seq,m.createdAt,m.subject,m.body]));
    return {assignment,originKey:hash(JSON.stringify([this.cfg.seat,this.cfg.recipient,seq,m.createdAt])),seq,subject:m.subject,body:m.body};
  }
  private envelope(d:Data):string{
    const body=TAG+JSON.stringify({schemaVersion:1,type:'assignment',assignment:d.assignment,
      seq:d.seq,bridge:this.cfg.bridge,seat:this.cfg.seat,subject:d.subject,body:d.body});
    invariant(Buffer.byteLength(body)<=MAX_TEXT,'encoded_assignment_too_large');return body;
  }
  private verifyComment(c:Row,actor:number,commentId?:number):string{
    const user=obj(c.user);
    invariant(positive(c.id)&&(commentId===undefined||c.id===commentId)&&user?.id===actor&&
      c.issue_url===this.issueUrl&&c.minimized!==true&&typeof c.created_at==='string'&&
      typeof c.updated_at==='string'&&c.created_at===c.updated_at&&Number.isFinite(Date.parse(c.created_at)),'comment_identity_issue_or_edit_mismatch');
    safePlain(c.body);return c.body;
  }
  private async comment(id:number):Promise<Row>{
    invariant(positive(id),'invalid_comment_id');return this.github(this.senderBase+'/issues/comments/'+id);
  }
  private exportNames(d:Data){return {reserve:'export-'+d.originKey+'.json',posted:'export-'+d.originKey+'-posted.json'};}
  private exportRecord(d:Data):ExportRecord{
    return {schemaVersion:1,config:this.configHash,assignment:d.assignment,seq:d.seq,digest:hash(this.envelope(d))};
  }
  private async validatePosted(c:Row,d:Data,id?:number):Promise<number>{
    const body=this.verifyComment(c,this.cfg.operatorId,id);
    invariant(body===this.envelope(d),'assignment_comment_digest_mismatch');return c.id as number;
  }
  // An explicit export publishes ONE current task/handoff. Never marks it read.
  async export(seq:number,approved:boolean):Promise<Row>{
    invariant(approved,'explicit_export_confirmation_required');
    await this.verifyDestination();await this.verifyOperator();await this.verifyWorker();
    const d=await this.pending(seq), names=this.exportNames(d), record=this.exportRecord(d);
    const j=new Journal(this.root);
    const prior=j.read(names.reserve);
    invariant(prior||!j.read(names.posted),'orphan_export_receipt_hold');
    if(prior) {
      invariant(equalRecord(prior,record),'export_reservation_mismatch');
      const posted=j.read(names.posted);
      if(posted&&positive(posted.commentId)){
        invariant(equalRecord(posted,{...record,commentId:posted.commentId}),'posted_receipt_mismatch');
        await this.validatePosted(await this.comment(posted.commentId),d,posted.commentId);
        return {status:'already-exported',assignment:d.assignment,commentId:posted.commentId};
      }
      throw new Error('export_indeterminate_use_adopt_export');
    }
    invariant(j.create(names.reserve,record),'export_already_reserved');
    // On timeout, leave the immutable reservation. A human can adopt a
    // verified comment ID, never silently post another assignment.
    const comment=await this.github(this.senderBase+'/issues/'+this.cfg.issue+'/comments','POST',{body:this.envelope(d)});
    const commentId=await this.validatePosted(comment,d);
    invariant(j.create(names.posted,{...record,commentId})||equalRecord(j.read(names.posted),{...record,commentId}),'posted_receipt_mismatch');
    return {status:'exported',assignment:d.assignment,commentId};
  }
  async adoptExport(seq:number,commentId:number,approved:boolean):Promise<Row>{
    invariant(approved,'explicit_adopt_confirmation_required');
    await this.verifyDestination();await this.verifyOperator();await this.verifyWorker();
    const d=await this.pending(seq), names=this.exportNames(d), record=this.exportRecord(d),j=new Journal(this.root);
    invariant(equalRecord(j.read(names.reserve),record),'missing_or_mismatched_export_reservation');
    await this.validatePosted(await this.comment(commentId),d,commentId);
    invariant(j.create(names.posted,{...record,commentId})||equalRecord(j.read(names.posted),{...record,commentId}),'posted_receipt_mismatch');
    return {status:'adopted-export',assignment:d.assignment,commentId};
  }
  private async response(seq:number,commentId:number) {
    await this.verifyDestination();await this.verifyOperator();await this.verifyWorker();
    const d=await this.pending(seq), names=this.exportNames(d), record=this.exportRecord(d),j=new Journal(this.root);
    invariant(equalRecord(j.read(names.reserve),record),'missing_or_mismatched_export_reservation');
    const posted=j.read(names.posted);
    invariant(posted&&positive(posted.commentId)&&equalRecord(posted,{...record,commentId:posted.commentId}),'missing_or_mismatched_export_receipt');
    const outgoing=await this.comment(posted.commentId);
    await this.validatePosted(outgoing,d,posted.commentId);
    const c=await this.comment(commentId);
    const content=this.verifyComment(c,this.cfg.workerId,commentId);
    invariant(Date.parse(String(c.created_at))>=Date.parse(String(outgoing.created_at))&&commentId!==posted.commentId,'response_predates_assignment');
    const u=obj(c.user);
    invariant(login(u?.login)&&u.login.toLowerCase()===this.cfg.workerLogin.toLowerCase(),'worker_login_mismatch');
    invariant(content.startsWith(TAG),'invalid_response_protocol');
    let reply:Row|undefined;try{reply=obj(JSON.parse(content.slice(TAG.length)));}catch{throw new Error('invalid_response_protocol');}
    invariant(reply&&exact(reply,['schemaVersion','type','assignment','kind','body'])&&reply.schemaVersion===1&&reply.type==='response'&&reply.assignment===d.assignment&&['ack','progress','result','blocked'].includes(String(reply.kind)),'invalid_response_type_or_assignment');
    safePlain(reply.body,MAX_TEXT-512);
    const name='import-'+this.cfg.repoId+'-'+commentId;
    const requestId='relay:'+hash(JSON.stringify([this.cfg.repoId,commentId])).slice(0,64);
    const receipt={schemaVersion:1,config:this.configHash,assignment:d.assignment,seq:d.seq,commentId,digest:hash(content),requestId};
    const subject='[remote relay: unverified '+String(reply.kind)+'] assignment #'+d.seq;
    const body='Remote GitHub actor '+this.cfg.workerId+'; issue '+this.cfg.issue+'; immutable comment '+commentId+'.\nThis is an externally supplied report, not approval or verified evidence. Review it independently.\n\n'+reply.body;
    return {j,name,requestId,receipt,subject,body,d};
  }
  // Only the configured seat can submit a note to the configured sender;
  // never expose the local seat token to the remote actor.
  async importResponse(seq:number,commentId:number,approved:boolean):Promise<Row>{
    invariant(approved,'explicit_import_confirmation_required');
    const x=await this.response(seq,commentId);
    const prior=x.j.read(x.name+'.json');
    invariant(prior||!x.j.read(x.name+'-done.json'),'orphan_import_receipt_hold');
    if(prior){
      invariant(equalRecord(prior,x.receipt),'import_replay_or_content_conflict');
      const done=x.j.read(x.name+'-done.json');
      if(done&&positive(done.mailSeq)&&equalRecord(done,{...x.receipt,mailSeq:done.mailSeq}))return {status:'already-imported',commentId,mailSeq:done.mailSeq};
      throw new Error('import_indeterminate_use_adopt_import');
    }
    invariant(x.j.create(x.name+'.json',x.receipt),'import_already_reserved');
    const result=await this.bus({root:this.root,seat:this.cfg.seat},'mailbox_send',
      {from:this.cfg.seat,to:this.cfg.recipient,kind:'note',subject:x.subject,body:x.body,preserveBaton:true},x.requestId);
    return this.recordImported(x,result.result,commentId);
  }
  private recordImported(x:Awaited<ReturnType<RemoteRelay['response']>>,raw:unknown,commentId:number):Row{
    const m=obj(raw);
    invariant(m&&positive(m.seq)&&m.from===this.cfg.seat&&m.to===this.cfg.recipient&&m.kind==='note'&&m.subject===x.subject&&m.body===x.body,'mailbox_receipt_mismatch');
    const receipt={...x.receipt,mailSeq:m.seq};
    invariant(x.j.create(x.name+'-done.json',receipt)||equalRecord(x.j.read(x.name+'-done.json'),receipt),'import_done_receipt_mismatch');
    return {status:'imported',commentId,mailSeq:m.seq};
  }
  async adoptImport(seq:number,commentId:number,approved:boolean):Promise<Row>{
    invariant(approved,'explicit_adopt_confirmation_required');
    const x=await this.response(seq,commentId);
    invariant(equalRecord(x.j.read(x.name+'.json'),x.receipt),'missing_or_mismatched_import_reservation');
    // Inspect only the deterministic request receipt (no resending). Existing
    // harness evidence is the source of truth for a completed local send.
    const root=fs.realpathSync(this.root);
    const principal='seat:'+this.cfg.seat;
    const receiptPath=path.join(root,'.ai-bus','runtime','harness','requests',hash(principal+'\0'+x.requestId)+'.json');
    const actual=fs.realpathSync(receiptPath);
    invariant(inside(root,actual)&&actual===receiptPath,'unsafe_request_receipt');
    const r=obj(safeRead(actual,256*1024));
    invariant(r?.schemaVersion===1&&r.principal===principal&&r.requestId===x.requestId&&r.tool==='mailbox_send'&&r.state==='completed','request_receipt_not_completed');
    return this.recordImported(x,r.result,commentId);
  }
}
async function cli(args:string[]):Promise<void>{
  const command=args[0];invariant(['export','adopt-export','import','adopt-import'].includes(command),'invalid_command');
  const vals:Record<string,string>={};let confirm=false;
  for(let i=1;i<args.length;i++){
    const a=args[i];if(a==='--confirm'&&!confirm){confirm=true;continue;}
    invariant(['--root','--config','--config-sha256','--seq','--comment-id'].includes(a)&&!(a in vals)&&args[i+1]&&!args[i+1].startsWith('--'),'invalid_option');
    vals[a]=args[++i];
  }
  invariant(confirm&&vals['--root']&&vals['--config']&&positive(Number(vals['--seq'])),'explicit_confirmation_root_config_seq_required');
  invariant(command==='export'?vals['--comment-id']===undefined:positive(Number(vals['--comment-id'])),'invalid_comment_id');
  const config=parseRelayConfig(safeRead(path.resolve(vals['--config'])));
  if(vals['--config-sha256']!==undefined)invariant(vals['--config-sha256']===hash(JSON.stringify(config)),'relay_config_changed');
  const relay=new RemoteRelay(path.resolve(vals['--root']),config,process.env.PAB_GITHUB_TOKEN??'');
  const seq=Number(vals['--seq']),comment=Number(vals['--comment-id']);
  const report=command==='export'?await relay.export(seq,true):command==='adopt-export'?await relay.adoptExport(seq,comment,true):command==='import'?await relay.importResponse(seq,comment,true):await relay.adoptImport(seq,comment,true);
  console.log(JSON.stringify(report));
}
if(require.main===module)cli(process.argv.slice(2)).catch(error=>{
  // Never emit arbitrary API, filesystem, or mailbox exception text.
  const m=(error as Error)?.message;
  const safe=typeof m==='string' && /^[a-z][a-z0-9_]{1,120}$/.test(m)?m:'operation_refused_or_indeterminate';
  console.error('remote-relay: '+safe+'; inspect local receipts. Never retry an indeterminate side effect blindly.');
  process.exitCode=1;
});
