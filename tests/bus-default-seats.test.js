const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
require('./helpers/require-fresh-dist')();
const scriptStage = require('./helpers/script-stage');
const { workerSeats } = require('../scripts/bus-processes');

const SCRIPTS = path.join(__dirname, '..', 'scripts');

test('workers are everybody but the pilot, unless --brains says otherwise', () => {
  for (const [pilot, brains, expected] of [
    ['claude', undefined, ['codex', 'grok']],
    ['codex', undefined, ['claude', 'grok']],
    ['grok', undefined, ['claude', 'codex']],
    ['claude', ' codex, grok', ['codex', 'grok']],
    ['claude', 'codex', ['codex']],
    ['claude', 'none', []],
    ['claude', '', []],
    ['claude', 'codex,,grok', ['codex', '', 'grok']]   // refused later, never repaired in silence
  ]) {
    assert.deepEqual(workerSeats(pilot, brains), expected, `pilot ${pilot}, --brains ${brains}`);
  }
  assert.throws(() => workerSeats('claude', 'none,codex'), /none/);
});

test('bus-up uses this rule', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-seats-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  // An unknown pilot leaves three workers. That is one too many, so bus-up names them and
  // stops before it starts or writes anything.
  const result = spawnSync(process.execPath, [path.join(SCRIPTS, 'bus-up.js'), '--root', root, '--console', 'nobody'],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /3 brains requested \(claude, codex, grok\)/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('bus-restart hands the same workers on to bus-up', (t) => {
  const stage = scriptStage(t, ['bus-supervise.js', 'bus-restart.js']);
  stage.programs([]);
  // This stand-in writes down what it was told and refuses, so nothing starts.
  stage.write('stage/scripts/bus-up.js', `require('node:fs').writeFileSync(
    ${JSON.stringify(stage.file('told.json'))}, JSON.stringify(process.argv)); process.exit(3);`);
  for (const [options, expected] of [
    [['--console', 'codex'], ['claude', 'grok']],
    [['--console', 'claude', '--brains', 'none'], []]
  ]) {
    assert.equal(stage.run('bus-restart.js', options).status, 1);
    const told = JSON.parse(fs.readFileSync(stage.file('told.json'), 'utf8'));
    const value = (name) => told[told.indexOf(name) + 1];
    assert.deepEqual(workerSeats(value('--console'), value('--brains')), expected);
  }
});

test('bus-up refuses a third brain', () => {
  // Three brains means one wallet is driving two seats at once.
  const result = spawnSync(process.execPath, [
    path.join(SCRIPTS, 'bus-up.js'),
    '--root', path.join(__dirname, '..'),
    '--console', 'claude',
    '--brains', 'codex,grok,worker'
  ], { encoding: 'utf8', windowsHide: true });

  assert.equal(result.status, 2, 'a third brain must be refused before anything starts');
  assert.match(result.stderr, /at most 2 can be active/i);
});

test('bus-up refuses to give the pilot a brain as well', () => {
  const result = spawnSync(process.execPath, [
    path.join(SCRIPTS, 'bus-up.js'),
    '--root', path.join(__dirname, '..'),
    '--console', 'grok',
    '--brains', 'grok,claude'
  ], { encoding: 'utf8', windowsHide: true });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /also in --brains/i);
});


test('startup additive init preserves existing custom/remote seats, mail, baton and configured limit; restart delegates it', async t=>{
  require('./helpers/require-fresh-dist')();
  const os=require('node:os'),root=fs.mkdtempSync(path.join(os.tmpdir(),'pab-roster-startup-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:30}));
  const {MailboxStore}=require('../dist/mailbox'),bus=new MailboxStore(root);
  await bus.ensureInitialized(['claude','custom-role','duet'],123);
  const mail=await bus.send({from:'claude',to:'duet',kind:'task',subject:'Fixture pending remote work',body:'Preserve this exact task.'});
  const before=await bus.snapshot(),beforeMail=await bus.show(mail.seq);
  const cli=path.join(__dirname,'..','dist','mailbox.js');
  const invoke=(args)=>spawnSync(process.execPath,[cli,'init','--root',root,...args],{encoding:'utf8',windowsHide:true});
  const result=invoke(['--add-agents','--agents','claude,codex,grok','--max-rounds','6000']);
  assert.equal(result.status,0,result.stderr);
  const after=await bus.snapshot();
  assert.deepEqual(new Set(after.agents),new Set(['claude','custom-role','duet','codex','grok']));
  assert.deepEqual(after.baton,before.baton);assert.equal(after.maxRounds,before.maxRounds);
  assert.deepEqual(await bus.show(mail.seq),beforeMail);
  assert.notEqual(invoke(['--add-agents','false','--agents','claude']).status,0);
  assert.deepEqual((await bus.snapshot()).agents,after.agents);
  assert.match(fs.readFileSync(path.join(SCRIPTS,'bus-up.js'),'utf8'),/mailbox\(\['init', '--add-agents'/);
 });


test('read-only startup preflight retains existing custom/remote roster and reverse refuses before stop',async t=>{
  require('./helpers/require-fresh-dist')();
  const os=require('node:os'),root=fs.mkdtempSync(path.join(os.tmpdir(),'pab-start-preflight-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:30}));
  const {MailboxStore}=require('../dist/mailbox'),bus=new MailboxStore(root);
  const invoke=(script,args)=>spawnSync(process.execPath,[path.join(SCRIPTS,script),'--root',root,...args],{encoding:'utf8',windowsHide:true});
  const fresh=invoke('bus-up.js',['--check','--console','claude','--brains','codex,grok']);
  assert.equal(fresh.status,0,fresh.stderr);assert.equal(fs.existsSync(path.join(root,'.ai-bus')),false);
  await bus.ensureInitialized(['claude','Duet','custom-role']);
  const mail=await bus.send({from:'claude',to:'Duet',kind:'task',subject:'Fixture unread remote work',body:'Preserve these exact bytes.'});
  const runtime=path.join(root,'.ai-bus','runtime','mailbox'),state=path.join(runtime,'state.json'),before=fs.readFileSync(state),message=await bus.show(mail.seq);
  const valid=invoke('bus-up.js',['--check','--console','claude','--brains','codex,grok']);
  assert.equal(valid.status,0,valid.stderr);assert.match(valid.stdout,/kept\s+Duet, custom-role/i);
  assert.deepEqual(fs.readFileSync(state),before);assert.deepEqual(await bus.show(mail.seq),message);
  for(const args of [
    ['--console','claude','--brains','claude,codex'],['--console','claude','--brains','codex,grok,worker'],
    ['--console','claude','--brains','codex,codex'],['--console','claude','--brains','codex,,grok'],
    ['--console','duet','--brains','codex'],['--console'],['--console','claude','--console','grok'],
    ['--brains'],['--brain',path.join(root,'missing.js')],['--lease-timeout-s','NaN'],['--unknown','x']
  ]){
    const bad=invoke('bus-restart.js',args);
    assert.notEqual(bad.status,0,JSON.stringify(args));assert.doesNotMatch(bad.stdout,/stopping\s+\d/);
    assert.deepEqual(fs.readFileSync(state),before);assert.deepEqual(await bus.show(mail.seq),message);
  }
});
