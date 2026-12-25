const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const crypto=require('node:crypto');
require('./helpers/require-fresh-dist')();
const {createAppJwt,runAppRelay}=require('../dist/remote-relay-token');
const config={schemaVersion:1,bridge:'private-bridge-token-1',repo:'owner/private-task',repoId:123,issue:7,issueId:456,
  workerId:11,workerLogin:'remote-worker',operatorId:22,operatorLogin:'example-relay[bot]',tokenKind:'installation',seat:'duet',recipient:'dot'};
const NOW=Date.parse('2026-12-24T19:00:00Z');
const fakeToken=['ghs','syntheticFixtureToken00000000000000'].join('_');
const repo={id:123,full_name:'owner/private-task',private:true,visibility:'private'};
const keys=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
function decodeJWT(jwt){
  const parts=jwt.split('.');
  assert.equal(parts.length,3);
  assert.ok(crypto.verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),keys.publicKey,Buffer.from(parts[2],'base64url')));
  return [JSON.parse(Buffer.from(parts[0],'base64url')),JSON.parse(Buffer.from(parts[1],'base64url'))];
}
function makeFixture(t,relayConfig=config){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pab-app-token-fixture-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,'workspace');fs.mkdirSync(root);
  const keyPath=path.join(tmp,'fixture-key.pem');
  fs.writeFileSync(keyPath,keys.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const cfgPath=path.join(tmp,'relay.json');fs.writeFileSync(cfgPath,JSON.stringify(relayConfig));
  const input={root,relayConfigPath:cfgPath,appId:101,installationId:202,pemPath:keyPath,operation:'export',seq:123,confirm:true};
  const state={app:{id:101,slug:'example-relay'},installation:{id:202,app_id:101,suspended_at:null},operator:{id:22,login:'example-relay[bot]'},
    minted:{token:fakeToken,expires_at:new Date(NOW+3600000).toISOString(),permissions:{metadata:'read',issues:'write',...(relayConfig.mailboxKind==='pull_request'?{pull_requests:relayConfig.pullRequestWrite===true?'write':'read'}:{})},repositories:[repo]},
    accessible:{total_count:1,repositories:[repo]},calls:[],child:0,revocations:0,childStatus:0,revocationFail:false,mutateConfig:false};
  const fetch=async(url,init)=>{
    assert.equal(init.redirect,'error');
    const token=init.headers.Authorization.slice('Bearer '.length);
    const route=url.replace('https://api.github.com','');
    state.calls.push([init.method,route]);
    const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
    if(route==='/app'||route==='/repos/owner/private-task/installation'||route==='/app/installations/202/access_tokens'){
      const [header,payload]=decodeJWT(token);
      assert.equal(header.alg,'RS256');assert.equal(payload.iss,'101');
      assert.equal(payload.iat,Math.floor(NOW/1000)-60);
      assert.equal(payload.exp,Math.floor(NOW/1000)+540);
      if(route==='/app')return json(state.app);
      if(route==='/repos/owner/private-task/installation')return json(state.installation);
      assert.equal(init.method,'POST');
      assert.deepEqual(JSON.parse(init.body),{repository_ids:[123],permissions:{metadata:'read',issues:'write',...(relayConfig.mailboxKind==='pull_request'?{pull_requests:relayConfig.pullRequestWrite===true?'write':'read'}:{})}});
      return json(state.minted,201);
    }
    assert.equal(token,state.minted.token);
    if(route==='/installation/repositories?per_page=2')return json(state.accessible);
    if(route==='/users/example-relay%5Bbot%5D'){
      if(state.mutateConfig)fs.writeFileSync(cfgPath,JSON.stringify({...relayConfig,issue:8}));
      return json(state.operator);
    }
    if(route==='/installation/token'&&init.method==='DELETE'){
      state.revocations++;
      return new Response(null,{status:state.revocationFail?403:204});
    }
    throw new Error('unexpected route');
  };
  const runChild=(args,env)=>{
    state.child++;
    assert.deepEqual(args,[input.operation,'--root',fs.realpathSync(root),'--config',fs.realpathSync(cfgPath),'--config-sha256',
      crypto.createHash('sha256').update(JSON.stringify(relayConfig)).digest('hex'),'--seq','123',...(input.commentId===undefined?[]:['--comment-id',String(input.commentId)]),...(input.page===undefined?[]:['--page',String(input.page)]),'--confirm']);
    assert.equal(env.PAB_GITHUB_TOKEN,state.minted.token);
    assert.equal(Object.keys(env).some(k=>['node_path','node_options'].includes(k.toLowerCase())),false);
    assert.equal(process.env.PAB_GITHUB_TOKEN,undefined);
    return state.childStatus===0?{status:0,stdout:JSON.stringify(state.childReceipt??{status:'exported',assignment:'a'.repeat(64),commentId:51})}:{status:state.childStatus,stdout:'',stderr:state.childStderr??fakeToken};
  };
  return {tmp,root,input,state,fetch,runChild,execute:()=>runAppRelay(input,{fetch,runChild,now:()=>NOW})};
}
test('JWT is signed RS256 with bounded clock and app ID',()=>{
 const jwt=createAppJwt(101,Buffer.from(keys.privateKey.export({type:'pkcs8',format:'pem'})),NOW);
 const [h,p]=decodeJWT(jwt);
 assert.deepEqual(h,{alg:'RS256',typ:'JWT'});
 assert.equal(p.iss,'101');assert.equal(p.exp-p.iat,600);
});
test('token scoped, identity pinned, child environment isolated and revoked',async t=>{
 const f=makeFixture(t);const r=await f.execute();
 assert.deepEqual(r,{status:'exported',assignment:'a'.repeat(64),commentId:51,tokenRevocation:'revoked'});
 assert.equal(f.state.child,1);assert.equal(f.state.revocations,1);
 assert.equal(JSON.stringify(r).includes(fakeToken),false);
});
test('unapproved, wrong app, wrong installation, and key inside workspace stop before mint',async t=>{
 const f=makeFixture(t);f.input.confirm=false;
 await assert.rejects(f.execute(),/confirmation/);assert.equal(f.state.calls.length,0);
 f.input.confirm=true;f.state.app.id=102;
 await assert.rejects(f.execute(),/app_identity/);
 f.state.app.id=101;f.state.installation.id=999;
 await assert.rejects(f.execute(),/installation_identity/);
 f.state.installation.id=202;f.state.calls=[];
 const within=path.join(f.root,'unsafe.pem');fs.copyFileSync(f.input.pemPath,within);
 f.input.pemPath=within;
 await assert.rejects(f.execute(),/outside_workspace/);
 assert.equal(f.state.calls.length,0);assert.equal(f.state.child,0);
});
test('broader token, wrong private repository, wrong bot or changed config refuses child and revokes',async t=>{
 const f=makeFixture(t);
 f.state.minted.permissions.contents='write';
 await assert.rejects(f.execute(),/failed_token_revoked/);
 delete f.state.minted.permissions.contents;f.state.accessible.total_count=2;
 await assert.rejects(f.execute(),/failed_token_revoked/);
 f.state.accessible.total_count=1;f.state.accessible.repositories=[{...repo,private:false}];
 await assert.rejects(f.execute(),/failed_token_revoked/);
 f.state.accessible.repositories=[repo];f.state.operator.id=999;
 await assert.rejects(f.execute(),/failed_token_revoked/);
 f.state.operator.id=22;f.state.mutateConfig=true;
 await assert.rejects(f.execute(),/failed_token_revoked/);
 assert.equal(f.state.child,0);assert.equal(f.state.revocations,5);
});
test('failed child raw output is suppressed and token revoked; failed revocation disclosed without secrets',async t=>{
 const f=makeFixture(t);f.state.childStatus=1;
 await assert.rejects(f.execute(),error=>error.message==='app_token_or_relay_failed_token_revoked'&&!error.message.includes(fakeToken));
 assert.equal(f.state.revocations,1);
 f.state.childStatus=0;f.state.revocationFail=true;
 const r=await f.execute();
 assert.equal(r.tokenRevocation,'unconfirmed_expires_automatically');
 assert.ok(!JSON.stringify(r).includes(fakeToken));
});
test('stateless GitHub installation token format validates pinned App ID and revokes malformed safe shapes',async t=>{
 const f=makeFixture(t);
 // Synthetic compact JWT-shaped credential; cryptographic trust is from
 // the actual authenticated mint endpoint, not decoding these fake claims.
 const jwt=Buffer.from('{"alg":"RS256"}').toString('base64url')+'.'+Buffer.from('{"fixture":true}').toString('base64url')+'.'+Buffer.from('synthetic-signature').toString('base64url');
 const stateless=['gh','s_101_',jwt].join('');
 f.state.minted.token=stateless;
 const r=await f.execute();assert.equal(r.tokenRevocation,'revoked');
 assert.ok(!JSON.stringify(r).includes(stateless));
 assert.equal(f.state.child,1);assert.equal(f.state.revocations,1);
 for(const wrong of [['gh','s_102_',jwt].join(''),['gh','s_0101_',jwt].join(''),['gh','s_101_','invalid..signature'].join(''),['gh','s_101_',jwt].join('')+'.extra',['gh','s_101_','opaqueNotAJwt123456789'].join('')]){
   f.state.minted.token=wrong;
   await assert.rejects(f.execute(),e=>e.message==='app_token_or_relay_failed_token_revoked'&&!e.message.includes(wrong));
 }
 assert.equal(f.state.child,1);assert.equal(f.state.revocations,6);
 f.state.minted.token=stateless+'\n';
 await assert.rejects(f.execute(),/failed_check_token_expiry/);
 assert.equal(f.state.revocations,6,'unsafe header value was never used even to revoke');
 assert.equal(f.state.child,1);
});
test('pull request scope adds only pull_requests read; issue scope rejects any extra returned grant',async t=>{
 const issue=makeFixture(t);
 issue.state.minted.permissions.pull_requests='read';
 await assert.rejects(issue.execute(),/failed_token_revoked/);
 assert.equal(issue.state.child,0);assert.equal(issue.state.revocations,1);
 const pr=makeFixture(t,{...config,mailboxKind:'pull_request'});
 assert.equal((await pr.execute()).status,'exported');
 assert.equal(pr.state.child,1);
 pr.state.minted.permissions.pull_requests='write';
 await assert.rejects(pr.execute(),/failed_token_revoked/);
 delete pr.state.minted.permissions.pull_requests;
 await assert.rejects(pr.execute(),/failed_token_revoked/);
 pr.state.minted.permissions.pull_requests='read';
 pr.state.minted.permissions.contents='read';
 await assert.rejects(pr.execute(),/failed_token_revoked/);
 assert.equal(pr.state.child,1);assert.equal(pr.state.revocations,4);
});
test('only exact whitelisted child HTTP stage/code is exposed, with unchanged token revocation',async t=>{
 const f=makeFixture(t);f.state.childStatus=1;
 const end='; inspect local receipts. Never retry an indeterminate side effect blindly.\n';
 f.state.childStderr='remote-relay: github_request_refused_export_comment_403'+end;
 await assert.rejects(f.execute(),e=>e.message==='relay_child_github_export_comment_http_403_token_revoked');
 f.state.childStderr='remote-relay: github_request_refused_403'+end;
 await assert.rejects(f.execute(),e=>e.message==='relay_child_github_request_http_403_token_revoked');
 for(const unknown of ['remote-relay: github_request_refused_untrusted_stage_403'+end,
   'remote-relay: github_request_refused_export_comment_999'+end,
   'remote-relay: github_request_refused_export_comment_403'+end+'secret extra output',
   'warning line\nremote-relay: github_request_refused_export_comment_403'+end,
   fakeToken]){
   f.state.childStderr=unknown;
   await assert.rejects(f.execute(),e=>e.message==='app_token_or_relay_failed_token_revoked');
 }
 assert.equal(f.state.revocations,7);
});
test('explicit PR write scope is exact opt-in and only available for a dedicated PR mailbox config',async t=>{
 const f=makeFixture(t,{...config,mailboxKind:'pull_request',pullRequestWrite:true});
 assert.equal((await f.execute()).status,'exported');
 assert.equal(f.state.child,1);
 f.state.minted.permissions.pull_requests='read';
 await assert.rejects(f.execute(),/failed_token_revoked/);
 f.state.minted.permissions.pull_requests='write';
 f.state.minted.permissions.contents='read';
 await assert.rejects(f.execute(),/failed_token_revoked/);
 assert.equal(f.state.child,1);assert.equal(f.state.revocations,3);
 const issue=makeFixture(t,{...config,mailboxKind:'issue',pullRequestWrite:true});
 await assert.rejects(issue.execute(),/pull_request_write_requires_explicit_pr_mailbox/);
 assert.equal(issue.state.calls.length,0);
});
test('dispatcher-pinned config digest mismatch refuses token mint before any network call',async t=>{
 const f=makeFixture(t);f.input.expectedConfigSha256='0'.repeat(64);
 await assert.rejects(f.execute(),/approved_config_digest_mismatch/);
 assert.equal(f.state.calls.length,0);assert.equal(f.state.child,0);
});

