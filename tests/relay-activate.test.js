const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const test=require('node:test');
require('./helpers/require-fresh-dist')();
const {HarnessServer}=require('../dist/harness');
const {callSeatTool}=require('../dist/worker-client');
const {relayConfigDigest,parseRelayConfig}=require('../dist/remote-relay');
const {readActivationRouting}=require('../dist/relay-dispatch');
const {listSharedResults}=require('../dist/shared-relay-results');
const {planRelayActivation,activateRelayProject,deactivateRelayActivation,assertPrivateActivationDirectory}=require('../dist/relay-activate');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const now=Date.now();
function setPrivate(dir){
  if(process.platform!=='win32'){fs.chmodSync(dir,0o700);return;}
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const code=[
    "$ErrorActionPreference='Stop'",
    "$p=$env:PAB_TEST_DIR",
    "$a=[System.IO.Directory]::GetAccessControl($p)",
    "$a.SetAccessRuleProtection($true,$false)",
    "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$r=New-Object Security.AccessControl.FileSystemAccessRule($me,'FullControl','ContainerInherit, ObjectInherit','None','Allow')",
    "$a.SetAccessRule($r)",
    "[System.IO.Directory]::SetAccessControl($p,$a)"
  ].join(';');
  execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',code],{env:{...process.env,PAB_TEST_DIR:dir},windowsHide:true,timeout:8000,stdio:'pipe'});
}
async function fixture(t){
  const temp=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'relay-activate-fixture-'))),root=path.join(temp,'project'),privateDir=path.join(temp,'private'),credentials=path.join(temp,'credentials');
  let server;
  t.after(async()=>{if(server)await server.stop();if(fs.existsSync(temp))fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:50});});
  fs.mkdirSync(root);fs.mkdirSync(privateDir,{mode:0o700});setPrivate(privateDir);
  const templatePath=path.join(privateDir,'pin.json'),pemPath=path.join(privateDir,'empty-placeholder.pem'),specPath=path.join(privateDir,'spec.json');
  const template={schemaVersion:1,bridge:'existing-verified-bridge',repo:'owner/private-fixture',repoId:12,issue:7,issueId:34,workerId:56,workerLogin:'remote-worker',operatorId:78,operatorLogin:'local-operator',tokenKind:'installation',seat:'duet',recipient:'dot'};
  fs.writeFileSync(templatePath,JSON.stringify(template));fs.writeFileSync(pemPath,''); // proves no key contents needed
  const spec={schemaVersion:1,projectId:'fictional-project',providerId:'fixture-provider',root,rosterSeat:'dot',templatePath,templateSha256:relayConfigDigest(template),outputDirectory:path.join(privateDir,'activation'),appId:91,installationId:92,pemPath,maxTaskBytes:16000,policy:{contentCategories:['approved-nonsensitive-project'],workKinds:['task','handoff'],capabilities:['analysis','audit']}};
  const update=()=>fs.writeFileSync(specPath,JSON.stringify(spec));update();
  server=new HarnessServer(root,{credentialsDir:credentials});await server.mailbox.ensureInitialized(['dot','duet','astra','claud']);await server.start(0);
  const calls=[];
  const runtime={call:(options,name,input,id)=>{calls.push({root:options.root,seat:options.seat,name});return callSeatTool({...options,credentialsDir:credentials},name,input,id);}};
  async function ready(plan,capabilities=spec.policy.capabilities.map(capability=>({capability,status:'standing-confirmed'})),branchCode=null){
    spec.providerReadiness={schemaVersion:1,operatorObserved:true,observedAt:new Date().toISOString(),standingScopeSha256:plan.providerPreflight.standingScopeSha256,capabilities:structuredClone(capabilities),branchCode};update();return planRelayActivation(specPath,runtime);
  }
  return{temp,root,privateDir,spec,specPath,template,templatePath,pemPath,server,runtime,calls,update,ready,plan:()=>planRelayActivation(specPath,runtime),activate:(sha)=>activateRelayProject(specPath,true,sha,runtime)};
}
test('real authenticated roster; plan reads only; activation derives all three local routes and one shared board',async t=>{
  const f=await fixture(t);
  assertPrivateActivationDirectory(f.privateDir);
  const before=await f.server.mailbox.snapshot();
  const plan=await f.plan();
  assert.deepEqual(plan.senders,['astra','claud','dot']);
  assert.equal(plan.remoteSeat,'duet');assert.equal(plan.expiresAt,null);
  assert.equal(plan.transport.repo,f.template.repo);
  assert.equal(JSON.stringify(plan).includes('empty-placeholder.pem'),false);
  assert.equal(fs.existsSync(f.spec.outputDirectory),false);
  assert.equal(fs.existsSync(path.join(f.root,'.ai-bus','runtime','shared-relay-results')),false);
  assert.deepEqual(await f.server.mailbox.snapshot(),before);
  assert.deepEqual(f.calls,[{root:f.root,seat:'dot',name:'mailbox_status'}]);
  await assert.rejects(activateRelayProject(f.specPath,false,plan.previewSha256,f.runtime),/confirmation_required/);
  assert.equal(plan.providerPreflight.complete,false);
  await assert.rejects(f.activate(plan.previewSha256),/provider_preflight_incomplete/);
  const approved=await f.ready(plan);assert.equal(approved.providerPreflight.status,'ready-standing-observed');
  await assert.rejects(f.activate(),/preview_changed_or_missing/);
  const result=await f.activate(approved.previewSha256);
  assert.equal(result.status,'activated');assert.equal(result.audience,'current-registered');assert.equal(hash(fs.readFileSync(result.manifestPath)),result.activationSha256);
  const readiness=JSON.parse(fs.readFileSync(path.join(f.spec.outputDirectory,'provider-readiness.json'),'utf8'));
  assert.equal(readiness.activationSha256,result.activationSha256);assert.equal(readiness.providerPreflight.status,'ready-standing-observed');
  const manifest=JSON.parse(fs.readFileSync(result.manifestPath,'utf8'));
  assert.equal(manifest.active,true);assert.equal('expiresAt' in manifest,false);
  const routes=manifest.project.senders;
  assert.equal(routes.length,3);
  const parsed=routes.map(r=>{const x=parseRelayConfig(JSON.parse(fs.readFileSync(r.configPath,'utf8')));assert.equal(x.recipient,r.sender);assert.equal(relayConfigDigest(x),r.configSha256);assert.equal(x.seat,'duet');assert.equal(x.repoId,f.template.repoId);return x;});
  assert.equal(new Set(parsed.map(x=>x.bridge)).size,3);assert.ok(parsed.every(x=>x.bridge!==f.template.bridge));
  assert.deepEqual(readActivationRouting(result.manifestPath,result.activationSha256).senders,['astra','claud','dot']);
  assert.deepEqual(await listSharedResults(f.root,{kind:'seat',id:'astra'}),{records:[],unavailable:[],unclassifiedUnavailable:0,hasMore:false,nextAfterCommentId:0});
  assert.deepEqual(await f.server.mailbox.snapshot(),before);
  const originalPath=f.spec.outputDirectory;
  await assert.rejects(f.activate(),/new_outside_project/);
  f.spec.outputDirectory=path.join(f.privateDir,'second-activation');f.update();
  const second=await f.ready(await f.plan());await assert.rejects(f.activate(second.previewSha256),/existing_project_policy/);
  assert.ok(fs.existsSync(originalPath));assert.equal(fs.existsSync(f.spec.outputDirectory),false);
});
test('required preview pin refuses changed roster with zero activation output; new plan includes newly authorized seat',async t=>{
  const f=await fixture(t),plan=await f.plan();
  await f.server.mailbox.registerAgents(['extra']);
  await assert.rejects(f.activate(plan.previewSha256),/preview_changed/);
  assert.equal(fs.existsSync(f.spec.outputDirectory),false);
  const revised=await f.plan();
  assert.deepEqual(revised.senders,['astra','claud','dot','extra']);
});
test('outside root, template pin, exact scope and expiry validation refuse before write',async t=>{
  const f=await fixture(t);
  const out=f.spec.outputDirectory;
  f.spec.outputDirectory=path.join(f.root,'invalid');f.update();
  await assert.rejects(f.plan(),/outside_project/);assert.equal(fs.existsSync(f.spec.outputDirectory),false);
  f.spec.outputDirectory=out;
  f.spec.templateSha256='0'.repeat(64);f.update();
  await assert.rejects(f.plan(),/template_digest/);
  f.spec.templateSha256=relayConfigDigest(f.template);
  f.spec.policy.capabilities.push('execute-shell');f.update();
  await assert.rejects(f.plan(),/invalid_policy/);
  f.spec.policy.capabilities.pop();
  f.spec.expiresAt='2000-01-01T00:00:00Z';f.update();
  await assert.rejects(f.plan(),/expired/);
  assert.equal(fs.existsSync(out),false);
});
test('pause verifies exact digest, keeps routes, denies board/dispatcher, records non-replayable receipt',async t=>{
  const f=await fixture(t);
  f.spec.expiresAt=new Date(Date.now()+3_600_000).toISOString();f.update();
  const ready=await f.ready(await f.plan());const r=await f.activate(ready.previewSha256);
  const manifest=JSON.parse(fs.readFileSync(r.manifestPath,'utf8'));
  const initialDigest=hash(fs.readFileSync(r.manifestPath));
  assert.equal(manifest.expiresAt,f.spec.expiresAt);
  assert.throws(()=>deactivateRelayActivation(r.manifestPath,'0'.repeat(64),'pause',true),/digest_mismatch/);
  assert.equal(hash(fs.readFileSync(r.manifestPath)),initialDigest);
  assert.throws(()=>deactivateRelayActivation(r.manifestPath,r.activationSha256,'revoke',false),/confirmation_required/);
  const result=deactivateRelayActivation(r.manifestPath,r.activationSha256,'pause',true);
  assert.equal(result.status,'inactive');
  assert.equal(hash(fs.readFileSync(r.manifestPath)),result.activationSha256);
  assert.equal(JSON.parse(fs.readFileSync(r.manifestPath,'utf8')).active,false);
  for(const route of manifest.project.senders)assert.ok(fs.existsSync(route.configPath));
  assert.throws(()=>readActivationRouting(r.manifestPath,r.activationSha256),/digest_mismatch/);
  assert.throws(()=>readActivationRouting(r.manifestPath,result.activationSha256),/disabled/);
  await assert.rejects(listSharedResults(f.root,{kind:'seat',id:'dot'}),/activation_changed_or_revoked/);
  const receipts=fs.readdirSync(f.spec.outputDirectory).filter(n=>n.startsWith('activation-pause-'));
  assert.equal(receipts.length,1);
  const receipt=JSON.parse(fs.readFileSync(path.join(f.spec.outputDirectory,receipts[0]),'utf8'));
  assert.equal(receipt.oldSha256,r.activationSha256);assert.equal(receipt.activationSha256,result.activationSha256);assert.equal('project' in receipt,false);
  assert.equal(deactivateRelayActivation(r.manifestPath,result.activationSha256,'revoke',true).status,'already-inactive');
});
test('missing remote seat and halted bus cannot manufacture sender routes',async t=>{
  const f=await fixture(t);
  await f.server.mailbox.ensureInitialized(['dot','astra','claud']);
  await assert.rejects(f.plan(),/roster_routes_mismatch/);
  await f.server.mailbox.registerAgents(['duet']);
  await f.server.mailbox.halt('fixture');
  await assert.rejects(f.plan(),/roster_unavailable_or_halted/);
  assert.equal(fs.existsSync(f.spec.outputDirectory),false);
});
test('private output parent guard refuses intentionally broad grants',async t=>{
  const f=await fixture(t),broad=path.join(f.privateDir,'broad');fs.mkdirSync(broad,{mode:0o700});
  if(process.platform==='win32'){
    const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const script="$ErrorActionPreference='Stop';$a=[System.IO.Directory]::GetAccessControl($env:PAB_TEST_DIR);$sid=New-Object Security.Principal.SecurityIdentifier('S-1-1-0');$r=New-Object Security.AccessControl.FileSystemAccessRule($sid,'ReadAndExecute','Allow');$a.AddAccessRule($r);[System.IO.Directory]::SetAccessControl($env:PAB_TEST_DIR,$a)";
    execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,PAB_TEST_DIR:broad},windowsHide:true,timeout:8000,stdio:'pipe'});
  }else fs.chmodSync(broad,0o755);
  f.spec.outputDirectory=path.join(broad,'activation');f.update();
  await assert.rejects(f.plan(),/parent_not_private/);
  assert.equal(fs.existsSync(f.spec.outputDirectory),false);
});

