// The real helper with stand-ins for everything outside it: no sound, no microphone, no PowerShell, no other program.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import test from 'node:test'; import assert from 'node:assert/strict'; import { spawn, spawnSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
import { because, whenEnded } from '../../bin/joint-voice/helper/limits.mjs'; import { Unheard } from '../../bin/joint-voice/helper/turns.mjs';
const here = import.meta.dirname, bridge = path.join(here, '../../bin/joint-voice/helper/bridge.mjs'), nap = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms; await nap(50)) { const v = f(); if (v) return v; } return null; };

test('the reason comes from the last words, whole, and is general only when nothing is known', async () => {
  const why = (script, cmd = process.execPath) => new Promise(ok => whenEnded(spawn(cmd, ['-e', script], { stdio: ['ignore', 'ignore', 'pipe'] }), ok));
  assert.match(await why('console.error("could not open the microphone"); process.exitCode = 1'), /^Windows did not open the microphone/);
  assert.match(await why('console.error("x".repeat(9000) + "\\nNo module named \'faster_whisper\'"); process.exitCode = 1'), /has no faster-whisper/);
  assert.equal(await why('process.exitCode = 1'), 'a part of the helper stopped');
  assert.match(await why('', path.join(here, 'no-such-program.exe')), /could not be started/);
  for (const sign of ['could not open the microphone', 'microphone not found', 'the microphone stopped', 'No module named', 'LocalEntryNotFoundError', 'could not be started', 'the recognizer took too long']) assert.equal(/Stopped: (.+?)\. /.exec(`Stopped: ${because(sign)}. All sound is back.`)[1], because(sign)); // how voice.py reads it
});
test('someone who makes no sound is reported once, and no longer when heard', () => { const out = [], u = new Unheard((id, on) => out.push([id, on])); u.look(99999); u.asked('a', 0); u.look(30000); assert.deepEqual(out, []); u.look(30001); u.look(90000); assert.deepEqual(out, [['a', true]]); u.heard('a'); u.asked('b', 0); u.stop(); u.look(90000); u.missed('b'); assert.deepEqual(out.slice(1), [['a', false], ['b', true]]); });

