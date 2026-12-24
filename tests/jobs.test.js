const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
require('./helpers/require-fresh-dist')();
const {JobRegistry}=require('../dist/jobs');
const {CapabilityRunner}=require('../dist/capabilities');
const ta='token-a-0123456789', tb='token-b-0123456789';
async function fixture(t) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'bus-jobs-test-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true,maxRetries:10,retryDelay:50}));
  const a=path.join(temp,'a'), b=path.join(temp,'b'), directory=path.join(temp,'registry');
  await fs.mkdir(a); await fs.mkdir(b);
  let now=1_000_000;
  return {a,b,directory,clock:()=>now,advance:ms=>{now+=ms},create:root=>new JobRegistry(root,{directory,now:()=>now})};
}
test('cross-workspace GPU exclusivity; same token retry does not re-acquire', async t=>{
  const f=await fixture(t), a=f.create(f.a), b=f.create(f.b);
  await a.enqueue({id:'render',resources:['gpu']});
  await b.enqueue({id:'render',resources:['gpu']});
  await b.enqueue({id:'compile',resources:['cpu-build']});
  const results=await Promise.allSettled([a.start('render',ta,1000),b.start('render',tb,1000)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.match(results.find(x=>x.status==='rejected').reason.message,/resource busy/i);
  const winner=results[0].status==='fulfilled'?a:b;
  const loser=winner===a?b:a;
  const tw=winner===a?ta:tb, tl=winner===a?tb:ta;
  assert.equal((await winner.start('render',tw,1000)).acquired,false);
  assert.equal((await b.start('compile','token-c-0123456789',1000)).acquired,true);
  assert.equal((await winner.finish('render',tw,'succeeded','sha256:test')).state,'succeeded');
  assert.equal((await winner.finish('render',tw,'succeeded','sha256:test')).state,'succeeded');
  assert.equal((await loser.start('render',tl,1000)).acquired,true);
  assert.ok((await loser.list(true)).every(x=>!Object.hasOwn(x,'token')));
});
test('dependency/checkpoint, immutable job spec, stale lease holds GPU until explicit recovery',async t=>{
  const f=await fixture(t), a=f.create(f.a), b=f.create(f.b);
  await assert.rejects(a.enqueue({id:'cyclic',dependencies:['cyclic']}),/itself/);
  await assert.rejects(a.enqueue({id:'orphan',dependencies:['absent']}),/Unknown job/);
  await a.enqueue({id:'input',resources:['gpu']});
  await a.enqueue({id:'next',dependencies:['input'],resources:['gpu']});
  await assert.rejects(a.enqueue({id:'next',resources:[]}),/different immutable/);
  await assert.rejects(a.start('next',tb,1000),/Dependency/);
  await a.start('input',ta,1000);
  await a.checkpoint('input',ta,'checkpoint-001');
  await a.checkpoint('input',ta,'checkpoint-001');
  assert.equal((await a.list())[0].checkpoints.length,1);
  await assert.rejects(a.finish('input',tb,'failed','wrong token'),/token/);
  await assert.rejects(a.recover('input','failed','still live'),/live reservation/);
  f.advance(1100);
  assert.equal((await a.list())[0].stale,true);
  await assert.rejects(a.heartbeat('input',ta,1000),/stale/);
  await b.enqueue({id:'other',resources:['gpu']});
  await assert.rejects(b.start('other',tb,1000),/Resource busy/);
  await a.recover('input','succeeded','verified remote queue empty and result receipt');
  assert.equal((await a.start('next',tb,1000)).acquired,true);
});
test('held finish retains resource and rejects further acquisition until reconciled',async t=>{
  const f=await fixture(t), a=f.create(f.a), b=f.create(f.b);
  await a.reserve({id:'render',resources:['gpu']},ta,1000);
  await a.finish('render',ta,'held','remote queue uncertain');
  await assert.rejects(b.reserve({id:'render',resources:['gpu']},tb,1000),/Resource busy/);
  await a.recover('render','cancelled','verified actual process ended');
  await b.reserve({id:'render',resources:['gpu']},tb,1000);
});
test('malformed durable registry fails closed instead of resetting reservations',async t=>{
  const f=await fixture(t), a=f.create(f.a);
  await a.enqueue({id:'render',resources:['gpu']});
  await fs.writeFile(path.join(f.directory,'registry.json'),'{broken');
  await assert.rejects(a.reserve({id:'x',resources:['gpu']},ta,1000));
  assert.equal(await fs.readFile(path.join(f.directory,'registry.json'),'utf8'),'{broken');
});
test('capability resource reservation prevents duplicate spawn across roots; release after real receipt',async t=>{
  const f=await fixture(t);
  for(const root of [f.a,f.b]){
    await fs.mkdir(path.join(root,'.ai-bus'));
    await fs.writeFile(path.join(root,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[{id:'fake-render',command:process.execPath,args:['-e','setTimeout(()=>process.stdout.write("done"),400)'],resources:['gpu'],timeoutMs:5000}]}));
  }
  const config={jobRegistryDirectory:f.directory};
  const a=new CapabilityRunner(f.a,config), b=new CapabilityRunner(f.b,config);
  const results=await Promise.allSettled([a.run('fake-render'),b.run('fake-render')]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.match(results.find(x=>x.status==='rejected').reason.message,/Resource busy/);
  assert.equal(results.find(x=>x.status==='fulfilled').value.status,'passed');
  assert.equal((await b.run('fake-render')).status,'passed');
  const records=await new JobRegistry(f.a,{directory:f.directory}).list(true);
  assert.equal(records.filter(x=>x.state==='succeeded').length,2);
});
test('timed out capability holds reservation despite process-tree terminate attempt',async t=>{
  const f=await fixture(t);
  await fs.mkdir(path.join(f.a,'.ai-bus'));
  await fs.writeFile(path.join(f.a,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[{id:'fake-render',command:process.execPath,args:['-e','setTimeout(()=>{},3000)'],resources:['gpu'],timeoutMs:100}]}));
  const runner=new CapabilityRunner(f.a,{jobRegistryDirectory:f.directory});
  const out=await runner.run('fake-render');
  assert.equal(out.status,'timed_out');
  const a=new JobRegistry(f.a,{directory:f.directory}), b=new JobRegistry(f.b,{directory:f.directory});
  const held=(await a.list())[0]; assert.equal(held.state,'held');
  await assert.rejects(b.reserve({id:'next',resources:['gpu']},tb,1000),/Resource busy/);
  await a.recover(held.id,'cancelled','process tree independently reconciled for fixture');
  assert.equal((await b.reserve({id:'next',resources:['gpu']},tb,1000)).acquired,true);
});

test('established registry missing after relocation blocks another root and retains marker',async t=>{
  const f=await fixture(t), a=f.create(f.a), b=f.create(f.b);
  await a.reserve({id:'render',resources:['gpu']},ta,1000);
  await fs.rename(path.join(f.directory,'registry.json'),path.join(f.directory,'registry-preserved.json'));
  await assert.rejects(b.reserve({id:'next',resources:['gpu']},tb,1000),/Established registry state missing/);
  await assert.rejects(a.list(),/Established registry state missing/);
  await fs.rename(path.join(f.directory,'registry-preserved.json'),path.join(f.directory,'registry.json'));
  await assert.rejects(b.reserve({id:'next',resources:['gpu']},tb,1000),/Resource busy/);
});

test('established directory relocation and interrupted initialization both fail closed', async t=>{
  const f=await fixture(t), a=f.create(f.a), b=f.create(f.b);
  await a.reserve({id:'render',resources:['gpu']},ta,1000);
  await fs.rename(f.directory,f.directory+'-preserved');
  await assert.rejects(b.reserve({id:'next',resources:['gpu']},tb,1000),/Established registry state missing/);
  // A marker without a database is also exactly the first-write interrupt state.
  // It cannot be mistaken for an uninitialized registry.
  await assert.rejects(b.list(),/Established registry state missing/);
});

test('state without initialization marker fails closed instead of adopting ambiguous state',async t=>{
  const f=await fixture(t), a=f.create(f.a), b=f.create(f.b);
  await a.reserve({id:'render',resources:['gpu']},ta,1000);
  await fs.rename(f.directory+'.initialized',f.directory+'.marker-preserved');
  await assert.rejects(b.reserve({id:'next',resources:['gpu']},tb,1000),/initialization marker missing/);
});

test('nonzero resource capability completion conservatively holds reservation',async t=>{
  const f=await fixture(t);
  await fs.mkdir(path.join(f.a,'.ai-bus'));
  await fs.writeFile(path.join(f.a,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[{id:'fake-render',command:process.execPath,args:['-e','process.exit(7)'],resources:['gpu'],timeoutMs:5000}]}));
  const out=await new CapabilityRunner(f.a,{jobRegistryDirectory:f.directory}).run('fake-render');
  assert.equal(out.status,'failed');
  const a=new JobRegistry(f.a,{directory:f.directory}), b=new JobRegistry(f.b,{directory:f.directory});
  const held=(await a.list())[0]; assert.equal(held.state,'held');
  await assert.rejects(b.reserve({id:'next',resources:['gpu']},tb,1000),/Resource busy/);
  await a.recover(held.id,'failed','actual queue verified empty after nonzero fixture');
  assert.equal((await b.reserve({id:'next',resources:['gpu']},tb,1000)).acquired,true);
});

test('pre-spawn launch error releases a resource capability reservation',async t=>{
  const f=await fixture(t);
  await fs.mkdir(path.join(f.a,'.ai-bus'));
  await fs.writeFile(path.join(f.a,'.ai-bus','capabilities.json'),JSON.stringify({version:1,capabilities:[{id:'fake-render',command:path.join(f.a,'does-not-exist-null-fixture'),resources:['gpu'],timeoutMs:5000}]}));
  const out=await new CapabilityRunner(f.a,{jobRegistryDirectory:f.directory}).run('fake-render');
  assert.equal(out.status,'launch_error');
  const a=new JobRegistry(f.a,{directory:f.directory}), b=new JobRegistry(f.b,{directory:f.directory});
  assert.equal((await a.list())[0].state,'failed');
  assert.equal((await b.reserve({id:'next',resources:['gpu']},tb,1000)).acquired,true);
});
