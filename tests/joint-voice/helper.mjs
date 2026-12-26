import { createRequire } from 'node:module'; // The real helper with stand-ins for everything outside it: no sound, no microphone, no PowerShell, no other program.
import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path'; import test from 'node:test'; import assert from 'node:assert/strict'; import { spawn, spawnSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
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
async function start(t, ear, sound = 1e9, more = {}, idle = 60, set = () => []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-helper-')), file = path.join(dir, 'c.json'), pre = path.join(dir, 'stand-in.mjs');
  fs.writeFileSync(file, JSON.stringify({ assistants: [{ id: 'a', name: 'One', app: 'AppOne' }, { id: 'b', name: 'Two', app: 'AppTwo' }], default: 'a', unheardSeconds: 1, ...more }));
  const gate = `console.log('ready ' + process.pid); let t; require('node:readline').createInterface({ input: process.stdin }).on('line', l => { if (l === 'quit') process.exit(0); const c = l.split(' ')[0]; if (c === 'level') t ??= Date.now(); console.log(l + ' ' + (c === 'level' ? (Date.now() - t > ${sound} ? '0.5' : '0') : c === 'running' ? 'yes' : 'ok')); })`;
  fs.writeFileSync(pre, `import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module'; const { spawn, execFile } = cp, node = (s, o) => spawn(process.execPath, ['-e', s], { ...o, env: { ...process.env, NODE_OPTIONS: '' } });
    const pass = 'const fs = require("node:fs"), path = require("node:path"), [to, folder] = ARGS, f = n => path.join(folder, n); fs.appendFileSync(f("pass.log"), "started" + String.fromCharCode(10)); setInterval(() => { if (!fs.existsSync(folder) || fs.existsSync(f("stop"))) process.exit(); fs.writeFileSync(f("microphone-state.new"), (to === "Broken" ? "failed" : fs.existsSync(f("microphone-muted")) ? "muted" : "on") + " " + process.pid + " " + Date.now()); fs.renameSync(f("microphone-state.new"), f("microphone-state")); }, 50); process.on("uncaughtException", () => {});';
    cp.spawn = (c, a, o) => a.some(x => String(x).endsWith('pass.ps1')) ? node(pass.replace('ARGS', () => JSON.stringify([a[a.indexOf('-To') + 1], a[a.indexOf('-Folder') + 1]])), o) : c === 'powershell' ? node(${JSON.stringify(gate)}, o) : String(a[0]).endsWith('ear.py') ? node(${JSON.stringify(ear)}, o) : spawn(c, a, o);
    cp.execFile = (c, a, o, f) => c === 'powershell' ? execFile(process.execPath, ['-e', 'console.log(1)'], { ...o, env: { ...process.env, NODE_OPTIONS: '' } }, f) : execFile(c, a, o, f); syncBuiltinESMExports();`);
  const p = spawn(process.execPath, [bridge, 'on', '--dir', dir, '--config', file, '--for', '60', '--idle', String(idle), '--apps', ...set(dir)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '--import ' + pathToFileURL(pre).href } });
  let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); const ended = new Promise(ok => p.once('close', ok));
  t.after(async () => { fs.writeFileSync(path.join(dir, 'stop'), ''); const slow = setTimeout(() => p.kill(), 8000); await ended; clearTimeout(slow); await nap(600); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  return { dir, ended, out: () => out, state: () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch { return null; } }, hints: () => { try { return Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')).hints); } catch { return null; } } };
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
// Windows gives a program's entry on a speaker that comes back the same number as before, with the mute it had.
test('a speaker that goes away and comes back is not taken for a change by hand, a real one still is', windows, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-gate-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const one = (s, a, b) => { assert.equal(s.split(a).length, 2, a); return s.replace(a, () => b); };
  let s = fs.readFileSync(path.join(here, '../../bin/joint-voice/helper/Gate.cs'), 'utf8');
  s = one(s, '((IVo)S).GetMute(out m);', 'm=T.M[Id];'); s = one(s, '((IVo)S).SetMute(m,ref z);', 'T.M[Id]=m;'); s = one(s, 'static List<Ses> Look(){', "static List<Ses> Look(){ return T.M.Keys.Select(k=>new Ses{Id=k,Sid=k,Pid=int.Parse(k.Split(' ')[1])}).ToList(); } static List<Ses> Unused(){");
  fs.writeFileSync(path.join(dir, 'Gate.cs'), s + '\npublic static class T { public static Dictionary<string,bool> M=new Dictionary<string,bool>(); }');
  fs.writeFileSync(path.join(dir, 't.ps1'), `$ErrorActionPreference = 'Stop'; Add-Type -Path "$PSScriptRoot\\Gate.cs" -ReferencedAssemblies System.Core; $M = [T]::M; $kept = @{}
function Want($a, $b) { "$([Gate]::Want('4001', $a)), $([Gate]::Want('4002', $b))" }
function Now { "$($M['headset 4001']) $($M['headset 4002'])" }
function Gone { foreach ($p in 4001, 4002) { $kept[$p] = $M["headset $p"]; $null = $M.Remove("headset $p"); if (-not $M.ContainsKey("screen $p")) { $M["screen $p"] = $false } } }
function Back { foreach ($p in 4001, 4002) { $M["headset $p"] = $kept[$p] } }
$M['headset 4001'] = $false; $M['headset 4002'] = $false
"both silent: $(Want $true $true) $(Now)"; Gone; "on the other speaker: $(Want $true $true) $($M['screen 4001']) $($M['screen 4002'])"; Back; "back: $(Want $true $true) $(Now)"
"first one's turn: $(Want $false $true) $(Now)"; "silent again: $(Want $true $true) $(Now)"
$null = Want $false $true; Gone; $null = Want $false $true; Back; "gone during a turn: $(Want $false $true) $(Now)"; "after it: $(Want $true $true) $(Now)"
Gone; $null = Want $true $true; $null = Want $false $true; Back; "turn passed while it was gone: $(Want $false $true) $(Now)"; "after it: $(Want $true $true) $(Now)"
$M['headset 4001'] = $false; "opened by hand: $(Want $true $true) $(Now)"; Gone; $null = Want $true $true; Back; "back: $(Want $true $true) $(Now)"
$null = Want $true $false; $M['headset 4002'] = $true; "muted by hand: $(Want $true $false) $(Now)"; Gone; $null = Want $true $false; Back; "back: $(Want $true $false) $(Now)"`);
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 't.ps1')], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['both silent: ok, ok True True', 'on the other speaker: ok, ok True True', 'back: ok, ok True True', "first one's turn: ok, ok False True", 'silent again: ok, ok True True',
    'gone during a turn: ok, ok False True', 'after it: ok, ok True True', 'turn passed while it was gone: ok, ok False True', 'after it: ok, ok True True', 'opened by hand: heard, ok False True', 'back: heard, ok False True', 'muted by hand: heard, ok False True', 'back: heard, ok False True'], r.stderr);
});
test('a turn is marked with its time, and it shows when the user has spoken since', windows, async t => {
  const from = Date.now(), h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, { n: 1, ev: 'start' }], [1700, { n: 1, ev: 'words', text: 'What do you think' }], [6000, { n: 2, ev: 'start' }]), 1e9, { noName: ['a', 'b'], firstWaitSeconds: 1 });
  const { waitForTurn } = createRequire(import.meta.url)('../../bin/joint-voice.js'), turn = () => waitForTurn('Two', { state: h.dir });
  await until(() => h.state()?.open === 'One'); const got = await turn(); assert.equal(got.text, 'Your turn. Answer aloud now.', JSON.stringify(h.state())); assert.match((await turn()).text, /^No turn is coming/);
  const p = await until(() => h.state()?.passed); assert.ok(p, h.out()); assert.deepEqual([p.n, p.to, p.spoken], [1, 'Two', 1]); assert.ok(p.at > from && p.at <= Date.now()); assert.equal(h.state().spoken, 1); const after = await until(() => h.state()?.spoken === 2 && h.state()); assert.deepEqual(after?.passed, p);
});
test('a turn note carries the time the turn passed, and is not sent once the user has spoken since', windows, () => {
  const code = `
import ast, pathlib, sys, threading, time
from types import SimpleNamespace
tree = ast.parse(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in ('pass_on', 'send')], type_ignores=[]), 'voice.py', 'exec'), globals())
args = SimpleNamespace(practice=None); STATUS = None; now = {'spoken': 4}; read = lambda _: now; at = 1_700_000_000
class Notes:
    cmd = None
    def start(self, cmd, folder): self.cmd = cmd
def go():
    notes = Notes(); said = []; pass_on({'assistants': [{'id': 'b', 'name': 'Two', 'onTurn': {'command': ['x', '{turn}, {time}']}}]}, {'n': 3, 'to': 'Two', 'at': at * 1000, 'spoken': 4}, lambda *a: said.append(' '.join(map(str, a))), notes)
    for x in threading.enumerate():
        if x is not threading.main_thread(): x.join(5)
    return notes.cmd, said[-1]
assert go()[0] == ['x', '3, ' + time.strftime('%H:%M:%S', time.localtime(at))], go()
for now in ({'spoken': 5}, None): assert go() == (None, 'note for Two not sent: the user has spoken since'), go()
print('ok')
`, r = spawnSync(process.env.PAB_TEST_PYTHON || 'python', ['-c', code, path.join(here, '../../bin/joint-voice/voice/voice.py')], { encoding: 'utf8', windowsHide: true, timeout: 30000 }); assert.equal(r.stdout.trim(), 'ok', r.stderr);
});
const words = (n, text) => ({ n, ev: 'words', text }), begin = n => ({ n, ev: 'start' }), off = { phrases: { off: ['end joint voice'] } };
test('a noise after the words that turn it off does not cancel them, more words do', windows, async t => {
  const h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, begin(1)], [1700, words(1, 'End joint voice.')], [1900, begin(2)], [2300, words(2, 'or rather not')], [3500, begin(3)], [3700, words(3, 'End joint voice.')], [3900, begin(4)], [5500, words(4, '')]), 1e9, off), from = Date.now();
  assert.equal(await h.ended, 0); assert.match(h.out(), /Stopped: you said so\./); assert.ok(Date.now() - from > 5000, 'it ended although more was said');
});
test('voices in the room that nobody answers do not keep it on, a name does', windows, async t => {
  const talk = text => say([0, { n: 0, ev: 'ready' }], ...[1500, 2500, 3500, 4500, 5500, 6500, 7500, 8500].flatMap((at, i) => [[at, begin(i + 1)], [at + 100, words(i + 1, text)]]));
  const run = async text => { const h = await start(t, talk(text), 1e9, {}, 4); await until(() => h.state()?.until); const from = Date.now(); assert.equal(await h.ended, 0, h.out()); assert.match(h.out(), /it had not been used for a while/); return Date.now() - from; };
  const [room, name] = await Promise.all([run('and now the weather'), run('One, go on')]); assert.ok(room < 7500, `room: ${room}`); assert.ok(name > 9000, `name: ${name}`);
});
test('off and on: a helper from another place is seen, and an off during the start counts once', windows, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-off-')), pipe = net.createServer(); t.after(() => { pipe.close(); fs.rmSync(dir, { recursive: true, force: true }); }); await new Promise(ok => pipe.listen('\\\\.\\pipe\\voice-bridge-test-' + process.pid, ok));
  const code = `
import ast, ctypes, msvcrt, os, pathlib, sys, time, uuid
from ctypes import wintypes as W
from types import SimpleNamespace
tree = ast.parse(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')); K = ctypes.WinDLL('kernel32', use_last_error=True)
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in ('others', 'process', 'cancelled', 'live', 'lock', 'off', 'status', 'touch') or isinstance(n, ast.Assign) and getattr(n.targets[0], 'id', '') == 'ANOTHER'], type_ignores=[]), 'voice.py', 'exec'), globals())
D = pathlib.Path(sys.argv[2]); CANCEL, STOP, STATUS, LAST, LOCK = (D / x for x in ('cancel', 'stop', 'status.json', 'last.json', 'lock')); PIPE = 'mine'; held = helper = lambda: False; closed = left_over = lambda: ''; read = lambda _: None
mine = f'voice-bridge-test-{sys.argv[3]}'; assert mine in others(); PIPE = mine; assert mine not in others(); PIPE = 'mine'
assert off() == (1, ANOTHER) and status() == (1, ANOTHER)
others = lambda: []; assert off() == (0, 'Joint voice was already off, and all sound is back.'), off()
def look(seen=None): global args; args = SimpleNamespace(seen=seen); return cancelled()
old = CANCEL.read_text(); assert old and not look() and args.seen == old and not look(old) # an older one is over
for at in (-7200, 7200): touch(CANCEL); os.utime(CANCEL, (time.time() + at,) * 2); assert cancelled() and cancelled() and look(old) and not look(CANCEL.read_text()), at # a new word counts, whatever the clock says
CANCEL.write_text(''); assert cancelled(); assert not look(); time.sleep(.05); CANCEL.write_text(''); assert cancelled() # from an older version, without a word
CANCEL.unlink(); assert not cancelled() and not look(); touch(CANCEL); assert cancelled() and look('')
born = process(os.getpid()); held = helper = lambda: True
for x, want in (({'until': 1, 'pid': os.getpid(), 'born': '1'}, 1), ({'until': None, 'pid': os.getpid(), 'born': born}, 1), ({'until': (time.time() + 60) * 1000, 'pid': os.getpid(), 'born': born}, 0)):
    read = lambda _: x; assert status()[0] == want, x # an old status next to a new helper is not "on"
print('ok')
`, p = spawn(process.env.PAB_TEST_PYTHON || 'python', ['-c', code, path.join(here, '../../bin/joint-voice/voice/voice.py'), dir, String(process.pid)], { windowsHide: true }); let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); await new Promise(ok => p.once('close', ok)); assert.equal(out.trim(), 'ok');
});
test('a stop from before the helper came up still ends it, whatever the clock says, and an older one does not', windows, async t => {
  const ear = say([0, { n: 0, ev: 'ready' }]), put = (dir, word, hours = 0) => ['cancel', 'stop'].forEach(n => { const f = path.join(dir, n), at = Date.now() / 1000 + hours * 3600; fs.writeFileSync(f, word); fs.utimesSync(f, at, at); }), dirs = [];
  const [missed, old] = await Promise.all([start(t, ear, 1e9, {}, 60, d => { put(d, 'new', -2); return ['--seen', 'old']; }), start(t, ear, 1e9, {}, 60, d => { dirs.push(d); put(d, 'old', 2); return ['--seen', 'old']; })]);
  assert.equal(await missed.ended, 0); assert.doesNotMatch(missed.out(), /On\. Listening/); assert.ok(await until(() => old.state()?.until), old.out());
  put(dirs[0], 'newer', -2); assert.equal(await old.ended, 0);
});
test('the real listener: a microphone that goes away and comes back is waited for', windows, async t => {
  // A stand-in for Windows' microphone functions. It gives sound for a second, hands its buffers back empty and can't be closed; then it can't be opened, takes no buffers, gives no sound, and works again after that.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-ear-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); fs.writeFileSync(path.join(dir, 'c.json'), '{"assistants":[{"name":"One"}]}');
  const code = `
import ctypes as C, gc, os, runpy, sys, threading, time, types
try: import numpy as np
except ImportError: print('no numpy'); sys.exit()
class Model:
    def __init__(self, *a, **k): pass
    def transcribe(self, a, **k): return [], None
m = types.ModuleType('faster_whisper'); m.WhisperModel = Model; sys.modules['faster_whisper'] = m
class X(C.Structure): _fields_ = [('d', C.c_void_p), ('n', C.c_ulong), ('rec', C.c_ulong), ('u', C.c_void_p), ('f', C.c_ulong)]
class F:
    def __init__(self, f): self.f = f
    def __call__(self, *a): return self.f(*a)
opens = []; queue = {}; closed = []; back = []
def run(n, blocks):
    for _ in range(blocks):
        time.sleep(.02)
        if queue[n]: x = queue[n].pop(0); C.memset(x.d, 1, x.n); x.rec = x.n; x.f |= 1
    if blocks < 1000:
        for x in queue[n]: x.rec = 0; x.f |= 1
def open_(h, *a):
    n = len(opens); opens.append(n); kind = ['works', 'no', 'full', 'silent', 'works'][min(n, 4)]
    if kind == 'no': return 2
    h._obj.value = n + 1; queue[n + 1] = []; blocks = 0 if kind == 'silent' else 50 if n == 0 else 1000
    if kind == 'works': threading.Thread(target=run, args=(n + 1, blocks), daemon=True).start()
    return 0
def add(h, x, size):
    if h.value == 3 and len(queue[3]) == 20: return 7
    queue[h.value].append(C.cast(x, C.POINTER(X)).contents); return 0
w = types.SimpleNamespace(waveInOpen=F(open_), waveInPrepareHeader=F(lambda *a: 0), waveInUnprepareHeader=F(lambda h, *a: 33 if h.value == 1 else back.append(h.value) or 0), waveInAddBuffer=F(add), waveInStart=F(lambda *a: 0), waveInReset=F(lambda *a: 0), waveInClose=F(lambda h: 33 if h.value == 1 else closed.append(h.value) or 0)); real = C.WinDLL
C.WinDLL = lambda name, *a, **k: w if name == 'winmm' else real(name, *a, **k)
def done(): time.sleep(11); print('opened', len(opens), 'closed', closed, 'given back', back.count(3), back.count(4), 'buffers', sum(isinstance(o, C.Array) and C.sizeof(o) == 640 for o in gc.get_objects()), flush=True); os._exit(0)
threading.Thread(target=done, daemon=True).start(); sys.argv = ['ear.py', '--config', sys.argv[1] + '/c.json', '--models', sys.argv[1]]; runpy.run_path(EAR, run_name='__main__')
`.replace('EAR', () => JSON.stringify(path.join(here, '../../bin/joint-voice/helper/ear.py')));
  const p = spawn(process.env.PAB_TEST_PYTHON || 'python', ['-c', code, dir], { windowsHide: true }); let out = '', err = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d); await new Promise(ok => p.once('close', ok)); if (/no numpy/.test(out)) return t.skip('numpy is not installed');
  const l = out.trim().split(/\r?\n/); assert.deepEqual(l.slice(0, -1).map(x => JSON.parse(x).ev).filter(e => e !== 'start' && e !== 'words' && e !== 'again'), ['ready', 'gone', 'back'], out + err); assert.equal(l.at(-1), 'opened 5 closed [3, 4] given back 21 50 buffers 100', out + err);
});
test('a microphone that is gone is named in the status until it is back, and it goes on', windows, async t => {
  const h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, { n: 0, ev: 'gone' }], [2500, { n: 0, ev: 'back' }], [2700, { n: 1, ev: 'start' }], [2900, { n: 1, ev: 'words', text: 'One, are you there' }]));
  assert.match((await until(() => h.hints()?.[0])) ?? '', /microphone is gone.*by itself/, h.out()); assert.ok(await until(() => h.hints()?.length === 0), 'the hint stayed'); assert.ok(await until(() => h.state()?.open === 'One'), h.out()); });