test('discover wrapper accepts only bounded metadata and revokes token',async t=>{
 const f=makeFixture(t);f.input.operation='discover';f.input.page=2;
 const r={status:'discovered',assignment:'a'.repeat(64),candidates:[{commentId:61,kind:'result'}],heldCommentIds:[62],truncated:true,nextPage:2};
 f.state.childReceipt=r;
 assert.deepEqual(await f.execute(),{...r,tokenRevocation:'revoked'});
 f.state.childReceipt={...r,candidates:[{commentId:61,kind:'result',body:'private response'}]};
 await assert.rejects(f.execute(),/token_revoked/);
 assert.equal(f.state.revocations,2);
});
test('only exact read-only transient child diagnostic with confirmed revocation is retry eligible',async t=>{
 const f=makeFixture(t);f.input.operation='discover';f.state.childStatus=1;
 const end='; inspect local receipts. Never retry an indeterminate side effect blindly.\n';
 f.state.childStderr='remote-relay: github_request_indeterminate'+end;
 await assert.rejects(f.execute(),e=>e.message==='relay_discovery_transient_token_revoked');
 f.state.revocationFail=true;
 await assert.rejects(f.execute(),e=>e.message==='app_token_or_relay_failed_check_token_expiry');
 f.state.revocationFail=false;f.input.operation='export';
 await assert.rejects(f.execute(),e=>e.message==='app_token_or_relay_failed_token_revoked');
 f.input.operation='discover';f.state.childStderr+='unexpected extra text';
 await assert.rejects(f.execute(),e=>e.message==='app_token_or_relay_failed_token_revoked');
});

