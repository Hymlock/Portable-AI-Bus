const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/**
 * ANY funded vendor can pilot the chat interface; the OTHER TWO spin up as brains.
 *
 * So the shape is a rule, not a fixed pairing: brains = funded seats minus whoever is piloting,
 * and never more than two. Hardcoding `codex,grok` is only correct while claude happens to hold
 * the chat interface, and silently wrong the moment codex or grok does.
 *
 * Live cost of getting this wrong: the defaults were `--console codex --brains claude,codex,grok`
 * - a redundant claude brain beside the chat interface that already drives that seat, plus codex
 * as both console and brain. A third brain can only mean one wallet driving two seats at once,
 * which is exactly what the retired `worker` seat did on codex's wallet.
 *
 * Read as text rather than by requiring the scripts, which execute on import.
 */

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const FUNDED = ['claude', 'codex', 'grok'];

function defaultsOf(file) {
  const source = fs.readFileSync(path.join(SCRIPTS, file), 'utf8');
  const consoleSeat = source.match(/option\(\s*'--console',\s*'([^']+)'\s*\)/);
  assert.ok(consoleSeat, `${file}: no --console default found`);
  const derived = /FUNDED_SEATS\s*\.filter\(\s*\(\s*seat\s*\)\s*=>\s*seat\s*!==\s*consoleSeat\s*\)/;
  return { file, consoleSeat: consoleSeat[1], derivesBrains: derived.test(source), source };
}

for (const file of ['bus-up.js', 'bus-restart.js']) {
  test(`${file} derives the brain list from whoever is piloting`, () => {
    const { consoleSeat, derivesBrains, source } = defaultsOf(file);
    assert.ok(FUNDED.includes(consoleSeat), `default pilot ${consoleSeat} is not a funded vendor`);
    assert.ok(derivesBrains,
      `${file} must default --brains to the funded seats MINUS the console seat. A hardcoded pair `
      + 'is only right while one particular seat pilots.');
    assert.ok(/FUNDED_SEATS\s*=\s*\[\s*'claude',\s*'codex',\s*'grok'\s*\]/.test(source),
      'the funded roster must be stated once, so the two scripts cannot drift apart');
  });
}

test('every possible pilot yields exactly the other two as brains', () => {
  // The rule has to hold for all three, not just the seat that happens to be piloting today.
  for (const pilot of FUNDED) {
    const brains = FUNDED.filter((seat) => seat !== pilot);
    assert.equal(brains.length, 2, `${pilot} piloting must leave exactly two brains`);
    assert.ok(!brains.includes(pilot), 'the pilot must never also hold a brain');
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
  assert.match(defaultsOf('bus-up.js').source,/mailbox\(\['init', '--add-agents'/);
  assert.match(defaultsOf('bus-restart.js').source,/path.join\(repo, 'scripts', 'bus-up.js'\)/);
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
