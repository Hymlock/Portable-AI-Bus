const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const { spawn, spawnSync } = require('node:child_process');
const { listNodeProcesses, onSyncedDrive, processesForRoot, stopExactProcesses } = require('../scripts/bus-processes');
const BUS_UP = path.join(__dirname, '..', 'scripts', 'bus-up.js');

function setup(t, folder = 'project') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-ai-bus-start-'));
  const root = path.join(base, folder);
  fs.mkdirSync(root);
  t.after(async () => {
    await stopExactProcesses(processesForRoot(listNodeProcesses(), root));
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  fs.writeFileSync(path.join(base, 'none.js'), 'process.exit(0);'); // so no real worker can start
  // 14 s ends bus-up before its own
  // 15 s wait for a server is over.
  const up = (...args) => spawnSync(process.execPath, [BUS_UP, '--root', root, '--brain', path.join(base, 'none.js'), ...args], {
    encoding: 'utf8', timeout: 14_000, env: { ...process.env, HOME: base, USERPROFILE: base }
  });
  const owner = (pid) => {
    const dir = path.join(root, '.ai-bus', 'runtime', 'harness');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'server.lock'), JSON.stringify({ instanceId: 'other', pid }));
  };
  return { base, root, up, owner };
}

test('a server inside another program is named at once', (t) => {
  const { up, owner } = setup(t);
  owner(process.pid);
  const result = up();
  assert.equal(result.status, 1, 'bus-up must end by itself');
  assert.match(result.stderr, new RegExp(`process ${process.pid}\\) already runs the server`));
  assert.match(result.stderr, /Stop This Window's Server/);
});

test('other settings are refused before anything starts, with the command to use', async (t) => {
  const { base, root, up, owner } = setup(t);
  owner(process.pid);
  const fake = path.join(base, 'bus-supervise.js');
  fs.writeFileSync(fake, 'console.log("up"); setInterval(() => {}, 1000);');
  const child = spawn(process.execPath, [fake, '--root', root, '--workdir', root,
    '--brain', path.join(base, 'none.js'), '--seats', 'codex,grok'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const result = up('--console', 'codex');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already running in this project with other settings/);
  assert.match(result.stderr, /bus-restart\.js.* --console codex/);
});

test('a synced folder gets a warning at the first start only, and no refusal', (t) => {
  const { root, up, owner } = setup(t, 'OneDrive - Firm');
  owner(process.pid); // ends the run early, after the warning
  assert.match(up().stdout, /copied to the cloud[\s\S]*workdir/, 'the start must go on after the warning');
  fs.writeFileSync(path.join(root, '.ai-bus', 'runtime', 'harness-serve.log'), '');
  assert.doesNotMatch(up().stdout, /copied to the cloud/);
  for (const parts of [['Users', 'a', 'Library', 'CloudStorage', 'Dropbox', 'p'], ['Users', 'a', 'iCloudDrive', 'p'], ['Users', 'a', 'Dropbox (Personal)', 'p']])
    assert.equal(onSyncedDrive(parts.join('/')), true, parts.join('/'));
  for (const parts of [['Users', 'a', 'onedrive-tools', 'p'], ['Users', 'a', 'My Drivers', 'p']])
    assert.equal(onSyncedDrive(parts.join('\\')), false, parts.join('/'));
});

test('a worker with other settings is refused before anything starts, also without a supervisor', async (t) => {
  const { base, root, up } = setup(t);
  const dir = path.join(base, 'brain');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'cli.js'), 'console.log("up"); setInterval(() => {}, 1000);');
  const child = spawn(process.execPath, [path.join(dir, 'cli.js'), '--root', root, '--workdir', root,
    '--brain', path.join(base, 'other.js'), '--seat', 'grok'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const result = up();
  assert.match(result.stderr, /already running in this project with other settings/);
  assert.equal(fs.existsSync(path.join(root, '.ai-bus')), false, 'nothing was written');
});

test('a start after a night goes on, although a worker still has the turn', async (t) => {
  const { base, root } = setup(t);
  const { MailboxStore } = require('../dist/mailbox.js');
  const store = new MailboxStore(root);
  await store.ensureInitialized(['claude', 'codex']);
  await store.send({ from: 'claude', to: 'codex', kind: 'task', subject: 'evening', body: 'go on' });
  const file = path.join(root, '.ai-bus', 'runtime', 'mailbox', 'state.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(state.baton.holder, 'codex');
  state.baton.since = new Date(Date.now() - 12 * 3_600_000).toISOString();
  fs.writeFileSync(file, JSON.stringify(state));
  const result = spawnSync(process.execPath, [BUS_UP, '--root', root, '--brain', path.join(base, 'none.js'), '--brains', 'codex'],
    { encoding: 'utf8', timeout: 90_000, env: { ...process.env, HOME: base, USERPROFILE: base } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /codex's turn for 12 hours[^]*reassign --to claude[^]*brain:codex +started[^]*supervisor   started/);
});

test('a server that is just starting is waited for, not doubled and not called VS Code', async (t) => {
  const { base, root, up, owner } = setup(t);
  const dir = path.join(base, 'dist');
  fs.mkdirSync(dir);
  // The project is its working folder, and it takes the lock two seconds before it says where it answers.
  fs.writeFileSync(path.join(dir, 'harness.js'), `const fs = require('fs');
    setTimeout(() => fs.writeFileSync('.ai-bus/runtime/harness/endpoint.json', JSON.stringify({ pid: process.pid })), 3000);
    console.log('up'); setInterval(() => {}, 1000);`);
  const child = spawn(process.execPath, [path.join(dir, 'harness.js'), 'serve', '--root', '.', '--workdir', '.'],
    { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.once('data', resolve));
  owner(child.pid);
  const result = up('--brains', 'none');
  // On a busy computer it has found its address before the start looks for the first time.
  assert.match(result.stdout, /harness      (?:started|already serving)/, result.stderr);
  assert.doesNotMatch(result.stderr, /VS Code/);
  assert.equal(fs.existsSync(path.join(root, '.ai-bus', 'runtime', 'harness-serve.log')), false, 'no second server');
});

test('startup hints use status only, in parallel, with no account details or real providers', async () => {
  const { signInHint, workerSummary } = require('../scripts/bus-processes');
  const calls = [];
  const fake = (file, args, options) => {
    calls.push([file, args]);
    assert.equal(options.stdio[0], 'ignore');
    const child = new (require('node:events').EventEmitter)();
    child.stdout = new (require('node:stream').PassThrough)();
    child.stderr = new (require('node:stream').PassThrough)();
    child.kill = () => { child.killed = true; };
    child.unref = () => {};
    if (file === 'hang') return child;
    setImmediate(() => {
      child.stdout.end(file === 'empty' ? '' : JSON.stringify({loggedIn:file === 'ok',email:'private@example.com'}));
      child.stderr.end(file === 'empty' ? '' : 'secret-key\nNot logged in\n');
      child.emit('close', ['ok','negative','empty'].includes(file) ? 0 : 1);
    });
    return child;
  };
  const checks = ['codex','cli','grok'].map(kind => signInHint(kind,kind,'.',fake));
  assert.deepEqual(calls,[['codex',['login','status']],['cli',['auth','status']]]);
  assert.deepEqual(await Promise.all(checks),['not signed in','not signed in','']);
  assert.equal(await signInHint('cli','negative','.',fake),'not signed in');
  for(const kind of ['cli','codex'])assert.equal(await signInHint(kind,'empty','.',fake),'unknown');
  assert.equal(await signInHint('codex','hang','.',fake,15),'unknown');
  assert.equal(await signInHint('cli','ok','.',fake),'signed in');
  assert.equal(await signInHint('cli','bad','.',()=>{throw Error('private')}),'unknown');
  const workers = [{type:'brain',seat:'codex'}];
  assert.equal(workerSummary('codex',workers,()=>true,'unknown'),'codex: Started.');
  assert.match(workerSummary('codex',workers,()=>false),/Waiting/);
  assert.match(workerSummary('codex',undefined,()=>true),/Waiting/);
  assert.match(workerSummary('codex',[],()=>true),/Not started.*No worker/);
});

test('bus-down uses stop-only on an empty disposable project', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'empty-bus-'));
  t.after(()=>fs.rmdirSync(root));
  const result=spawnSync(process.execPath,[path.join(__dirname,'../scripts/bus-down.js'),'--root',root],{encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/nothing was running/);
  assert.deepEqual(fs.readdirSync(root),[]);
});

test('standard npm shims use Node directly and a bare batch file stays unknown',async t=>{
  const {signInHint,workerSummary}=require('../scripts/bus-processes');
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'bus-sign-in-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  for(const [kind,name,entry,args] of [
    ['codex','codex','@openai/codex/bin/codex.js',['login','status']],
    ['cli','claude','@anthropic-ai/claude-code/cli.js',['auth','status']]]){
    const shim=path.join(base,name+'.cmd'),js=path.join(base,'node_modules',entry);
    fs.writeFileSync(shim,'exit /b 17');
    assert.equal(await signInHint(kind,shim,base),'unknown');
    fs.mkdirSync(path.dirname(js),{recursive:true});
    const answer = kind === 'codex' ? 'Logged in using ChatGPT' : JSON.stringify({loggedIn:true});
    fs.writeFileSync(js,'console.log('+JSON.stringify(answer)+');process.exitCode=JSON.stringify(process.argv.slice(2))==='+JSON.stringify(JSON.stringify(args))+'?0:17');
    assert.equal(await signInHint(kind,shim,base),'signed in');
    assert.match(workerSummary(name,[{type:'brain',seat:name}],()=>true,'not signed in'),/Started\. Not signed in\. Run /);
  }
});
test('console-only installation starts successfully when the brains folder is absent', async t => {
  const { base, root } = setup(t);
  const install=path.join(root,'.ai-bus');
  fs.mkdirSync(install);
  fs.cpSync(path.join(__dirname,'..','dist'),path.join(install,'bin'),{recursive:true});
  fs.cpSync(path.join(__dirname,'..','scripts'),path.join(install,'scripts'),{recursive:true});
  assert.equal(fs.existsSync(path.join(install,'brains')),false);
  const result=spawnSync(process.execPath,[path.join(install,'scripts','bus-up.js'),'--root',root,'--console','claude','--brains','none'],{encoding:'utf8',timeout:30000,windowsHide:true,env:{...process.env,HOME:base,USERPROFILE:base}});
  assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
  assert.doesNotMatch(result.stdout,/brain:[a-z]+\s+started/);
  assert.equal(processesForRoot(listNodeProcesses(),root).filter(x=>x.type==='brain'||x.type==='supervisor').length,0);
});
test('live add/remove keeps the same harness, supervisor, other worker, roster and baton',async t=>{
 const {base,root}=setup(t),brain=path.join(base,'none.js');
 fs.writeFileSync(brain, `const fs=require('node:fs'),path=require('node:path');
 module.exports=({seat,root})=>({name:'test-brain',async takeTurn(ctx){
  if(seat==='grok'&&ctx.messages.some(m=>m.subject==='fixture busy')){
   fs.writeFileSync(path.join(root,'fixture-busy'),'started');
   while(!fs.existsSync(path.join(root,'fixture-release')))await new Promise(r=>setTimeout(r,100));
   await ctx.tools.send({to:'claude',kind:'report',subject:'fixture complete',body:'finished',preserveBaton:true});
  }
  return {done:true};
 }});
 `);
 const args=['--root',root,'--brain',brain,'--console','claude'];
 const up=(...extra)=>spawnSync(process.execPath,[BUS_UP,...args,...extra],{encoding:'utf8',timeout:95000,windowsHide:true,env:{...process.env,HOME:base,USERPROFILE:base}});
 const read=relative=>JSON.parse(fs.readFileSync(path.join(root,'.ai-bus','runtime',relative),'utf8'));
 const started=up('--brains','codex');assert.equal(started.status,0,started.stderr+'\n'+started.stdout);
 const state=read('mailbox/state.json'),endpoint=read('harness/endpoint.json');
 const initial=processesForRoot(listNodeProcesses(),root);
 const one=initial.find(x=>x.type==='brain'&&x.seat==='codex');const sup=initial.find(x=>x.type==='supervisor');
 assert.ok(one&&sup);
 const added=up('--brains','codex,grok');assert.equal(added.status,0,added.stderr+'\n'+added.stdout);
 const two=processesForRoot(listNodeProcesses(),root);
 assert.equal(two.find(x=>x.type==='brain'&&x.seat==='codex').pid,one.pid);
 assert.equal(two.find(x=>x.type==='supervisor').pid,sup.pid);
 assert.ok(two.find(x=>x.type==='brain'&&x.seat==='grok'));
 assert.equal(read('harness/endpoint.json').instanceId,endpoint.instanceId);
 assert.deepEqual(read('mailbox/state.json').baton,state.baton);
 assert.ok(read('mailbox/state.json').agents.includes('grok'));
 const repeat=up('--brains','codex,grok');assert.equal(repeat.status,0,repeat.stderr);assert.match(repeat.stdout,/already running/);
 const store=new (require('../dist/mailbox.js').MailboxStore)(root);
 const task=await store.send({from:'claude',to:'grok',kind:'task',subject:'fixture busy',body:'wait for test marker',preserveBaton:true});
 const waitFor=async(predicate,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){const result=await predicate();if(result)return result;await new Promise(r=>setTimeout(r,200));}assert.fail('timed out waiting for fixture');};
 await waitFor(()=>fs.existsSync(path.join(root,'fixture-busy')));
 const removed=up('--brains','codex');assert.equal(removed.status,0,removed.stderr+'\n'+removed.stdout);
 assert.match(removed.stdout,/request saved/);
 assert.ok(processesForRoot(listNodeProcesses(),root).some(x=>x.type==='brain'&&x.seat==='grok'),'active worker was not killed');
 assert.ok((await store.inbox('grok')).some(x=>x.seq===task.seq),'task is still unread while active');
 fs.writeFileSync(path.join(root,'fixture-release'),'go');
 await waitFor(()=>!processesForRoot(listNodeProcesses(),root).some(x=>x.type==='brain'&&x.seat==='grok'));
 assert.equal((await store.inbox('grok')).some(x=>x.seq===task.seq),false,'current task completed before clean exit');
 assert.ok((await store.inbox('claude')).some(x=>x.subject==='fixture complete'));
 const after=processesForRoot(listNodeProcesses(),root);
 assert.equal(after.find(x=>x.type==='brain'&&x.seat==='codex').pid,one.pid);
 assert.equal(after.find(x=>x.type==='supervisor').pid,sup.pid);assert.ok(!after.some(x=>x.type==='brain'&&x.seat==='grok'));
 assert.equal(read('harness/endpoint.json').instanceId,endpoint.instanceId);
 assert.ok(read('mailbox/state.json').agents.includes('grok'));assert.deepEqual(read('mailbox/state.json').baton,state.baton);
 assert.equal(read('brain-grok.drained.json').pid,two.find(x=>x.type==='brain'&&x.seat==='grok').pid);
 assert.deepEqual(read('managed-workers.json').seats,['codex']);
 const none=up('--brains','none');assert.equal(none.status,0,none.stderr+'\n'+none.stdout);
 assert.equal(processesForRoot(listNodeProcesses(),root).filter(x=>x.type==='brain').length,0);
 assert.deepEqual(read('managed-workers.json').seats,[]);
 assert.equal(read('harness/endpoint.json').instanceId,endpoint.instanceId);
 assert.deepEqual(read('mailbox/state.json').baton,state.baton);
});
