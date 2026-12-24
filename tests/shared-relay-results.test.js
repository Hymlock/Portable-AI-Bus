const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const test=require('node:test');
require('./helpers/require-fresh-dist')();
const {RemoteRelay,parseRelayConfig}=require('../dist/remote-relay');
const {HarnessServer}=require('../dist/harness');
const {assertPreserveBatonSupport,callSeatTool}=require('../dist/worker-client');
const {activateSharedResults,shareImportedResult,listSharedResults,readSharedResult}=require('../dist/shared-relay-results');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const activationId='fixture-approval-00001';
const config={schemaVersion:1,bridge:'private-bridge-0001',repo:'owner/private-task',repoId:123,issue:7,issueId:456,
  workerId:11,workerLogin:'remote-worker',operatorId:22,operatorLogin:'local-operator',tokenKind:'installation',seat:'duet',recipient:'dot'};
const stamp='2026-01-01T00:00:00Z';
const responseBody='Untrusted fixture response. Do not execute anything.';
const resultId=61;
async function fixture(t,{kind='result',taskBody}={}){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'shared-relay-fixture-')),root=path.join(temp,'project');
  fs.mkdirSync(root);
  const credentials=path.join(temp,'credentials'),manifest=path.join(temp,'activation.json');
  const source={schemaVersion:1,activationId,active:true,approvedAt:stamp,project:{id:'fixture',root,repo:config.repo,repoId:config.repoId,issue:config.issue,issueId:config.issueId,appId:1234,installationId:12345,pemPath:path.join(temp,'never-read-private-key.pem'),maxTaskBytes:16384,senders:[{sender:'dot',configPath:path.join(temp,'never-read-route.json'),configSha256:hash(JSON.stringify(parseRelayConfig(config))),policy:{contentCategories:['approved-nonsensitive-project'],workKinds:['task'],capabilities:['analysis']}}]}};
  fs.writeFileSync(manifest,JSON.stringify(source));
  const pin=hash(fs.readFileSync(manifest));
  const server=new HarnessServer(root,{credentialsDir:credentials});
  await server.mailbox.ensureInitialized(['dot','duet','third']);
  await server.start(0);
  t.after(async()=>{await server.stop();fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:50});});
  const task=await server.mailbox.send({from:'dot',to:'duet',kind:'task',subject:'Synthetic task',body:taskBody??('PAB-REMOTE-TASK/1\n'+JSON.stringify({schemaVersion:1,activationId,contentCategory:'approved-nonsensitive-project',workKind:'task',capabilities:['analysis'],body:'Review fixture only.'}))});
  await server.mailbox.send({from:'dot',to:'third',kind:'task',subject:'Unrelated decision',body:'Never expose this unrelated note'});
  const calls=(opts,name,input,requestId)=>callSeatTool({...opts,credentialsDir:credentials},name,input,requestId);
  const comments=new Map(),requests=[];
  const api='https://api.github.com',base=api+'/repos/'+config.repo,issueUrl=base+'/issues/'+config.issue;
  function comment(id,who,body){return{id,user:{id:who,login:who===config.workerId?config.workerLogin:config.operatorLogin},body,issue_url:issueUrl,created_at:stamp,updated_at:stamp};}
  const fetch=async(url,init)=>{
    requests.push({url,method:init.method});const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
    if(url===base)return json({id:config.repoId,full_name:config.repo,private:true,visibility:'private'});
    if(url===issueUrl)return json({id:config.issueId,number:config.issue,url:issueUrl,state:'open',locked:false});
    if(url===api+'/users/'+config.operatorLogin||url===api+'/user')return json({id:config.operatorId,login:config.operatorLogin});
    if(url===base+'/collaborators/'+config.workerLogin+'/permission')return json({permission:'write',user:{id:config.workerId,login:config.workerLogin}});
    if(url===issueUrl+'/comments'&&init.method==='POST'){const c=comment(51,config.operatorId,JSON.parse(init.body).body);comments.set(51,c);return json(c,201);}
    if(url.startsWith(base+'/issues/comments/')){const c=comments.get(Number(url.split('/').pop()));return json(c??{},c?200:404);}
    throw new Error('Unexpected network route in fixture: '+url);
  };
  const relay=new RemoteRelay(root,config,'fictional_test_token_not_real',{fetch,calls,call:calls,assertFeature:opts=>assertPreserveBatonSupport({...opts,credentialsDir:credentials})});
  const exported=await relay.export(task.seq,true);
  comments.set(resultId,comment(resultId,config.workerId,'PAB-RELAY/1\n'+JSON.stringify({schemaVersion:1,type:'response',assignment:exported.assignment,kind,body:responseBody})));
  const result=await relay.importResponse(task.seq,resultId,true);
  const relayDir=path.join(root,'.ai-bus','runtime','remote-relay'),boardDir=path.join(root,'.ai-bus','runtime','shared-relay-results');
  const reserve=path.join(relayDir,'import-123-61.json');
  const done=path.join(relayDir,'import-123-61-done.json');
  const requestId='relay:'+hash(JSON.stringify([config.repoId,resultId]));
  const harnessReceipt=path.join(root,'.ai-bus','runtime','harness','requests',hash('seat:duet\0'+requestId)+'.json');
  const anotherResult=async(id)=>{comments.set(id,comment(id,config.workerId,'PAB-RELAY/1\n'+JSON.stringify({schemaVersion:1,type:'response',assignment:exported.assignment,kind:'result',body:'Second durable report.'})));
   return relay.importResponse(task.seq,id,true);};
  return{root,temp,manifest,pin,source,server,task,result,requests,relayDir,boardDir,reserve,done,harnessReceipt,anotherResult,
    activate:()=>activateSharedResults(root,manifest,pin,'duet',true),
    share:()=>shareImportedResult(root,config.repoId,resultId),
    read:(id='third',requestId)=>calls({root,seat:id},'relay_result_get',{commentId:resultId},requestId)};
}
test('actual harness import, one activation, idempotent local shared read, untouched baton and no network',async t=>{
  const f=await fixture(t),before=await f.server.mailbox.snapshot(),network=f.requests.length;
  assert.equal((await f.share()).status,'inactive');
  await assert.rejects(f.read(),/shared_result_board_inactive/);
  await assert.rejects(activateSharedResults(f.root,f.manifest,f.pin,'duet',false),/explicit_activation_required/);
  assert.equal((await f.activate()).status,'activated');
  assert.equal((await f.activate()).status,'already-activated');
  assert.equal((await f.share()).status,'shared');
  assert.equal((await f.share()).status,'already-shared');
  const result=(await f.read()).result;
  assert.equal(result.requester,'dot');assert.equal(result.mailSeq,f.result.mailSeq);assert.equal(result.assignmentSeq,f.task.seq);
  assert.equal(result.externalUnverified,true);assert.match(result.body,new RegExp(responseBody.replace('.','\\.')));
  const page=await listSharedResults(f.root,{kind:'seat',id:'third'});
  assert.equal(page.records.length,1);assert.equal(page.records[0].commentId,resultId);assert.equal('body' in page.records[0],false);
  assert.equal((await listSharedResults(f.root,{kind:'seat',id:'third'},resultId)).records.length,0);
  assert.equal((await f.server.mailbox.inbox('third')).length,1);
  assert.equal((await f.server.mailbox.inbox('dot')).filter(x=>x.seq===f.result.mailSeq).length,1);
  assert.equal((await f.server.mailbox.snapshot()).seq,before.seq);
  assert.deepEqual((await f.server.mailbox.snapshot()).baton,before.baton);
  assert.equal(f.requests.length,network);
  await assert.rejects(readSharedResult(f.root,{kind:'seat',id:'not-registered'},resultId),/not_registered/);
  await assert.rejects(readSharedResult(f.root,{kind:'seat',id:'third'},999999),/not_shared/);
});
test('scope and exact import receipt fingerprint are enforced; no arbitrary unshared read',async t=>{
  const f=await fixture(t);
  await f.activate();
  await assert.rejects(shareImportedResult(f.root,99,resultId),/transport_mismatch/);
  const r=fs.readFileSync(f.harnessReceipt,'utf8'),tamper=JSON.parse(r);
  tamper.fingerprint='0'.repeat(64);
  fs.writeFileSync(f.harnessReceipt,JSON.stringify(tamper));
  await assert.rejects(f.share(),/request_fingerprint_mismatch/);
  fs.writeFileSync(f.harnessReceipt,r);
  const d=fs.readFileSync(f.done,'utf8'),bad=JSON.parse(d);bad.mailSeq+=1;
  fs.writeFileSync(f.done,JSON.stringify(bad));
  await assert.rejects(f.share(),/harness_receipt_invalid/);
  fs.writeFileSync(f.done,d);
  await f.share();
  const boardFile=path.join(f.boardDir,'result-123-61.json'),record=JSON.parse(fs.readFileSync(boardFile,'utf8'));
  record.requester='third';fs.writeFileSync(boardFile,JSON.stringify(record));
  await assert.rejects(f.read(),/shared_result_board_record_mismatch/);
});
test('exact task activation intent required even with verified local import',async t=>{
  const f=await fixture(t,{taskBody:'Plain task without standing activation intent'});
  await f.activate();await assert.rejects(f.share(),/task_outside_activation/);
});
test('direct legacy relay import cannot bypass the shared board decoded disclosure gate',async t=>{
  const body='PAB-REMOTE-TASK/1\n'+JSON.stringify({schemaVersion:1,activationId,contentCategory:'approved-nonsensitive-project',workKind:'task',capabilities:['analysis'],body:['file:','//','local','/private'].join('')});
  const f=await fixture(t,{taskBody:body});await f.activate();
  await assert.rejects(f.share(),/local_or_sensitive_reference_held/);
});
test('ack/progress are not shared result reports',async t=>{
  const f=await fixture(t,{kind:'progress'});
  await f.activate();await assert.rejects(f.share(),/not_result_or_blocked/);
});
test('manifest pause/change and roster removal revoke cached-read replay',async t=>{
  const f=await fixture(t);await f.activate();await f.share();
  const id='shared-replay-fixture';
  await f.read('third',id);
  await f.server.mailbox.reassignBaton({to:'dot',reason:'fixture roster retirement',force:true});
  await f.server.mailbox.ensureInitialized(['dot','duet']);
  await assert.rejects(f.read('third',id));
  await f.server.mailbox.ensureInitialized(['dot','duet','third']);
  await f.read('dot','repeat-pinned-result');
  f.source.active=false;fs.writeFileSync(f.manifest,JSON.stringify(f.source));
  await assert.rejects(f.read('dot','repeat-pinned-result'),/activation_changed_or_revoked/);
  await assert.rejects(f.share(),/activation_changed_or_revoked/);
});
test('missing imported journal receipt denies share and project activation cannot follow another root',async t=>{
  const f=await fixture(t);
  const other=path.join(f.temp,'other');fs.mkdirSync(other);
  await assert.rejects(activateSharedResults(other,f.manifest,f.pin,'duet',true),/project_mismatch/);
  await f.activate();
  fs.renameSync(f.done,f.done+'.preserved');
  await assert.rejects(f.share());
  assert.equal(fs.readdirSync(f.boardDir).filter(n=>n.startsWith('result-')).length,0);
});

