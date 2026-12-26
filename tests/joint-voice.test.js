const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
require('./helpers/require-fresh-dist')();
const { CapabilityRunner } = require('../dist/capabilities');
const { jointVoice } = require('../bin/joint-voice');

// No test here starts the real helper, touches sound or opens a microphone. A small stand-in
// takes the place of voice.py, and Node takes the place of Python.
const STAND_IN = `
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const [command, ...rest] = process.argv.slice(2), state = rest[rest.indexOf('--dir') + 1], mark = path.join(state, 'on');
fs.mkdirSync(state, { recursive: true });
fs.appendFileSync(path.join(state, 'calls.txt'), command + '\\n');
if (command === 'on') fs.writeFileSync(path.join(state, 'seen'), rest[rest.indexOf('--seen') + 1]);
const mode = fs.existsSync(path.join(state, 'mode')) ? fs.readFileSync(path.join(state, 'mode'), 'utf8') : '';
const fixed = path.join(state, 'answer.json');
if (command === 'status' && fs.existsSync(fixed)) { const a = JSON.parse(fs.readFileSync(fixed, 'utf8')); console.log(a.text); process.exit(a.code); }
if (command === 'on' && mode === 'hang') setInterval(() => {}, 1000);
else if (command === 'on' && mode === 'slow') {
  const busy = path.join(state, 'starting'), cancel = path.join(state, 'cancel'); fs.writeFileSync(busy, '');
  setInterval(() => { if (fs.existsSync(cancel)) { fs.rmSync(busy); console.log('Turned off while starting.'); process.exit(1); } }, 20);
} else if (command !== 'on' && fs.existsSync(path.join(state, 'starting'))) {
  if (command === 'status') { console.log('Starting.'); process.exit(1); }
  setInterval(() => { if (!fs.existsSync(path.join(state, 'starting'))) { console.log('Off. All sound is back.'); process.exit(0); } }, 20);
} else if (command === 'on') {
  if (fs.existsSync(mark)) { console.log('It is already on.'); process.exit(1); }
  // Keeps the output pipes, as a careless helper might.
  const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'inherit' });
  helper.unref(); fs.writeFileSync(mark, String(helper.pid)); console.log('On.'); process.exit(0);
} else if (command === 'off') {
  if (!fs.existsSync(mark)) { console.log('Already off. All sound is back.'); process.exit(0); }
  try { process.kill(Number(fs.readFileSync(mark, 'utf8'))); } catch {}
  fs.rmSync(mark); console.log('Off. All sound is back.');
} else console.log(fs.existsSync(mark) ? 'On.' : 'Off. All sound is back.');
`;

