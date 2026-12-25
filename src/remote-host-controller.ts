import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { watchMailbox, WorkerClientOptions } from './worker-client';

export type Membership = {
  schemaVersion: 1; approvalDigest: string; state: 'active'|'paused'|'revoked';
  root: string; seat: string; repoId: number; issueId: number;
  acceptedAt: number; windowMs: number; maxPolls: number; pollMs: number;
  includeExisting: boolean;
};
export type Assignment = { id: string; seq: number; digest: string; sender: string; createdAt: number };
export type CommentSignal = { repoId: number; issueId: number; commentId: number; assignmentId?: string };
const ATTENTION_REASONS=['edited','too_long','invalid_form','unsafe_content','import_held','expired','poll_exhausted','assignment_not_current','discovery_held','share_pending'] as const;
type AttentionReason=typeof ATTENTION_REASONS[number];
export type RemoteAttention={key:string;pin:string;taskId:string;seq:number;sender:string;reason:AttentionReason;commentId?:number;at:number;state:'open'|'cleared';attempted:boolean};
type AttentionDocument={schemaVersion:1;generation:string;overflow:boolean;rows:RemoteAttention[]};
type DiscoveryReport={candidates:CommentSignal[];attention?:{commentId:number;reason:AttentionReason}[]};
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
  discover?: (receipt: Readonly<Receipt>, signal: AbortSignal) => Promise<CommentSignal[]|DiscoveryReport>;
  current?: (receipt:Readonly<Receipt>)=>Promise<boolean>;
  canNotify?: (notice:Readonly<RemoteAttention>)=>Promise<boolean>;
  notify?: (notice:Readonly<RemoteAttention>)=>Promise<void>;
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
function readFile(p:string,max=1024*1024):unknown {
  const st=fs.lstatSync(p);requireValue(st.isFile()&&!st.isSymbolicLink()&&st.size>0&&st.size<=max,'invalid_host_record');
  const fd=fs.openSync(p,'r');
  try{
    const actual=fs.fstatSync(fd);requireValue(actual.dev===st.dev&&actual.ino===st.ino&&actual.size===st.size&&actual.isFile(),'invalid_host_record');
    const data=Buffer.alloc(st.size);let read=0;
    while(read<data.length){const n=fs.readSync(fd,data,read,data.length-read,read);requireValue(n>0,'invalid_host_record');read+=n;}
    requireValue(fs.fstatSync(fd).size===st.size,'invalid_host_record');
    return JSON.parse(data.toString('utf8'));
  }finally{fs.closeSync(fd);}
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
const ATTENTION_MAX=256;
const ATTENTION_FILE='remote-attention.json';
const attentionKey=(n:Pick<RemoteAttention,'pin'|'taskId'|'seq'|'sender'|'reason'|'commentId'>)=>
  createHash('sha256').update(JSON.stringify([n.pin,n.taskId,n.seq,n.sender,n.reason,n.commentId??null])).digest('hex');
const attentionReason=(x:unknown):x is AttentionReason=>typeof x==='string'&&(ATTENTION_REASONS as readonly string[]).includes(x);
const existsStrict=(p:string)=>{try{fs.lstatSync(p);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}};
function checkedHost(root:string):{runtime:string;host:string;generation:string}|undefined{
  let parent=fs.realpathSync(root);
  for(const name of ['.ai-bus','runtime']){
    const p=path.join(parent,name);if(!existsStrict(p))return;
    requireValue(fs.lstatSync(p).isDirectory()&&!fs.lstatSync(p).isSymbolicLink()&&fs.realpathSync(p)===p,'invalid_attention_path');parent=p;
  }
  const host=path.join(parent,'remote-host'),marker=path.join(parent,'remote-host.initialized.json');
  if(!existsStrict(host)&&!existsStrict(marker)){requireValue(!existsStrict(path.join(parent,ATTENTION_FILE)),'orphan_attention');return;}
  requireValue(fs.lstatSync(host).isDirectory()&&!fs.lstatSync(host).isSymbolicLink()&&fs.realpathSync(host)===host,'invalid_attention_host');
  const inner=readFile(path.join(host,'initialized.json')) as {generation?:unknown},outer=readFile(marker) as {generation?:unknown};
  requireValue(typeof inner.generation==='string'&&/^[a-f0-9-]{36}$/.test(inner.generation)&&Object.keys(inner).length===1&&JSON.stringify(inner)===JSON.stringify(outer),'invalid_attention_generation');
  return {runtime:parent,host,generation:inner.generation};
}
function attentionDoc(h:NonNullable<ReturnType<typeof checkedHost>>):AttentionDocument{
  const file=path.join(h.runtime,ATTENTION_FILE),marker=path.join(h.host,'attention.initialized.json');
  if(!existsStrict(file)&&!existsStrict(marker))return {schemaVersion:1,generation:h.generation,overflow:false,rows:[]};
  const g=readFile(marker,256) as {schemaVersion?:unknown;generation?:unknown};
  requireValue(g.schemaVersion===1&&g.generation===h.generation&&Object.keys(g).length===2,'attention_generation_mismatch');
  const d=readFile(file,256*1024) as AttentionDocument;
  requireValue(d?.schemaVersion===1&&d.generation===h.generation&&typeof d.overflow==='boolean'&&Object.keys(d).sort().join('|')==='generation|overflow|rows|schemaVersion'&&Array.isArray(d.rows)&&d.rows.length<=ATTENTION_MAX,'invalid_attention_document');
  const keys=new Set<string>();
  for(const n of d.rows){
    requireValue(n&&Object.keys(n).sort().join('|')===(n.commentId===undefined?'at|attempted|key|pin|reason|sender|seq|state|taskId':'at|attempted|commentId|key|pin|reason|sender|seq|state|taskId')&&hex(n.pin)&&id(n.taskId)&&positive(n.seq)&&id(n.sender)&&attentionReason(n.reason)&&positive(n.at)&&
      (n.commentId===undefined||positive(n.commentId))&&['open','cleared'].includes(n.state)&&typeof n.attempted==='boolean'&&n.key===attentionKey(n)&&!keys.has(n.key),'invalid_attention_entry');
    keys.add(n.key);
  }return d;
}
function saveAttention(h:NonNullable<ReturnType<typeof checkedHost>>,d:AttentionDocument){
  const file=path.join(h.runtime,ATTENTION_FILE),marker=path.join(h.host,'attention.initialized.json');
  if(!existsStrict(file)&&!existsStrict(marker))write(marker,{schemaVersion:1,generation:h.generation});
  else{attentionDoc(h);} // lost/changed generation must not recreate or resend
  write(file,d,true);
}
function birth(pid:number):string|'absent'|'unknown'{
  if(!positive(pid))return 'unknown';
  try{process.kill(pid,0);}catch(e){return (e as NodeJS.ErrnoException).code==='ESRCH'?'absent':'unknown';}
  try{
    if(process.platform==='win32'){
      const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop';$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';if($p){$p.CreationDate.ToUniversalTime().Ticks}`],{encoding:'utf8',windowsHide:true,timeout:4000,maxBuffer:4096});
      const out=result.stdout?.trim();return !result.error&&result.status===0&&/^\d{15,20}$/.test(out)?'win:'+out:'unknown';
    }
    if(process.platform==='linux'){
      const stat=fs.readFileSync('/proc/'+pid+'/stat','utf8'),start=stat.slice(stat.lastIndexOf(')')+2).split(' ')[19],boot=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
      if(/^\d+$/.test(start)&&/^[a-f0-9-]{36}$/.test(boot))return 'linux:'+boot+':'+start;
    }
    if(process.platform==='darwin'){
      // One fixed language and time zone, so that the same program always gives the same answer.
      const result=spawnSync('/bin/ps',['-o','lstart=','-p',String(pid)],{encoding:'utf8',timeout:4000,maxBuffer:4096,env:{LC_ALL:'C',TZ:'UTC'}});
      const time=!result.error&&result.status===0?Date.parse(result.stdout.trim()+' UTC'):NaN;
      if(positive(time))return 'mac:'+time;
    }
  }catch{}return 'unknown';
}
let selfBirth:string|undefined;
function controllerBirth(){return selfBirth??=birth(process.pid);}
function hostReceipts(h:NonNullable<ReturnType<typeof checkedHost>>){
  const rows:{pin:string;receipt:Receipt}[]=[];const dir=fs.opendirSync(h.host);let seen=0;
  try{for(let e;(e=dir.readSync())!==null;){
    requireValue(++seen<=2048,'attention_scan_limit');
    const m=/^([a-f0-9]{64})-([a-f0-9]{64})\.json$/.exec(e.name);if(!m)continue;
    const r=readFile(path.join(h.host,e.name),64*1024) as Receipt;validateAssignment(r);
    requireValue(createHash('sha256').update(r.id).digest('hex')===m[2]&&['reserved','outstanding','held','completed','result-received'].includes(r.state),'invalid_attention_task');
    rows.push({pin:m[1],receipt:r});
  }}finally{dir.closeSync();}return rows;
}
function hostStatus(h:NonNullable<ReturnType<typeof checkedHost>>):{state:'running'|'absent'|'unknown';pin?:string}{
  const lock=path.join(h.host,'controller.lock');if(!existsStrict(lock))return {state:'absent'};
  const l=readFile(lock) as {pid?:unknown;pin?:unknown;born?:unknown};
  if(!positive(l.pid)||!hex(l.pin)||typeof l.born!=='string'||! /^(?:win:\d{15,20}|linux:[a-f0-9-]{36}:\d+|mac:\d{12,15})$/.test(l.born))return {state:'unknown'};
  const current=birth(l.pid);return {state:current==='unknown'?'unknown':current===l.born?'running':'absent',pin:l.pin};
}
export function connectionStatus(m:Membership){
  const h=checkedHost(m.root);
  if(!h)return {connection:'absent',sent:0,waiting:0,uncertain:0};
  const pin=digestMembership(m),live=hostStatus(h);
  const rows=hostReceipts(h).filter(x=>x.pin===pin).map(x=>x.receipt);
  const uncertain=rows.filter(r=>r.state==='reserved'||r.state==='held').length;
  return {connection:live.state==='running'&&live.pin!==pin?'other activation':live.state,
    sent:rows.length-uncertain,waiting:rows.filter(r=>r.state==='outstanding').length,uncertain};
}
/** Read-only heartbeat, never exposes errors or process command lines. */
export function remoteAttentionLines(root:string):string[]{
  try{
    const h=checkedHost(root);if(!h)return [];
    const d=attentionDoc(h),catalog=hostReceipts(h),lines:string[]=[];
    for(const n of d.rows){
      requireValue(catalog.some(x=>x.pin===n.pin&&x.receipt.id===n.taskId&&x.receipt.seq===n.seq&&x.receipt.sender===n.sender),'attention_task_mismatch');
      if(n.state==='open')lines.push(`REMOTE-HELD task ${n.seq} for ${n.sender} - ${n.reason}${n.commentId===undefined?'':' comment '+n.commentId} [${n.key}]`);
    }
    const pending=catalog.filter(x=>['outstanding','result-received'].includes(x.receipt.state));
    if(pending.length){const status=hostStatus(h);for(const x of pending)if(status.state!=='running'||status.pin!==x.pin)
      lines.push(`REMOTE-HELD task ${x.receipt.seq} for ${x.receipt.sender} - ${status.state==='unknown'?'host_unverified':'host_not_observed'}`);}
    return [...lines.slice(0,32),...(d.overflow||lines.length>32?['REMOTE-HELD additional notices unavailable or bounded; inspect local records']:[])];
  }catch{return ['REMOTE-HELD attention records unavailable; inspect local state'];}
}
/** Explicit local clear under the same exclusive controller lock. */
export function clearRemoteAttention(root:string,key:string){
  requireValue(hex(key),'invalid_attention_key');
  const h=checkedHost(root);requireValue(h,'attention_host_missing');const lock=path.join(h.host,'controller.lock');
  write(lock,{pid:process.pid,pin:'operator-clear',born:controllerBirth()});
  try{
    const d=attentionDoc(h),n=d.rows.find(x=>x.key===key);requireValue(n,'attention_key_missing');
    requireValue(hostReceipts(h).some(x=>x.pin===n.pin&&x.receipt.id===n.taskId&&x.receipt.seq===n.seq&&x.receipt.sender===n.sender),'attention_task_mismatch');
    if(n.state!=='cleared'){n.state='cleared';saveAttention(h,d);}return {status:'cleared',key};
  }finally{fs.unlinkSync(lock);}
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
    write(this.lock,{pid:process.pid,pin:this.pin,born:controllerBirth()});
    // A hard stop between reserving an import and recording its outcome
    // is not a confirmed ignored message. Hold it for exact receipt
    // reconciliation after the operator has cleared the stale lock.
    for(const receipt of this.receipts())if(receipt.pendingCommentId!==undefined&&this.receiving(receipt)){
      receipt.state='held';receipt.importHoldReason='import_refused_or_indeterminate';write(this.file(receipt.id),receipt,true);
      this.attend(receipt,'import_held',receipt.pendingCommentId);
    }
  }
  private attentionHost(){const h=checkedHost(this.approved.root);requireValue(h&&h.host===this.dir,'invalid_attention_host');return h;}
  private attend(r:Receipt,reason:AttentionReason,commentId?:number){
    const h=this.attentionHost(),d=attentionDoc(h);
    const base={pin:this.pin,taskId:r.id,seq:r.seq,sender:r.sender,reason,...(commentId===undefined?{}:{commentId})},key=attentionKey(base);
    if(d.rows.some(n=>n.key===key))return;
    if(d.rows.length>=ATTENTION_MAX){if(!d.overflow){d.overflow=true;saveAttention(h,d);}return;}
    d.rows.push({...base,key,at:this.now(),state:'open',attempted:false});saveAttention(h,d);
  }
  private clearAccepted(r:Receipt,commentId:number,terminal:boolean){
    const h=this.attentionHost(),d=attentionDoc(h);let changed=false;
    for(const n of d.rows)if(n.pin===this.pin&&n.taskId===r.id&&n.state==='open'&&(terminal||n.commentId===commentId)){n.state='cleared';changed=true;}
    if(changed)saveAttention(h,d);
  }
  private async notifyAttention(){
    if(!this.adapters.canNotify||!this.adapters.notify||!await this.active())return;
    const h=this.attentionHost(),d=attentionDoc(h);
    for(const n of d.rows.filter(n=>n.pin===this.pin&&n.state==='open'&&!n.attempted).slice(0,8)){
      const r=this.read(this.file(n.taskId));requireValue(r.seq===n.seq&&r.sender===n.sender,'attention_task_mismatch');
      if(!await this.active())return;
      let allowed=false;try{allowed=await this.adapters.canNotify(n);}catch{continue;}
      if(!allowed)continue;
      n.attempted=true;saveAttention(h,d);
      try{await this.adapters.notify(n);}catch{}
    }
  }
  private async current(r:Receipt):Promise<boolean>{
    if(!this.adapters.current)return true;
    let confirmed:boolean;try{confirmed=await this.adapters.current(r);}catch{return false;}
    if(confirmed)return true;
    r.state='held';write(this.file(r.id),r,true);this.attend(r,'assignment_not_current');return false;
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
    if(r.state!=='result-received'){r.state='held';write(this.file(r.id),r,true);this.attend(r,'expired');return;}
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
      if(!await this.current(r))continue;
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
        r.state='held';r.importHoldReason='import_refused_or_indeterminate';write(this.file(r.id),r,true);this.attend(r,'import_held',c.commentId);return;
      }
      if(result==='held'){r.state='held';r.importHoldReason='import_refused_or_indeterminate';write(this.file(r.id),r,true);this.attend(r,'import_held',c.commentId);return;}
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
        write(this.file(r.id),r,true);this.clearAccepted(r,c.commentId,result==='result-received'||result==='result-shared'||result==='completed');
        if(result==='result-received')this.attend(r,'share_pending',c.commentId);
        return;
      }
      write(this.file(r.id),r,true);
    }
  }
  onComment(c:CommentSignal){return c.assignmentId===undefined?this.onHint(c):this.serial(()=>this.acceptComment(c));}
  /** A read-only discovery failure is scoped to this assignment. Persist the
   * attempt first; never swallow a local journal failure. Import and export effects have
   * separate exact durable reservations. Unknown, policy and authentication failures hold without retry. */
  private async discoverReceipt(r:Receipt):Promise<CommentSignal[]|undefined>{
    let candidates:CommentSignal[],attention:DiscoveryReport['attention'];
    if(!await this.current(r))return;
    try{
      const report=await this.adapters.discover!(Object.freeze({...r,commentIds:[...r.commentIds],matchedCommentIds:[...r.matchedCommentIds]}),this.stop.signal);
      candidates=Array.isArray(report)?report:report.candidates;
      if(!Array.isArray(report)&&report.attention!==undefined){
        requireValue(Array.isArray(report.attention)&&report.attention.length<=50,'invalid_discovery_attention');
        for(const n of report.attention){
          requireValue(positive(n.commentId)&&['edited','too_long','invalid_form','unsafe_content','import_held'].includes(n.reason),'invalid_discovery_attention');
        }
        attention=report.attention;
      }
      requireValue(Array.isArray(candidates)&&candidates.length<=50,'discovery_page_exceeds_bound');
    }catch(error){
      if(!await this.active())return;
      const transient=transientDiscoveryFailure(error);
      r.discoveryFailures=(r.discoveryFailures??0)+1;
      if(transient&&r.polls<this.approved.maxPolls&&this.now()<this.deadline(r)){
        r.nextDiscoveryAt=Math.min(this.deadline(r),this.now()+Math.min(30*60000,this.approved.pollMs*2**Math.min(r.discoveryFailures-1,5)));
      }else{
        r.state='held';r.discoveryHoldReason=transient?'transient_exhausted':'refused_or_unverified';delete r.nextDiscoveryAt;this.attend(r,'discovery_held');
      }
      write(this.file(r.id),r,true);
      return;
    }
    if(r.discoveryFailures||r.nextDiscoveryAt){delete r.discoveryFailures;delete r.nextDiscoveryAt;write(this.file(r.id),r,true);}
    for(const n of attention??[])this.attend(r,n.reason,n.commentId);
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
      if(r.polls>=this.approved.maxPolls){if(r.state!=='result-received')this.attend(r,'poll_exhausted');continue;}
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
      if(r.polls>=this.approved.maxPolls&&r.state!=='result-received')this.attend(r,'poll_exhausted');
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
    await this.notifyAttention();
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
