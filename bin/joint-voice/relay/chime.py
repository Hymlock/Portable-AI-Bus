"""Sounds for on, warning and off, played by this program itself, so they are never silenced with a voice app. Built-in Windows sounds unless the settings name others.
  python relay/chime.py [folder of the running helper] [part of a speaker's name, for tests]      on its own: a sound twice when the helper is on, another when it ends"""
import sys, os, json, time, wave, tempfile, ctypes as C
from ctypes import wintypes as W
d = C.create_unicode_buffer(260); C.windll.kernel32.GetWindowsDirectoryW(d, 260); MEDIA = os.path.join(d.value, 'Media'); START, WARN, END, MUTED, UNMUTED = (os.path.join(MEDIA, f) for f in ('chimes.wav', 'Windows Exclamation.wav', 'Windows Hardware Remove.wav', 'Speech Off.wav', 'Speech On.wav')); w = C.WinDLL('winmm')
class F(C.Structure): _pack_ = 1; _fields_ = [('t', W.WORD), ('c', W.WORD), ('r', W.DWORD), ('b', W.DWORD), ('a', W.WORD), ('bits', W.WORD), ('x', W.WORD)]
class H(C.Structure): _fields_ = [('d', C.c_void_p), ('n', W.DWORD), ('rec', W.DWORD), ('u', C.c_void_p), ('f', W.DWORD), ('l', W.DWORD), ('nx', C.c_void_p), ('rs', C.c_void_p)]
class O(C.Structure): _fields_ = [('m', W.WORD), ('p', W.WORD), ('v', W.UINT), ('name', C.c_wchar * 32), ('fm', W.DWORD), ('ch', W.WORD), ('r', W.WORD), ('s', W.DWORD)]
def speaker(want):
    for k in range(w.waveOutGetNumDevs() if want else 0):
        o = O(); w.waveOutGetDevCapsW(C.c_size_t(k), C.byref(o), C.sizeof(o))
        if o.name.startswith(want[:31]): return k
    return 0xFFFFFFFF # the one Windows uses for sounds
def play(path, times=1, want=None): # a sound that can't be played never stops anything
    try:
        with wave.open(path) as v: ch, wid, rate, data = v.getnchannels(), v.getsampwidth(), v.getframerate(), v.readframes(v.getnframes())
        h = C.c_void_p(); r = w.waveOutOpen(C.byref(h), W.UINT(speaker(want)), C.byref(F(1, ch, rate, rate * ch * wid, ch * wid, wid * 8, 0)), 0, 0, 0)
        if r: raise OSError(f'speaker error {r}')
        b = C.create_string_buffer(data, len(data))
        for _ in range(times):
            x = H(d=C.addressof(b), n=len(data)); t = time.time(); w.waveOutPrepareHeader(h, C.byref(x), C.sizeof(x)); w.waveOutWrite(h, C.byref(x), C.sizeof(x))
            while not x.f & 1 and time.time() - t < 10: time.sleep(.02)
            w.waveOutUnprepareHeader(h, C.byref(x), C.sizeof(x))
        w.waveOutClose(h)
    except Exception as x: print('no sound:', x, file=sys.stderr or open(os.devnull, 'w'))
def state(file):
    try: return json.load(open(file)) # it may be caught in the middle of being written
    except FileNotFoundError: return None
    except (ValueError, OSError): return 'busy'
def main(folder, want):
    file = os.path.join(folder, 'status.json'); on = lambda s: isinstance(s, dict) and s.get('until') and s['until'] > time.time() * 1000 # filled in the moment it is listening
    print('waiting', flush=True); t = time.time()
    while not on(state(file)):
        if time.time() - t > 120: raise SystemExit('the helper did not start')
        time.sleep(.05)
    print('on', int(time.time() * 1000), flush=True); play(START, 2, want); gone = 0
    while gone < 4: s = state(file); gone = gone + 1 if not s or isinstance(s, dict) and s['until'] < time.time() * 1000 - 9000 else 0; time.sleep(.05)
    print('ended', int(time.time() * 1000), flush=True); play(END, 1, want); print('done', flush=True)
if __name__ == '__main__': main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(tempfile.gettempdir(), 'voice-bridge-try'), sys.argv[2] if len(sys.argv) > 2 else None)
