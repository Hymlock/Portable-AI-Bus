import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { watchMailbox, WorkerClientOptions } from './worker-client';

export type Membership = {
  schemaVersion: 1; approvalDigest: string; state: 'active'|'paused'|'revoked';
  root: string; seat: string; repoId: number; issueId: number;
  acceptedAt: number; windowMs: number; maxPolls: number; pollMs: number;
  includeExisting: boolean;
};
export type Assignment = { id: string; seq: number; digest: string; sender: string; createdAt: number };
export type CommentSignal = { repoId: number; issueId: number; commentId: number; assignmentId?: string };
type Receipt = Assignment & { acceptedAt: number; polls: number; lastPollAt: number; state: 'reserved'|'outstanding'|'held'|'completed'|'result-received'; commentIds: number[]; matchedCommentIds: number[]; deferredCommentIds?:number[]; pendingCommentId?: number; responseWindowUntil?:number; resultCommentId?:number; sharedResultCommentId?:number; lastResponse?:'blocked'|'result'|'progress-or-ack'; importHoldReason?:'import_refused_or_indeterminate'|'comment_budget_exhausted'; completionAck?:'pending'|'acknowledged'; discoveryFailures?: number; nextDiscoveryAt?: number; discoveryHoldReason?: 'transient_exhausted'|'refused_or_unverified' };
export type HostAdapters = {
  /** Local trusted operator configuration. Never supplied by remote messages. */
  membership: () => Membership | Promise<Membership>;
  /** Must re-read the authenticated mailbox and enforce membership scope, registered sender and kind. */
  select: (seq: number) => Promise<Assignment | undefined>;
  /** Must revalidate exact receipt/digest and current authority immediately before external effect. */
  export: (receipt: Readonly<Receipt>, signal: AbortSignal) => Promise<'outstanding'|'held'>;
  /** Remote event signals are hints only; fetch and validate actual response through existing relay. */
  import: (receipt: Readonly<Receipt>, commentId: number, signal: AbortSignal) => Promise<'outstanding'|'completed'|'held'|'ignored'|'result-received'|'result-shared'|'blocked'|'deferred'>;
  /** Local acknowledgement only after the bounded response window closes and a result was shared. */
  complete?: (receipt:Readonly<Receipt>,signal:AbortSignal)=>Promise<'acknowledged'|'pending'>;
  /** This observer must be read-only, bounded, and return metadata, not message content. */
  discover?: (receipt: Readonly<Receipt>, signal: AbortSignal) => Promise<CommentSignal[]>;
  /** True only when verified provider event delivery is currently available. */
  eventHealthy: () => boolean;
  now?: () => number;
};
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
const hex=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const id=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9_.:-]{1,100}$/.test(s);
function requireValue(ok:unknown, message:string):asserts ok { if(!ok) throw new Error(message); }
function digestMembership(m:Membership):string {
  return createHash('sha256').update(JSON.stringify([m.schemaVersion,m.approvalDigest,m.root,m.seat,m.repoId,m.issueId,m.acceptedAt,m.windowMs,m.maxPolls,m.pollMs,m.includeExisting])).digest('hex');
}
function validateMembership(m:Membership, now:number) {
  requireValue(m?.schemaVersion===1&&hex(m.approvalDigest)&&id(m.seat)&&positive(m.repoId)&&positive(m.issueId)&&positive(m.acceptedAt)&&m.acceptedAt<=now&&positive(m.windowMs)&&m.windowMs<=7*86400000&&positive(m.maxPolls)&&m.maxPolls<=1000&&positive(m.pollMs)&&m.pollMs>=60000&&typeof m.includeExisting==='boolean'&&['active','paused','revoked'].includes(m.state),'invalid_membership');
}
/** Only fixed local wrapper diagnostics qualify; no raw remote error prose. */
export function transientDiscoveryFailure(error:unknown):boolean{
  const m=error instanceof Error?error.message:'';
  return /^(?:github_auth_request_indeterminate|github_http_(?:429|5\d\d)|relay_discovery_transient_token_revoked|relay_child_github_(?:repository|mailbox|discover_comments|read_comment|operator_identity|worker_permission|request)_http_(?:429|5\d\d)_token_revoked)$/.test(m);
}
function validateAssignment(a:Assignment) {
  requireValue(id(a.id)&&positive(a.seq)&&hex(a.digest)&&id(a.sender)&&positive(a.createdAt),'invalid_assignment');
}
function readFile(p:string):unknown {
  const st=fs.lstatSync(p); requireValue(st.isFile()&&!st.isSymbolicLink()&&st.size<=1024*1024,'invalid_host_record');
  return JSON.parse(fs.readFileSync(p,'utf8'));
}
function write(p:string,x:unknown,replace=false) {
  const target=replace?p+'.'+randomUUID()+'.tmp':p;
  const fd=fs.openSync(target,'wx',0o600);
  try { fs.writeFileSync(fd,JSON.stringify(x)+'\n');fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if(replace)fs.renameSync(target,p);
}
function directory(parent:string,name:string):string {
  const p=path.join(parent,name);
  try { fs.mkdirSync(p); } catch(e) { if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e; }
  requireValue(fs.lstatSync(p).isDirectory()&&!fs.lstatSync(p).isSymbolicLink()&&path.dirname(fs.realpathSync(p))===parent,'unsafe_host_path');
  return fs.realpathSync(p);
}
const HINT_NAME=/^hint-([1-9]\d*)\.json$/;
function hintDirectory(m:Membership){
  return directory(directory(directory(directory(m.root,'.ai-bus'),'runtime'),'remote-hints'),digestMembership(m));
}
/** Local verified event adapter writes only IDs, never remote content/credentials. */
export function queueRemoteHint(m:Membership,c:CommentSignal){
  validateMembership(m,Date.now());
  requireValue(m.state==='active'&&fs.realpathSync(m.root)===m.root&&c.repoId===m.repoId&&c.issueId===m.issueId&&positive(c.commentId)&&Object.keys(c).length===3,'hint_outside_approved_route');
  const dir=hintDirectory(m),file=path.join(dir,'hint-'+c.commentId+'.json');
  if(fs.existsSync(file))return false;
  requireValue(fs.readdirSync(dir).filter(n=>HINT_NAME.test(n)).length<128,'hint_spool_full');
  write(file,{repoId:c.repoId,issueId:c.issueId,commentId:c.commentId},true);
  return true;
}
/** Optional local watcher plus short local-only recheck. Never asserts that
 * upstream events are healthy. Unavailable/unsafe spool does not stop fallback. */
export async function subscribeRemoteHints(m:Membership,receive:(c:CommentSignal)=>Promise<boolean>,signal:AbortSignal):Promise<()=>void>{
  let dir:string;try{dir=hintDirectory(m);}catch{return ()=>{};}
  let closed=false,busy=false,watcher:fs.FSWatcher|undefined;
  const drain=async()=>{
    if(closed||busy||signal.aborted)return;
    busy=true;
    try{
      let names:string[];try{if(hintDirectory(m)!==dir)return;names=fs.readdirSync(dir).filter(n=>HINT_NAME.test(n)).slice(0,16);}catch{return;}
      for(const name of names){
        if(closed||signal.aborted)return;
        const file=path.join(dir,name);let c:CommentSignal;
        try{
          const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>128)continue;
          c=JSON.parse(fs.readFileSync(file,'utf8'));
          if(!c||Object.keys(c).length!==3||c.repoId!==m.repoId||c.issueId!==m.issueId||!positive(c.commentId)||name!=='hint-'+c.commentId+'.json')continue;
        }catch{continue;}
        if(await receive(c)){try{fs.unlinkSync(file);}catch{/* idempotent replay after failed removal */}}
      }
    }finally{busy=false;}
  };
  const kick=()=>{void drain().catch(()=>{/* controller records real effect failure; no repeated retry */});};
  try{watcher=fs.watch(dir,kick);watcher.on('error',()=>{watcher?.close();watcher=undefined;});}catch{/* timer still works */}
  const timer=setInterval(kick,2000);
  const close=()=>{if(closed)return;closed=true;clearInterval(timer);watcher?.close();signal.removeEventListener('abort',close);};
  signal.addEventListener('abort',close,{once:true});if(signal.aborted)close();else kick();
  return close;
}
/** One operator-owned controller per root. Lock deliberately cannot be stolen after a crash:
 * reconcile the relay receipts before an operator clears a stale lock. */