async function setup(t, settings) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-voice-'));
  const helper = path.join(root, 'helper-files');
  const state = path.join(root, 'state');
  await fs.mkdir(path.join(root, '.ai-bus'), { recursive: true });
  await fs.mkdir(path.join(root, 'models'));
  await fs.mkdir(path.join(helper, 'voice'), { recursive: true });
  await fs.mkdir(path.join(helper, 'helper'), { recursive: true });
  await fs.writeFile(path.join(helper, 'package.json'), '{"type":"commonjs"}');
  // Node runs a file with an unknown extension as CommonJS, so the stand-in can keep the real name.
  await fs.writeFile(path.join(helper, 'voice', 'voice.py'), STAND_IN);
  await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify({ version: 1, capabilities: [{ id: 'joint-voice.on', command: 'node', allowedSeats: ['claude'] }] }));
  if (settings !== null) {
    await fs.writeFile(path.join(root, '.ai-bus', 'joint-voice.json'), JSON.stringify({
      virtualMicrophone: false, // this owner has decided against the spoken mute
      python: process.execPath,
      node: process.execPath,
      models: path.join(root, 'models'),
      assistants: [{ id: 'a', name: 'One', app: 'FirstApp' }, { id: 'b', name: 'Two', app: 'Second App' }],
      ...settings
    }));
  }
  const ask = (command, options = {}) => jointVoice(command, { root, helper, state, platform: 'win32', pipes: () => [], ...options });
  t.after(async () => {
    await ask('off').catch(() => {});
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const calls = async () => (await fs.readFile(path.join(state, 'calls.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return { root, helper, state, ask, calls };
}

test('the spoken mute is offered until the owner has decided, and every step says what comes next', async (t) => {
  const { microphone, signIn } = require('../bin/joint-voice.js');
  const { root, ask } = await setup(t, { virtualMicrophone: undefined });
  const file = path.join(root, '.ai-bus', 'joint-voice.json'), read = async () => JSON.parse(await fs.readFile(file, 'utf8'));
  assert.match((await ask('on')).text, /spoken mute isn't set up.*microphone look.*microphone without/); await ask('off');
  let asked = [];
  const answers = (value) => async (program, args) => { asked.push(args.join(' ')); return { code: 0, output: typeof value === 'string' ? value : JSON.stringify(value) }; };
  const go = (what, name, value) => microphone(what, name, { root, platform: 'win32', shell: answers(value) });
  const steam = { speaker: 'Speakers (Steam Streaming Microphone)', usedBy: [] }, cable = { speaker: 'CABLE Input (VB-Audio Virtual Cable)', usedBy: [] };
  assert.match((await go('look', '', { ok: true, found: [steam, cable] })).text, /use "CABLE Input/);
  assert.match((await go('look', '', { ok: true, found: [{ ...cable, usedBy: ['OBS'] }] })).text, /in use by OBS.*offer VB-CABLE/);
  asked = [];
  const before = await go('install', undefined, {});
  assert.equal(before.code, 1); assert.deepEqual(asked, []); // nothing starts before the owner has agreed
  for (const words of ['made by VB-Audio', 'www.vb-cable.com', 'VB-CABLE is a donationware, all participations are welcome.', 'Companies need licences']) assert.ok(before.text.includes(words), words);
  assert.match((await go('install', '--yes', { ok: true, speaker: cable.speaker, defaultsKept: true })).text, /installed.*use "CABLE Input/);
  assert.equal((await go('use', cable.speaker, { ok: false, why: 'Nothing came out.' })).code, 1); assert.equal((await read()).virtualMicrophone, undefined);
  assert.equal((await go('use', cable.speaker, 'no JSON')).code, 1); assert.equal((await read()).virtualMicrophone, undefined);
  assert.match((await go('use', cable.speaker, { ok: true })).text, /Shall the microphone helper start when you sign in/);
  assert.equal((await read()).virtualMicrophone, cable.speaker); assert.deepEqual((await read()).assistants.map((item) => item.switchMicrophone), ['next call', 'next call']);
  assert.doesNotMatch((await ask('on')).text, /spoken mute/); await ask('off');
  assert.match((await signIn('on', { root, platform: 'win32', shell: answers('is on') })).text, /^On: .*does not listen, record or mute/);
  assert.match(asked.at(-1), /--headless .*bridge\.mjs" "microphone" "--config"/);
  assert.match((await signIn('off', { root, platform: 'win32', shell: answers('is off') })).text, /^Off: .*may have to be started again/);
  assert.equal((await signIn('off', { root, platform: 'win32', shell: answers('is on') })).code, 1);
  // Only the project that has the entry in Windows may change it, and only then does the helper let go.
  const state = path.join(root, 'state'), stays = path.join(state, 'microphone-stays'), there = () => fs.access(stays).then(() => true, () => false), other = 'is other C:\\Other one';
  const sign = (what, answer) => signIn(what, { root, state, platform: 'win32', shell: answers(answer) });
  await sign('on', 'is on'); assert.equal(await there(), true);
  for (const what of ['status', 'off', 'forget']) { const got = await sign(what, other); assert.equal(got.code, 0); assert.equal(got.other, true); assert.match(got.text, /^Off for this project.*C:\\Other one\./); assert.equal(await there(), true); }
  assert.equal((await sign('on', other)).code, 1);
  for (const what of ['off', 'forget']) assert.match((await sign(what, 'is off'), asked.at(-1)), /if \(\$mine\) \{ \$t \| Unregister/);
  assert.equal(await there(), false);
  await go('without', '', 'is off'); assert.equal((await read()).virtualMicrophone, false);
  assert.doesNotMatch((await ask('on')).text, /spoken mute/);
  assert.equal((await signIn('on', { root, platform: 'win32', shell: answers('is on') })).code, 1); // of no use then
});

test('Windows itself is asked whose sign-in entry it is, and any doubt changes nothing', { skip: process.platform !== 'win32' }, async (t) => {
  const { signIn } = require('../bin/joint-voice.js'), { execFile } = require('node:child_process');
  const { root } = await setup(t, { virtualMicrophone: 'CABLE Input' }), state = path.join(root, 'state'), elsewhere = path.join(root, 'other'); await fs.mkdir(elsewhere);
  const entry = (dir) => `[pscustomobject]@{ Actions = @([pscustomobject]@{ Arguments = '--headless "node" "--config" "${dir}\\.ai-bus\\joint-voice.json" "--dir" "x"' }) }`;
  // The real script runs, but the module with the real commands can't be loaded in it, and the entry has another name. So it can never reach the entry of whoever runs this test.
  const go = (what, now) => { let did = ''; return signIn(what, { root, state, platform: 'win32', shell: (program, args) => new Promise((resolve) => {
    const fake = `Import-Module Microsoft.PowerShell.Management, Microsoft.PowerShell.Utility; $PSModuleAutoLoadingPreference = 'None'; $script:e = ${now}; function Get-ScheduledTask { [CmdletBinding()]param($TaskPath, $TaskName) if ($script:e -is [scriptblock]) { & $script:e } elseif ($script:e) { $script:e } else { Write-Error 'none' -Category ObjectNotFound } }; `
      + 'function Unregister-ScheduledTask { [CmdletBinding(SupportsShouldProcess)]param([Parameter(ValueFromPipeline)]$x) process { [Console]::WriteLine("DID remove"); $script:e = $null } }; '
      + 'function Register-ScheduledTask { [CmdletBinding()]param($TaskName, $Description, $Action, $Settings, $Trigger, [switch]$Force) [Console]::WriteLine("DID write force=$Force"); $script:e = [pscustomobject]@{ Actions = @($Action) } }; '
      + 'function New-ScheduledTaskAction { param($Execute, $Argument) [pscustomobject]@{ Arguments = $Argument } }; function New-ScheduledTaskTrigger { param([switch]$AtLogOn, $User) 1 }; function New-ScheduledTaskSettingsSet { param([switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, $ExecutionTimeLimit) 1 }; if (Get-Module ScheduledTasks) { exit 9 }; ';
    execFile(program, [...args.slice(0, -1), fake + args.at(-1).replaceAll('Portable AI Bus microphone', 'no real entry')], { windowsHide: true, encoding: 'utf8' }, (error, out) => { did = (out.match(/DID .*/g) ?? []).map((l) => l.trim()).join(); resolve({ code: error ? 1 : 0, output: out.trim() }); });
  }) }).then((got) => ({ ...got, did })); };
  const is = async (what, now, code, words, did = '') => { const got = await go(what, now); assert.equal(got.code, code, `${what} ${now} ${got.text}`); assert.match(got.text, words); assert.equal(got.did, did, `${what} ${now}`); };
  await is('status', '$null', 0, /^Off: /); await is('on', '$null', 0, /^On: /, 'DID write force=False'); await is('on', entry(root), 0, /^On: /, 'DID write force=True'); await is('off', entry(root), 0, /^Off: /, 'DID remove');
  // Another project's, also when its settings are missing or its drive is away.
  const away = ['Q', 'Y', 'X', 'W'].find((l) => !require('node:fs').existsSync(`${l}:\\`));
  for (const dir of [elsewhere, `${away}:\\Project`]) { await is('on', entry(dir), 1, /^Not changed: /); await is('off', entry(dir), 0, /^Off for this project/); }
  await is('on', entry(path.join(root, 'gone')), 0, /^On: /, 'DID write force=True');
  // Not to be read, or not ours: nobody's guess.
  for (const now of ["{ Write-Error 'no access' -Category PermissionDenied }", "[pscustomobject]@{ Actions = @([pscustomobject]@{ Arguments = 'something else' }) }"]) for (const what of ['status', 'on', 'off', 'forget']) await is(what, now, 1, /did not confirm/);
});

test('every program gets back the microphone it had, and a doubtful answer from Windows never costs the note of it', { skip: process.platform !== 'win32' }, async (t) => {
  const { execFileSync } = require('node:child_process'), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-before-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const code = path.join(__dirname, '..', 'bin', 'joint-voice', 'helper'), script = path.join(dir, 'try.ps1'), note = path.join(dir, 'before');
  await fs.writeFile(script, `$ErrorActionPreference = 'Stop'; Add-Type -Path '${path.join(code, 'Pass.cs')}', '${path.join(code, 'PassFiles.cs')}' -ReferencedAssemblies System
$cable = [Mics]::Full('cable'); $script:pids = 1, 2; $script:has = @{ 2 = @('own', '', 'own') }; $script:readFails = $false; $script:writeFails = @(); $script:there = $true
[Before]::Running = { param($a) [int[]]$script:pids }; [Before]::There = { param($f) $script:there }
[Before]::Read = { param($p) if ($script:readFails) { throw 'no answer' }; if ($script:has.ContainsKey($p)) { [string[]]@($script:has[$p]) } else { $null } }
[Before]::Write = { param($p, $r, $f) if ($script:writeFails -contains $f) { throw 'refused' }; $script:has[$p][$r] = $f }
function Fresh { $script:has = @{ 2 = @('own', '', 'own') }; $script:readFails = $false; $script:writeFails = @(); $script:there = $true; Remove-Item '${note}' -ErrorAction Ignore; [Before]::Load('${note}') }
function Now($what) { [Console]::WriteLine("$what=" + ($script:has[2] -join '|').Replace($cable, 'CABLE') + ' note=' + [Before]::Has('App')) }
Fresh; "silent process: $([Before]::Lend('App', 1, 'cable'))"; Now 'a'; "lend: $([Before]::Lend('App', 2, 'cable'))"; Now 'b'
[Before]::Load('${note}'); "back after a restart: $([Before]::Back('App', 'cable'))"; Now 'c'
Fresh; $script:readFails = $true; "lend unread: $([Before]::Lend('App', 2, 'cable'))"; Now 'd'
Fresh; $null = [Before]::Lend('App', 2, 'cable'); $script:readFails = $true; "back unread: $([Before]::Back('App', 'cable'))"; Now 'e'; $script:readFails = $false; $script:pids = 1; "only silent processes: $([Before]::Back('App', 'cable'))"; Now 'f'; $script:pids = 1, 2
$script:writeFails = 'own'; "refused, still there: $([Before]::Back('App', 'cable'))"; Now 'g'; $script:there = $false; "refused, gone: $([Before]::Back('App', 'cable'))"; Now 'h'
Fresh; $null = [Before]::Lend('App', 2, 'cable'); $script:has[2][0] = 'new'; "user chose another: $([Before]::Back('App', 'cable'))"; Now 'i'
Fresh; $script:has[2] = @($cable, $cable, $cable); $null = [Before]::Lend('App', 2, 'cable'); "user's own cable: $([Before]::Back('App', 'cable'))"; Now 'j'
`);
  const lines = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).filter((l) => l && !/^(lend|back): (?!True|False)/.test(l));
  assert.deepEqual(lines, ['silent process: False', 'a=own||own note=False', 'lend: True', 'b=CABLE|CABLE|CABLE note=True', 'back after a restart: True', 'c=own||own note=False',
    'lend unread: False', 'd=own||own note=False', 'back unread: False', 'e=CABLE|CABLE|CABLE note=True', 'only silent processes: False', 'f=CABLE|CABLE|CABLE note=True',
    'refused, still there: False', 'g=CABLE||CABLE note=True', 'refused, gone: True', 'h=|| note=False', 'user chose another: True', 'i=new||own note=False', "user's own cable: True", 'j=CABLE|CABLE|CABLE note=False']);
});

test('nobody says Off who could not look: a helper from another place, or one in the older folder', async (t) => {
  const { root, helper, state, ask } = await setup(t, null);
  for (const pipes of [() => ['voice-bridge-abc'], () => { throw new Error('no access'); }]) for (const command of ['off', 'status']) {
    const unsure = await ask(command, { pipes });
    assert.equal(unsure.code, 1, command);
    assert.match(unsure.text, /could not be checked/);
    assert.equal((await ask(command, { pipes, helper: path.join(root, 'nothing') })).code, 1);
  }
  const oldState = path.join(root, 'old');
  await fs.mkdir(oldState);
  await fs.writeFile(path.join(oldState, 'python.json'), JSON.stringify({ python: process.execPath }));
  await fs.writeFile(path.join(oldState, 'status.json'), '{}');
  // Something is left in both: neither may hide the other.
  await fs.mkdir(path.join(state, 'gate'), { recursive: true });
  await fs.writeFile(path.join(state, 'gate', 'a.txt'), 'mine\tFirstApp');
  await ask('off', { oldState });
  assert.match(await fs.readFile(path.join(state, 'calls.txt'), 'utf8'), /off/);
  for (const place of [oldState, state]) await fs.access(path.join(place, 'cancel'));
  const lost = path.join(root, 'lost');
  await fs.mkdir(path.join(lost, 'gate'), { recursive: true });
  await fs.writeFile(path.join(lost, 'gate', 'a.txt'), 'mine\tFirstApp');
  assert.equal((await ask('status', { oldState: lost, state: path.join(root, 'empty') })).code, 1, 'notes about silent programs, and nobody to read them');
  assert.match(await fs.readFile(path.join(oldState, 'calls.txt'), 'utf8'), /off/);
});

test('on passes the last request to stop, and first brings back the sound of an older run', async (t) => {
  const { root, state, ask } = await setup(t);
  const oldState = path.join(root, 'old');
  await fs.mkdir(path.join(oldState, 'gate'), { recursive: true });
  await fs.writeFile(path.join(oldState, 'gate', 'a.txt'), 'mine\tFirstApp');
  await ask('off');
  const word = await fs.readFile(path.join(state, 'cancel'), 'utf8');
  await ask('off');
  const newer = await fs.readFile(path.join(state, 'cancel'), 'utf8');
  assert.ok(word && newer && word !== newer, 'every request is a new word');
  assert.equal((await ask('on', { oldState })).code, 0);
  assert.equal(await fs.readFile(path.join(state, 'seen'), 'utf8'), newer);
  assert.equal(await fs.readFile(path.join(oldState, 'calls.txt'), 'utf8'), 'off\n');
});

test('status says on when one of the two folders is on, whatever the other one says', async (t) => {
  const { root, state, ask } = await setup(t);
  const oldState = path.join(root, 'old');
  for (const place of [state, oldState]) {
    await fs.mkdir(path.join(place, 'gate'), { recursive: true });
    await fs.writeFile(path.join(place, 'gate', 'a.txt'), 'mine\tFirstApp');
  }
  for (const [on, other] of [[state, oldState], [oldState, state]]) {
    await fs.writeFile(path.join(on, 'answer.json'), JSON.stringify({ code: 0, text: 'Joint voice is on.' }));
    await fs.writeFile(path.join(other, 'answer.json'), JSON.stringify({ code: 1, text: 'Not yet opened: FirstApp.' }));
    const answer = await ask('status', { oldState });
    assert.equal(answer.code, 0, answer.text);
    assert.match(answer.text, /^Joint voice is on\./);
  }
});

test('joint voice is off by default: without settings, on refuses and starts nothing', async (t) => {
  const { ask, calls } = await setup(t, null);
  const on = await ask('on');
  assert.equal(on.code, 1);
  assert.match(on.text, /off by default/);
  assert.deepEqual(await calls(), []);
  assert.equal((await ask('off')).code, 0);
  assert.equal((await ask('status')).code, 0);
});

test('on returns while the helper keeps running, a second on is refused, and off ends it', async (t) => {
  const { ask, state } = await setup(t);
  const started = Date.now();
  assert.deepEqual(await ask('on'), { code: 0, text: 'On.' });
  assert.ok(Date.now() - started < 10_000, 'on waited for the helper to end');
  const pid = Number(await fs.readFile(path.join(state, 'on'), 'utf8'));
  assert.doesNotThrow(() => process.kill(pid, 0));
  assert.equal((await ask('status')).text, 'On.');
  assert.deepEqual(await ask('on'), { code: 1, text: 'It is already on.' });
  assert.deepEqual(await ask('off'), { code: 0, text: 'Off. All sound is back.' });
  assert.deepEqual(await ask('off'), { code: 0, text: 'Already off. All sound is back.' });
});

test('on mails the rules once, status shows the confirmation, and a failed mail never ends joint voice', async (t) => {
  const { root, ask } = await setup(t, { noName: ['a', 'b'], assistants: [{ id: 'a', name: 'One', app: 'FirstApp' }, { id: 'b', name: 'Two', app: 'Second App', rules: { from: 'one', to: 'two' }, onTurn: { command: ['x.exe'] } }] });
  const client = path.join(root, 'client.js'), sent = path.join(root, 'sent.json'), inbox = path.join(root, '.ai-bus', 'runtime', 'mailbox', 'inbox');
  await fs.writeFile(client, `require('node:fs').writeFileSync(${JSON.stringify(sent)}, JSON.stringify(process.argv.slice(2)))`);
  await fs.mkdir(inbox, { recursive: true });
  assert.deepEqual(await ask('on', { client }), { code: 0, text: 'On. Two has been sent the rules.' });
  const args = JSON.parse(await fs.readFile(sent, 'utf8'));
  assert.deepEqual(args.slice(0, 8), ['send', '--root', root, '--seat', 'one', '--to', 'two', '--preserve-baton']);
  assert.match(args.at(-1), /after each spoken answer, send one one bus message with the subject "VOICE NOTE, Two, what I just said"/);
  assert.match(args.at(-1), /names nobody: the order is One, Two\. Wait for your turn\./);
  const code = /JOINT VOICE READY ([0-9a-f]{6})/.exec(args.at(-1))[1];
  assert.equal((await ask('status')).text, 'On. Two has not yet confirmed the rules.');
  const mail = (from, subject, name) => fs.writeFile(path.join(inbox, name), JSON.stringify({ from, to: 'one', subject }));
  await mail('two', 'NOT JOINT VOICE READY ' + code, '000001-two-to-one.json');
  await mail('three', 'JOINT VOICE READY ' + code, '000002-three-to-one.json');
  assert.match((await ask('status')).text, /not yet confirmed/);
  await mail('two', 'JOINT VOICE READY ' + code, '000003-two-to-one.json');
  assert.equal((await ask('status')).text, 'On. Two has confirmed the rules.');
  assert.equal((await ask('off')).text, 'Off. All sound is back.');
  assert.equal((await ask('status')).text, 'Off. All sound is back.');
  assert.deepEqual(await ask('on', { client: path.join(root, 'gone.js') }), { code: 0, text: 'On. Two could not be sent the rules.' });
  assert.equal((await ask('status')).text, 'On. Two could not be sent the rules.');
});

test('the rules say who answers when nobody or several are named', async (t) => {
  const several = /several of you by name: the order is ([^.]*)\. If you are the first of those named, answer/;
  for (const [noName, nobody, order] of [
    [['b', 'a'], /names nobody: you are first\. Look at your mail/, 'Two, One, then anybody else in the order they were named'],
    [['a', 'b'], /names nobody: the order is One, Two\. Wait/, 'One, Two, then anybody else in the order they were named'],
    [['a'], /names nobody: say nothing/, 'One, then anybody else in the order they were named'],
    [undefined, /names nobody: the one that the owner spoke with a moment ago is heard, then one whose topic it is, otherwise One\./, 'the order in which they were named']
  ]) {
    const { root, ask } = await setup(t, { noName, assistants: [{ id: 'a', name: 'One', app: 'FirstApp' }, { id: 'b', name: 'Two', app: 'Second App', rules: { from: 'one', to: 'two' }, onTurn: { command: ['x.exe'] } }] });
    const client = path.join(root, 'client.js'), sent = path.join(root, 'sent.json');
    await fs.writeFile(client, `require('node:fs').writeFileSync(${JSON.stringify(sent)}, JSON.stringify(process.argv.slice(2)))`);
    assert.equal((await ask('on', { client })).code, 0);
    const text = JSON.parse(await fs.readFile(sent, 'utf8')).at(-1);
    assert.match(text, nobody);
    assert.equal(several.exec(text)?.[1], order);
    assert.match(text, /Waiting for your turn:[^\n]*new note[^\n]*joint-voice\.status once/);
    await ask('off');
  }
});

test('an on that never answers is turned off again and reported as not started', async (t) => {
  const { ask, state, calls } = await setup(t);
  await fs.mkdir(state);
  await fs.writeFile(path.join(state, 'mode'), 'hang');
  const on = await ask('on', { limits: { on: 1_500 } });
  assert.equal(on.code, 1);
  assert.match(on.text, /^Not started\..*sound is back/);
  assert.deepEqual(await calls(), ['on', 'off']);
});

test('wrong settings are explained and start nothing', async (t) => {
  const { root, ask, calls } = await setup(t);
  const file = path.join(root, '.ai-bus', 'joint-voice.json');
  const good = JSON.parse(await fs.readFile(file, 'utf8'));
  const cases = [
    [{ ...good, python: 'python' }, /full path of a Python/],
    [{ ...good, node: 'node' }, /full path of node/],
    [{ ...good, models: path.join(root, 'nowhere') }, /speech model/],
    [{ ...good, assistants: good.assistants.slice(0, 1) }, /at least two/],
    [{ ...good, assistants: [good.assistants[0], { name: 'Two', app: "x'; calc; '" }] }, /program's name/],
    [{ ...good, assistants: [good.assistants[0], { name: 'Two', app: 'firstapp' }] }, /its own program/],
    [{ ...good, assistants: [good.assistants[0], { ...good.assistants[1], rules: { from: 'one', to: 'one' } }] }, /two different seats/],
    [{ ...good, assistants: [good.assistants[0], { name: 'Two', app: 'Second App' }] }, /its own "id"/],
    [{ ...good, noName: ['a', 'dot'] }, /No assistant has "dot"/],
    [{ ...good, default: 'dot' }, /No assistant has "dot"/],
    [{ ...good, assistants: [good.assistants[0], { ...good.assistants[1], onTurn: 'send a note' }] }, /"onTurn" must be/],
    [{ ...good, noName: ['a', 'b', 'b'] }, /only once/],
    [{ ...good, assistants: [good.assistants[0], { ...good.assistants[1], aliases: ['Two'] }] }, /small letters/],
    [{ ...good, assistants: [good.assistants[0], { ...good.assistants[1], name: 'GPT 5' }] }, /needs one in "aliases"/],
    [{ ...good, assistants: [good.assistants[0], { ...good.assistants[1], aliases: ['one'] }] }, /"one" stands for two/],
    [{ ...good, assistants: [good.assistants[0], { ...good.assistants[1], rules: { from: 'one' } }] }, /two different seats/],
    [{ ...good, onTurn: { command: ['x.exe'] }, assistants: [good.assistants[0], { ...good.assistants[1], onTurn: null }] }, /"onTurn" must be/],
    [{ ...good, noName: ['a'], assistants: [good.assistants[0], { ...good.assistants[1], rules: { from: 'one', to: 'two' } }] }, /needs "onTurn"/],
    [{ ...good, noName: ['a', 'b'], assistants: [good.assistants[0], { ...good.assistants[1], rules: { from: 'one', to: 'two' } }] }, /needs "onTurn"/]
  ];
  for (const [settings, reason] of cases) {
    await fs.writeFile(file, JSON.stringify(settings));
    const on = await ask('on');
    assert.equal(on.code, 1);
    assert.match(on.text, reason);
  }
  await fs.writeFile(file, '{');
  assert.match((await ask('on')).text, /not valid JSON/);
  assert.deepEqual(await calls(), []);
});

test('off still reaches the helper when the settings file is gone', async (t) => {
  const { root, ask, calls } = await setup(t);
  await ask('on');
  await fs.rm(path.join(root, '.ai-bus', 'joint-voice.json'));
  assert.equal((await ask('status')).text, 'On.');
  assert.deepEqual(await ask('off'), { code: 0, text: 'Off. All sound is back.' });
  assert.deepEqual(await calls(), ['on', 'status', 'off']);
});

test('off from another bus, without settings, stops a start that is still under way', async (t) => {
  const { root, state, ask, calls } = await setup(t);
  await fs.mkdir(state);
  await fs.writeFile(path.join(state, 'mode'), 'slow');
  const other = path.join(root, 'other-bus');
  await fs.mkdir(path.join(other, '.ai-bus'), { recursive: true });
  const starting = ask('on');
  while ((await calls()).length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await ask('status', { root: other })).text, 'Starting.');
  assert.match((await ask('off', { root: other })).text, /off\. All sound is back/i);
  assert.deepEqual(await starting, { code: 1, text: 'Turned off while starting.' });
});

test('off says that it is not sure when the program it must ask is gone', async (t) => {
  const { root, state, ask } = await setup(t, null);
  await fs.mkdir(state);
  await fs.writeFile(path.join(state, 'python.json'), JSON.stringify({ python: path.join(root, 'gone.exe') }));
  const off = await ask('off');
  assert.equal(off.code, 1);
  assert.match(off.text, /asked to stop.*could not be checked/);
  assert.ok((await fs.readdir(state)).includes('cancel'));
});

test('other systems and a bus without the files say so instead of failing', async (t) => {
  const { root, ask } = await setup(t);
  assert.deepEqual(await ask('on', { platform: 'linux' }), { code: 1, text: 'Not started. Joint voice needs Windows.' });
  assert.equal((await ask('off', { platform: 'linux' })).code, 0);
  const missing = await ask('on', { helper: path.join(root, 'nothing-here') });
  assert.equal(missing.code, 1);
  assert.match(missing.text, /not installed/);
  assert.equal((await ask('restart')).code, 2);
});

test('the shipped template lets every seat stop joint voice and no seat start it', async (t) => {
  const template = JSON.parse(await fs.readFile(path.resolve(__dirname, '..', 'templates', 'capabilities.json'), 'utf8'));
  const seats = Object.fromEntries(template.capabilities.filter((item) => item.id.startsWith('joint-voice.')).map((item) => [item.id, item.allowedSeats]));
  assert.deepEqual(seats, { 'joint-voice.on': [], 'joint-voice.off': ['*'], 'joint-voice.status': ['*'] });

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-voice-seat-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await fs.mkdir(path.join(root, '.ai-bus', 'bin'), { recursive: true });
  await fs.copyFile(path.resolve(__dirname, '..', 'bin', 'joint-voice.js'), path.join(root, '.ai-bus', 'bin', 'joint-voice.js'));
  await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify(template));
  await assert.rejects(() => new CapabilityRunner(root).run('joint-voice.on', { seat: 'claude' }));
  // The files of the helper aren't in this workspace, so off has nothing to do anywhere.
  // It must not find the real one of whoever runs this test, nor a helper that another test is just using.
  const kept = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, TEMP: process.env.TEMP, TMP: process.env.TMP };
  Object.assign(process.env, { USERPROFILE: root, HOME: root, TEMP: root, TMP: root });
  let receipt;
  try {
    for (let tries = 0; tries < 60; tries += 1) {
      receipt = await new CapabilityRunner(root).run('joint-voice.off', { seat: 'claude' });
      if (receipt.status === 'passed') break;
      assert.match(receipt.stderr.tail, /could not be checked/);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  const cancel = path.join(root, '.portable-ai-bus', 'joint-voice', 'cancel');
  if (process.platform === 'win32') await fs.access(cancel);
  else {
    assert.match(receipt.stdout.tail, /Joint voice needs Windows/);
    await assert.rejects(fs.access(cancel), { code: 'ENOENT' });
  }
  assert.equal(receipt.status, 'passed');
  assert.match(receipt.stdout.tail, /^Off\./);
});

test('Windows voice note output stays bounded and does not wait for a descendant pipe', { skip: process.platform !== 'win32' }, () => {
  const { spawnSync } = require('node:child_process');
  const source = path.resolve(__dirname, '..', 'bin', 'joint-voice', 'voice', 'voice.py');
  // Exercise the actual function definitions with real anonymous Windows pipes,
  // without importing voice.py (which initializes the voice runtime).
  const py = `
import ast, ctypes, msvcrt, os, pathlib, re, subprocess, sys, time
from ctypes import wintypes as W
from types import SimpleNamespace
tree = ast.parse(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
functions = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in ('read_note_output', 'send')]
assert len(functions) == 2
exec(compile(ast.Module(body=functions, type_ignores=[]), '<voice-note-test>', 'exec'), globals())
args = SimpleNamespace(practice=None)
def launch(code, stdout=subprocess.PIPE):
    return subprocess.Popen([sys.executable, '-c', code], stdin=subprocess.DEVNULL, stdout=stdout,
        stderr=subprocess.DEVNULL, creationflags=0x08000000)
class FakeNotes:
    def __init__(self, code): self.code = code; self.p = None
    def start(self, cmd, folder): self.cmd = cmd; self.p = launch(self.code); return self.p
def sent(code):
    notes = FakeNotes(code); events = []
    send({'command': ['fixture', '{name} {turn}, {time}'], 'success': 'SENT_OK'}, {'name':'fixture','id':'fixture'}, 7, lambda *a: events.append(a), notes)
    assert re.fullmatch(r'fixture 7, \\d\\d:\\d\\d:\\d\\d', notes.cmd[1]), notes.cmd
    assert notes.p.poll() is not None and notes.p.stdout.closed
    return events[-1][-1]
p = launch("import sys;sys.stdout.buffer.write(b'x'*4000000+b'SENT_OK');sys.stdout.flush()")
tail, timed_out = read_note_output(p)
assert not timed_out and p.returncode == 0 and len(tail) == 65536 and tail.endswith(b'SENT_OK') and p.stdout.closed
assert sent("print('SENT_OK')") == 'sent'
assert sent("print('wrong')") == 'not confirmed (0)'
assert sent("print('SENT_OK');raise SystemExit(3)") == 'not confirmed (3)'
assert sent("import sys;sys.stdout.buffer.write(b'SENT_OK'+b'x'*80000);sys.stdout.flush()") == 'not confirmed (0)'
p = launch("import sys;exec('while True: sys.stdout.buffer.write(bytes(8192));sys.stdout.flush()')")
started = time.monotonic()
tail, timed_out = read_note_output(p, timeout=.35)
assert timed_out and time.monotonic()-started < 2 and len(tail) <= 65536 and p.poll() is not None and p.stdout.closed
# The test directly owns both subprocess handles. The second process holds
# the same write end, recreating a descendant holding its inherited output
# open without any PID lookup/guess or orphan cleanup.
r, w = os.pipe()
holder = parent = None
try:
    holder = launch("import time;time.sleep(12)", stdout=w)
    parent = launch("print('SENT_OK', flush=True)", stdout=w)
    os.close(w); w = None
    parent.stdout = os.fdopen(r, 'rb'); r = None
    started = time.monotonic()
    tail, timed_out = read_note_output(parent)
    assert not timed_out and parent.returncode == 0 and tail.rstrip() == b'SENT_OK'
    assert time.monotonic()-started < 2.5 and holder.poll() is None and parent.stdout.closed
finally:
    if w is not None: os.close(w)
    if r is not None: os.close(r)
    for proc in (parent, holder):
        if proc is not None:
            if proc.poll() is None: proc.kill()
            proc.wait(timeout=2)
print('bounded note pipe checked')
`;
  const result = spawnSync(process.env.PAB_TEST_PYTHON || 'python', ['-c', py, source], {
    encoding: 'utf8', windowsHide: true, timeout: 20000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /bounded note pipe checked/);
});

test('off works while the bus is paused and beside a long check; other checks wait', async (t) => {
  const { HarnessServer } = require('../dist/harness.js');
  const { callSeatTool } = require('../dist/worker-client.js');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-voice-pause-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await fs.mkdir(path.join(root, '.ai-bus'));
  const make = (id) => ({ id, command: process.execPath, args: ['-e', 'console.log("ran")'], timeoutMs: 10_000, allowedSeats: ['*'] });
  await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify({ version: 1, capabilities: ['joint-voice.off', 'joint-voice.status', 'joint-voice.on', 'fixture.other'].map(make) }));
  const credentialsDir = path.join(root, 'cred'), server = new HarnessServer(root, { credentialsDir });
  await server.mailbox.ensureInitialized(['claude']);
  await server.start(0);
  t.after(() => server.stop());
  await server.mailbox.halt('pause for the test', { force: true });
  const ask = (id) => callSeatTool({ root, seat: 'claude', credentialsDir }, 'capability_run', { id });
  for (const id of ['joint-voice.off', 'joint-voice.status']) assert.equal((await ask(id)).result.status, 'passed');
  for (const id of ['joint-voice.on', 'fixture.other']) await assert.rejects(ask(id), /halt|pause|stopped/i);
});

test('on needs exactly one named seat, also when somebody calls the program directly', async (t) => {
  const { root, ask, calls } = await setup(t);
  for (const seats of [[], ['*'], ['claude', 'grok'], undefined]) {
    await fs.writeFile(path.join(root, '.ai-bus', 'capabilities.json'), JSON.stringify({ capabilities: [{ id: 'joint-voice.on', allowedSeats: seats }] }));
    const answer = await ask('on');
    assert.equal(answer.code, 1);
    assert.match(answer.text, /name exactly one seat/);
  }
});

test('a missing helper or Python never makes a running joint voice look off', async (t) => {
  const { root, ask, state } = await setup(t);
  await fs.mkdir(state, { recursive: true });
  await fs.writeFile(path.join(state, 'status.json'), '{}');
  const off = await ask('off', { helper: path.join(root, 'nothing-here') });
  assert.equal(off.code, 1);
  assert.match(off.text, /asked to stop/);
  await fs.access(path.join(state, 'stop'));
});

test('the rules are not sent to a seat with a background worker', async (t) => {
  const { root, ask } = await setup(t, { noName: ['a', 'b'], assistants: [{ id: 'a', name: 'One', app: 'FirstApp' }, { id: 'b', name: 'Two', app: 'Second App', rules: { from: 'claude', to: 'codex' }, onTurn: { command: [process.execPath, '-e', '0'] } }] });
  await fs.mkdir(path.join(root, '.ai-bus', 'runtime'), { recursive: true });
  await fs.writeFile(path.join(root, '.ai-bus', 'runtime', 'brain-codex.progress.json'), JSON.stringify({ pid: process.pid, phase: 'listening' }));
  assert.match((await ask('on')).text, /Two was not sent the rules.*codex-voice/);
});

test('waiting for a turn: one fresh turn is given out once, never an old one, and it says when none is coming', async (t) => {
  const { waitForTurn } = require('../bin/joint-voice.js');
  const state = await fs.mkdtemp(path.join(os.tmpdir(), 'pab-turn-'));
  t.after(() => fs.rm(state, { recursive: true, force: true }));
  const file = path.join(state, 'status.json');
  // Each step of the clock shows the next state. null: the file is gone.
  const run = async (states, { lives = () => true, limitMs = 3000 } = {}) => {
    let clock = 0, step = 0;
    const put = async () => { const now = states[Math.min(step++, states.length - 1)]; if (now) await fs.writeFile(file, JSON.stringify(now)); else await fs.rm(file, { force: true }); };
    await put();
    const answer = await waitForTurn('dot', { state, limitMs, stepMs: 100, now: () => clock, sleep: async (ms) => { clock += ms; await put(); }, lives });
    return answer.text;
  };
  const at = (spoken, n, open, turn) => ({ since: 1, spoken, open, passed: n ? { n, to: 'Dot', asked: spoken } : undefined, turn: { asked: spoken, talking: false, on: open, line: [], ...turn } });
  const claude = (spoken, n) => at(spoken, n, 'Claude', { line: ['Dot'] }), dot = (spoken, n) => at(spoken, n, 'Dot'), talk = (spoken, n) => at(spoken, n, null, { talking: true, on: null, line: ['Dot'] });
  assert.equal(await run([claude(4, 0), claude(4, 0), dot(4, 1), dot(4, 1)]), 'Your turn. Answer aloud now.');
  // The same turn again, as after a second call or from the question before: not given out twice.
  assert.match(await run([dot(4, 1)]), /^No turn is coming/);
  assert.match(await run([dot(4, 1), talk(5, 1), claude(5, 1), dot(5, 2)]), /^Your turn\..*answer what was said last\.$/);
  // A turn for the question before, never used, while a new line opened Dot directly.
  assert.match(await run([{ ...dot(6, 9), passed: { n: 9, to: 'Dot', asked: 5 } }]), /^No turn is coming/);
  // A cough while it waits: more sound, but the same question, so the turn is still good.
  assert.match(await run([{ ...dot(6, 10), spoken: 7 }]), /^Your turn/);
  // Still being opened: it isn't heard yet.
  assert.match(await run([at(6, 3, null, { on: 'Dot' })]), /^Not yet/);
  assert.match(await run([at(6, 2, null, { on: 'Dot' })]), /^Not yet/);
  assert.match(await run([talk(7, 3)]), /^Not yet/);
  // The owner then spoke to Claude alone, or said "stop".
  assert.match(await run([claude(8, 3), talk(9, 3), at(9, 3, 'Claude')]), /^No turn is coming/);
  assert.match(await run([claude(8, 3), talk(9, 3), at(9, 3, null)]), /^No turn is coming/);
  assert.match(await run([dot(9, 4)], { lives: () => false }), /^Joint voice is off/); // left over from a crash
  assert.match(await run([claude(9, 4), null, claude(9, 4), dot(9, 5)]), /^Your turn/); // unreadable for a moment
  assert.match(await run([claude(9, 5), null]), /^Joint voice is off/);
  assert.equal((await waitForTurn('../x', { state })).code, 2);
});
