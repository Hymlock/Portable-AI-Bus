/** One local owner-approved project activation; no GitHub calls or key reads. */
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {parseRelayConfig,relayConfigDigest,RelayConfig} from './remote-relay';
import {connectionStatus} from './remote-host-controller';
import {membershipFor} from './remote-host-cli';
import {readActivationRouting} from './relay-dispatch';
import {activateSharedResults} from './shared-relay-results';
import {callSeatTool} from './worker-client';
import {credentialWorkspaceKey} from './workspace-key';

type Row=Record<string,unknown>;
type Policy={contentCategories:string[];workKinds:string[];capabilities:string[]};
type ReadinessRow={capability:string;status:'standing-confirmed'|'limited';reason?:string};
type Spec={schemaVersion:1;projectId:string;root:string;rosterSeat:string;templatePath:string;templateSha256?:string;outputDirectory:string;appId:number;installationId:number;pemPath:string;maxTaskBytes:number;policy:Policy;expiresAt?:string;providerId?:string;branchCodeRequest?:{repo:string;repoId:number;branch:string};providerReadiness?:unknown};
type Runtime={call?:typeof callSeatTool;now?:()=>number;assertPrivate?:(directory:string)=>void};
const MAX_SPEC=128*1024, MAX_SENDERS=64;
const categories=new Set(['public-documentation','public-source-code','approved-nonsensitive-project']);
const kinds=new Set(['task','handoff']);
const limitationReasons=new Set(['mandatory-action-approval','standing-control-unavailable','provider-unsupported']);
const capabilities=new Set(['research','analysis','code-review','code-suggestions','planning','documentation','design','test-planning','audit','project-coordination']);
const object=(x:unknown):Row|undefined=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:undefined;
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const seat=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_.-]{1,64}$/.test(x);
const projectId=(x:unknown):x is string=>typeof x==='string'&&/^[a-z0-9_-]{1,64}$/.test(x);
const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
function need(x:unknown,code:string):asserts x{if(!x)throw new Error(code);}
function exact(o:Row,keys:string[]){return Object.keys(o).sort().join('|')===keys.slice().sort().join('|');}
function abs(x:unknown):x is string{return typeof x==='string'&&x.length<=2048&&path.isAbsolute(x)&&!/[\u0000-\u001f]/.test(x);}
function same(a:string,b:string){return path.relative(a,b)==='';}
function within(parent:string,child:string){const r=path.relative(parent,child);return r===''||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep));}
function missing(e:unknown){return(e as NodeJS.ErrnoException)?.code==='ENOENT';}
function exists(p:string){try{fs.lstatSync(p);return true;}catch(e){if(missing(e))return false;throw e;}}
function realDir(p:string){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink(),'activation_unsafe_directory');return fs.realpathSync.native(p);}
function realFile(p:string){const s=fs.lstatSync(p);need(s.isFile()&&!s.isSymbolicLink(),'activation_unsafe_file');return fs.realpathSync.native(p);}
function readJson(p:string,max=MAX_SPEC){
  const actual=realFile(p),fd=fs.openSync(actual,'r');try{
    const stat=fs.fstatSync(fd);need(stat.isFile()&&stat.size>0&&stat.size<=max,'activation_invalid_file_size');
    const b=Buffer.alloc(stat.size),n=fs.readSync(fd,b,0,b.length,0);need(n===b.length&&fs.fstatSync(fd).size===stat.size,'activation_file_changed');
    const value=object(JSON.parse(b.toString('utf8').replace(/^\uFEFF/,'')));need(value,'activation_invalid_json');
    return{actual,value,hash:hash(b)};
  }finally{fs.closeSync(fd);}
}
function instant(x:unknown){
  need(typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(x),'activation_invalid_expiry');
  const m=Date.parse(x);need(Number.isFinite(m)&&[x,x.replace('Z','.000Z')].includes(new Date(m).toISOString()),'activation_invalid_expiry');return m;
}
function setOf(x:unknown,allowed:Set<string>):x is string[]{return Array.isArray(x)&&x.length>0&&x.length<=allowed.size&&new Set(x).size===x.length&&x.every(v=>typeof v==='string'&&allowed.has(v));}
function parseSpec(value:unknown,now:number):Spec{
  const x=object(value);
  need(x&&exact(x,['schemaVersion','projectId','root','rosterSeat','templatePath',...(x.templateSha256===undefined?[]:['templateSha256']),'outputDirectory','appId','installationId','pemPath','maxTaskBytes','policy',...(x.expiresAt===undefined?[]:['expiresAt']),...(x.providerId===undefined?[]:['providerId']),...(x.branchCodeRequest===undefined?[]:['branchCodeRequest']),...(x.providerReadiness===undefined?[]:['providerReadiness'])])&&x.schemaVersion===1&&projectId(x.projectId)&&abs(x.root)&&seat(x.rosterSeat)&&abs(x.templatePath)&&(x.templateSha256===undefined||digest(x.templateSha256))&&abs(x.outputDirectory)&&positive(x.appId)&&positive(x.installationId)&&abs(x.pemPath)&&positive(x.maxTaskBytes)&&x.maxTaskBytes<=16*1024,'activation_invalid_spec');
  const p=object(x.policy);
  need(p&&exact(p,['contentCategories','workKinds','capabilities'])&&setOf(p.contentCategories,categories)&&setOf(p.workKinds,kinds)&&setOf(p.capabilities,capabilities),'activation_invalid_policy');
  need(x.expiresAt===undefined||instant(x.expiresAt)>now,'activation_expired');
  need(x.providerId===undefined||typeof x.providerId==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(x.providerId),'activation_invalid_provider_id');
  if(x.branchCodeRequest!==undefined){const b=object(x.branchCodeRequest);need(b&&exact(b,['repo','repoId','branch'])&&typeof b.repo==='string'&&/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(b.repo)&&!b.repo.endsWith('/.')&&!b.repo.endsWith('/..')&&positive(b.repoId)&&typeof b.branch==='string'&&/^[A-Za-z0-9][A-Za-z0-9._/-]{0,95}$/.test(b.branch)&&!b.branch.includes('..')&&!b.branch.includes('//')&&!b.branch.endsWith('/')&&!b.branch.endsWith('.lock')&&!/^(?:refs\/|main$|master$|trunk$|release(?:\/|$)|production$|stable$)/i.test(b.branch),'activation_invalid_branch_code_scope');}
  return x as unknown as Spec;
}
/** Check only directory ownership/ACL metadata, never credential contents. */
// Cold Windows PowerShell startup can exceed seven seconds on busy machines.
// Keep a finite deadline and never accept an incomplete ACL operation.
export function runAclHelper(executable:string,script:string,variable:string,directory:string,operation:string):string{
  const timeout=30_000;
  try{
    return execFileSync(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
      encoding:'utf8',windowsHide:true,timeout,maxBuffer:8192,
      env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:process.env.PATH,[variable]:directory}
    }).trim();
  }catch(error){
    // Never include the command, stderr, or the owner's directory in a receipt.
    const e=error as NodeJS.ErrnoException & {status?:number,signal?:string};
    const reason=e.code==='ETIMEDOUT'?'PowerShell timed out after '+timeout+' ms':
      e.code?'PowerShell '+e.code:e.signal?'PowerShell signal '+e.signal:'PowerShell exit '+(e.status??'unknown');
    throw new Error(operation+': '+reason);
  }
}

