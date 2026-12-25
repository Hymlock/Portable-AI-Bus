require('./helpers/require-fresh-dist')();
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const tickCli = path.resolve(__dirname, '..', 'scripts', 'bus-tick.js');

test('tick derives unread counts from durable inbox messages', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-ai-bus-tick-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const mailbox = path.join(root, '.ai-bus', 'runtime', 'mailbox');
  const inbox = path.join(mailbox, 'inbox');
  await fs.mkdir(inbox, { recursive: true });
  await fs.writeFile(path.join(mailbox, 'state.json'), JSON.stringify({
    round: 7,
    maxRounds: 20,
    halted: false,
    baton: { holder: 'codex', since: new Date().toISOString() }
  }));
  const messages = [
    { seq: 1, to: 'codex', read: false },
    { seq: 2, to: 'claude', read: false },
    { seq: 3, to: 'codex', read: false },
    { seq: 4, to: 'grok', read: true }
  ];
  await Promise.all(messages.map((message) => fs.writeFile(
    path.join(inbox, `${String(message.seq).padStart(6, '0')}.json`),
    JSON.stringify(message)
  )));

  const { stdout } = await execFileAsync(process.execPath, [
    tickCli, '--root', root, '--seat', 'hymlock', '--once'
  ], { windowsHide: true });
  assert.match(stdout, /pilot:hymlock/);
  assert.match(stdout, /baton:codex/);
  assert.match(stdout, /round:7\/20/);
  assert.match(stdout, /unread:claude:1 codex:2/);
  assert.doesNotMatch(stdout, /grok:1/);
  assert.doesNotMatch(stdout, /STALE-CODE/,
    'matching / absent stale-code notices must not add noise to the operator tick');
});

test('tick surfaces a persisted stale-code notice on the operator wake line', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-ai-bus-tick-stale-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const mailbox = path.join(root, '.ai-bus', 'runtime', 'mailbox');
  await fs.mkdir(path.join(mailbox, 'inbox'), { recursive: true });
  await fs.writeFile(path.join(mailbox, 'state.json'), JSON.stringify({
    round: 3,
    maxRounds: 20,
    halted: false,
    baton: { holder: 'grok', since: new Date().toISOString() }
  }));
  await fs.writeFile(path.join(root, '.ai-bus', 'runtime', 'stale-code.json'), JSON.stringify({
    version: 1,
    autoRestart: false,
    seats: [
      { seat: 'codex', warning: 'codex stale-code: dist changed after pid 9 loaded it' },
      { seat: 'grok', warning: 'grok stale-code: dist changed after pid 8 loaded it' }
    ]
  }));

  const { stdout } = await execFileAsync(process.execPath, [
    tickCli, '--root', root, '--seat', 'hymlock', '--once'
  ], { windowsHide: true });
  assert.match(stdout, /STALE-CODE codex,grok/);
  assert.match(stdout, /bus-restart/);
  assert.doesNotMatch(stdout, /auto-restart|restarting brains/i);
});

test('tick still emits a wake signal when the mailbox is unreadable', async () => {
  const missing = path.join(os.tmpdir(), `portable-ai-bus-missing-${process.pid}-${Date.now()}`);
  const { stdout } = await execFileAsync(process.execPath, [tickCli, '--root', missing, '--once'], {
    windowsHide: true
  });
  assert.match(stdout, /^tick .* MAILBOX UNREADABLE:/);
});

test('remote attention and stale host are visible without mailbox state; corrupt metadata is not printed',async t=>{
 const {RemoteHostController,remoteAttentionLines,clearRemoteAttention}=require('../dist/remote-host-controller');
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'pab-tick-remote-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:30}));
 const now=Date.now(),membership={schemaVersion:1,approvalDigest:'a'.repeat(64),state:'active',root,seat:'remote',repoId:1,issueId:2,acceptedAt:now,windowMs:600000,maxPolls:5,pollMs:60000,includeExisting:false};
 const c=new RemoteHostController(membership,{now:()=>now,membership:()=>membership,eventHealthy:()=>false,
   select:async seq=>({id:'task-'+seq,seq,digest:'b'.repeat(64),sender:'alice',createdAt:now}),
   export:async()=> 'outstanding',import:async()=> 'held',discover:async()=>({candidates:[],attention:[{commentId:25,reason:'edited'}]})});
 await c.onMailbox(7);await c.tick();
 const h=path.join(root,'.ai-bus','runtime','remote-host'),file=path.join(path.dirname(h),'remote-attention.json');
 const lock=path.join(h,'controller.lock'),actual=JSON.parse(await fs.readFile(lock,'utf8'));
 if(actual.born!=='unknown')assert.ok(!remoteAttentionLines(root).some(x=>x.includes('host_not_observed')||x.includes('host_unverified')));
 await c.close();
 const d=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(d.rows.length,1);
 const stale={pid:process.pid,pin:d.rows[0].pin,born:process.platform==='linux'?'linux:00000000-0000-0000-0000-000000000000:1':'win:111111111111111111'};
 await fs.writeFile(lock,JSON.stringify(stale));
 const {stdout}=await execFileAsync(process.execPath,[tickCli,'--root',root,'--once'],{windowsHide:true});
 assert.match(stdout,/MAILBOX UNREADABLE/);assert.match(stdout,/REMOTE-HELD task 7 for alice - edited comment 25/);
 if(actual.born!=='unknown')assert.match(stdout,/host_not_observed/);
 else assert.match(stdout,/host_not_observed|host_unverified/);
 assert.deepEqual(JSON.parse(await fs.readFile(lock,'utf8')),stale,'tick is not a lock owner');
 assert.throws(()=>clearRemoteAttention(root,d.rows[0].key),/EEXIST/);
 await fs.unlink(lock);assert.equal(clearRemoteAttention(root,d.rows[0].key).status,'cleared');
 assert.ok(!remoteAttentionLines(root).some(x=>x.includes('edited comment')));
 const saved=file+'.fixture';await fs.rename(file,saved);
 assert.deepEqual(remoteAttentionLines(root),['REMOTE-HELD attention records unavailable; inspect local state'],'lost initialized file is not an empty notice set');
 await fs.rename(saved,file);
 await fs.writeFile(file,JSON.stringify({...d,raw:'PRIVATE-DO-NOT-PRINT'}));
 const lines=remoteAttentionLines(root);
 assert.deepEqual(lines,['REMOTE-HELD attention records unavailable; inspect local state']);
});

test('the status line says who has to empty a full inbox', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-ai-bus-tick-full-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const mailbox = path.join(root, '.ai-bus', 'runtime', 'mailbox');
  await fs.mkdir(path.join(mailbox, 'inbox'), { recursive: true });
  await fs.writeFile(path.join(mailbox, 'state.json'), JSON.stringify({ round: 1, maxRounds: 20, retention: { maxUnreadPerSeat: 5 } }));
  for (let seq = 1; seq <= 5; seq += 1) await fs.writeFile(path.join(mailbox, 'inbox', `00000${seq}.json`), JSON.stringify({ seq, to: seq === 5 ? 'grok' : 'claude', read: false }));
  const { stdout } = await execFileAsync(process.execPath, [tickCli, '--root', root, '--seat', 'claude', '--once'], { windowsHide: true });
  assert.match(stdout, /INBOX claude 4\/5: nobody is reading them\. If it has a chat window, write there "Please read your bus mail\."/);
  assert.doesNotMatch(stdout, /INBOX grok/);
});
