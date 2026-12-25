/**
 * Optional GitHub App token wrapper for the fixed remote-relay CLI.
 * Credentials never enter argv, stdout, repo/relay journals, or a global env.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { requireRouteApproval, assertActivationGuard, ActivationGuard, parseRelayConfig, relayConfigDigest, RelayConfig } from './remote-relay';

type Row=Record<string,unknown>;
type Input={root:string;relayConfigPath:string;appId:number;installationId:number;pemPath:string;operation:'export'|'import'|'adopt-export'|'adopt-import'|'discover';seq:number;commentId?:number;page?:number;confirm:boolean;expectedConfigSha256?:string;expectedAssignmentSha256?:string;activationGuard?:ActivationGuard};
type ChildResult={status:number|null;stdout:string;stderr?:string;error?:unknown};
type Runtime={fetch?:typeof fetch;now?:()=>number;runChild?:(argv:string[],env:NodeJS.ProcessEnv)=>ChildResult};
const API='https://api.github.com';
const MAX_RESPONSE=256*1024;
const MAX_KEY=32*1024;
const object=(x:unknown):Row|undefined=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:undefined;
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
function invariant(x:unknown,code:string):asserts x{if(!x)throw new Error(code);}
function within(parent:string,child:string){const r=path.relative(parent,child);return r===''||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep));}
function readLocal(p:string,limit:number,privateFile=false):Buffer{
  // Do not accept symlinks, junction escape by a discovered path, nonregular
  // files or unexpectedly large/growing local inputs. The key is never copied.
  const x=fs.lstatSync(p);
  invariant(x.isFile()&&!x.isSymbolicLink()&&x.size<=limit,'invalid_local_file');
  if(privateFile&&process.platform!=='win32')invariant((x.mode&0o077)===0,'private_key_permissions_too_broad');
  const fd=fs.openSync(p,'r');try{
    const s=fs.fstatSync(fd);invariant(s.isFile()&&s.size<=limit,'invalid_local_file');
    if(privateFile&&process.platform!=='win32')invariant((s.mode&0o077)===0,'private_key_permissions_too_broad');
    const b=Buffer.alloc(s.size),n=fs.readSync(fd,b,0,b.length,0);
    if(n!==s.size||fs.fstatSync(fd).size!==s.size){b.fill(0);throw new Error('local_file_changed');}return b;
  }finally{fs.closeSync(fd);}
}
export function createAppJwt(appId:number,key:Buffer,now:number):string{
  invariant(positive(appId)&&Number.isFinite(now)&&now>0,'invalid_app_identity_or_clock');
  const kms=createPrivateKey(key);
  invariant(kms.asymmetricKeyType==='rsa'&&(kms.asymmetricKeyDetails?.modulusLength??0)>=2048,'invalid_rsa_key');
  const seconds=Math.floor(now/1000);
  const b64=(v:Row)=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const message=b64({alg:'RS256',typ:'JWT'})+'.'+b64({iat:seconds-60,exp:seconds+540,iss:String(appId)});
  return message+'.'+sign('RSA-SHA256',Buffer.from(message),kms).toString('base64url');
}
async function github(client:typeof fetch,route:string,authorization:string,method:'GET'|'POST'|'DELETE'='GET',body?:Row):Promise<Row>{
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),20_000);
  try{
    const response=await client(API+route,{method,redirect:'error',signal:ctrl.signal,headers:{
      Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10',Authorization:'Bearer '+authorization,
      ...(method==='POST'?{'Content-Type':'application/json'}:{})
    },...(body?{body:JSON.stringify(body)}:{})});
    invariant(response.status===(method==='POST'?201:method==='DELETE'?204:200),'github_http_'+String(response.status));
    if(method==='DELETE')return {};
    const len=response.headers.get('content-length');invariant(len===null||(+len>=0&&+len<=MAX_RESPONSE),'github_response_bound');
    const reader=response.body?.getReader();invariant(reader,'github_response_missing');
    let total=0;const parts:Buffer[]=[];
    try{while(true){const r=await reader.read();if(r.done)break;total+=r.value.byteLength;
      invariant(total<=MAX_RESPONSE,'github_response_bound');parts.push(Buffer.from(r.value));}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    const bytes=Buffer.concat(parts);
    try{const result=object(JSON.parse(bytes.toString('utf8')));invariant(result,'github_response_shape');return result;}
    finally{for(const p of parts)p.fill(0);bytes.fill(0);}
  }catch(e){
    const m=(e as Error)?.message;
    if(typeof m==='string'&&/^github_(http_\d{3}|response_bound|response_missing|response_shape)$/.test(m))throw e;
    throw new Error('github_auth_request_indeterminate');
  }finally{clearTimeout(timer);}
}
function cfgRead(p:string):RelayConfig{
  const b=readLocal(p,8192);try{return parseRelayConfig(JSON.parse(b.toString('utf8')));}finally{b.fill(0);}
}
function sameRepo(r:unknown,c:RelayConfig):boolean{
  const x=object(r);return !!x&&x.id===c.repoId&&typeof x.full_name==='string'&&x.full_name.toLowerCase()===c.repo.toLowerCase()&&x.private===true&&x.visibility==='private';
}
function safeRevocationCandidate(x:unknown):x is string{
  // A freshly minted value with this strictly header-safe, bounded IAT prefix
  // may be revoked even if its more specific usage format is unrecognized.
  return typeof x==='string'&&x===x.trim()&&x.length<=4096&&/^ghs_[A-Za-z0-9_.-]{12,}$/.test(x);
}
function tokenValue(x:unknown,appId:number):x is string{
  if(!safeRevocationCandidate(x))return false;
  // GitHub's documented Apr 2026 stateless format is ghs_APPID_JWT. Never
  // trust decoded claims here: authenticated mint + scope checks are authority.
  // Accept a compact three-segment base64url JWT only with the pinned app ID.
  if(x.includes('.')||/^ghs_[0-9]+_/.test(x)){
    const m=/^ghs_([1-9][0-9]{0,15})_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(x);
    return !!m&&m[1]===String(appId)&&m.slice(2).every(v=>v.length>=2&&v.length%4!==1);
  }
  // Legacy IATs remain accepted within the preceding opaque safe alphabet.
  return /^ghs_[A-Za-z0-9_-]{20,4090}$/.test(x);
}
function requestedScope(c:RelayConfig):Record<string,string>{
  // A dedicated PR mailbox needs PR read to resolve its resource on GitHub;
  // writing a PR-conversation comment can also require explicit PR write.
  // issue-only configs must not acquire this permission.
  return {metadata:'read',issues:'write',...(c.mailboxKind==='pull_request'?{pull_requests:c.pullRequestWrite===true?'write':'read'}:{})};
}
function scopeIsNarrow(x:unknown,expected:Record<string,string>):boolean{
  const p=object(x);return !!p&&Object.keys(p).length===Object.keys(expected).length&&
    Object.entries(expected).every(([k,v])=>Object.prototype.hasOwnProperty.call(p,k)&&p[k]===v);
}
function fixedRun(argv:string[],env:NodeJS.ProcessEnv):ChildResult{
  // One known Node script in the same staged directory; never evaluate shell,
  // remote output, or user-controlled script paths. Child output is not relayed
  // raw. Disable inherited Node preloading and inspector settings.
  return spawnSync(process.execPath,[path.join(__dirname,'remote-relay.js'),...argv],{
    env,encoding:'utf8',shell:false,windowsHide:true,timeout:180_000,maxBuffer:64*1024
  });
}
/** Only the fixed child CLI's exact single-line known HTTP diagnostic is safe
 * to report. Never forward raw stderr or exception messages. */
