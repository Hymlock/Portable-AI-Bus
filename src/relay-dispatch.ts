/**
 * Owner-approved, revocable single-bus activation selector. Authenticates
 * and checks only one deliberately remote-addressed typed task at a time.
 * No arbitrary command, blanket inbox export or automatic cross-bus routing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseRelayConfig, relayConfigDigest, relayAssignmentDigest, RelayConfig } from './remote-relay';
import { runAppRelay } from './remote-relay-token';
import { callSeatTool } from './worker-client';

type Row=Record<string,unknown>;
type Operation='export'|'import'|'adopt-export'|'adopt-import'|'discover';
type Policy={contentCategories:string[];workKinds:string[];capabilities:string[]};
type Sender={sender:string;configPath:string;configSha256:string;policy:Policy};
type Project={id:string;root:string;repo:string;repoId:number;issue:number;issueId:number;appId:number;installationId:number;pemPath:string;maxTaskBytes:number;senders:Sender[]};
type Activation={schemaVersion:1;activationId:string;active:boolean;approvedAt:string;expiresAt?:string;project:Project};
type Request={manifestPath:string;activationSha256:string;project:string;sender:string;seq:number;operation:Operation;commentId?:number;page?:number;confirm:boolean;expectedAssignmentSha256?:string};
type Runtime={now?:()=>number;run?:typeof runAppRelay;call?:typeof callSeatTool};
const MAX_MANIFEST_BYTES=128*1024;
const MAX_CONFIG_BYTES=8192;
const MAX_SENDERS=64;
const TASK_TAG='PAB-REMOTE-TASK/1\n';
const ops=new Set<Operation>(['export','import','adopt-export','adopt-import','discover']);
const categories=new Set(['public-documentation','public-source-code','approved-nonsensitive-project']);
const kinds=new Set(['task','handoff']);
// Capability labels state the requested bounded work; they grant no tools,
// file access, provider authority, external side effects or execution rights.
const capabilities=new Set(['research','analysis','code-review','code-suggestions','planning','documentation','design','test-planning','audit','project-coordination']);
const object=(x:unknown):Row|undefined=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:undefined;
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const seat=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_.-]{1,64}$/.test(x);
const projectId=(x:unknown):x is string=>typeof x==='string'&&/^[a-z0-9_-]{1,64}$/.test(x);
const activationId=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,64}$/.test(x);
function invariant(x:unknown,code:string):asserts x{if(!x)throw new Error(code);}
function exact(o:Row,keys:string[]){return Object.keys(o).sort().join('|')===keys.slice().sort().join('|');}
function absolute(x:unknown):x is string{return typeof x==='string'&&x.length<=2048&&path.isAbsolute(x)&&!/[\u0000-\u001f]/.test(x);}
function within(parent:string,child:string){const r=path.relative(parent,child);return r===''||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep));}
function realDirectory(p:string):string{
  const r=fs.realpathSync(p);invariant(fs.statSync(r).isDirectory(),'project_root_not_directory');return r;
}
function realFile(p:string):string{
  const s=fs.lstatSync(p);invariant(s.isFile()&&!s.isSymbolicLink(),'unsafe_local_file');return fs.realpathSync(p);
}
function readJson(p:string,max:number):{value:unknown;hash:string}{
  const actual=realFile(p),fd=fs.openSync(actual,'r');try{
    const stat=fs.fstatSync(fd);invariant(stat.isFile()&&stat.size>0&&stat.size<=max,'invalid_local_file_size');
    const b=Buffer.alloc(stat.size),count=fs.readSync(fd,b,0,b.length,0);
    invariant(count===stat.size&&fs.fstatSync(fd).size===stat.size,'local_file_changed');
    return {value:JSON.parse(b.toString('utf8').replace(/^\uFEFF/,'')),hash:createHash('sha256').update(b).digest('hex')};
  }finally{fs.closeSync(fd);}
}
function instant(x:unknown):number{
  invariant(typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x),'invalid_activation_time');
  const m=Date.parse(x);
  invariant(Number.isFinite(m)&&(new Date(m).toISOString()===x||new Date(m).toISOString()===x.replace('Z','.000Z')),'invalid_activation_time');return m;
}
function setOf(x:unknown,allowed:Set<string>):x is string[]{
  return Array.isArray(x)&&x.length>0&&x.length<=allowed.size&&new Set(x).size===x.length&&x.every(v=>typeof v==='string'&&allowed.has(v));
}
function isActive(a:Activation,now:number):boolean{
  return a.active===true&&Number.isFinite(now)&&now>=instant(a.approvedAt)&&(a.expiresAt===undefined||now<instant(a.expiresAt));
}
function parseManifest(x:unknown,now:number):Activation{
  const a=object(x);
  invariant(a&&exact(a,['schemaVersion','activationId','active','approvedAt','project',...(a.expiresAt===undefined?[]:['expiresAt'])])&&a.schemaVersion===1&&activationId(a.activationId)&&typeof a.active==='boolean','invalid_activation_manifest');
  const approved=instant(a.approvedAt);
  invariant(a.expiresAt===undefined||instant(a.expiresAt)>approved,'invalid_activation_time');
  invariant(isActive(a as unknown as Activation,now),'activation_disabled_expired_or_not_yet_valid');
  const p=object(a.project);
  invariant(p&&exact(p,['id','root','repo','repoId','issue','issueId','appId','installationId','pemPath','maxTaskBytes','senders'])&&projectId(p.id)&&absolute(p.root)&&typeof p.repo==='string'&&/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(p.repo)&&positive(p.repoId)&&positive(p.issue)&&positive(p.issueId)&&positive(p.appId)&&positive(p.installationId)&&absolute(p.pemPath)&&positive(p.maxTaskBytes)&&p.maxTaskBytes<=16*1024&&Array.isArray(p.senders)&&p.senders.length>=1&&p.senders.length<=MAX_SENDERS,'invalid_project_route');
  const localSenders=new Set<string>();
  for(const rawSender of p.senders){
    const s=object(rawSender);
    invariant(s&&exact(s,['sender','configPath','configSha256','policy'])&&seat(s.sender)&&!localSenders.has(s.sender)&&absolute(s.configPath)&&digest(s.configSha256),'invalid_sender_route');
    localSenders.add(s.sender);
    const policy=object(s.policy);
    invariant(policy&&exact(policy,['contentCategories','workKinds','capabilities'])&&setOf(policy.contentCategories,categories)&&setOf(policy.workKinds,kinds)&&setOf(policy.capabilities,capabilities),'invalid_sender_policy');
  }
  return a as unknown as Activation;
}
function readManifest(p:string,expected:string,now:number):Activation{
  invariant(digest(expected)&&absolute(p),'invalid_activation_digest_or_path');
  const read=readJson(p,MAX_MANIFEST_BYTES);
  invariant(read.hash===expected,'activation_digest_mismatch');
  return parseManifest(read.value,now);
}
// Validate every config and routing key without reading any mailbox.
function resolved(activation:Activation,manifestPath:string){
  const p=activation.project,root=realDirectory(p.root),realManifest=realFile(manifestPath),pem=realFile(p.pemPath);
  invariant(!within(root,realManifest)&&!within(root,pem),'manifest_and_key_must_be_outside_project_root');
  const bridges=new Set<string>(),configs=new Set<string>();
  const route=(c:RelayConfig)=>JSON.stringify([c.repo,c.repoId,c.issue,c.issueId,c.workerId,c.workerLogin,c.operatorId,c.operatorLogin,c.tokenKind,c.seat,c.mailboxKind??'issue',c.pullRequestWrite===true]);
  let common:string|undefined;
  const senders=p.senders.map(s=>{
    const cfg=realFile(s.configPath);
    invariant(!within(root,cfg),'config_must_be_outside_project_root');
    const cfgKey=process.platform==='win32'?cfg.toLowerCase():cfg;
    invariant(!configs.has(cfgKey),'config_reused_across_senders');configs.add(cfgKey);
    const c=parseRelayConfig(readJson(cfg,MAX_CONFIG_BYTES).value);
    invariant(relayConfigDigest(c)===s.configSha256,'approved_config_digest_mismatch');
    invariant(c.recipient===s.sender&&c.repo===p.repo&&c.repoId===p.repoId&&c.issue===p.issue&&c.issueId===p.issueId&&c.tokenKind==='installation','project_or_sender_config_mismatch');
    invariant(!bridges.has(c.bridge),'bridge_reused_across_senders');bridges.add(c.bridge);
    const routeKey=route(c);if(common===undefined)common=routeKey;else invariant(common===routeKey,'transport_pins_differ_within_project');
    return {...s,configPath:cfg,config:c};
  });
  return {...p,root,pemPath:pem,senders};
}
// Declared owner-approved categories are not permission to disclose secrets.
// These checks are defense in depth, not an assertion that arbitrary prose is safe.
export function noLocalDisclosure(text:string):boolean{
  return !/(?:\bfile:\/\/|\b[A-Za-z]:[\\/]+|\\\\[^\s\\/]+[\\/]|(?:^|\s)\/(?:home|Users|tmp|mnt|var|etc|private)\/|\bdata:[^;\s]+;base64,|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|[A-Za-z0-9+/=]{512,})/i.test(text);
}
function checkTask(msg:unknown,c:RelayConfig,a:Activation,policy:Policy,maxBytes:number):string {
  // Existing immutable addressed task contract and secret-shape checks.
  const sha=relayAssignmentDigest(c,msg),m=object(msg)!;
  invariant(typeof m.subject==='string'&&typeof m.body==='string'&&Buffer.byteLength(m.subject)+Buffer.byteLength(m.body)<=maxBytes&&m.body.startsWith(TASK_TAG),'task_not_explicit_remote_intent_or_too_large');
  let payload:Row|undefined;try{payload=object(JSON.parse(m.body.slice(TASK_TAG.length)));}catch{throw new Error('invalid_remote_task_envelope');}
  invariant(payload&&exact(payload,['schemaVersion','activationId','contentCategory','workKind','capabilities','body'])&&payload.schemaVersion===1&&payload.activationId===a.activationId&&typeof payload.contentCategory==='string'&&policy.contentCategories.includes(payload.contentCategory)&&payload.workKind===m.kind&&typeof payload.workKind==='string'&&policy.workKinds.includes(payload.workKind)&&setOf(payload.capabilities,new Set(policy.capabilities))&&typeof payload.body==='string'&&!!payload.body.trim(),'task_outside_approved_activation_policy');
  invariant(noLocalDisclosure(m.subject)&&noLocalDisclosure(payload.body),'task_local_or_sensitive_reference_held');
  // Check decoded task text too; JSON Unicode escaping must not evade the
  // relay's obvious credential filters.
  relayAssignmentDigest(c,{...m,body:payload.body});
  return sha;
}
/** Trusted host routing metadata. The plan CLI never emits private local paths. */
export function readActivationRouting(manifestPath:string,activationSha256:string,now:number=Date.now()){
  const activation=readManifest(manifestPath,activationSha256,now),project=resolved(activation,manifestPath);
  return {activationId:activation.activationId,approvedAt:activation.approvedAt,project:project.id,root:project.root,repoId:project.repoId,issueId:project.issueId,remoteSeat:project.senders[0].config.seat,
    expiresAt:activation.expiresAt,senders:project.senders.map(s=>s.sender)};
}
/** For a host that already received an authenticated local message. This
 * helper alone does not authenticate the message; dispatchRelay repeats the
 * exact live lookup and comparison before handing it to the fixed wrapper. */