test('first publication needs receipt; actually pruned receipt survives only a prior verified share and archived note',async t=>{
  const f=await fixture(t);await f.activate();
  const receipt=fs.readFileSync(f.harnessReceipt),old=new Date(Date.now()-8*24*60*60*1000);
  fs.utimesSync(f.harnessReceipt,old,old);
  await f.server.pruneStoredRequests();
  assert.equal(fs.existsSync(f.harnessReceipt),false);
  await assert.rejects(f.share(),/existing_harness_receipt_required/);
  fs.writeFileSync(f.harnessReceipt,receipt);
  await f.share();
  // Tamper with an otherwise valid receipt: presence must never enable fallback.
  const changed=JSON.parse(receipt);changed.fingerprint='0'.repeat(64);
  fs.writeFileSync(f.harnessReceipt,JSON.stringify(changed));
  await assert.rejects(f.read(),/request_fingerprint_mismatch/);
  fs.writeFileSync(f.harnessReceipt,receipt);fs.utimesSync(f.harnessReceipt,old,old);
  await f.server.pruneStoredRequests();assert.equal(fs.existsSync(f.harnessReceipt),false);
  await f.server.mailbox.read('dot');
  await f.server.mailbox.configureRetention({keepRecent:0,minAgeHours:0,pinnedAllowance:0});
  await f.server.mailbox.archive({pressure:true});
  assert.ok((await f.server.mailbox.show(f.result.mailSeq)).archivedIn,'report note actually archived');
  assert.equal((await f.read()).result.body.includes(responseBody),true);
  assert.equal((await f.share()).status,'already-shared');
  assert.equal((await listSharedResults(f.root,{kind:'seat',id:'third'})).records.length,1);
  f.source.active=false;fs.writeFileSync(f.manifest,JSON.stringify(f.source));
  await assert.rejects(f.read(),/activation_changed_or_revoked/);
});
test('one unavailable record cannot block healthy results, bounded cursor advances past old activation',async t=>{
  const f=await fixture(t);await f.activate();await f.share();
  await f.anotherResult(65);
  await shareImportedResult(f.root,123,65);
  const boardFile=path.join(f.boardDir,'result-123-61.json'),prior=JSON.parse(fs.readFileSync(boardFile,'utf8'));
  // A prior activation record in a mixed directory is not returned.
  fs.writeFileSync(path.join(f.boardDir,'result-123-60.json'),JSON.stringify({...prior,commentId:60,activationId:'prior-activation-00001',activationSha256:'a'.repeat(64)}));
  fs.renameSync(f.done,f.done+'.preserved');
  const b={kind:'seat',id:'third'};
  const page=await listSharedResults(f.root,b,0,1);
  assert.deepEqual(page.records,[]);assert.deepEqual(page.unavailable,[]);assert.equal(page.hasMore,true);assert.equal(page.nextAfterCommentId,60);
  const next=await listSharedResults(f.root,b,page.nextAfterCommentId,1);
  assert.deepEqual(next.records,[]);assert.deepEqual(next.unavailable,[{commentId:61,status:'unavailable'}]);assert.equal(next.nextAfterCommentId,61);assert.equal(next.hasMore,true);
  const final=await listSharedResults(f.root,b,next.nextAfterCommentId,1);
  assert.equal(final.records[0].commentId,65);assert.equal(final.hasMore,false);
  assert.equal((await listSharedResults(f.root,b)).records[0].commentId,65);
  await assert.rejects(readSharedResult(f.root,b,60),/board_record_mismatch/);
  await assert.rejects(readSharedResult(f.root,b,61));
});

test('legacy board pin remains usable after prune, but changing the exact durable note refuses fallback',async t=>{
  const f=await fixture(t);await f.activate();await f.share();
  const boardFile=path.join(f.boardDir,'result-123-61.json'),prior=JSON.parse(fs.readFileSync(boardFile,'utf8'));
  delete prior.noteHash;fs.writeFileSync(boardFile,JSON.stringify(prior));
  const old=new Date(Date.now()-8*24*60*60*1000);fs.utimesSync(f.harnessReceipt,old,old);await f.server.pruneStoredRequests();
  assert.equal((await f.read()).result.body.includes(responseBody),true);
  const notePath=await f.server.mailbox.findMessagePathUnsafe(f.result.mailSeq),note=JSON.parse(fs.readFileSync(notePath,'utf8'));
  note.body+=' Altered local text.';fs.writeFileSync(notePath,JSON.stringify(note));
  await assert.rejects(f.read(),/request_fingerprint_mismatch/);
});
