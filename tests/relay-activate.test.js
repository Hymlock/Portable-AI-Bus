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
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'relay-activate-fixture-')),root=path.join(temp,'project'),privateDir=path.join(temp,'private'),credentials=path.join(temp,'credentials');
  let server;
  t.after(async()=>{if(server)await server.stop();if(fs.existsSync(temp))fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:50});});
  fs.mkdirSync(root);fs.mkdirSync(privateDir,{mode:0o700});setPrivate(privateDir);
  const templatePath=path.join(privateDir,'pin.json'),pemPath=path.join(privateDir,'empty-placeholder.pem'),specPath=path.join(privateDir,'spec.json');
  const template={schemaVersion:1,bridge:'existing-verified-bridge',repo:'owner/private-fixture',repoId:12,issue:7,issueId:34,workerId:56,workerLogin:'remote-worker',operatorId:78,operatorLogin:'local-operator',tokenKind:'installation',seat:'duet',recipient:'dot'};
  fs.writeFileSync(templatePath,JSON.stringify(template));fs.writeFileSync(pemPath,''); // proves no key contents needed
  const spec={schemaVersion:1,projectId:'fictional-project',root,rosterSeat:'dot',templatePath,templateSha256:relayConfigDigest(template),outputDirectory:path.join(privateDir,'activation'),appId:91,installationId:92,pemPath,maxTaskBytes:16000,policy:{contentCategories:['approved-nonsensitive-project'],workKinds:['task','handoff'],capabilities:['analysis','audit']}};
  const update=()=>fs.writeFileSync(specPath,JSON.stringify(spec));update();
  server=new HarnessServer(root,{credentialsDir:credentials});await server.mailbox.ensureInitialized(['dot','duet','astra','claud']);await server.start(0);
  const calls=[];
  const runtime={call:(options,name,input,id)=>{calls.push({root:options.root,seat:options.seat,name});return callSeatTool({...options,credentialsDir:credentials},name,input,id);}};
  return{temp,root,privateDir,spec,specPath,template,templatePath,pemPath,server,runtime,calls,update,plan:()=>planRelayActivation(specPath,runtime),activate:(sha)=>activateRelayProject(specPath,true,sha,runtime)};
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
  const result=await f.activate(plan.previewSha256);
  assert.equal(result.status,'activated');assert.equal(result.audience,'current-registered');assert.equal(hash(fs.readFileSync(result.manifestPath)),result.activationSha256);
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
  await assert.rejects(f.activate(),/existing_project_policy/);
  assert.ok(fs.existsSync(originalPath));assert.equal(fs.existsSync(f.spec.outputDirectory),false);
});
test('optional preview pin refuses changed roster with zero activation output; new plan includes newly authorized seat',async t=>{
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
  const r=await f.activate();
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
