"""Joint voice: turns the helper on and off for a whole conversation. Each command prints one short result that can be read aloud.
  python voice.py on | off | status      [--config settings.json] [--dir folder]
"on" returns once it is listening and leaves one program without a window behind ("run"), which plays the sounds, passes on the turns and ends with the helper. Nothing starts by itself."""
import sys
if sys.platform != 'win32': print('Joint voice needs Windows.'); sys.exit(2)
import argparse, collections, ctypes, hashlib, json, msvcrt, os, pathlib, re, struct, subprocess, threading, time, uuid
HERE = pathlib.Path(__file__).resolve().parent; ROOT = HERE.parent; sys.path.insert(0, str(ROOT / 'relay'))
import chime
from ctypes import wintypes as W
for k in ('SystemRoot', 'windir'): # a bus may start this with only a few of Windows' own settings
    if not os.environ.get(k): b = ctypes.create_unicode_buffer(260); ctypes.windll.kernel32.GetWindowsDirectoryW(b, 260); os.environ[k] = b.value
NO_WINDOW, NEW_GROUP, BREAKAWAY, PAUSED = 0x08000000, 0x200, 0x01000000, 4; PLAIN = re.compile(r'[\w.+() -]{1,80}')
ap = argparse.ArgumentParser(); ap.add_argument('cmd', choices=['on', 'off', 'status', 'run']); ap.add_argument('--config', default=str(HERE / 'settings.json')); ap.add_argument('--dir'); ap.add_argument('--practice', help='a sound file in place of the microphone; no notes are sent then, only written down'); ap.add_argument('--id', default=''); ap.add_argument('--seen', help='the word in the file "cancel" when the command "on" was given'); ap.add_argument('--began', help='no longer used'); args = ap.parse_args()
DIR = pathlib.Path(args.dir or pathlib.Path(args.config).resolve().parent / 'state').resolve() # next to the settings, so everyone who uses the same settings means the same helper
STATUS, LAST, LOG, LOCK, CANCEL, STOP = (DIR / n for n in ('status.json', 'last.json', 'last.txt', 'voice.lock', 'cancel', 'stop')); answer = lambda me: DIR / f'answer-{me}.json'

class No(Exception): pass # why it can't be done, in words for the user
def settings():
    try: c = json.loads(pathlib.Path(args.config).read_text('utf-8')); A = c['assistants']; names = [(a['name'], a['app'], a['id']) for a in A]
    except FileNotFoundError: raise No('there is no settings file yet')
    except (ValueError, KeyError, TypeError) as x: raise No(f'the settings file has a mistake ({type(x).__name__})')
    if not A or not all(isinstance(v, str) and PLAIN.fullmatch(v) for n in names for v in n): raise No('a name, id or app in the settings is not plain text')
    for p in [c.get('node'), c.get('python')] + [a.get('onTurn', c.get('onTurn') or {}).get('command', [None])[0] for a in A] + [a['onMute']['command'][0] for a in A if a.get('onMute')]:
        if p is not None and not (os.path.isabs(p) and p.lower().endswith('.exe') and os.path.isfile(p)): raise No('a program in the settings is not the full path of an .exe file')
    if not c.get('node'): raise No('the settings do not say where node.exe is')
    return c
def start(cmd, flags=0, **k): return subprocess.Popen(cmd, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW | flags, **k)
def look(cmd, limit): return subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=limit, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW).stdout.strip()
def muted(apps):
    g = str(ROOT / 'helper' / 'Gate.cs').replace("'", "''")
    try: r = look(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', f"Add-Type -Path '{g}' -ReferencedAssemblies System.Core; " + '; '.join(f"[Gate]::Muted('{a}')" for a in apps)], 15).split()
    except (subprocess.TimeoutExpired, OSError): r = []
    return r if len(r) == len(apps) else ['?'] * len(apps)
def read(p):
    for _ in range(20):
        try: return json.loads(p.read_text('utf-8'))
        except FileNotFoundError: return None
        except (ValueError, OSError): time.sleep(.02) # in the middle of being written
def write(p, state, text): t = p.with_suffix('.new'); t.write_text(json.dumps({'state': state, 'text': text}), 'utf-8'); os.replace(t, p)
def lock(): # held by "run" for as long as it lives. Windows gives it back when the program ends, however it ends. The file holds its process id.
    f = open(LOCK, 'a+')
    try: os.lseek(f.fileno(), 1 << 30, 0); msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1); return f
    except OSError: f.close(); return None