export function assertPrivateActivationDirectory(directory:string){
  const canonical=realDir(directory);
  if(process.platform==='win32'){
    // Windows chmod is not a DACL security boundary. Inspect real SID grants.
    const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const script=[
      "$ErrorActionPreference='Stop'",
      "$a=[System.IO.Directory]::GetAccessControl($env:PAB_ACTIVATION_ACL_PATH)",
      "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      "$owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value",
      "$allow=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object {$_.AccessControlType -eq 'Allow'}|ForEach-Object {$_.IdentityReference.Value})",
      "$ok=($owner -eq $me -or $owner -eq 'S-1-5-32-544') -and $allow.Count -gt 0 -and (@($allow|Where-Object {$_ -ne $me -and $_ -ne 'S-1-5-18' -and $_ -ne 'S-1-5-32-544'}).Count -eq 0)",
      "if($ok){'PRIVATE'}else{'NOTPRIVATE'}"
    ].join(';');
    const result=runAclHelper(powershell,script,'PAB_ACTIVATION_ACL_PATH',canonical,'activation_output_acl_unverified');
    need(result==='PRIVATE','activation_output_parent_not_private');
  }else{
    const s=fs.statSync(canonical);
    need(typeof process.getuid==='function'&&s.uid===process.getuid()&&(s.mode&0o077)===0,'activation_output_parent_not_private');
  }
}
/** The local operator attests to actual observed provider settings; this is not
 * a provider permission API or proof of provider behavior. Every requested
 * capability is individually classified, not a blanket standing approval. */
