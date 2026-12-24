const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const test=require('node:test');
require('./helpers/require-fresh-dist')();
const {relayAssignmentDigest,relayConfigDigest,assertActivationGuard}=require('../dist/remote-relay');
const {dispatchRelay,planActivation,readActivationRouting,validateDispatchTask}=require('../dist/relay-dispatch');
const NOW=Date.parse('2026-12-24T19:00:00Z');
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const tag='PAB-REMOTE-TASK/1\n';
function fixture(t){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'relay-activation-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const root=path.join(temp,'project');fs.mkdirSync(root);
 const pemPath=path.join(temp,'fixture.pem');fs.writeFileSync(pemPath,'synthetic fixture ignored by injected wrapper');
 const manifestPath=path.join(temp,'activation.json'),common={schemaVersion:1,repo:'owner/private-relay',repoId:55,issue:2,issueId:77,workerId:11,workerLogin:'worker',operatorId:22,operatorLogin:'relay[bot]',tokenKind:'installation',seat:'duet',mailboxKind:'pull_request',pullRequestWrite:true};
 const configs={},senders=['dot','astra'].map(sender=>{
   const config={...common,bridge:'fixture-bridge-'+sender+'-01',recipient:sender};
   const configPath=path.join(temp,sender+'.json');fs.writeFileSync(configPath,JSON.stringify(config));configs[sender]=config;
   return {sender,configPath,configSha256:relayConfigDigest(config),policy:{
     contentCategories:['public-documentation','approved-nonsensitive-project'],workKinds:['task','handoff'],capabilities:sender==='dot'?['research','analysis']:['code-review','analysis']
   }};
 });
 const activation={schemaVersion:1,activationId:'fixture-activation-01',active:true,approvedAt:'2026-11-01T00:00:00Z',
    project:{id:'fixture-project',root,repo:common.repo,repoId:common.repoId,issue:common.issue,issueId:common.issueId,appId:5,installationId:8,pemPath,maxTaskBytes:8192,senders}};
 function save(){fs.writeFileSync(manifestPath,JSON.stringify(activation));return digest(fs.readFileSync(manifestPath));}
 const approvedDigest=save();
 function task(sender='dot',seq=7,overrides={},envelope={}){
   return {schema:1,seq,from:sender,to:'duet',kind:'task',read:false,createdAt:'2026-12-24T18:00:00Z',subject:'Review the public API docs',
     body:tag+JSON.stringify({schemaVersion:1,activationId:activation.activationId,contentCategory:'public-documentation',workKind:'task',capabilities:[sender==='dot'?'research':'code-review'],body:'Assess the referenced public documentation, no external mutation.',...envelope}),...overrides};
 }
 const state={messages:new Map([[7,task()],[9,task('astra',9)]]),calls:[],runs:[],onCall:undefined};
 const runtime={now:()=>NOW,call:async(opts,name,input)=>{
   assert.equal(opts.root,fs.realpathSync(root));assert.equal(opts.seat,'duet');assert.equal(name,'mailbox_inbox');assert.equal(input.all,false);
   state.calls.push(input);
   if(state.onCall)state.onCall();
   const next=[...state.messages.keys()].filter(seq=>seq>input.afterSeq).sort((a,b)=>a-b)[0];
   return {result:{messages:next===undefined?[]:[state.messages.get(next)],hasMore:false}};
 },run:async(input)=>{state.runs.push(input);return {status:input.operation==='export'?'exported':'imported',commentId:88};}};
 const req=(extra={})=>({manifestPath,activationSha256:approvedDigest,project:'fixture-project',sender:'dot',seq:7,operation:'export',confirm:true,...extra});
 return {root,temp,manifestPath,approvedDigest,activation,configs,state,runtime,task,req,save};
}