def held():
    f = lock()
    if f: f.close()
    return not f
K = ctypes.WinDLL('kernel32'); K.OpenProcess.restype = W.HANDLE; K.OpenProcess.argtypes = [W.DWORD, W.BOOL, W.DWORD]; K.GetProcessTimes.argtypes = [W.HANDLE] + [ctypes.POINTER(W.FILETIME)] * 4; K.TerminateProcess.argtypes = [W.HANDLE, W.UINT]; K.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]; K.CloseHandle.argtypes = [W.HANDLE]; K.QueryFullProcessImageNameW.argtypes = [W.HANDLE, W.DWORD, W.LPWSTR, ctypes.POINTER(W.DWORD)]
def process(pid, born=None, name=''): # when it started, as text; with born: ends it, but only if it is that very process. A process id alone is never enough, because Windows gives old ones out again.
    h = K.OpenProcess(0x1000 | (0x100001 if born else 0), False, pid)
    if not h: return None
    try:
        t = [W.FILETIME() for _ in range(4)]; n = W.DWORD(1024); f = ctypes.create_unicode_buffer(1024)
        if not K.GetProcessTimes(h, *map(ctypes.byref, t)): return None
        at = str(t[0].dwHighDateTime << 32 | t[0].dwLowDateTime)
        if not born: return at
        if at != str(born) or not K.QueryFullProcessImageNameW(h, 0, f, ctypes.byref(n)) or os.path.basename(f.value).lower() != name: return False
        return bool(K.TerminateProcess(h, 1)) and K.WaitForSingleObject(h, 3000) == 0
    finally: K.CloseHandle(h)
PIPE = 'voice-bridge-' + hashlib.sha256(str(DIR).lower().encode()).hexdigest()[:24]
def helper(): # is one running for this folder? It holds this name for as long as it lives (see bridge.mjs)
    try: return PIPE in os.listdir('//./pipe/')
    except OSError: return True # can't tell: not "off"
def called(apps):
    try: names = {a['app'].lower(): a['name'] for a in json.loads(pathlib.Path(args.config).read_text('utf-8'))['assistants']}
    except (OSError, ValueError, KeyError, TypeError, AttributeError): names = {} # the program's own name will do
    return ' and '.join(names.get(a.lower(), a) for a in sorted(apps))
def left_over(): # after a restart of the PC no guard is there any more, and Windows still remembers the mute. Only programs on the notes of a mute switch that is gone are opened.
    # Windows can't tell that mute from one the user made since then, so whatever was opened is said
    if not any((DIR / 'gate').glob('*.txt')): return ''
    try: apps = [l[7:] for l in look(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(ROOT / 'helper' / 'gate.ps1'), '-Dir', str(DIR / 'gate'), '-Restore'], 15).splitlines() if l.startswith('opened ')]
    except (subprocess.TimeoutExpired, OSError): return ''
    return apps and f" The sound of {called(apps)} was still off from an earlier run and is on again. If you had muted it yourself, mute it once more." or ''
def others(): # helpers that were started with another folder, so that this one can neither see their state nor end them
    try: return [n for n in os.listdir('//./pipe/') if n.startswith('voice-bridge-') and n != PIPE]
    except OSError: return []
ANOTHER = 'Another joint voice is still on, started from another place. Say "End joint voice", or turn it off where it was started.'
def noted(): # the programs on the notes, and those with a mute that was never confirmed: after a restart these are left alone
    try: rows = [l.split('\t') for f in (DIR / 'gate').glob('*.txt') for l in f.read_text('utf-8').splitlines()]; left = {r[1] for r in rows if r[0] == 'mine'}; return left, {r[1] for r in rows if r[0] in ('tried', 'unsure')} - left
    except (OSError, ValueError, IndexError): return {'?'}, set()
def still(): # said when it is turned on: a program that isn't back yet is opened later, when nothing can be said any more
    left, unsure = noted(); left.discard('?')
    return (f" The sound of {called(left)} was still off from an earlier run. It comes back by itself with the program. If you had muted it yourself, mute it once more then." if left else '') + (' ' + check(unsure) if unsure else '')