test('provider preflight covers every requested ordinary capability, binds exact scope, and records distinct branch limits',async t=>{
 const f=await fixture(t);f.spec.policy.capabilities=['research','analysis','audit','design','documentation','code-review','code-suggestions','planning','test-planning','project-coordination'];f.spec.branchCodeRequest={repo:'owner/code-fixture',repoId:987,branch:'feature/review-only'};f.update();
 const p=await f.plan();assert.equal(p.providerPreflight.requirements.ordinaryCapabilities.length,10);assert.equal(p.providerPreflight.requirements.notRequested.length,0);assert.equal(p.providerPreflight.requirements.branchCode.branch,'feature/review-only');assert.equal(p.providerPreflight.requirements.branchCode.repo,'owner/code-fixture');assert.equal(p.providerPreflight.requirements.branchCode.repoId,987);assert.match(p.providerPreflight.sampleBranchRule,/owner\/code-fixture/);
 assert.match(p.providerPreflight.sampleProviderRule,/dedicated private issue owner\/private-fixture #7/);assert.equal(p.providerPreflight.requirements.mandatoryProviderApprovalsRemain,true);
 let incomplete=await f.ready(p,[{capability:'research',status:'standing-confirmed'}]);assert.equal(incomplete.providerPreflight.complete,false);assert.ok(incomplete.providerPreflight.errors.includes('provider_readiness_capability_coverage_incomplete'));assert.ok(incomplete.providerPreflight.errors.includes('provider_branch_code_readiness_required'));
 await assert.rejects(f.activate(incomplete.previewSha256),/preflight_incomplete/);assert.equal(fs.existsSync(f.spec.outputDirectory),false);
 const rows=f.spec.policy.capabilities.map(capability=>capability==='design'?{capability,status:'limited',reason:'mandatory-action-approval'}:{capability,status:'standing-confirmed'});
 const limited=await f.ready(p,rows,{status:'limited',reason:'standing-control-unavailable',operatorObservedNonProtected:true});assert.equal(limited.providerPreflight.status,'ready-with-provider-limitations');assert.equal(limited.providerPreflight.limited[0].capability,'design');assert.deepEqual(limited.providerPreflight.unattendedOrdinary.notAssured,['design']);assert.equal(limited.providerPreflight.unattendedOrdinary.guaranteed,false);assert.equal(limited.providerPreflight.branchCode.reason,'standing-control-unavailable');
 f.spec.providerReadiness.capabilities[0].status='allow-everything';f.update();const bad=await f.plan();assert.equal(bad.providerPreflight.complete,false);await assert.rejects(f.activate(bad.previewSha256),/preflight_incomplete/);
 await f.ready(p,rows,{status:'limited',reason:'standing-control-unavailable',operatorObservedNonProtected:true});
 f.spec.branchCodeRequest.branch='feature/other';f.update();const mismatch=await f.plan();assert.ok(mismatch.providerPreflight.errors.includes('provider_readiness_scope_mismatch'));await assert.rejects(f.activate(mismatch.previewSha256),/preflight_incomplete/);
 const fresh=await f.ready(mismatch,rows,{status:'limited',reason:'standing-control-unavailable',operatorObservedNonProtected:true});
 const r=await f.activate(fresh.previewSha256);assert.equal(r.providerPreflightStatus,'ready-with-provider-limitations');const manifest=JSON.parse(fs.readFileSync(r.manifestPath,'utf8'));
 assert.equal('providerReadiness' in manifest,false);assert.equal('branchCodeRequest' in manifest,false);assert.equal(manifest.project.senders[0].policy.capabilities.includes('execute-shell'),false);assert.equal(hash(fs.readFileSync(r.manifestPath)),r.activationSha256);
});

test('unobserved readiness cannot be replaced by wildcard or old scope and prohibited branch is rejected',async t=>{
 const f=await fixture(t),p=await f.plan();const ready=await f.ready(p);assert.equal(ready.providerPreflight.complete,true);
 f.spec.providerReadiness.operatorObserved=false;f.update();let invalid=await f.plan();assert.ok(invalid.providerPreflight.errors.includes('provider_readiness_exact_operator_attestation_required'));
 f.spec.providerReadiness.operatorObserved=true;f.spec.providerReadiness.capabilities=[{capability:'*',status:'standing-confirmed'}];f.update();invalid=await f.plan();assert.equal(invalid.providerPreflight.complete,false);await assert.rejects(f.activate(invalid.previewSha256),/preflight_incomplete/);
 f.spec.branchCodeRequest={repo:'owner/code-fixture',repoId:987,branch:'main'};f.update();await assert.rejects(f.plan(),/invalid_branch_code_scope/);
 f.spec.branchCodeRequest={repo:f.template.repo.toUpperCase(),repoId:987,branch:'feature/fix'};f.update();await assert.rejects(f.plan(),/code_repo_must_differ/);
 f.spec.branchCodeRequest={repo:'owner/code-fixture',repoId:f.template.repoId,branch:'feature/fix'};f.update();await assert.rejects(f.plan(),/code_repo_must_differ/);
 f.spec.branchCodeRequest={repo:'owner/code-fixture',repoId:987,branch:'feature/fix'};f.update();const branchPlan=await f.plan();const missingProtection=await f.ready(branchPlan,undefined,{status:'standing-confirmed'});assert.equal(missingProtection.providerPreflight.complete,false);assert.ok(missingProtection.providerPreflight.errors.includes('provider_branch_code_readiness_required'));assert.equal(fs.existsSync(f.spec.outputDirectory),false);
});

test('remote helper lifecycle with local receipts and no provider',async t=>{
  const f=await fixture(t);
  delete f.spec.templateSha256;f.update();
  const plan=await f.plan();
  assert.equal(plan.templateSha256,relayConfigDigest(f.template));
  const r=await f.activate((await f.ready(plan)).previewSha256);
  const route=JSON.parse(fs.readFileSync(r.manifestPath)).project.senders[0].configPath;
  const cli=(...args)=>require('node:child_process').spawnSync(process.execPath,
    [require.resolve('../dist/relay-activate'),...args,'--root','.'],{cwd:f.root,encoding:'utf8'});
  const {runRemoteHost}=require('../dist/remote-host-cli');
  const {RemoteHostController}=require('../dist/remote-host-controller');
  const log=t.mock.method(console,'error',()=>{});
  await runRemoteHost(r,{controller:(m,a)=>({async run(){
    const host=new RemoteHostController(m,{membership:()=>m,now:Date.now,
      select:async seq=>({seq,id:'sample',sender:'dot',digest:'a'.repeat(64),createdAt:m.acceptedAt}),
      export:async()=> 'outstanding'});
    try{
      assert.equal(await host.onMailbox(1),'outstanding');
      const out=cli('status');assert.equal(out.status,0,out.stderr);
      const s=JSON.parse(out.stdout);
      assert.match(s.message,/authorized.*Sent 1, waiting 1/);assert.equal(s.status,'on');assert.equal(s.sent,1);assert.equal(s.waiting,1);
      assert.equal(s.connection,'running');assert.deepEqual(s.mayReceive,f.spec.policy);
      assert.match(s.privatePage,/issues\/7$/);assert.match(s.githubApp,/Not checked/);
      assert.ok(!out.stdout.includes(f.privateDir)&&!out.stdout.includes('.pem'));
      assert.notEqual(cli('revoke').status,0);
      assert.equal(cli('revoke','--confirm').status,0);
      assert.equal((await a.membership()).state,'paused');
    }finally{await host.close();}
  }})});
  assert.equal(log.mock.calls.at(-1).arguments[0],'Stopped, because the activation was ended.');
  const ended=JSON.parse(cli('status').stdout);
  assert.match(ended.message,/Local activation ended/);assert.equal(ended.status,'ended');assert.equal(ended.connection,'absent');assert.equal(ended.sent,1);
  const {runAppRelay}=require('../dist/remote-relay-token');
  await assert.rejects(runAppRelay({root:f.root,relayConfigPath:route,operation:'export',seq:1,appId:1,installationId:1,confirm:true}),/activation_guard_required/);
  const child=require('node:child_process').spawnSync(process.execPath,[require.resolve('../dist/remote-relay'),'export','--root',f.root,'--config',route,'--seq','1','--confirm'],{encoding:'utf8',env:{...process.env,PAB_GITHUB_TOKEN:''}});
  assert.match(child.stderr,/activation_guard_required/);
  const {requireRouteApproval}=require('../dist/remote-relay');
  assert.doesNotThrow(()=>requireRouteApproval(f.root,f.template));
  const copy=path.join(f.temp,'copied.json');
  fs.copyFileSync(route,copy);
  const config=JSON.parse(fs.readFileSync(copy));
  const direct=()=>runAppRelay({root:f.root,relayConfigPath:copy,operation:'export',seq:1,appId:1,installationId:1,confirm:true});
  await assert.rejects(direct(),/activation_guard_required/);
  assert.throws(()=>requireRouteApproval(f.root,{...config,issue:99}),/activation_route_changed/);
  assert.throws(()=>requireRouteApproval(f.root,config,{path:r.manifestPath,sha256:r.activationSha256}),/activation_changed_or_revoked/);
  fs.renameSync(r.manifestPath,r.manifestPath+'.moved');
  await assert.rejects(direct(),/ENOENT/);
  const unknown=cli('status');
  assert.equal(unknown.status,1);assert.match(JSON.parse(unknown.stdout).message,/Nothing was sent or changed/);
  assert.ok(!unknown.stdout.includes(f.privateDir));
  assert.doesNotThrow(()=>requireRouteApproval(f.privateDir,f.template));
});