test('the real listener: a long line keeps its two ends apart and gives every part of the middle in two pieces', windows, async t => {
  // Each word is one second of a tone with its own loudness, after a gap too short to be a pause, which the stand-in for the recognizer reads back.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-ear-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); fs.writeFileSync(path.join(dir, 'c.json'), '{"assistants":[{"name":"One"}]}');
  const code = `
import runpy, sys, time, types
try: import numpy as np
except ImportError: print('no numpy'); sys.exit()
d, ear = sys.argv[1:]; STEP = .004; nap = time.sleep; time.sleep = lambda s: nap(.0005)
class Model:
    def __init__(self, *a, **k): pass
    def transcribe(self, a, **k):
        v = [round((float(np.sqrt((a[i:i + 320] ** 2).mean())) - .1) / STEP) for i in range(0, len(a), 320)]; w = [n for n in range(80) if v.count(n) > 35]
        return [types.SimpleNamespace(text=' '.join(f'w{n}' for n in w), no_speech_prob=0)], None
m = types.ModuleType('faster_whisper'); m.WhisperModel = Model; sys.modules['faster_whisper'] = m
tone = np.concatenate([np.zeros(16000)] + [np.where(np.arange(16000) % 2, 1, -1) * (np.arange(16000) >= 2240) * (.1 + STEP * n) for n in range(80)] + [np.zeros(48000)]); (tone * 32768).astype('<i2').tofile(d + '/a.raw')
sys.argv = [ear, '--config', d + '/c.json', '--models', d, '--file', d + '/a.raw']; runpy.run_path(ear, run_name='__main__')
`, p = spawn(process.env.PAB_TEST_PYTHON || 'python', ['-c', code, dir, path.join(here, '../../bin/joint-voice/helper/ear.py')], { windowsHide: true }); t.after(() => p.kill()); let out = '', err = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
  const all = () => out.split(/\r?\n/).slice(0, -1).filter(l => l[0] === '{').map(l => JSON.parse(l)); await until(() => out.startsWith('no numpy') || p.exitCode !== null || all().some(e => e.ev === 'words') && all().filter(e => e.ev === 'piece').length >= 15, 40000); if (out.startsWith('no numpy')) return t.skip('needs numpy');
  const nums = x => x.match(/\d+/g).map(Number), words = all().find(e => e.ev === 'words'), pieces = all().filter(e => e.ev === 'piece'); assert.ok(words, err + out); assert.match(words.text, /^w0 .* \.\.\. .*w79$/); assert.equal(words.ends.length, 1); assert.ok(!nums(words.ends[0]).includes(9)); assert.ok(nums(words.text).length < 52);
  pieces.forEach((e, i) => assert.deepEqual([e.line, e.k], [1, i])); const last = nums(pieces.at(-1).text).at(-1); for (let n = 0; n < last - 6; n++) assert.ok(pieces.some((e, i) => i && nums(e.text).includes(n) && nums(pieces[i - 1].text).includes(n)), `second ${n}: ${pieces.map(e => e.text).join(' | ')}`); assert.ok(last > 65, String(last));
});
// "Mute microphone": the file decides, and pass.ps1 (a stand-in here) says what it passes on.
const muted = h => fs.existsSync(path.join(h.dir, 'microphone-muted')), virtual = to => ({ virtualMicrophone: to });
test('"mute microphone" mutes both, what is said then counts for nothing, "unmute microphone" gives them back', windows, async t => {
  const h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, { n: 1, ev: 'start' }], [1700, { n: 1, ev: 'words', text: 'Mute microphone.' }], [3500, { n: 2, ev: 'start' }], [3700, { n: 2, ev: 'words', text: 'One, what do you think?' }], [4300, { n: 3, ev: 'start' }], [4500, { n: 3, ev: 'words', text: 'Mute microphone.' }], [5500, { n: 4, ev: 'start' }], [5700, { n: 4, ev: 'words', text: 'I need microphone.', second: 'Unmute microphone.' }]), 1e9, virtual('Cable'));
  assert.ok(await until(() => h.state()?.muted), h.out()); assert.ok(muted(h)); assert.match(fs.readFileSync(path.join(h.dir, 'microphone-for'), 'utf8'), new RegExp('^' + h.state().pid + ' ')); await nap(3000); assert.deepEqual([h.state().mute.n, h.state().mute.muted], [1, true]); assert.equal(h.state().muted, true); assert.equal(h.state().open, null); assert.equal(h.state().spoken, 1);
  assert.ok(await until(() => h.state()?.muted === false)); assert.ok(!muted(h)); assert.ok(await until(() => h.state().mute.n === 2 && !h.state().mute.muted)); assert.equal(h.state().open, null); assert.deepEqual(h.hints(), []); assert.equal(fs.readFileSync(path.join(h.dir, 'pass.log'), 'utf8'), 'started\n');
});
test('it ends while muted: the mute ends with it, and nothing can be muted while it is off. A mute that did not happen is not counted', windows, async t => {
  const h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, { n: 1, ev: 'start' }], [1700, { n: 1, ev: 'words', text: 'One, mute the microphone' }]), 1e9, virtual('Broken'));
  assert.ok(await until(() => h.hints()?.some(x => /^It is not certain that the microphones are muted/.test(x))), h.out()); assert.ok(muted(h)); assert.equal(h.state().mute, undefined); fs.writeFileSync(path.join(h.dir, 'stop'), ''); await h.ended; assert.ok(!muted(h)); assert.ok(!fs.existsSync(path.join(h.dir, 'microphone-for')));
  assert.match(spawnSync(process.execPath, [bridge, 'mute', '--dir', h.dir], { encoding: 'utf8' }).stdout, /^Joint voice is off/); assert.ok(!muted(h));
});
test('without a virtual microphone in the settings, "mute microphone" does nothing', windows, async t => {
  const h = await start(t, say([0, { n: 0, ev: 'ready' }], [1500, { n: 1, ev: 'start' }], [1700, { n: 1, ev: 'words', text: 'Mute microphone.' }])); assert.ok(await until(() => h.state()?.spoken === 1), h.out()); await nap(1000); assert.ok(!h.state().muted && !muted(h) && !fs.existsSync(path.join(h.dir, 'pass.log')));
});