export class RemoteHostController {
  private readonly now:()=>number;
  private readonly dir:string;
  private readonly lock:string;
  private readonly pin:string;
  private readonly stop=new AbortController();
  private closed=false;
  private tail:Promise<unknown>=Promise.resolve();
  constructor(private readonly approved:Membership, private readonly adapters:HostAdapters) {
    this.now=adapters.now??Date.now;
    this.approved=Object.freeze({...approved});
    validateMembership(approved,this.now());
    requireValue(approved.state==='active'&&fs.realpathSync(approved.root)===approved.root,'membership_not_active_or_canonical');
    this.pin=digestMembership(approved);
    const runtime=directory(directory(approved.root,'.ai-bus'),'runtime');
    const host=path.join(runtime,'remote-host');
    const marker=path.join(runtime,'remote-host.initialized.json');
    if(!fs.existsSync(host)&&!fs.existsSync(marker)) {
      const generation=randomUUID(); write(marker,{generation}); const actual=directory(runtime,'remote-host'); write(path.join(actual,'initialized.json'),{generation});
    }
    this.dir=directory(runtime,'remote-host');
    requireValue(JSON.stringify(readFile(marker))===JSON.stringify(readFile(path.join(this.dir,'initialized.json'))),'host_generation_missing_or_changed');
    this.lock=path.join(this.dir,'controller.lock');
    write(this.lock,{pid:process.pid,pin:this.pin});
    // A hard stop between reserving an import and recording its outcome
    // is not a confirmed ignored message. Hold it for exact receipt
    // reconciliation after the operator has cleared the stale lock.
    for(const receipt of this.receipts())if(receipt.pendingCommentId!==undefined&&this.receiving(receipt)){
      receipt.state='held';receipt.importHoldReason='import_refused_or_indeterminate';write(this.file(receipt.id),receipt,true);
    }
  }
  private async active() {
    if(this.closed||this.stop.signal.aborted)return false;
    let current:Membership; try {current=await this.adapters.membership();} catch(error) {this.stop.abort();return false;}
    validateMembership(current,this.now());
    if(current.state!=='active'||digestMembership(current)!==this.pin){this.stop.abort();return false;}
    return true;
  }
  private file(a:string){return path.join(this.dir,this.pin+'-'+createHash('sha256').update(a).digest('hex')+'.json');}
  private read(p:string):Receipt {
    const r=readFile(p) as Receipt;
    validateAssignment(r);
    requireValue(positive(r.acceptedAt)&&r.acceptedAt<=this.now()&&Number.isSafeInteger(r.polls)&&r.polls>=0&&Number.isSafeInteger(r.lastPollAt)&&r.lastPollAt>=0&&['reserved','outstanding','held','completed','result-received'].includes(r.state)&&Array.isArray(r.commentIds)&&r.commentIds.length<=1000&&r.commentIds.every(positive)&&Array.isArray(r.matchedCommentIds)&&r.matchedCommentIds.every(x=>positive(x)&&r.commentIds.includes(x)),'invalid_assignment_receipt');
    requireValue(r.pendingCommentId===undefined||(positive(r.pendingCommentId)&&r.commentIds.includes(r.pendingCommentId)&&!r.matchedCommentIds.includes(r.pendingCommentId)),'invalid_pending_comment_receipt');
    requireValue(r.deferredCommentIds===undefined||(Array.isArray(r.deferredCommentIds)&&r.deferredCommentIds.length+r.commentIds.length<=1000&&
      r.deferredCommentIds.every(x=>positive(x)&&!r.commentIds.includes(x))&&new Set(r.deferredCommentIds).size===r.deferredCommentIds.length),'invalid_deferred_comment_receipt');
    requireValue(r.discoveryFailures===undefined||(Number.isSafeInteger(r.discoveryFailures)&&r.discoveryFailures>=0&&r.discoveryFailures<=r.polls),'invalid_discovery_failure_count');
    requireValue(r.nextDiscoveryAt===undefined||positive(r.nextDiscoveryAt),'invalid_discovery_backoff');
    requireValue(r.discoveryHoldReason===undefined||['transient_exhausted','refused_or_unverified'].includes(r.discoveryHoldReason)&&r.state==='held','invalid_discovery_hold');
    requireValue(new Set(r.commentIds).size===r.commentIds.length&&new Set(r.matchedCommentIds).size===r.matchedCommentIds.length,'duplicate_comment_receipt');
    requireValue(r.responseWindowUntil===undefined||r.responseWindowUntil===r.acceptedAt+this.approved.windowMs,'invalid_response_window');
    requireValue(r.state!=='result-received'||r.responseWindowUntil===undefined||positive(r.resultCommentId),'missing_draining_result_receipt');
    requireValue(r.resultCommentId===undefined||(positive(r.resultCommentId)&&r.matchedCommentIds.includes(r.resultCommentId)),'invalid_result_receipt');
    requireValue(r.sharedResultCommentId===undefined||(positive(r.sharedResultCommentId)&&r.matchedCommentIds.includes(r.sharedResultCommentId)&&r.resultCommentId!==undefined),'invalid_shared_result_receipt');
    requireValue(r.lastResponse===undefined||['blocked','result','progress-or-ack'].includes(r.lastResponse),'invalid_last_response');
    requireValue(r.importHoldReason===undefined||r.state==='held'&&['import_refused_or_indeterminate','comment_budget_exhausted'].includes(r.importHoldReason),'invalid_import_hold');
    requireValue(r.completionAck===undefined||r.state==='completed'&&['pending','acknowledged'].includes(r.completionAck),'invalid_completion_receipt');
    requireValue(this.file(r.id)===p,'receipt_identity_mismatch');
    return r;
  }
  private receipts() {
    return fs.readdirSync(this.dir).filter(f=>f.startsWith(this.pin+'-')&&f.endsWith('.json')).map(f=>this.read(path.join(this.dir,f)));
  }
  private serial<T>(fn:()=>Promise<T>):Promise<T>{
    const result=this.tail.then(fn); this.tail=result.catch(()=>{}); return result;
  }
  /** A local watch event is only a sequence hint. No mailbox body is written or exported here. */
  onMailbox(seq:number){return this.serial(async()=>{
    if(!positive(seq)||!await this.active())return 'stopped';
    const a=await this.adapters.select(seq);
    if(!a)return 'ineligible';
    validateAssignment(a);
    if(a.seq!==seq||a.createdAt>this.now()||a.sender===this.approved.seat||(!this.approved.includeExisting&&a.createdAt<this.approved.acceptedAt))return 'ineligible';
    const p=this.file(a.id);
    if(fs.existsSync(p)){const old=this.read(p);requireValue(old.digest===a.digest&&old.seq===a.seq&&old.sender===a.sender,'assignment_changed_hold');return old.state;}
    if(!await this.active())return 'stopped';
    // Persist the immutable accepted time and reservation before any effect. A crash or
    // ambiguous result leaves a reserved receipt; never blindly repeat an export.
    const r:Receipt={id:a.id,seq:a.seq,digest:a.digest,sender:a.sender,createdAt:a.createdAt,acceptedAt:this.now(),polls:0,lastPollAt:0,state:'reserved',commentIds:[],matchedCommentIds:[]};
    r.responseWindowUntil=r.acceptedAt+this.approved.windowMs;
    write(p,r);
    if(!await this.active())return 'stopped';
    r.state=await this.adapters.export(Object.freeze({...r}),this.stop.signal);
    requireValue(r.state==='outstanding'||r.state==='held','invalid_export_outcome');write(p,r,true);return r.state;
  });}
  /** Old result-received receipts were already terminal/possibly read. Never
   * reinterpret them as a permitted new drain. New results pin the original
   * acceptance deadline; no reply extends it. */
  private receiving(r:Receipt){return r.state==='outstanding'||r.state==='result-received'&&r.responseWindowUntil!==undefined;}
  private deadline(r:Receipt){return r.responseWindowUntil??r.acceptedAt+this.approved.windowMs;}
  private async closeWindow(r:Receipt){
    if(!this.receiving(r)||this.now()<this.deadline(r))return;
    if(r.state!=='result-received'){r.state='held';write(this.file(r.id),r,true);return;}
    r.state='completed';
    if(r.sharedResultCommentId&&this.adapters.complete)r.completionAck='pending';
    write(this.file(r.id),r,true);
    if(r.completionAck==='pending'&&await this.active()){
      // The window is durably closed before queue hygiene. Failure/ambiguity
      // leaves the exact local acknowledgement pending, never restarts import.
      let acknowledged:false|true=false;
      try{acknowledged=(await this.adapters.complete!(Object.freeze({...r,commentIds:[...r.commentIds],matchedCommentIds:[...r.matchedCommentIds]}),this.stop.signal))==='acknowledged';}catch{}
      if(acknowledged){r.completionAck='acknowledged';write(this.file(r.id),r,true);}
    }
  }
  private async acceptComment(c:CommentSignal,retryDeferred=false) {
    if(!await this.active()||c.repoId!==this.approved.repoId||c.issueId!==this.approved.issueId||!positive(c.commentId))return;
    const receipts=this.receipts();
    if(receipts.some(r=>r.matchedCommentIds.includes(c.commentId)))return;
    for(const r of receipts){
      if(!this.receiving(r)||r.commentIds.includes(c.commentId)||c.assignmentId!==r.id)continue;
      if(this.now()>=this.deadline(r)){await this.closeWindow(r);continue;}
      // Persist attempt before import; ambiguous delivery cannot be repeated automatically.
      const priorDeferred=r.deferredCommentIds?.includes(c.commentId);
      if(priorDeferred&&!retryDeferred)return false;
      if(!priorDeferred&&r.commentIds.length+(r.deferredCommentIds?.length??0)>=1000){r.state='held';r.importHoldReason='comment_budget_exhausted';write(this.file(r.id),r,true);continue;}
      r.deferredCommentIds=r.deferredCommentIds?.filter(id=>id!==c.commentId);
      r.commentIds.push(c.commentId);r.pendingCommentId=c.commentId;write(this.file(r.id),r,true);
      if(!await this.active())return;
      let result:Awaited<ReturnType<HostAdapters['import']>>;
      try{
        result=await this.adapters.import(Object.freeze({...r,commentIds:[...r.commentIds],matchedCommentIds:[...r.matchedCommentIds]}),c.commentId,this.stop.signal);
        requireValue(['outstanding','completed','held','ignored','result-received','result-shared','blocked','deferred'].includes(result),'invalid_import_outcome');
      }catch{
        // Only this assignment is uncertain. Preserve its exact pending
        // comment; allow the controller to process other approved receipts.
        r.state='held';r.importHoldReason='import_refused_or_indeterminate';write(this.file(r.id),r,true);return;
      }
      if(result==='held'){r.state='held';r.importHoldReason='import_refused_or_indeterminate';write(this.file(r.id),r,true);return;}
      delete r.pendingCommentId;
      if(result==='deferred'){
        r.commentIds=r.commentIds.filter(id=>id!==c.commentId);
        r.deferredCommentIds=[...(r.deferredCommentIds??[]),c.commentId];
        write(this.file(r.id),r,true);return false;
      }
      if(result!=='ignored'){
        r.matchedCommentIds.push(c.commentId);
        if(result==='result-received'||result==='result-shared'){
          r.state='result-received';r.responseWindowUntil=this.deadline(r);r.resultCommentId??=c.commentId;
          if(result==='result-shared')r.sharedResultCommentId??=c.commentId;
          r.lastResponse='result';
        }else if(result==='completed'){r.state='completed';}
        else r.lastResponse=result==='blocked'?'blocked':'progress-or-ack';
        // A later blocked/progress/ack must not erase an already verified result.
        write(this.file(r.id),r,true);return;
      }
      write(this.file(r.id),r,true);
    }
  }
  onComment(c:CommentSignal){return c.assignmentId===undefined?this.onHint(c):this.serial(()=>this.acceptComment(c));}
  /** A read-only discovery failure is scoped to this assignment. Persist the
   * attempt first; never swallow a local journal failure. Import and export effects have
   * separate exact durable reservations. Unknown, policy and authentication failures hold without retry. */
  private async discoverReceipt(r:Receipt):Promise<CommentSignal[]|undefined>{
    let candidates:CommentSignal[];
    try{
      candidates=await this.adapters.discover!(Object.freeze({...r,commentIds:[...r.commentIds],matchedCommentIds:[...r.matchedCommentIds]}),this.stop.signal);
      requireValue(Array.isArray(candidates)&&candidates.length<=50,'discovery_page_exceeds_bound');
    }catch(error){
      if(!await this.active())return;
      const transient=transientDiscoveryFailure(error);
      r.discoveryFailures=(r.discoveryFailures??0)+1;
      if(transient&&r.polls<this.approved.maxPolls&&this.now()<this.deadline(r)){
        r.nextDiscoveryAt=Math.min(this.deadline(r),this.now()+Math.min(30*60000,this.approved.pollMs*2**Math.min(r.discoveryFailures-1,5)));
      }else{
        r.state='held';r.discoveryHoldReason=transient?'transient_exhausted':'refused_or_unverified';delete r.nextDiscoveryAt;
      }
      write(this.file(r.id),r,true);
      return;
    }
    if(r.discoveryFailures||r.nextDiscoveryAt){delete r.discoveryFailures;delete r.nextDiscoveryAt;write(this.file(r.id),r,true);}
    return candidates;
  }
  /** Untrusted local event metadata is not direct import authority. Discover exact
   * candidates read-only, under the same durable poll budget. A hint can hurry
   * discovery, but cannot expand scope or make the event channel healthy. */
  onHint(c:CommentSignal){return this.serial(async()=>{
    if(!await this.active()||c.repoId!==this.approved.repoId||c.issueId!==this.approved.issueId||!positive(c.commentId)||!this.adapters.discover)return true;
    const receipts=this.receipts();
    if(receipts.some(r=>r.matchedCommentIds.includes(c.commentId)))return true;
    let deferred=false;
    for(const r of receipts){
      if(!this.receiving(r)||r.commentIds.includes(c.commentId))continue;
      if(this.now()>=this.deadline(r)){await this.closeWindow(r);continue;}
      if(r.polls>=this.approved.maxPolls)continue;
      if(this.now()-r.lastPollAt<10000||this.now()<(r.nextDiscoveryAt??0)){deferred=true;continue;}
      r.polls++;r.lastPollAt=this.now();write(this.file(r.id),r,true);
      if(!await this.active())return true;
      const candidates=await this.discoverReceipt(r);
      if(!candidates){
        // Preserve this local hint across a transient backoff; definitive holds
        // do not block other outstanding or draining assignments.
        if(this.receiving(r))deferred=true;
        continue;
      }
      // Discovery pagination must not skip otherwise verified replies; process
      // all candidates from this page, not arbitrary incoming hint metadata.
      let requestedDeferred=false;
      for(const candidate of candidates){
        const result=await this.acceptComment({...candidate,assignmentId:r.id});
        if(candidate.commentId===c.commentId&&result===false)requestedDeferred=true;
      }
      if(candidates.some(x=>x.repoId===c.repoId&&x.issueId===c.issueId&&x.commentId===c.commentId))return !requestedDeferred;
    }
    return !deferred;
  });}
  /** Call from host timer. Never poll the provider when idle or when events are healthy. */
  tick(){return this.serial(async()=>{
    if(!await this.active())return;
    for(const r of this.receipts()) {
      if(!this.receiving(r))continue;
      if(this.now()>=this.deadline(r)){await this.closeWindow(r);continue;}
      const deferred=r.deferredCommentIds??[];
      if((this.adapters.eventHealthy()||!this.adapters.discover)&&!deferred.length||r.polls>=this.approved.maxPolls||this.now()-r.lastPollAt<this.approved.pollMs||this.now()<(r.nextDiscoveryAt??0))continue;
      r.polls++;r.lastPollAt=this.now();write(this.file(r.id),r,true);
      if(!await this.active())return;
      // Exact previously verified deferred IDs are retried under the existing
      // poll/window budget even when an event channel is healthy.
      for(const id of deferred.slice(0,8))await this.acceptComment({repoId:this.approved.repoId,issueId:this.approved.issueId,commentId:id,assignmentId:r.id},true);
      if(this.adapters.eventHealthy()||!this.adapters.discover)continue;
      const latest=this.read(this.file(r.id));if(!this.receiving(latest))continue;
      const comments=await this.discoverReceipt(latest);if(!comments)continue;
      for(const comment of comments)if(!deferred.includes(comment.commentId))await this.acceptComment({...comment,assignmentId:r.id});
    }
  });}
  /** Real authenticated local bus watch, with UNREAD reconciliation on restart. */
  async watch(options:WorkerClientOptions) {
    requireValue(options.root===this.approved.root&&options.seat===this.approved.seat,'watch_identity_mismatch');
    const signal=options.signal?AbortSignal.any([options.signal,this.stop.signal]):this.stop.signal;
    await watchMailbox({...options,signal,reconcileUnread:true},async(result)=>{
      if(!await this.active())return;
      for(const row of result.messages){const seq=(row as {seq?:unknown}|null)?.seq;if(positive(seq))await this.onMailbox(seq);}
    });
  }
  /** Run until the operator pauses/revokes, caller aborts, or a real host error occurs.
   * subscribe is an already verified provider event adapter, not an implicit wake API.
   * The periodic local tick does not call providers unless an assignment needs fallback. */
  async run(options:WorkerClientOptions,subscribe?:(receive:(c:CommentSignal)=>Promise<void>,signal:AbortSignal)=>Promise<()=>void>,hintSubscribe?:(receive:(c:CommentSignal)=>Promise<boolean>,signal:AbortSignal)=>Promise<()=>void>){
    let unsubscribe:(()=>void)|undefined, unhint:(()=>void)|undefined;
    let failure:unknown;
    let pending=false;
    const safeTick=()=>{if(pending||this.stop.signal.aborted)return;pending=true;void this.tick().catch(e=>{failure=e;this.stop.abort();}).finally(()=>{pending=false;});};
    const timer=setInterval(safeTick,Math.min(this.approved.pollMs,60000));
    try {
      if(!await this.active())return;
      if(subscribe)unsubscribe=await subscribe(async c=>{try{await this.onComment(c);}catch(e){failure=e;this.stop.abort();throw e;}},this.stop.signal);
      if(hintSubscribe)unhint=await hintSubscribe(async c=>{try{return await this.onHint(c);}catch(e){failure=e;this.stop.abort();throw e;}},this.stop.signal);
      safeTick();
      await this.watch(options);
    } catch(e) { if(!this.stop.signal.aborted&&!options.signal?.aborted)throw e; }
    finally { clearInterval(timer);try{unsubscribe?.();unhint?.();}finally{await this.close();} }
    if(failure)throw failure;
  }
  async close(){if(this.closed)return;this.closed=true;this.stop.abort();await this.tail;fs.unlinkSync(this.lock);}
}
