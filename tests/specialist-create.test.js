const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
require('./helpers/require-fresh-dist')();
const {TalentDirectory}=require('../dist/talent-directory'),{MailboxStore}=require('../dist/mailbox'),{RewardAccounts}=require('../dist/reward-accounts'),{SpecialistJobs}=require('../dist/specialist-jobs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
async function fixture(t,agents=['lead','maker','codex']){
 const tmp=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'specialist-create-')));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:30}));
 const root=path.join(tmp,'project');fs.mkdirSync(root);const talent=new TalentDirectory(path.join(tmp,'catalog')),bus=new MailboxStore(root);await bus.ensureInitialized(agents);
 const input={talent:{schemaVersion:1,id:'menu-sounds',name:'Echo',role:'sound-review',skills:['loudness']},origin:{kind:'online',title:'Sound role',address:'https://example.com/roles/sound',author:'A. Maker',licence:'MIT',ideas:['compare with the loudest sound'],sourceSha256:hash('the page as read')},
  job:{id:'sounds-1',issuer:'lead',host:'maker',role:'Check that no menu sound is too loud.'}};
 return{tmp,root,talent,bus,input,jobs:new SpecialistJobs(root,talent),catalog:path.join(tmp,'catalog')};
}
const yes=async(f,i=f.input)=>({...i,approved:(await f.jobs.propose(i)).proposalSha256,confirm:true});
test('proposal shows everything and saves nothing; one yes creates, notes the origin and hires with credits on',async t=>{
 const f=await fixture(t),p=await f.jobs.propose(f.input);
 for(const part of ['Echo','loudness','no menu sound','Does the work: maker','codex, never maker','MIT','https://example.com/roles/sound','turns on credits and demerits'])assert.ok(p.text.includes(part),part);
 assert.equal(fs.existsSync(f.catalog),false);assert.equal(fs.existsSync(path.join(f.root,'.ai-bus/runtime/specialist-jobs')),false);assert.equal(new RewardAccounts(f.root).policyStatus().sha256,null);
 const r=await f.jobs.create(await yes(f));assert.equal(r.status,'hired',r.reason);assert.match(r.message,/created and hired\. maker has the job/);
 const o=f.talent.origin('menu-sounds');assert.equal(o.origin.address,f.input.origin.address);assert.equal(o.origin.sourceSha256,hash('the page as read'));assert.ok(p.text.includes(hash('the page as read'))&&p.text.includes('sounds-1'));
 assert.equal(new RewardAccounts(f.root).policyStatus().policy.demeritsEnabled,true);
 const again=await f.jobs.create(await yes(f));assert.equal(again.hire.workId,r.hire.workId);assert.equal(again.created,'already-created');
});
test('no yes, a yes for something else, or a changed source creates nothing',async t=>{
 const f=await fixture(t),ok=await yes(f);
 await assert.rejects(f.jobs.create({...ok,confirm:false}),/owner_approval_required/);
 await assert.rejects(f.jobs.create({...ok,job:{...f.input.job,role:'Something else.'}}),/approval_does_not_match_proposal/);
 await assert.rejects(f.jobs.create({...ok,origin:{...f.input.origin,sourceSha256:hash('another page')}}),/approval_does_not_match_proposal/);
 await assert.rejects(f.jobs.propose({...f.input,origin:{...f.input.origin,sourceFile:path.join(f.root,'x')}}),/talent_origin_invalid/,'a proposal never makes the bus read a file');
 // The credit setting changes after the proposal: the owner has seen something else, so propose again.
 await new RewardAccounts(f.root).configure({active:false,reviewers:'all-registered',accountKinds:['specialist'],demeritsEnabled:false,confirm:true});
 await assert.rejects(f.jobs.create(ok),/approval_does_not_match_proposal/);assert.match((await f.jobs.propose(f.input)).text,/stay off/);
 assert.equal(fs.existsSync(f.catalog),false);
});
test('hiring fails: says created, no job yet; the same command goes on',async t=>{
 const f=await fixture(t),ok=await yes(f),hire=f.jobs.hire;f.jobs.hire=async()=>{throw Error('power_cut');};
 const r=await f.jobs.create(ok);assert.equal(r.status,'created-not-hired');assert.match(r.message,/No job yet/);assert.equal(r.reason,'power_cut');
 await assert.rejects(f.jobs.create({...ok,job:{...f.input.job,role:'Something else.'}}),/approval_does_not_match_proposal/);
 f.jobs.hire=hire;const again=new SpecialistJobs(f.root,f.talent);assert.equal((await again.create(ok)).status,'hired');
 assert.equal((await again.create(ok)).status,'hired','the same yes never hires twice');assert.equal(fs.readdirSync(path.join(f.root,'.ai-bus/runtime/specialist-jobs')).filter(n=>/^work-/.test(n)).length,1);
});
test('create only, name taken, a crash between origin and catalog',async t=>{
 const f=await fixture(t),{job,...only}=f.input;
 const ok=await yes(f,only);assert.equal((await f.jobs.create(ok)).message,'Echo is created. No job yet.');
 await assert.rejects(f.jobs.propose({...only,talent:{...only.talent,skills:['music']}}),/template_conflict/);
 await assert.rejects(f.jobs.propose({...only,origin:{kind:'online',address:'http://example.com'}}),/address_invalid/);
 for(const address of ['https://a:b@example.com/x','https://example.com/?q=1','https://example.com/#x'])await assert.rejects(f.jobs.propose({...only,origin:{...only.origin,address}}),/address_invalid/);
 const reg=path.join(f.catalog,'registry.json'),db=JSON.parse(fs.readFileSync(reg));db.talents=[];fs.writeFileSync(reg,JSON.stringify(db));
 await assert.rejects(f.jobs.create(await yes(f,{...only,talent:{...only.talent,skills:['music']}})),/talent_origin_conflict/,'the note belongs to exactly this talent');
 const other=JSON.stringify({...only.talent,name:'Replacement'}),of=path.join(f.tmp,'other.json');fs.writeFileSync(of,other);assert.throws(()=>f.talent.enroll(of,hash(other),true),/talent_origin_conflict/);
 const wrong=JSON.parse(fs.readFileSync(reg));wrong.talents=[{template:{...only.talent,name:'Replacement'},templateSha256:hash(other),enrolledAt:new Date().toISOString()}];fs.writeFileSync(reg,JSON.stringify(wrong));
 assert.throws(()=>f.talent.exportCard('menu-sounds'),/talent_origin_conflict/);fs.writeFileSync(reg,JSON.stringify(db));
 assert.equal((await f.jobs.create(ok)).created,'created');assert.equal(JSON.parse(fs.readFileSync(path.join(f.catalog,'origins.json'))).entries.length,1);
});
test('origin of an older talent is unknown until it is added; a card carries it on as a claim',async t=>{
 const f=await fixture(t),b=JSON.stringify(f.input.talent),file=path.join(f.tmp,'t.json');fs.writeFileSync(file,b);f.talent.enroll(file,hash(b),true);
 assert.equal(f.talent.origin('menu-sounds').status,'unknown');
 const {job,...only}=f.input;assert.equal((await f.jobs.create(await yes(f,only))).created,'origin-added');
 const card=JSON.stringify(f.talent.exportCard('menu-sounds')),cf=path.join(f.tmp,'card.json');fs.writeFileSync(cf,card);
 const other=new TalentDirectory(path.join(f.tmp,'other'));assert.equal(other.importCard(cf,hash(card),true).status,'created');assert.equal(other.importCard(cf,hash(card),true).status,'already-created');
 const o=other.origin('menu-sounds').origin;assert.equal(o.kind,'import');assert.equal(o.claims.licence,'MIT');
});
test('one assistant for the work and nobody to check: the proposal says so; the guide and standard input work',async t=>{
 const f=await fixture(t,['lead','maker']);assert.match((await f.jobs.propose({...f.input,job:{...f.input.job,localReviewers:[]}})).text,/nobody yet/);
 const cli=path.join(__dirname,'../dist/specialist-jobs.js'),g=spawnSync(process.execPath,[cli,'guide'],{encoding:'utf8'});assert.equal(g.status,0);assert.match(g.stdout,/Recommend searching online/);
 const r=spawnSync(process.execPath,[cli,'propose',f.root,'-'],{encoding:'utf8',input:JSON.stringify({...f.input,origin:{kind:'own'}}),env:{...process.env,HOME:f.tmp,USERPROFILE:f.tmp}});assert.equal(r.status,0,r.stderr);assert.match(JSON.parse(r.stdout).text,/your own words/);
});