test('deferred import receipt permits only exact bounded reason and comment ID',async t=>{
 const f=makeFixture(t);f.input.operation='import';f.input.commentId=51;
 f.state.childReceipt={status:'deferred',commentId:51,reason:'queue_full'};
 const r=await f.execute();assert.equal(r.status,'deferred');assert.equal(r.reason,'queue_full');assert.equal(r.commentId,51);assert.equal(r.tokenRevocation,'revoked');
 for(const invalid of [{status:'deferred',commentId:51,reason:'raw error'},{status:'deferred',commentId:51,reason:'bus_halted',body:'untrusted'},{status:'deferred',commentId:-1,reason:'bus_halted'},{status:'deferred',commentId:52,reason:'bus_halted'}]){
   f.state.childReceipt=invalid;await assert.rejects(f.execute(),/failed_token_revoked/);
 }
});

test('discovery wrapper rejects unbounded arbitrary or overlapping refusal metadata',async t=>{
 const f=makeFixture(t);f.input.operation='discover';
 const base={status:'discovered',assignment:'a'.repeat(64),candidates:[],heldCommentIds:[71],truncated:false};
 f.state.childReceipt={...base,rejected:[{commentId:72,reason:'edited'}]};
 assert.deepEqual((await f.execute()).rejected,[{commentId:72,reason:'edited'}]);
 for(const rejected of [[{commentId:71,reason:'edited'}],[{commentId:73,reason:'private raw content'}],[{commentId:73,reason:'edited',body:'raw'}],Array.from({length:51},(_,i)=>({commentId:i+100,reason:'edited'}))]){
   f.state.childReceipt={...base,rejected};await assert.rejects(f.execute(),/failed_token_revoked/);
 }
});