function providerPreflight(s:Spec,scopeSha256:string,now:number,template:RelayConfig){
  const requirements={ordinaryCapabilities:[...s.policy.capabilities].sort(),supportedOrdinaryCapabilities:[...capabilities].sort(),notRequested:[...capabilities].filter(c=>!s.policy.capabilities.includes(c)).sort(),contentCategories:s.policy.contentCategories,workKinds:s.policy.workKinds,transport:{repo:template.repo,repoId:template.repoId,issueId:template.issueId,mailboxKind:template.mailboxKind??'issue'},branchCode:s.branchCodeRequest===undefined?null:{repo:s.branchCodeRequest.repo,repoId:s.branchCodeRequest.repoId,branch:s.branchCodeRequest.branch,permission:'separate-provider-authorization-only',operatorMustObserveNonProtected:true},mandatoryProviderApprovalsRemain:true};
  const errors:string[]=[],confirmed:ReadinessRow[]=[],limited:ReadinessRow[]=[];
  let observedAt:string|null=null,branchCode:Row|null=null;
  if(!s.providerId)errors.push('provider_id_required');
  const v=object(s.providerReadiness);
  if(!v){errors.push('operator_observed_provider_readiness_required');}
  else{
    if(!exact(v,['schemaVersion','operatorObserved','observedAt','standingScopeSha256','capabilities','branchCode'])||v.schemaVersion!==1||v.operatorObserved!==true)errors.push('provider_readiness_exact_operator_attestation_required');
    if(v.standingScopeSha256!==scopeSha256)errors.push('provider_readiness_scope_mismatch');
    try{if(instant(v.observedAt)>now)throw Error();observedAt=v.observedAt as string;}catch{errors.push('provider_readiness_observation_time_invalid');}
    const rows=Array.isArray(v.capabilities)?v.capabilities:[];const seen=new Set<string>();
    if(!Array.isArray(v.capabilities)||rows.length!==s.policy.capabilities.length)errors.push('provider_readiness_capability_coverage_incomplete');
    for(const item of rows){const r=object(item);if(!r||typeof r.capability!=='string'||!s.policy.capabilities.includes(r.capability)||seen.has(r.capability)){errors.push('provider_readiness_capability_mismatch');continue;}seen.add(r.capability);
      if(r.status==='standing-confirmed'&&exact(r,['capability','status']))confirmed.push({capability:r.capability,status:'standing-confirmed'});
      else if(r.status==='limited'&&exact(r,['capability','status','reason'])&&typeof r.reason==='string'&&limitationReasons.has(r.reason))limited.push({capability:r.capability,status:'limited',reason:r.reason});
      else errors.push('provider_readiness_capability_status_invalid');
    }
    if(seen.size!==s.policy.capabilities.length)errors.push('provider_readiness_capability_coverage_incomplete');
    const b=object(v.branchCode);
    if(s.branchCodeRequest===undefined){if(v.branchCode!==null)errors.push('provider_branch_code_not_requested');}
    else if(b&&b.status==='standing-confirmed'&&b.operatorObservedNonProtected===true&&exact(b,['status','operatorObservedNonProtected']))branchCode={status:'standing-confirmed',operatorObservedNonProtected:true};
    else if(b&&b.status==='limited'&&b.operatorObservedNonProtected===true&&exact(b,['status','reason','operatorObservedNonProtected'])&&typeof b.reason==='string'&&limitationReasons.has(b.reason))branchCode={status:'limited',reason:b.reason,operatorObservedNonProtected:true};
    else errors.push('provider_branch_code_readiness_required');
  }
  const complete=errors.length===0;
  return{status:complete?(limited.length>0||branchCode?.status==='limited'?'ready-with-provider-limitations':'ready-standing-observed'):'incomplete',complete,standingScopeSha256:scopeSha256,providerId:s.providerId??null,observedAt,requirements,confirmed,limited,branchCode,errors:[...new Set(errors)],
    unattendedOrdinary:{standingObserved:confirmed.map(x=>x.capability),notAssured:limited.map(x=>x.capability),guaranteed:false},
    operatorAction:'Review this exact scope. Configure only supported standing provider rules and observe their actual saved status. Record every requested capability or its provider limitation, then re-plan and confirm the final preview digest. Do not grant new access automatically or suppress mandatory action-specific approvals.',
    sampleProviderRule:'Allow ordinary '+requirements.ordinaryCapabilities.join(', ')+' for authorized tasks in the dedicated private '+requirements.transport.mailboxKind+' '+template.repo+' #'+template.issue+' only, for work kinds '+requirements.workKinds.join(', ')+'. Use only categories '+requirements.contentCategories.join(', ')+' and return findings there. Reading public web pages and public repositories for these tasks is allowed; changing anything in them is not. No secret access, unrelated private repositories, external correspondence, payments, publishing, main-branch changes or permission expansion. Ask only when mandatory provider approval, access outside scope or consequential actions require it.',
    sampleBranchRule:s.branchCodeRequest===undefined?null:'If separately supported and approved by the provider, authorize code edits only on '+s.branchCodeRequest.repo+' branch '+s.branchCodeRequest.branch+'. No merge, release, protected/default branch edits, access expansion or use of credentials. This is not a bus write capability; mandatory action-specific approvals still apply.'};
}
async function inspect(specPath:string,runtime:Runtime){
  const now=(runtime.now??Date.now)(),read=readJson(specPath),s=parseSpec(read.value,now);
  const root=realDir(s.root),rootKey=credentialWorkspaceKey(root);
  const templatePath=realFile(s.templatePath),pemPath=realFile(s.pemPath);
  need(!within(root,templatePath)&&!within(root,pemPath)&&!within(root,read.actual),'activation_private_inputs_must_be_outside_project');
  need(!same(templatePath,pemPath),'activation_template_key_overlap');
  const template=parseRelayConfig(readJson(templatePath,8192).value);
  s.templateSha256??=relayConfigDigest(template);
  need(relayConfigDigest(template)===s.templateSha256&&template.tokenKind==='installation','activation_template_digest_or_token_kind');
  need(template.mailboxKind!=='pull_request'||template.pullRequestWrite===true,'activation_pr_write_not_approved');
  if(s.branchCodeRequest)need(s.branchCodeRequest.repo.toLowerCase()!==template.repo.toLowerCase()&&s.branchCodeRequest.repoId!==template.repoId,'activation_code_repo_must_differ_from_relay');
  const parent=realDir(path.dirname(path.resolve(s.outputDirectory))),leaf=path.basename(path.resolve(s.outputDirectory));
  need(leaf!==''&&leaf!=='.'&&leaf!=='..'&&!/[<>:"|?*]/.test(leaf),'activation_invalid_output_path');
  const output=path.join(parent,leaf);
  need(!within(root,output)&&!within(output,root)&&!exists(output),'activation_output_must_be_new_outside_project');
  (runtime.assertPrivate??assertPrivateActivationDirectory)(parent);
  const status=object((await (runtime.call??callSeatTool)({root,seat:s.rosterSeat},'mailbox_status',{})).result);
  need(status&&status.halted===false&&Array.isArray(status.agents)&&status.agents.length>=2&&status.agents.length<=MAX_SENDERS+1&&status.agents.every(seat),'activation_roster_unavailable_or_halted');
  const roster=status.agents as string[];
  need(new Set(roster).size===roster.length&&new Set(roster.map(v=>v.toLowerCase())).size===roster.length&&roster.includes(template.seat)&&roster.includes(s.rosterSeat)&&roster.includes(template.recipient)&&s.rosterSeat!==template.seat,'activation_roster_routes_mismatch');
  const senders=roster.filter(v=>v!==template.seat).sort();
  const transport={repo:template.repo,repoId:template.repoId,issue:template.issue,issueId:template.issueId,mailboxKind:template.mailboxKind??'issue',workerLogin:template.workerLogin,workerId:template.workerId};
  const standingScopeSha256=hash(JSON.stringify({schemaVersion:1,project:s.projectId,rootKey,transport,remoteSeat:template.seat,rosterSeat:s.rosterSeat,senders,audience:'current-registered',policy:s.policy,maxTaskBytes:s.maxTaskBytes,expiresAt:s.expiresAt??null,templateSha256:s.templateSha256,appId:s.appId,installationId:s.installationId,providerId:s.providerId??null,branchCodeRequest:s.branchCodeRequest??null}));
  const readiness=providerPreflight(s,standingScopeSha256,now,template);
  const preview={schemaVersion:1,project:s.projectId,root,rootKey,transport,remoteSeat:template.seat,rosterSeat:s.rosterSeat,senders,audience:'current-registered',policy:s.policy,maxTaskBytes:s.maxTaskBytes,expiresAt:s.expiresAt??null,outputDirectory:output,specSha256:read.hash,providerPreflight:readiness};
  // Includes exact spec digest + current authenticated roster, no credential path/content.
  const previewSha256=hash(JSON.stringify(preview));
  return{s,root,rootKey,output,parent,template,pemPath,senders,preview,previewSha256,now};
}
export async function planRelayActivation(specPath:string,runtime:Runtime={}){
  const x=await inspect(specPath,runtime);
  return{status:'plan',templateSha256:x.s.templateSha256,...x.preview,previewSha256:x.previewSha256};
}
function writeNew(file:string,value:unknown){
  const data=JSON.stringify(value,null,2)+'\n',fd=fs.openSync(file,'wx',0o600);
  try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  return hash(data);
}
function boardPolicyPath(root:string){
  return path.join(root,'.ai-bus','runtime','shared-relay-results','policy.json');
}
function deactivateManifest(filePath:string,expected:string,action:'pause'|'revoke'|'activation-incomplete',check:(d:string)=>void){
  need(abs(filePath)&&digest(expected),'activation_pause_pin_required');
  const file=realFile(filePath),parent=realDir(path.dirname(file));
  need(path.basename(file)==='activation.json','activation_manifest_name_mismatch');
  check(parent);
  const lock=file+'.change-lock';
  const fd=fs.openSync(lock,'wx',0o600);
  try{
    fs.writeFileSync(fd,JSON.stringify({pid:process.pid,operation:action})+'\n');fs.fsyncSync(fd);
    const original=readJson(file);
    need(original.hash===expected,'activation_digest_mismatch');
    const m=original.value,p=object(m.project);
    need(exact(m,['schemaVersion','activationId','active','approvedAt','project',...(m.expiresAt===undefined?[]:['expiresAt'])])&&m.schemaVersion===1&&typeof m.activationId==='string'&&/^activation-[0-9a-f-]{36}$/.test(m.activationId)&&typeof m.active==='boolean'&&p&&abs(p.root)&&!within(realDir(p.root),file),'activation_invalid_generated_manifest');
    if(!m.active)return{status:'already-inactive',activationSha256:expected};
    const disabled={...m,active:false},tmp=path.join(parent,'activation.disabled-'+randomUUID()+'.tmp');
    const sha=writeNew(tmp,disabled);
    try{
      need(readJson(file).hash===expected,'activation_digest_mismatch');
      fs.renameSync(tmp,file);
    }finally{if(exists(tmp))fs.unlinkSync(tmp);}
    // No live copy of the old active manifest: preserve config files, receipts
    // and the previous digest, not a replayable active approval document.
    writeNew(path.join(parent,'activation-'+action+'-'+randomUUID()+'.json'),{schemaVersion:1,activationId:m.activationId,action,oldSha256:expected,activationSha256:sha,changedAt:new Date().toISOString()});
    return{status:'inactive',action,activationSha256:sha};
  }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
export function deactivateRelayActivation(manifestPath:string,expected:string,action:'pause'|'revoke',confirmed:boolean,runtime:Runtime={}){
  need(confirmed===true&&(action==='pause'||action==='revoke'),'activation_pause_confirmation_required');
  return deactivateManifest(manifestPath,expected,action,runtime.assertPrivate??assertPrivateActivationDirectory);
}
export async function activateRelayProject(specPath:string,confirmed:boolean,previewSha256?:string,runtime:Runtime={}){
  need(confirmed===true,'activation_confirmation_required');
  const x=await inspect(specPath,runtime);
  need(digest(previewSha256)&&previewSha256===x.previewSha256,'activation_preview_changed_or_missing');
  need(x.preview.providerPreflight.complete,'activation_provider_preflight_incomplete');
  // Refuse to create a competing activation, including one with an existing board.
  need(!exists(boardPolicyPath(x.root)),'activation_existing_project_policy');
  fs.mkdirSync(x.output,{mode:0o700});
  const created=realDir(x.output);need(same(created,x.output)&&belowParent(x.parent,created),'activation_output_path_changed');
  (runtime.assertPrivate??assertPrivateActivationDirectory)(created);
  const activationId='activation-'+randomUUID(),senders=[];
  const bridges=new Set<string>();
  for(const sender of x.senders){
    // A fresh bridge identity per sender prevents a second sender from adopting
    // the first sender's assignment, while all immutable transport pins remain identical.
    const bridge='bridge-'+randomUUID();need(!bridges.has(bridge),'activation_bridge_collision');bridges.add(bridge);
    const config:RelayConfig=parseRelayConfig({...x.template,bridge,recipient:sender});
    const configPath=path.join(created,'route-'+sender+'.json');
    writeNew(configPath,config);
    senders.push({sender,configPath,configSha256:relayConfigDigest(config),policy:x.s.policy});
  }
  const manifest={schemaVersion:1,activationId,active:true,approvedAt:new Date(x.now).toISOString(),...(x.s.expiresAt===undefined?{}:{expiresAt:x.s.expiresAt}),project:{id:x.s.projectId,root:x.root,repo:x.template.repo,repoId:x.template.repoId,issue:x.template.issue,issueId:x.template.issueId,appId:x.s.appId,installationId:x.s.installationId,pemPath:x.pemPath,maxTaskBytes:x.s.maxTaskBytes,senders}};
  const manifestPath=path.join(created,'activation.json'),activationSha256=writeNew(manifestPath,manifest);
  try{
    // Preserve the readiness attestation separately without changing the compatible manifest schema.
    writeNew(path.join(created,'provider-readiness.json'),{schemaVersion:1,activationId,activationSha256,previewSha256:x.previewSha256,providerPreflight:x.preview.providerPreflight});
    const routing=readActivationRouting(manifestPath,activationSha256,x.now);
    need(routing.activationId===activationId&&routing.remoteSeat===x.template.seat&&routing.senders.join('|')===x.senders.join('|')&&credentialWorkspaceKey(routing.root)===x.rootKey,'activation_generated_routing_mismatch');
    const board=await activateSharedResults(x.root,manifestPath,activationSha256,x.template.seat,true);
    need(board.status==='activated'||board.status==='already-activated','activation_board_incomplete');
    return{status:'activated',activationId,project:x.s.projectId,manifestPath,activationSha256,senders:x.senders,remoteSeat:x.template.seat,audience:'current-registered',expiresAt:x.s.expiresAt??null,providerPreflightStatus:x.preview.providerPreflight.status};
  }catch(err){
    // A partial activation is not advertised as active; disable exact generated
    // manifest while preserving route files and any board receipts for operator review.
    try{deactivateManifest(manifestPath,activationSha256,'activation-incomplete',runtime.assertPrivate??assertPrivateActivationDirectory);}
    catch{throw new Error('activation_indeterminate_manual_reconciliation_required');}
    throw new Error('activation_incomplete_manifest_disabled');
  }
}
function belowParent(parent:string,child:string){return within(parent,child)&&!same(parent,child);}
function options(args:string[],allowed:string[],flags:string[]=[]){
  const v:Record<string,string|boolean>={};
  for(let i=0;i<args.length;i++){
    const k=args[i];need(allowed.includes(k)&&!Object.hasOwn(v,k),'activation_cli_invalid_option');
    if(flags.includes(k)){v[k]=true;continue;}
    const value=args[++i];need(value&&!value.startsWith('--'),'activation_cli_missing_value');v[k]=value;
  }
  return v;
}
// The board keeps the original pin even after the manifest is disabled.
function boardActivation(directory:string){
  const root=realDir(path.resolve(directory)),board=boardPolicyPath(root);
  need(same(realFile(board),board),'activation_board_path_changed');
  const b=readJson(board).value;
  need(b.schemaVersion===1&&b.rootKey===credentialWorkspaceKey(root)&&abs(b.manifest)&&digest(b.activationSha256)&&seat(b.remoteSeat),'activation_board_invalid');
  const file=readJson(b.manifest),m=file.value,p=object(m.project);
  need(m.activationId===b.activationId&&typeof m.active==='boolean'&&p&&abs(p.root)&&same(root,realDir(p.root)),'activation_project_mismatch');
  const original=m.active?file.hash:hash(JSON.stringify({...m,active:true},null,2)+'\n');
  need(original===b.activationSha256,'activation_digest_mismatch');
  return {root,file,m,p,pin:original,seat:b.remoteSeat as string};
}
// Identify a generated route even if the caller copied or renamed the file.
// Only a missing board policy means a legacy project. Missing pinned files fail closed.
export function routeApproval(root:string,config:RelayConfig){
  if(!exists(boardPolicyPath(root)))return;
  const {file,p,pin}=boardActivation(root);
  need(Array.isArray(p.senders)&&p.senders.length,'activation_missing_senders');
  const digest=relayConfigDigest(config);
  for(const sender of p.senders){
    if(sender.configSha256===digest)return {path:file.actual,sha256:pin};
    const original=parseRelayConfig(readJson(sender.configPath,8192).value);
    need(relayConfigDigest(original)===sender.configSha256,'activation_route_changed');
    need(original.bridge!==config.bridge,'activation_route_changed');
  }
}
export function revokeByRoot(root:string,confirmed:boolean){
  need(confirmed,'activation_pause_confirmation_required');
  const {file}=boardActivation(root);
  return deactivateRelayActivation(file.actual,file.hash,'revoke',confirmed);
}
export function activationStatus(directory:string){
  const {root,file,m,p,pin,seat}=boardActivation(directory);
  need(Array.isArray(p.senders)&&p.senders.length,'activation_missing_senders');
  const route=p.senders[0],config=parseRelayConfig(readJson(route.configPath,8192).value);
  need(relayConfigDigest(config)===route.configSha256&&config.seat===seat,'activation_route_changed');
  const membership=membershipFor({root,remoteSeat:seat,activationId:String(m.activationId),approvedAt:String(m.approvedAt),
    project:String(p.id),repoId:Number(p.repoId),issueId:Number(p.issueId),senders:p.senders.map(r=>r.sender)},pin);
  const expired=typeof m.expiresAt==='string'&&Date.parse(m.expiresAt)<=Date.now();
  const active=m.active&&!expired;
  if(active)readActivationRouting(file.actual,pin);
  const stats=connectionStatus(membership);
  const connection=stats.connection==='running'?'running':stats.connection==='unknown'?'unknown':'not running';
  const message=active
    ? `Remote helper is authorized. Connection: ${connection}. Sent ${stats.sent}, waiting ${stats.waiting}, uncertain ${stats.uncertain}. GitHub App access not checked.`
    : `Local activation ended. Connection: ${connection}. Old tasks and copies may remain. Check GitHub and stop the helper there.`;
  return {message,status:active?'on':'ended',remoteSeat:seat,approvedAt:m.approvedAt,expiresAt:m.expiresAt??null,
    ...stats,mayReceive:active?route.policy:null,
    privatePage:'https://github.com/'+config.repo+(config.mailboxKind==='pull_request'?'/pull/':'/issues/')+config.issue,
    githubApp:'Not checked. Check GitHub Settings, Applications, Installed GitHub Apps.'};
}
async function cli(){
  const [operation,...args]=process.argv.slice(2);let result:unknown;
  if(operation==='plan'||operation==='activate'){
    const v=options(args,operation==='plan'?['--spec']:['--spec','--preview-sha256','--confirm'],['--confirm']);
    need(typeof v['--spec']==='string','activation_cli_spec_required');
    result=operation==='plan'?await planRelayActivation(v['--spec']):await activateRelayProject(v['--spec'],v['--confirm']===true,typeof v['--preview-sha256']==='string'?v['--preview-sha256']:undefined);
  }else if(operation==='status'||(operation==='revoke'&&args.includes('--root'))){
    const v=options(args,operation==='status'?['--root']:['--root','--confirm'],['--confirm']);
    need(typeof v['--root']==='string','activation_root_required');
    if(operation==='revoke')result=revokeByRoot(v['--root'],v['--confirm']===true);
    else try{result=activationStatus(v['--root']);}catch{
      process.exitCode=1;
      result={status:'unknown',message:"I couldn't verify this activation. Nothing was sent or changed. Check the project's saved approval and connection before continuing."};
    }
  }else if(operation==='pause'||operation==='revoke'){
    const v=options(args,['--manifest','--activation-sha256','--confirm'],['--confirm']);
    need(typeof v['--manifest']==='string'&&typeof v['--activation-sha256']==='string','activation_cli_manifest_and_pin_required');
    result=deactivateRelayActivation(v['--manifest'],v['--activation-sha256'],operation,v['--confirm']===true);
  }else throw new Error('relay-activate.js plan|activate --spec <file>; status --root .; revoke --root . --confirm; pause|revoke --manifest <file> --activation-sha256 <sha> --confirm');
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
if(require.main===module)cli().catch((e:unknown)=>{process.stderr.write((e instanceof Error&&/^[a-z][a-z0-9_]+$/.test(e.message)?e.message:'activation_could_not_be_verified')+'\n');process.exitCode=1;});