// ear: what the recognizer does. sound: when an opened program can be heard, in ms after it was first asked.
async function start(t, ear, sound = 1e9) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-helper-')), file = path.join(dir, 'c.json'), pre = path.join(dir, 'stand-in.mjs');
  fs.writeFileSync(file, JSON.stringify({ assistants: [{ id: 'a', name: 'One', app: 'AppOne' }, { id: 'b', name: 'Two', app: 'AppTwo' }], default: 'a', unheardSeconds: 1 }));
  const gate = `console.log('ready ' + process.pid); let t; require('node:readline').createInterface({ input: process.stdin }).on('line', l => { if (l === 'quit') process.exit(0); const c = l.split(' ')[0]; if (c === 'level') t ??= Date.now(); console.log(l + ' ' + (c === 'level' ? (Date.now() - t > ${sound} ? '0.5' : '0') : c === 'running' ? 'yes' : 'ok')); })`;
  fs.writeFileSync(pre, `import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module'; const { spawn, execFile } = cp, node = (s, o) => spawn(process.execPath, ['-e', s], { ...o, env: { ...process.env, NODE_OPTIONS: '' } });
    cp.spawn = (c, a, o) => c === 'powershell' ? node(${JSON.stringify(gate)}, o) : String(a[0]).endsWith('ear.py') ? node(${JSON.stringify(ear)}, o) : spawn(c, a, o);
    cp.execFile = (c, a, o, f) => c === 'powershell' ? execFile(process.execPath, ['-e', 'console.log(1)'], { ...o, env: { ...process.env, NODE_OPTIONS: '' } }, f) : execFile(c, a, o, f); syncBuiltinESMExports();`);
  const p = spawn(process.execPath, [bridge, 'on', '--dir', dir, '--config', file, '--for', '60', '--idle', '60', '--apps'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '--import ' + pathToFileURL(pre).href } });
  let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); const ended = new Promise(ok => p.once('close', ok));
  t.after(async () => { fs.writeFileSync(path.join(dir, 'stop'), ''); const slow = setTimeout(() => p.kill(), 8000); await ended; clearTimeout(slow); await nap(600); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  return { ended, out: () => out, hints: () => { try { return Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')).hints); } catch { return null; } } };
}
const say = (...events) => events.map(([ms, e]) => `setTimeout(() => console.log(${JSON.stringify(JSON.stringify(e))}), ${ms});`).join('') + 'process.stdin.resume();', windows = { skip: process.platform !== 'win32' && 'the helper needs Windows' };
test('a microphone that does not open: never on, with the precise reason', windows, async t => { const h = await start(t, 'console.error("could not open the microphone"); process.exitCode = 2'); assert.equal(await h.ended, 1); assert.match(h.out(), /Stopped: Windows did not open the microphone .+\. All sound is back\./); assert.doesNotMatch(h.out(), /On\. Listening/); });
test('an assistant that stays silent is named in the status until it is heard', windows, async t => {
  const h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, { n: 1, ev: 'start' }], [1700, { n: 1, ev: 'words', text: 'One, are you there' }]), 4000);
  assert.match((await until(() => h.hints()?.[0])) ?? '', /^One made no sound when its turn came\..*voice call is still open/, h.out()); assert.ok(await until(() => h.hints()?.length === 0), 'the hint stayed'); });
test('a microphone that gives only zeros is named in the status until there is sound', windows, async t => { const h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, { n: 0, ev: 'silent' }], [2500, { n: 0, ev: 'sound' }])); assert.match((await until(() => h.hints()?.[0])) ?? '', /microphone has given no sound/, h.out()); assert.ok(await until(() => h.hints()?.length === 0), 'the hint stayed'); });
// The mute switch's own rules, with made-up sound entries in place of Windows' (T.M: which ones are muted). T.Once: the next mute works, but nothing can be read after it, until T.Blind is cleared.
test('notes of an earlier run: a confirmed mute is opened and said, an unconfirmed one is left alone', windows, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-gate-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const one = (s, a, b) => { assert.equal(s.split(a).length, 2, a); return s.replace(a, () => b); };
  let s = fs.readFileSync(path.join(here, '../../bin/joint-voice/helper/Gate.cs'), 'utf8');
  s = one(s, '((IVo)S).GetMute(out m);', 'if(T.Blind) throw new Exception(); m=T.M[Id];'); s = one(s, '((IVo)S).SetMute(m,ref z);', 'T.M[Id]=m; if(m&&T.Once) T.Blind=true;'); s = one(s, 'static List<Ses> Look(){', 'static List<Ses> Look(){ return T.M.Keys.Select(k=>new Ses{Id=k,Sid="sid",Pid=4000}).ToList(); } static List<Ses> Unused(){');
  fs.writeFileSync(path.join(dir, 'Gate.cs'), s + '\npublic static class T { public static Dictionary<string,bool> M=new Dictionary<string,bool>(); public static bool Once, Blind; }');
  fs.writeFileSync(path.join(dir, 't.ps1'), `$ErrorActionPreference = 'Stop'; Add-Type -Path "$PSScriptRoot\\Gate.cs" -ReferencedAssemblies System.Core; $f = "$PSScriptRoot\\n.txt"
function Case($name, $tag, $id, $sure) { [Gate]::Opened.Clear(); [T]::M.Clear(); [T]::M[$id] = $true; [IO.File]::WriteAllText($f, "$tag\`t4000\`tsid\`told\`r\`n"); $r = [Gate]::Recover($f, $sure); "$name $r muted=$([T]::M[$id]) opened=$([Gate]::Opened -join ',') note=$(if (Test-Path $f) { (Get-Content $f -TotalCount 1).Split([char]9)[0] })" }
Case 'same' 'mine' 'old' $false; Case 'restarted' 'mine' 'new' $false; Case 'unconfirmed' 'tried' 'new' $false; [T]::M['new'] = $false; "then $([Gate]::Recover($f, $false)) $(Test-Path $f)"; Case 'guard' 'tried' 'old' $true; Case 'taken over' 'unsure' 'old' $true
[T]::M.Clear(); [T]::M['x'] = $false; [Gate]::Start($f, @()); [T]::Once = $true; "live $([Gate]::Want('4000', $true)) $(([IO.File]::ReadAllLines($f))[0].Split([char]9)[0])"; [T]::Once = $false; [T]::Blind = $false; "live $([Gate]::Want('4000', $true)) $(([IO.File]::ReadAllLines($f))[0].Split([char]9)[0])"; "end $([Gate]::End()) $([T]::M['x']) $(Test-Path $f)"
[IO.File]::WriteAllText("$f.old", "tried\`t4000\`tsid\`told\`r\`n"); [T]::M.Clear(); [T]::M['new'] = $true; [Gate]::Start($f, @("$f.old")); "next run $([T]::M['new']) $(([IO.File]::ReadAllLines($f))[0].Split([char]9)[0])"`);
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 't.ps1')], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['same True muted=False opened=4000 note=', 'restarted True muted=False opened=4000 note=', 'unconfirmed False muted=True opened= note=tried', 'then True False', 'guard True muted=False opened=4000 note=', 'taken over False muted=True opened= note=unsure', 'live failed tried', 'live ok mine', 'end  False False', 'next run True unsure'], r.stderr);
});