test('durable one-bus activation allows dynamic exact tasks and origin routing without repeat owner approval',async t=>{
 const f=fixture(t);
 const routing=readActivationRouting(f.manifestPath,f.approvedDigest,NOW);
 assert.equal(routing.root,fs.realpathSync(f.root));assert.equal(routing.remoteSeat,'duet');assert.deepEqual(routing.senders,['dot','astra']);
 const plan=planActivation(f.manifestPath,f.approvedDigest,NOW);
 assert.equal(plan.active,true);assert.ok(!JSON.stringify(plan).includes(f.root));assert.ok(!JSON.stringify(plan).includes('pem'));
 const expected=validateDispatchTask(f.manifestPath,f.approvedDigest,'fixture-project','dot',f.state.messages.get(7),NOW);
 const first=await dispatchRelay(f.req({expectedAssignmentSha256:expected.assignmentSha256}),f.runtime);
 assert.equal(first.from,'dot');assert.equal(first.seq,7);
 assert.equal(f.state.runs[0].expectedAssignmentSha256,relayAssignmentDigest(f.configs.dot,f.state.messages.get(7)));
 assert.equal(f.state.runs[0].expectedConfigSha256,relayConfigDigest(f.configs.dot));
 assert.equal(f.state.runs[0].activationGuard.sha256,f.approvedDigest);
 const later=f.task('astra',9);f.state.messages.set(9,later);
 const second=await dispatchRelay(f.req({sender:'astra',seq:9,operation:'import',commentId:88}),f.runtime);
 assert.equal(second.from,'astra');assert.equal(f.state.runs[1].expectedConfigSha256,relayConfigDigest(f.configs.astra));assert.equal(f.state.runs[1].commentId,88);
 assert.equal(f.state.runs[1].root,fs.realpathSync(f.root));
 assert.equal(f.state.calls.length,2);assert.equal(f.state.runs.length,2);
});
test('pause, changed activation digest, and optional expiry stop before mailbox or wrapper; no default expiry',async t=>{
 const f=fixture(t);
 f.activation.active=false;const paused=f.save();
 await assert.rejects(dispatchRelay(f.req(),f.runtime),/activation_digest_mismatch/);
 await assert.rejects(dispatchRelay(f.req({activationSha256:paused}),f.runtime),/activation_disabled_expired/);
 f.activation.active=true;f.activation.expiresAt='2026-12-01T00:00:00Z';const expired=f.save();
 await assert.rejects(dispatchRelay(f.req({activationSha256:expired}),f.runtime),/activation_disabled_expired/);
 f.activation.expiresAt='2027-01-01T00:00:00Z';const active=f.save();
 assert.equal((await dispatchRelay(f.req({activationSha256:active}),f.runtime)).status,'exported');
 assert.equal(f.state.calls.length,1);assert.equal(f.state.runs.length,1);
});
test('unauthorized identity, project, no operator confirmation, config change, and second bus blocked',async t=>{
 const f=fixture(t);
 await assert.rejects(dispatchRelay(f.req({sender:'outsider'}),f.runtime),/dispatch_not_in_approved_bus_scope/);
 await assert.rejects(dispatchRelay(f.req({project:'another-project'}),f.runtime),/dispatch_not_in_approved_bus_scope/);
 await assert.rejects(dispatchRelay(f.req({confirm:false}),f.runtime),/explicit_dispatch_confirmation_required/);
 const first=f.activation.project.senders[0],altered={...f.configs.dot,recipient:'astra'};
 fs.writeFileSync(first.configPath,JSON.stringify(altered));
 await assert.rejects(dispatchRelay(f.req(),f.runtime),/approved_config_digest_mismatch/);
 first.configSha256=relayConfigDigest(altered);const reread=f.save();
 await assert.rejects(dispatchRelay(f.req({activationSha256:reread}),f.runtime),/project_or_sender_config_mismatch/);
 f.activation.projects=[f.activation.project];const multi=f.save();
 await assert.rejects(dispatchRelay(f.req({activationSha256:multi}),f.runtime),/invalid_activation_manifest/);
 assert.equal(f.state.calls.length,0);assert.equal(f.state.runs.length,0);
});
test('explicit typed current remote task, category/kind/capability and decoded privacy gates',async t=>{
 const f=fixture(t);
 for(const [task,expected] of [
   [f.task('dot',7,{body:'ordinary private note'}),/not_explicit_remote_intent/],
   [f.task('astra',7),/assignment_not_current_or_not_permitted/],
   [f.task('dot',7,{to:'astra'}),/assignment_not_current_or_not_permitted/],
   [f.task('dot',7,{read:true}),/assignment_not_current_or_not_permitted/],
   [f.task('dot',7,{}, {activationId:'another-activation'}),/outside_approved_activation_policy/],
   [f.task('dot',7,{}, {contentCategory:'private-files'}),/outside_approved_activation_policy/],
   [f.task('dot',7,{}, {capabilities:['publish']}),/outside_approved_activation_policy/],
   [f.task('dot',7,{}, {workKind:'handoff'}),/outside_approved_activation_policy/],
   [f.task('dot',7,{}, {attachments:['private'] }),/outside_approved_activation_policy/],
   [f.task('dot',7,{}, {body:['file:','//','local','/private'].join('')}),/local_or_sensitive_reference_held/],
   [f.task('dot',7,{}, {body:'contact '+['reader','fixture.invalid'].join('@')}),/local_or_sensitive_reference_held/]
 ]){f.state.messages.set(7,task);await assert.rejects(dispatchRelay(f.req(),f.runtime),expected);}
 f.state.messages.delete(7);
 await assert.rejects(dispatchRelay(f.req(),f.runtime),/requested_assignment_not_current/);
 assert.equal(f.state.runs.length,0);
});
test('exact assignment digest pins controller selection and revocation race stops before fixed wrapper',async t=>{
 const f=fixture(t);
 const sha=validateDispatchTask(f.manifestPath,f.approvedDigest,'fixture-project','dot',f.state.messages.get(7),NOW).assignmentSha256;
 f.state.messages.set(7,f.task('dot',7,{}, {body:'Changed, still declared safe'}));
 await assert.rejects(dispatchRelay(f.req({expectedAssignmentSha256:sha}),f.runtime),/approved_assignment_digest_mismatch/);
 f.state.onCall=()=>{f.activation.active=false;f.save();};
 await assert.rejects(dispatchRelay(f.req(),f.runtime),/activation_digest_mismatch/);
 assert.equal(f.state.runs.length,0);
});
test('direct activation guard detects paused/changed file and validates active durable config',t=>{
 const f=fixture(t),guard={path:f.manifestPath,sha256:f.approvedDigest};
 assert.doesNotThrow(()=>assertActivationGuard(guard,NOW));
 f.activation.active=false;f.save();
 assert.throws(()=>assertActivationGuard(guard,NOW),/activation_changed_or_revoked/);
});

