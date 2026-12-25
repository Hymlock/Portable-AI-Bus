const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const hash=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
require('./helpers/require-fresh-dist')();
const {ProjectSpecialists}=require('../dist/project-specialists');
const {EvidenceStore}=require('../dist/evidence');
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pab-specialist-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const put=(name,data)=>{fs.writeFileSync(path.join(root,name),data);return hash(data);};
 const profile=(extra={})=>({id:'critic',name:'Critic',role:'Review the artistic coherence of current project only.',authority:'review-recommendation',...extra});
 const store=new ProjectSpecialists(root);
 return {root,put,profile,store,enroll:(p,prev=null)=>store.enroll('profile.json',put('profile.json',JSON.stringify(p)),prev,true)};
}
test('read-only list does not create runtime; exact owner-pinned memory snapshots survive update and are project scoped',t=>{
 const f=fixture(t);assert.deepEqual(f.store.list(),[]);assert.equal(fs.existsSync(path.join(f.root,'.ai-bus')),false);
 const old=f.enroll(f.profile({memory:{path:'memory.md',sha256:f.put('memory.md','Project decision one')}}));
 assert.equal(f.store.rehydrate('critic',old.sha256).memory,'Project decision one');
 const next=f.enroll(f.profile({role:'New role',memory:{path:'memory.md',sha256:f.put('memory.md','Project decision two')}}),old.sha256);
 assert.equal(f.store.rehydrate('critic',old.sha256).memory,'Project decision one');
 assert.equal(f.store.rehydrate('critic',next.sha256).memory,'Project decision two');
 assert.equal(f.store.list()[0].revision,2);assert.equal(f.store.show('critic').record.profile.role,'New role');
 assert.throws(()=>f.store.rehydrate('critic','a'.repeat(64)),/digest_mismatch/);
 assert.throws(()=>f.enroll(f.profile(),old.sha256),/revision_changed/);
});
test('refuse missing approval, profile or memory digest mismatch, cross-project and private runtime path',t=>{
 const f=fixture(t);const p=f.profile();const sha=f.put('profile.json',JSON.stringify(p));
 assert.throws(()=>f.store.enroll('profile.json',sha,null,false),/approval/);
 assert.throws(()=>f.store.enroll('profile.json','a'.repeat(64),null,true),/digest_mismatch/);
 for(const name of ['../other.md','C:\\secret.txt','.AI-BUS/runtime/message.json','.env'])assert.throws(()=>f.enroll(f.profile({memory:{path:name,sha256:'a'.repeat(64)}})),/project_relative/);
 assert.throws(()=>f.enroll(f.profile({memory:{path:'memory.md',sha256:'a'.repeat(64)}})) ,/missing|ENOENT/);
 f.put('memory.md','actual');assert.throws(()=>f.enroll(f.profile({memory:{path:'memory.md',sha256:'a'.repeat(64)}})),/digest/);
 const outside=fs.mkdtempSync(path.join(os.tmpdir(),'pab-outside-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));
 fs.writeFileSync(path.join(outside,'memory.md'),'outside');fs.symlinkSync(outside,path.join(f.root,'outside'),'junction');
 assert.throws(()=>f.enroll(f.profile({memory:{path:'outside/memory.md',sha256:hash('outside')}})),/invalid_specialist_directory/);
});
test('tampered revision fails the owner pin and chain; named specialist grants no tools',t=>{
 const f=fixture(t);const initial=f.enroll(f.profile());assert.match(f.store.rehydrate('critic',initial.sha256).scope,/no additional tool permissions/);
 const p=path.join(f.root,'.ai-bus','runtime','project-specialists','critic','revision-0001.json');
 const r=JSON.parse(fs.readFileSync(p));r.profile.role='tampered';fs.writeFileSync(p,JSON.stringify(r)+'\n');
 assert.throws(()=>f.store.rehydrate('critic',initial.sha256),/digest_mismatch/);
});
test('review binds real local artifact, named role revision, current evidence work/id and exact recommendation; no fabricated human verification',async t=>{
 const f=fixture(t);const rev=f.enroll(f.profile());const artifactSha256=f.put('artifact.txt','actual art');
 const {MailboxStore}=require('../dist/mailbox');const bus=new MailboxStore(f.root);await bus.ensureInitialized(['operator','maker']);
 const task=await bus.send({from:'operator',to:'maker',kind:'task',subject:'Review fixture',body:'Actual review task'});
 const common={id:'critic',revisionSha256:rev.sha256,artifactPath:'artifact.txt',artifactSha256,workId:task.seq,recordedBy:'operator',source:'relayed-ai',recommendation:'revise',confirm:true};
 const eStore=new EvidenceStore(f.root);
 const subject='specialist:critic:artifact:sha256:'+artifactSha256+':revision:'+rev.sha256;
 const evidence=await eStore.record({workId:task.seq,subject,statement:'review:relayed-ai:revise',recordedBy:'operator'});
 await assert.rejects(f.store.recordReview({...common,evidenceId:'a1234567-aaaa-aaaa-aaaa-aaaaaaaaaaaa'}),/does not exist/);
 await assert.rejects(f.store.recordReview({...common,evidenceId:evidence.id,recommendation:'accept'}),/not_bound/);
 await assert.rejects(f.store.recordReview({...common,evidenceId:evidence.id,workId:13}),/not_bound/);
 const self=await eStore.record({workId:task.seq,subject,statement:'review:relayed-ai:revise',recordedBy:'maker'});
 await assert.rejects(f.store.recordReview({...common,evidenceId:self.id,recordedBy:'maker'}),/self_review_or_former_maker_refused/);
 const decision=await f.store.recordReview({...common,evidenceId:evidence.id});assert.equal(decision.authority,'recommendation-only');assert.equal(decision.humanIdentityVerified,false);assert.equal(decision.evidenceTrust,'untrusted');
 assert.equal(f.store.reviews('critic').length,1);assert.equal(f.store.reviews('critic')[0].evidenceId,evidence.id);
 await assert.rejects(f.store.recordReview({...common,evidenceId:evidence.id}),/EEXIST/);
});
