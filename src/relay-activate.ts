/** One local owner-approved project activation; no GitHub calls or key reads. */
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {parseRelayConfig,relayConfigDigest,RelayConfig} from './remote-relay';
import {readActivationRouting} from './relay-dispatch';
import {activateSharedResults} from './shared-relay-results';
import {callSeatTool} from './worker-client';
import {credentialWorkspaceKey} from './workspace-key';

type Row=Record<string,unknown>;
type Policy={contentCategories:string[];workKinds:string[];capabilities:string[]};
type Spec={schemaVersion:1;projectId:string;root:string;rosterSeat:string;templatePath:string;templateSha256:string;outputDirectory:string;appId:number;installationId:number;pemPath:string;maxTaskBytes:number;policy:Policy;expiresAt?:string};
type Runtime={call?:typeof callSeatTool;now?:()=>number;assertPrivate?:(directory:string)=>void};
const MAX_SPEC=128*1024, MAX_SENDERS=64;
const categories=new Set(['public-documentation','public-source-code','approved-nonsensitive-project']);
const kinds=new Set(['task','handoff']);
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
  need(x&&exact(x,['schemaVersion','projectId','root','rosterSeat','templatePath','templateSha256','outputDirectory','appId','installationId','pemPath','maxTaskBytes','policy',...(x.expiresAt===undefined?[]:['expiresAt'])])&&x.schemaVersion===1&&projectId(x.projectId)&&abs(x.root)&&seat(x.rosterSeat)&&abs(x.templatePath)&&digest(x.templateSha256)&&abs(x.outputDirectory)&&positive(x.appId)&&positive(x.installationId)&&abs(x.pemPath)&&positive(x.maxTaskBytes)&&x.maxTaskBytes<=16*1024,'activation_invalid_spec');
  const p=object(x.policy);
  need(p&&exact(p,['contentCategories','workKinds','capabilities'])&&setOf(p.contentCategories,categories)&&setOf(p.workKinds,kinds)&&setOf(p.capabilities,capabilities),'activation_invalid_policy');
  need(x.expiresAt===undefined||instant(x.expiresAt)>now,'activation_expired');
  return x as unknown as Spec;
}
/** Check only directory ownership/ACL metadata, never credential contents. */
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
    let result:string;try{result=execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,timeout:7000,maxBuffer:8192,env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:process.env.PATH,PAB_ACTIVATION_ACL_PATH:canonical}}).trim();}
    catch{throw new Error('activation_output_acl_unverified');}
    need(result==='PRIVATE','activation_output_parent_not_private');
  }else{
    const s=fs.statSync(canonical);
    need(typeof process.getuid==='function'&&s.uid===process.getuid()&&(s.mode&0o077)===0,'activation_output_parent_not_private');
  }
}
async function inspect(specPath:string,runtime:Runtime){
  const now=(runtime.now??Date.now)(),read=readJson(specPath),s=parseSpec(read.value,now);
  const root=realDir(s.root),rootKey=credentialWorkspaceKey(root);
  const templatePath=realFile(s.templatePath),pemPath=realFile(s.pemPath);
  need(!within(root,templatePath)&&!within(root,pemPath)&&!within(root,read.actual),'activation_private_inputs_must_be_outside_project');
  need(!same(templatePath,pemPath),'activation_template_key_overlap');
  const template=parseRelayConfig(readJson(templatePath,8192).value);
  need(relayConfigDigest(template)===s.templateSha256&&template.tokenKind==='installation','activation_template_digest_or_token_kind');
  need(template.mailboxKind!=='pull_request'||template.pullRequestWrite===true,'activation_pr_write_not_approved');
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
  const preview={schemaVersion:1,project:s.projectId,root,rootKey,transport:{repo:template.repo,repoId:template.repoId,issue:template.issue,issueId:template.issueId,mailboxKind:template.mailboxKind??'issue',workerLogin:template.workerLogin,workerId:template.workerId},remoteSeat:template.seat,rosterSeat:s.rosterSeat,senders,audience:'current-registered',policy:s.policy,maxTaskBytes:s.maxTaskBytes,expiresAt:s.expiresAt??null,outputDirectory:output,specSha256:read.hash};
  // Includes exact spec digest + current authenticated roster, no credential path/content.
  const previewSha256=hash(JSON.stringify(preview));
  return{s,root,rootKey,output,parent,template,pemPath,senders,preview,previewSha256,now};
}
export async function planRelayActivation(specPath:string,runtime:Runtime={}){
  const x=await inspect(specPath,runtime);
  return{status:'plan',...x.preview,previewSha256:x.previewSha256};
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
  if(previewSha256!==undefined)need(digest(previewSha256)&&previewSha256===x.previewSha256,'activation_preview_changed');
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
    const routing=readActivationRouting(manifestPath,activationSha256,x.now);
    need(routing.activationId===activationId&&routing.remoteSeat===x.template.seat&&routing.senders.join('|')===x.senders.join('|')&&credentialWorkspaceKey(routing.root)===x.rootKey,'activation_generated_routing_mismatch');
    const board=await activateSharedResults(x.root,manifestPath,activationSha256,x.template.seat,true);
    need(board.status==='activated'||board.status==='already-activated','activation_board_incomplete');
    return{status:'activated',activationId,project:x.s.projectId,manifestPath,activationSha256,senders:x.senders,remoteSeat:x.template.seat,audience:'current-registered',expiresAt:x.s.expiresAt??null};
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
async function cli(){
  const [operation,...args]=process.argv.slice(2);let result:unknown;
  if(operation==='plan'||operation==='activate'){
    const v=options(args,operation==='plan'?['--spec']:['--spec','--preview-sha256','--confirm'],['--confirm']);
    need(typeof v['--spec']==='string','activation_cli_spec_required');
    result=operation==='plan'?await planRelayActivation(v['--spec']):await activateRelayProject(v['--spec'],v['--confirm']===true,typeof v['--preview-sha256']==='string'?v['--preview-sha256']:undefined);
  }else if(operation==='pause'||operation==='revoke'){
    const v=options(args,['--manifest','--activation-sha256','--confirm'],['--confirm']);
    need(typeof v['--manifest']==='string'&&typeof v['--activation-sha256']==='string','activation_cli_manifest_and_pin_required');
    result=deactivateRelayActivation(v['--manifest'],v['--activation-sha256'],operation,v['--confirm']===true);
  }else throw new Error('relay-activate.js plan|activate --spec <file>; pause|revoke --manifest <file> --activation-sha256 <sha> --confirm');
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
if(require.main===module)cli().catch((e:unknown)=>{process.stderr.write((e instanceof Error?e.message:String(e))+'\n');process.exitCode=1;});