test('discover uses same live activation and task digest with bounded explicit continuation page',async t=>{
 const f=fixture(t);
 const route=readActivationRouting(f.manifestPath,f.approvedDigest,NOW);
 assert.equal(route.approvedAt,f.activation.approvedAt);assert.equal(route.repoId,55);assert.equal(route.issueId,77);
 const sha=validateDispatchTask(f.manifestPath,f.approvedDigest,'fixture-project','dot',f.state.messages.get(7),NOW).assignmentSha256;
 f.runtime.call=async()=>({result:{messages:[f.state.messages.get(7),f.state.messages.get(9)],hasMore:false}});
 f.runtime.run=async(input)=>{f.state.runs.push(input);return {status:'discovered',assignment:'a'.repeat(64),candidates:[],heldCommentIds:[],truncated:false};};
 const r=await dispatchRelay(f.req({operation:'discover',page:3,expectedAssignmentSha256:sha}),f.runtime);
 assert.equal(r.status,'discovered');assert.equal(f.state.runs[0].page,3);assert.equal(f.state.runs[0].expectedAssignmentSha256,sha);
 await assert.rejects(dispatchRelay(f.req({operation:'discover',page:1001}),f.runtime),/invalid_discovery_page/);
 await assert.rejects(dispatchRelay(f.req({operation:'discover',commentId:88}),f.runtime),/invalid_comment_id/);
 f.runtime.call=async()=>({result:{messages:[f.state.messages.get(7),f.state.messages.get(7)],hasMore:false}});
 await assert.rejects(dispatchRelay(f.req({operation:'discover'}),f.runtime),/requested_assignment_not_current/);
});