class ChildHttpDiagnostic extends Error {
  constructor(readonly stage:string,readonly code:string,readonly revoked?:boolean){
    super('relay_child_github_'+stage+'_http_'+code+(revoked===undefined?'':revoked?'_token_revoked':'_check_token_expiry'));
  }
}
function safeChildHttpDiagnostic(stderr:unknown):ChildHttpDiagnostic|undefined{
  if(typeof stderr!=='string'||stderr.length>256)return undefined;
  const m=/^remote-relay: github_request_refused_(?:(repository|mailbox|export_comment|discover_comments|read_comment|operator_identity|worker_permission|request)_)?([1-5][0-9]{2}); inspect local receipts\. Never retry an indeterminate side effect blindly\.\r?\n?$/.exec(stderr);
  return m?new ChildHttpDiagnostic(m[1]??'request',m[2]):undefined;
}
/** Read-only discovery can recover from a fixed network/deadline diagnostic,
 * but only when the short-lived installation token is confirmed revoked. */
class ChildDiscoveryTransient extends Error {}
function safeChildDiscoveryTransient(stderr:unknown):boolean{
  return typeof stderr==='string'&&/^remote-relay: (?:github_request_indeterminate|discovery_deadline_exceeded); inspect local receipts\. Never retry an indeterminate side effect blindly\.\r?\n?$/.test(stderr);
}function validChildOutput(raw:string,operation:Input['operation']):Row{
  const r=object(JSON.parse(raw));
  invariant(r&&typeof r.status==='string','invalid_child_receipt');
  const keys=Object.keys(r).sort().join('|');
  const replyKinds=['ack','progress','result','blocked'];
  if(operation==='discover'){
    const baseKeys=keys.split('|').filter(k=>k!=='rejected').join('|');
    invariant((baseKeys==='assignment|candidates|heldCommentIds|status|truncated'||baseKeys==='assignment|candidates|heldCommentIds|nextPage|status|truncated')&&
      r.status==='discovered'&&typeof r.assignment==='string'&&/^[a-f0-9]{64}$/.test(r.assignment)&&typeof r.truncated==='boolean'&&
      (r.nextPage===undefined||r.truncated===true&&positive(r.nextPage)&&r.nextPage<=1000)&&Array.isArray(r.candidates)&&r.candidates.length<=8&&
      Array.isArray(r.heldCommentIds)&&r.heldCommentIds.length<=50&&r.heldCommentIds.every(positive),'invalid_discovery_receipt');
    const candidates=r.candidates.map(x=>{
      const c=object(x);
      invariant(c&&Object.keys(c).sort().join('|')==='commentId|kind'&&positive(c.commentId)&&replyKinds.includes(String(c.kind)),'invalid_discovery_candidate');
      return {commentId:c.commentId,kind:c.kind};
    });
    invariant(r.rejected===undefined||Array.isArray(r.rejected)&&r.rejected.length<=50,'invalid_discovery_rejections');
    const rejected=(r.rejected as unknown[]|undefined)?.map(x=>{
      const c=object(x);
      invariant(c&&Object.keys(c).sort().join('|')==='commentId|reason'&&positive(c.commentId)&&['edited','too_long','invalid_form','unsafe_content'].includes(String(c.reason)),'invalid_discovery_rejection');
      return {commentId:c.commentId,reason:c.reason};
    })??[];
    invariant(candidates.length+r.heldCommentIds.length+rejected.length<=50&&new Set([...candidates.map(c=>c.commentId),...r.heldCommentIds,...rejected.map(c=>c.commentId)]).size===candidates.length+r.heldCommentIds.length+rejected.length,'duplicate_discovery_candidate');
    return {status:r.status,assignment:r.assignment,candidates,heldCommentIds:r.heldCommentIds,...(r.rejected===undefined?{}:{rejected}),truncated:r.truncated,...(r.nextPage===undefined?{}:{nextPage:r.nextPage})};
  }
  invariant(positive(r.commentId),'invalid_child_receipt');
  if(operation==='export'||operation==='adopt-export'){
    invariant(keys==='assignment|commentId|status'&&typeof r.assignment==='string'&&/^[a-f0-9]{64}$/.test(r.assignment)&&['exported','already-exported','adopted-export'].includes(r.status),'invalid_child_receipt');
    return {status:r.status,assignment:r.assignment,commentId:r.commentId};
  }
  if(operation==='import'&&r.status==='deferred'){
    invariant(keys==='commentId|reason|status'&&(r.reason==='bus_halted'||r.reason==='queue_full'),'invalid_child_receipt');
    return {status:r.status,commentId:r.commentId,reason:r.reason};
  }
  invariant(keys==='commentId|kind|mailSeq|status'&&positive(r.mailSeq)&&replyKinds.includes(String(r.kind))&&['imported','already-imported'].includes(r.status),'invalid_child_receipt');
  return {status:r.status,commentId:r.commentId,mailSeq:r.mailSeq,kind:r.kind};
}
export async function runAppRelay(input:Input,runtime:Runtime={}):Promise<Row>{
  invariant(input.confirm===true&&positive(input.appId)&&positive(input.installationId)&&positive(input.seq)&&['export','import','adopt-export','adopt-import','discover'].includes(input.operation),'explicit_confirmation_and_pinned_ids_required');
  invariant((input.operation==='export'||input.operation==='discover')?input.commentId===undefined:positive(input.commentId),'invalid_comment_id');
  invariant(input.operation==='discover'?(input.page===undefined||positive(input.page)&&input.page<=1000):input.page===undefined,'invalid_discovery_page');
  // Without a check of the other side, somebody in between could read the token.
  invariant(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','tls_check_is_turned_off');
  const root=fs.realpathSync(input.root),cfgPath=fs.realpathSync(input.relayConfigPath);
  assertActivationGuard(input.activationGuard);
  requireRouteApproval(cfgPath,input.activationGuard);
  const c=cfgRead(cfgPath);
  invariant(input.expectedConfigSha256===undefined||input.expectedConfigSha256===relayConfigDigest(c),'approved_config_digest_mismatch');
  invariant(input.expectedAssignmentSha256===undefined||/^[a-f0-9]{64}$/.test(input.expectedAssignmentSha256),'invalid_expected_assignment_digest');
  invariant(c.tokenKind==='installation'&&c.operatorLogin.endsWith('[bot]'),'installation_bot_config_required');
  const pem=path.resolve(input.pemPath),realPem=fs.realpathSync(pem);
  invariant(!within(root,realPem),'key_must_be_outside_workspace');
  const key=readLocal(pem,MAX_KEY,true);
  const clock=runtime.now??Date.now;
  const client=runtime.fetch??fetch,runChild=runtime.runChild??fixedRun;
  let jwt:string;
  try{jwt=createAppJwt(input.appId,key,clock());}finally{key.fill(0);}
  const app=await github(client,'/app',jwt);
  invariant(app.id===input.appId&&typeof app.slug==='string'&&(app.slug+'[bot]').toLowerCase()===c.operatorLogin.toLowerCase(),'app_identity_mismatch');
  const installation=await github(client,'/repos/'+c.repo+'/installation',jwt);
  invariant(installation.id===input.installationId&&installation.app_id===input.appId&&installation.suspended_at===null,'installation_identity_or_status_mismatch');
  let token:string|undefined, revocationCandidate:string|undefined, result:Row|undefined, failure:unknown, revoked=false;
  const scope=requestedScope(c);
  try{
    const minted=await github(client,'/app/installations/'+input.installationId+'/access_tokens',jwt,'POST',{
      repository_ids:[c.repoId],permissions:scope
    });
    if(safeRevocationCandidate(minted.token))revocationCandidate=minted.token;
    invariant(tokenValue(minted.token,input.appId),'invalid_installation_token');
    token=minted.token;
    // Drop the JWT reference as soon as the installation token has been minted.
    jwt='';
    const expiration=Date.parse(String(minted.expires_at)),now=clock();
    invariant(scopeIsNarrow(minted.permissions,scope)&&Number.isFinite(expiration)&&expiration-now>=240_000&&expiration-now<=3_660_000,'installation_token_scope_or_expiration_mismatch');
    if(minted.repositories!==undefined)invariant(Array.isArray(minted.repositories)&&minted.repositories.length===1&&sameRepo(minted.repositories[0],c),'minted_repository_scope_mismatch');
    const accessible=await github(client,'/installation/repositories?per_page=2',token);
    invariant(accessible.total_count===1&&Array.isArray(accessible.repositories)&&accessible.repositories.length===1&&sameRepo(accessible.repositories[0],c),'installation_repository_scope_mismatch');
    const operator=await github(client,'/users/'+encodeURIComponent(c.operatorLogin),token);
    invariant(operator.id===c.operatorId&&typeof operator.login==='string'&&operator.login.toLowerCase()===c.operatorLogin.toLowerCase(),'bot_identity_mismatch');
    // Config could have changed on disk between validation and the child.
    // Recheck its exact fingerprint and keep the API token scoped to the verified repo.
    invariant(JSON.stringify(cfgRead(cfgPath))===JSON.stringify(c),'relay_config_changed');
    assertActivationGuard(input.activationGuard);
    const args=[input.operation,'--root',root,'--config',cfgPath,'--config-sha256',createHash('sha256').update(JSON.stringify(c)).digest('hex'),...(input.expectedAssignmentSha256===undefined?[]:['--assignment-sha256',input.expectedAssignmentSha256]),...(input.activationGuard?['--activation-path',input.activationGuard.path,'--activation-sha256',input.activationGuard.sha256]:[]),'--seq',String(input.seq),...(input.commentId!==undefined?['--comment-id',String(input.commentId)]:[]),...(input.page!==undefined?['--page',String(input.page)]:[]),'--confirm'];
    // Never set process.env.PAB_GITHUB_TOKEN or print child stdout/stderr raw.
    // Give only the child its short-lived credential. Do not allow NODE_OPTIONS
    // or NODE_PATH to inject arbitrary preload code into that child.
    const env={...process.env};
    for(const k of Object.keys(env))if(['node_options','node_path','pab_github_token'].includes(k.toLowerCase()))delete env[k];
    env.PAB_GITHUB_TOKEN=token;
    let child:ChildResult;
    try{child=runChild(args,env);}finally{delete env.PAB_GITHUB_TOKEN;}
    if(child.status!==0||child.error){
      if(input.operation==='discover'&&!child.error&&safeChildDiscoveryTransient(child.stderr))throw new ChildDiscoveryTransient();
      throw (!child.error?safeChildHttpDiagnostic(child.stderr):undefined)??new Error('relay_child_refused_or_indeterminate');
    }
    result=validChildOutput(child.stdout,input.operation);
    if(input.commentId!==undefined)invariant(result.commentId===input.commentId,'invalid_child_receipt');
  }catch(e){failure=e;}
  finally{
    if(revocationCandidate){
      try{await github(client,'/installation/token',revocationCandidate,'DELETE');revoked=true;}catch{/* expires soon; do not retry blindly or log token */}
      revocationCandidate=undefined;
    }
    token=undefined;
    jwt='';
  }
  if(failure instanceof ChildHttpDiagnostic)throw new ChildHttpDiagnostic(failure.stage,failure.code,revoked);
  if(failure instanceof ChildDiscoveryTransient&&revoked)throw new Error('relay_discovery_transient_token_revoked');
  if(failure)throw new Error('app_token_or_relay_failed'+(revoked?'_token_revoked':'_check_token_expiry'));
  invariant(result,'missing_relay_result');
  return {...result,tokenRevocation:revoked?'revoked':'unconfirmed_expires_automatically'};
}
function parseArgs(argv:string[]):Input{
  const operation=argv[0] as Input['operation'];
  invariant(['export','import','adopt-export','adopt-import','discover'].includes(operation),'invalid_operation');
  const v:Record<string,string>={};let confirm=false;
  for(let i=1;i<argv.length;i++){
    const k=argv[i];if(k==='--confirm'&&!confirm){confirm=true;continue;}
    invariant(['--root','--config','--app-id','--installation-id','--pem','--seq','--comment-id','--page'].includes(k)&&!(k in v)&&argv[i+1]&&!argv[i+1].startsWith('--'),'invalid_option');
    v[k]=argv[++i];
  }
  invariant(confirm&&v['--root']&&v['--config']&&v['--pem']&&positive(Number(v['--app-id']))&&positive(Number(v['--installation-id']))&&positive(Number(v['--seq'])),'missing_required_option');
  return {root:v['--root'],relayConfigPath:v['--config'],appId:Number(v['--app-id']),installationId:Number(v['--installation-id']),pemPath:v['--pem'],operation,seq:Number(v['--seq']),...(v['--comment-id']?{commentId:Number(v['--comment-id'])}:{}),...(v['--page']?{page:Number(v['--page'])}:{}),confirm};
}
if(require.main===module)Promise.resolve().then(()=>runAppRelay(parseArgs(process.argv.slice(2)))).then(result=>console.log(JSON.stringify(result))).catch(error=>{
  // Deliberately never echo errors from crypto, filesystem, HTTP, child, or
  // user-controlled fields. No private key, JWT or installation token output.
  const category=error instanceof ChildHttpDiagnostic?error.message:'refused or indeterminate';
  console.error('remote-relay-token: '+category+'; inspect existing local receipts and app/installation setup. Never retry uncertain side effects blindly.');
  process.exitCode=1;
});