def check(apps): return f"Please check {called(apps)} in the Windows volume mixer: it may still be muted."
def closed(): # what the mute switch still has on its notes: programs that are not yet seen open again
    for _ in range(40):
        left, unsure = noted()
        if not left and not unsure: return ''
        time.sleep(.1)
    if not left: return check(unsure)
    return 'Not yet opened: ' + ', '.join(sorted(left)) + '. Open that program, check that its speaker is connected, and then turn joint voice off once more.' + (' ' + check(unsure) if unsure else '')
def touch(p): # asks to stop: every request is a new word
    try: p.write_text(uuid.uuid4().hex)
    except OSError: pass
def upper(t): return t[:1].upper() + t[1:]

def cancelled(): # every "off" since the command "on" was given counts. No time of day is compared, because the PC's clock can be changed: --seen is the word that lay there then, and any other one is new. Older versions write no word, only the file: that shows in its own time, which is only ever compared with itself
    for _ in range(20): # never deleted: a newer request could be lost that way
        try: now = (CANCEL.read_text('utf-8', 'replace').strip(), CANCEL.stat().st_mtime_ns); break
        except FileNotFoundError: now = None; break
        except OSError: now = ('?', 0); time.sleep(.02) # it is being written
    if not hasattr(args, 'first'): args.first = now
    if args.seen is None: args.seen = now[0] if now else ''
    return now is not None and (now[0] != args.seen or now != args.first)
def live(): # the status of the helper that is on now. After a crash an old one can still lie there while a new helper starts
    x = read(STATUS) or {}; return x if x.get('until') and x.get('pid') and x.get('born') and process(x['pid']) == str(x['born']) else {}