export function validateDispatchTask(manifestPath:string,activationSha256:string,projectIdValue:string,senderId:string,message:unknown,now:number=Date.now()){
  const activation=readManifest(manifestPath,activationSha256,now),project=resolved(activation,manifestPath),sender=project.senders.find(s=>s.sender===senderId);
  invariant(project.id===projectIdValue&&sender,'dispatch_not_in_approved_bus_scope');
  const sha=checkTask(message,sender.config,activation,sender.policy,project.maxTaskBytes);
  return {assignmentSha256:sha,seq:object(message)!.seq as number,project:project.id,from:sender.sender};
}
/** Read-only approved routing policy, not a mailbox/current-state query. */
export function planActivation(manifestPath:string,activationSha256:string,now:number=Date.now()):Row{
  const activation=readManifest(manifestPath,activationSha256,now),project=resolved(activation,manifestPath);
  return {activationId:activation.activationId,activationSha256,active:true,...(activation.expiresAt?{expiresAt:activation.expiresAt}:{}),
    project:project.id,kind:'approved_bus_policy_not_current_mail_status',maxTaskBytes:project.maxTaskBytes,
    senders:project.senders.map(s=>({from:s.sender,remoteSeat:s.config.seat,policy:s.policy}))};
}
export async function dispatchRelay(req:Request,runtime:Runtime={}):Promise<Row>{
  invariant(req.confirm===true&&projectId(req.project)&&seat(req.sender)&&positive(req.seq)&&ops.has(req.operation),'explicit_dispatch_confirmation_required');
  invariant((req.operation==='export'||req.operation==='discover')?req.commentId===undefined:positive(req.commentId),'invalid_comment_id');
  invariant(req.operation==='discover'?(req.page===undefined||positive(req.page)&&req.page<=1000):req.page===undefined,'invalid_discovery_page');
  const clock=runtime.now??Date.now;
  const activation=readManifest(req.manifestPath,req.activationSha256,clock());
  const project=resolved(activation,req.manifestPath),sender=project.senders.find(s=>s.sender===req.sender);
  invariant(project.id===req.project&&sender,'dispatch_not_in_approved_bus_scope');
  // One authenticated current sequence. The older bounded inbox API may return
  // the next message if the requested sequence is absent; never parse/export it.
  const r=await (runtime.call??callSeatTool)({root:project.root,seat:sender.config.seat},'mailbox_inbox',{agent:sender.config.seat,all:false,afterSeq:req.seq-1});
  const inbox=object(r.result);
  invariant(inbox&&Array.isArray(inbox.messages),'requested_assignment_not_current');
  const matching=inbox.messages.filter(x=>object(x)?.seq===req.seq);
  invariant(matching.length===1,'requested_assignment_not_current');
  const assignmentSha256=checkTask(matching[0],sender.config,activation,sender.policy,project.maxTaskBytes);
  invariant(req.expectedAssignmentSha256===undefined||req.expectedAssignmentSha256===assignmentSha256,'approved_assignment_digest_mismatch');
  invariant(isActive(activation,clock()),'activation_disabled_expired_or_not_yet_valid');
  // Re-read exact owner approval file and pin its digest in child; the wrapper
  // and relay recheck before mint/side effect. Existing task digest binds body.
  readManifest(req.manifestPath,req.activationSha256,clock());
  const result=await (runtime.run??runAppRelay)({
    root:project.root,relayConfigPath:sender.configPath,appId:project.appId,installationId:project.installationId,pemPath:project.pemPath,
    operation:req.operation,seq:req.seq,...(req.commentId!==undefined?{commentId:req.commentId}:{}),...(req.page!==undefined?{page:req.page}:{}),
    confirm:true,expectedConfigSha256:sender.configSha256,expectedAssignmentSha256:assignmentSha256,
    activationGuard:{path:realFile(req.manifestPath),sha256:req.activationSha256}
  });
  return {...result,activationId:activation.activationId,project:project.id,from:sender.sender,seq:req.seq};
}
async function cli(args:string[]):Promise<Row>{
  const operation=args[0];invariant(operation==='plan'||ops.has(operation as Operation),'invalid_dispatch_operation');
  let confirm=false;const v:Record<string,string>={};
  for(let i=1;i<args.length;i++){
    const k=args[i];if(k==='--confirm'&&!confirm){confirm=true;continue;}
    invariant(['--manifest','--activation-sha256','--project','--from','--seq','--comment-id','--assignment-sha256','--page'].includes(k)&&!(k in v)&&args[i+1]&&!args[i+1].startsWith('--'),'invalid_dispatch_option');
    v[k]=args[++i];
  }
  invariant(v['--manifest']&&digest(v['--activation-sha256']),'manifest_and_approval_digest_required');
  if(operation==='plan'){
    invariant(!confirm&&Object.keys(v).length===2,'plan_is_read_only');
    return planActivation(v['--manifest'],v['--activation-sha256']);
  }
  return dispatchRelay({manifestPath:v['--manifest'],activationSha256:v['--activation-sha256'],project:v['--project'],sender:v['--from'],seq:Number(v['--seq']),operation:operation as Operation,
    ...(v['--comment-id']===undefined?{}:{commentId:Number(v['--comment-id'])}),...(v['--assignment-sha256']===undefined?{}:{expectedAssignmentSha256:v['--assignment-sha256']}),...(v['--page']===undefined?{}:{page:Number(v['--page'])}),confirm});
}
if(require.main===module)Promise.resolve().then(()=>cli(process.argv.slice(2))).then(x=>console.log(JSON.stringify(x))).catch(()=>{
  console.error('relay-dispatch: refused or indeterminate; verify active owner-approved bus scope, exact route, task policy and relay receipts. Never blindly retry uncertain side effects.');
  process.exitCode=1;
});