def on(c):
    if held(): return 0, 'Joint voice is already on.' if live() else 'Joint voice is still starting or stopping.'
    if others(): return 1, 'Joint voice did not start. ' + ANOTHER
    if cancelled(): return 1, 'Joint voice did not start: it was turned off while starting.'
    me = uuid.uuid4().hex; cmd = [sys.executable, str(pathlib.Path(__file__).resolve()), 'run', '--config', os.path.abspath(args.config), '--dir', str(DIR), '--id', me, '--seen', args.seen] + (['--practice', args.practice] if args.practice else []); k = dict(stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    try: p = start(cmd, NEW_GROUP | BREAKAWAY, **k); inside = '' # so that it outlives the program that ran this command
    except OSError: p = start(cmd, NEW_GROUP, **k); inside = ' It could not be started on its own, so it may end together with the program that turned it on.'
    t = time.monotonic()
    while time.monotonic() - t < 80:
        gone = p.poll() is not None; r = read(answer(me))
        if r: answer(me).unlink(missing_ok=True); return (0, r['text'] + inside) if r['state'] == 'on' else (1, r['text'])
        if gone: return 1, 'Joint voice could not start.'
        time.sleep(.1)
    return 1, 'Joint voice did not start in time. ' + off()[1]

def off(): # needs neither the settings nor any other program, and asks before it does anything else that could fail. Works while it is starting and when a part of it is stuck.
    touch(CANCEL); touch(STOP); was = on = held() or helper(); t = time.monotonic()
    while on and time.monotonic() - t < 8: time.sleep(.15); touch(STOP); on = held() or helper()
    if helper(): # it doesn't answer: end it by force. Its guard then puts the sound back.
        x = read(STATUS) or {}
        if x.get('pid') and x.get('born'): process(x['pid'], x['born'], 'node.exe')
        t = time.monotonic()
        while (held() or helper()) and time.monotonic() - t < 6: time.sleep(.15)
    if held() and not helper(): # the helper is off, but the program that started it hangs
        try: pid, born = LOCK.read_text().split(); process(int(pid), born, os.path.basename(sys._base_executable).lower())
        except (OSError, ValueError): pass
        time.sleep(.5)
    if held() or helper(): return 1, 'Joint voice could not be ended for sure. It has been asked to stop. Please check the volume mixer.'
    if f := lock(): STATUS.unlink(missing_ok=True); f.close() # nobody can be starting right now, so it is an old one
    left = closed(); opened = ''
    if left: opened = left_over(); left = closed()
    if others(): return 1, ' '.join(x for x in (ANOTHER, left, opened.strip()) if x)
    return (1, 'Joint voice is off, but not all sound is back yet. ' + left + opened) if left else (0, ('Joint voice is off' if was else 'Joint voice was already off') + ', and all sound is back.' + opened)

def status():
    x = live()
    if x and held() and helper(): return 0, f"Joint voice is on. {x['open'] + ' can be heard' if x.get('open') else 'Nobody can be heard right now' if x.get('began') else 'Nobody has spoken yet, so everyone can be heard'}. It ends by itself " + ('when it has not been used for a while.' if x['until'] / 1000 - time.time() > 86400 else f"at {time.strftime('%I:%M %p', time.localtime(x['until'] / 1000)).lstrip('0')} at the latest.") + ''.join(' ' + t for t in x.get('told', []) + list(x.get('hints', {}).values()))
    if held() or helper(): return 1, 'Joint voice is starting or stopping.'
    if others(): return 1, ANOTHER
    r = read(LAST) or {}; return 0, 'Joint voice is off. ' + (closed() or 'All sound is back.') + (' Last time, ' + r['text'] if r else '')

def ready(c): # why it can't start, or None
    A = c['assistants']; seen = {}
    for _ in range(12): # some programs drop their sound entry between answers, so each needs to be seen only once
        if cancelled(): return 'it was turned off while starting'
        for a, m in zip(A, muted([a['app'] for a in A])):
            if m != 'none': seen[a['name']] = m
        if any('True' in m for m in seen.values()) or len(seen) == len(A): break
        time.sleep(.5)
    bad = [f'{n} is muted in the Windows volume mixer' if 'True' in seen.get(n, '') else f'{n} has no sound yet, so its voice call may not be open' if n not in seen else f"{n}'s sound could not be checked" for n in (a['name'] for a in A) if set(seen.get(n, 'none').split(',')) != {'False'}]
    return ', and '.join(bad) or None

K.CreateJobObjectW.restype = W.HANDLE; K.SetInformationJobObject.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD]; K.AssignProcessToJobObject.argtypes = K.TerminateJobObject.argtypes = [W.HANDLE, W.HANDLE]
class Notes: # whatever the note program starts is in one group, which Windows ends together with this program, however this one ends
    def __init__(self): self.lock = threading.Lock(); self.over = False; self.job = K.CreateJobObjectW(None, None); b = ctypes.create_string_buffer(144); struct.pack_into('<I', b, 16, 0x2000); self.ok = bool(self.job and K.SetInformationJobObject(self.job, 9, b, 144))
    def start(self, cmd, folder):
        with self.lock: # never one more after end()
            if self.over or not self.ok: return None
            p = start(cmd, PAUSED, cwd=folder, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            if not K.AssignProcessToJobObject(self.job, int(p._handle)) or ctypes.WinDLL('ntdll').NtResumeProcess(W.HANDLE(int(p._handle))) < 0: p.kill(); return None # it runs only once it is in the group
            return p
    def end(self):
        with self.lock: self.over = True; K.TerminateJobObject(self.job, 1)
class Log: # times and turns only, never words. At most two files of this size, however long joint voice stays on
    def __init__(self, path=LOG, most=200000): self.path, self.most, self.lock = path, most, threading.RLock(); self.f = open(path, 'a', encoding='utf-8', buffering=1)
    def write(self, s):
        with self.lock:
            try:
                if self.f.tell() + len(s.encode('utf-8', 'replace')) + 2 > self.most: self.f.close(); os.replace(self.path, str(self.path) + '.old'); self.f = open(self.path, 'a', encoding='utf-8', buffering=1)
                self.f.write(s)
            except (OSError, ValueError): # someone is reading it, or the disk is full: joint voice goes on, and this file starts again
                try: self.f.close()
                except OSError: pass
                try: self.f = open(self.path, 'w', encoding='utf-8', buffering=1)
                except OSError: self.f = open(os.devnull, 'w', encoding='utf-8')
    def flush(self): pass
    def __enter__(self): return self
    def __exit__(self, *x): self.f.close()
def run(c):
    mine = lock()
    if not mine: return write(answer(args.id), 'failed', 'Joint voice is already on or starting.')
    for f in DIR.glob('answer-*'): f.unlink(missing_ok=True) # left over from a command that was stopped
    mine.truncate(0); mine.write(f'{os.getpid()} {process(os.getpid())}'); mine.flush()
    opened = left_over(); later = still()
    with Log() as log:
        def note(*x): print(time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time() * 1000), *x, file=log)
        lim = c.get('limits', {}); full, idle, warn = (float(lim.get(k, d)) * 60 for k, d in (('minutes', 0), ('quietMinutes', 60), ('warnMinutes', 2)))
        why = 'the time limits in the settings are out of range' if not (0 <= full <= 28800 and 0 < idle <= 28800 and 0 <= warn <= 28800) else ready(c)
        full = full or 10 * 365 * 86400 # minutes 0: no limit while it is used; the quiet time still ends it, and the watchdog ends it if the helper hangs
        if why: note('not started:', why); mine.close(); return write(answer(args.id), 'failed', f'Joint voice did not start: {why}.{opened}')
        cmd = [c['node'], str(ROOT / 'helper' / 'bridge.mjs'), 'on', '--dir', str(DIR), '--config', args.config, '--seen', args.seen, '--for', str(full), '--idle', str(idle), '--warn', str(min(warn, full / 2, idle / 2)), '--apps', '--times', '--owner', str(os.getpid()), '--python', c.get('python') or sys.executable, '--models', c.get('models', '')] + (['--microphone', c['microphone']] if c.get('microphone') else []) + (['--practice', args.practice] if args.practice else [])
        s = c.get('sounds', {}); said = collections.deque(maxlen=50); play = lambda k, d, n=1: threading.Thread(target=chime.play, args=(s.get(k) or d, n, s.get('speaker')), daemon=True).start()
        h = start(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace'); turn = 0; notes = Notes()
        def drain():
            for l in iter(lambda: h.stdout.readline(4000), ''): said.append(l.strip()); print(l.strip(), file=log)
        r = threading.Thread(target=drain, daemon=True); r.start(); started = False; warned = None; mute = {}
        while h.poll() is None:
            x = chime.state(STATUS)
            if isinstance(x, dict) and x.get('pid') == h.pid:
                if x.get('until') and not started: started = True; note('on'); write(answer(args.id), 'on', 'Joint voice is on.' + opened + later); play('on', chime.START, 2)
                if (x.get('passed') or {}).get('n', 0) > turn: turn = x['passed']['n']; pass_on(c, x['passed'], note, notes)
                if x.get('warned') and x['warned'] != warned: warned = x['warned']; note('warning'); play('warn', chime.WARN)
                if (x.get('mute') or {}).get('n', 0) > mute.get('n', 0): mute = x['mute']; play('mute', chime.MUTED) if mute['muted'] else play('unmute', chime.UNMUTED); tell_mute(c, mute, note, notes)
            if cancelled(): touch(STOP)
            time.sleep(.05)
        if mute.get('muted'): [t.join(6) for t in tell_mute(c, dict(mute, muted=False, at=time.time() * 1000), note, notes)] # it ended with joint voice
        notes.end()
        r.join(2); why = next((m[1] for l in reversed(said) if (m := re.match(r'Stopped: (.+?)\. ', l + ' '))), 'it was turned off' if h.returncode == 0 else 'the helper stopped unexpectedly'); left = closed(); full = not left; note('off:', why, '|', left or 'all sound is back')
        if started: chime.play(s.get('off') or chime.END, 1, s.get('speaker'))
        write(LAST if started else answer(args.id), 'off', (f'it ended because {why}' if started else f'Joint voice did not start: {why}') + ('.' if full else ', and not all sound is back yet. Please check the volume mixer.') + ('' if started else opened)); mine.close()
def pass_on(c, p, note, notes): # one note for the next in line each time the one before has finished: a fixed program with its arguments, never through a shell
    name = p['to']; a = next((a for a in c['assistants'] if a['name'] == name), None); note('turn passed to', name); t = a and a.get('onTurn', c.get('onTurn'))
    if t: threading.Thread(target=send, args=(t, a, p['n'], note, notes, p['at'] / 1000, lambda: (read(STATUS) or {}).get('spoken') == p['spoken']), daemon=True).start()
def tell_mute(c, m, note, notes): # to every assistant with "onMute", as soon as the mute has really gone on or off
    text = f"microphone {'muted' if m['muted'] else 'on again'} since {time.strftime('%H:%M:%S', time.localtime(m['at'] / 1000))}"; note(text); all = [threading.Thread(target=send, args=(a['onMute'], a, m.get('n', 0), note, notes, m['at'] / 1000), kwargs={'mute': text}, daemon=True) for a in c['assistants'] if a.get('onMute')]
    for t in all: t.start()
    return all
def send(t, a, turn, note, notes, at=None, current=lambda: True, mute=''): # {turn} counts from 1 each time joint voice is turned on, and {time} is the time of day when the turn passed, so an old note can be told from a new one. Never tried twice: two notes could make it answer twice
    cmd = [str(p).replace('{name}', a['name']).replace('{id}', a['id']).replace('{turn}', str(turn)).replace('{time}', time.strftime('%H:%M:%S', time.localtime(at))).replace('{mute}', mute) for p in t['command']]
    if args.practice and os.environ.get('JOINT_VOICE_TEST_NOTES') != '1': return note('practice, not sent:', json.dumps(cmd))
    if not current(): return note(f"note for {a['name']} not sent: the user has spoken since") # or it is ending, or that can't be told
    try: p = notes.start(cmd, t.get('folder'))
    except OSError as x: return note(f"note for {a['name']} failed ({type(x).__name__})")
    if not p: return note(f"note for {a['name']} not sent")
    try:
        tail, timed_out = read_note_output(p)
        if timed_out: note(f"note for {a['name']} took too long")
        else: note(f"note for {a['name']}", 'sent' if p.returncode == 0 and re.search(t.get('success', ''), tail.decode('utf-8', 'replace')) else f'not confirmed ({p.returncode})')
    except OSError as x: note(f"note for {a['name']} failed ({type(x).__name__})")

def read_note_output(p, timeout=5, drain=.5):
    # This runtime is Windows-only. Do not wait for EOF: a note's descendant can
    # keep the pipe open after its parent successfully exits. Only read bytes
    # the kernel reports available, and cap the tail even under constant output.
    peek = ctypes.WinDLL('kernel32', use_last_error=True).PeekNamedPipe
    peek.argtypes = [W.HANDLE, ctypes.c_void_p, W.DWORD, ctypes.c_void_p, ctypes.POINTER(W.DWORD), ctypes.c_void_p]
    peek.restype = W.BOOL
    tail = bytearray()
    end = time.monotonic() + timeout
    drain_until = None
    eof = False
    try:
        fd = p.stdout.fileno()
        msvcrt.setmode(fd, os.O_BINARY)
        handle = msvcrt.get_osfhandle(fd)
        while True:
            now = time.monotonic()
            if p.poll() is None:
                if now >= end:
                    p.kill()
                    # Wait only for this exact subprocess, never its pipe or descendant.
                    try: p.wait(timeout=.5)
                    except subprocess.TimeoutExpired: pass
                    return bytes(tail), True
            else:
                if drain_until is None: drain_until = now + drain
                if eof or now >= drain_until: return bytes(tail), False
            if not eof:
                available = W.DWORD()
                if not peek(handle, None, 0, None, ctypes.byref(available), None):
                    err = ctypes.get_last_error()
                    if err not in (109, 232, 233): raise ctypes.WinError(err)
                    eof = True
                elif available.value:
                    # There is exactly one reader. A descendant closing its end
                    # cannot cause an available-byte read to wait for more bytes.
                    chunk = os.read(fd, min(8192, available.value))
                    if chunk:
                        excess = len(tail) + len(chunk) - 65536
                        if excess > 0: del tail[:excess]
                        tail.extend(chunk)
                        continue
                    eof = True
            time.sleep(.01)
    finally:
        # If an unexpected pipe error occurs, do not leave the exact note parent
        # running. Its descendants remain owned by the existing Notes Job.
        if p.poll() is None:
            try: p.kill()
            except OSError: pass
            try: p.wait(timeout=.5)
            except subprocess.TimeoutExpired: pass
        p.stdout.close()
if __name__ == '__main__':
    try: DIR.mkdir(parents=True, exist_ok=True); cancelled(); code, text = off() if args.cmd == 'off' else status() if args.cmd == 'status' else on(settings()) if args.cmd == 'on' else (run(settings()), (0, ''))[1]
    except No as x: code, text = 2, f'Joint voice is not ready: {x}.'
    if sys.stdout and text: print(upper(text), flush=True)
    sys.exit(code)
