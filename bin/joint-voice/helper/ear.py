"""Listens to the microphone on this PC and prints one JSON line per event. Nothing is saved or sent anywhere.
ready: the microphone gives sound blocks   silent: ten seconds of nothing but zeros, as from a blocked or muted microphone   sound: after that, there is sound after all
gone: the microphone went away while in use, as when a headset is switched off. It is tried again every second, for as long as it takes   back: it gives sound blocks again
start: speech began   again: speech went on after a short pause   words: the line so far, after a pause ('' for a cough)
second: a short line about a microphone, understood once more (see mutePhrase)
When a line gets longer than 50 seconds, its middle is left out of the words. ends: then, what was said last, on its own. piece: 15 seconds of such a line, every 5 seconds, so that nothing in it goes unseen
n: counts every start and again; words carry the n they belong to, so late ones can be told apart. Any failure here ends the program, and with it the helper."""
import argparse, collections, ctypes as C, inspect, json, os, pathlib, re, sys, queue, threading, time
import numpy as np
from ctypes import wintypes as W
from faster_whisper import WhisperModel
ap = argparse.ArgumentParser(); ap.add_argument('--config', required=True); ap.add_argument('--models', required=True); ap.add_argument('--model', default='base.en'); ap.add_argument('--device', default=''); ap.add_argument('--file', help='practice: a 16 kHz mono 16-bit raw file, played in real time instead of the microphone'); ap.add_argument('--quiet', type=int, default=200); ap.add_argument('--limit', type=float, default=15, help='seconds the recognizer may take before this gives up'); args = ap.parse_args()
def stop(why): print(why, file=sys.stderr, flush=True); os._exit(2) # at once: Python's own way out can crash while the thread below still reads
R, N = 16000, 320; out = threading.Lock()
turn = [0]; waiting = [None]
def say(bump=False, only=None, **e):
    with out: # counting and printing are one step, so words of an earlier line can never come after a newer start
        if only is not None and only != turn[0]: return
        turn[0] += bump; print(json.dumps({'at': time.time() * 1000, 'n': turn[0], **e}), flush=True)
# The helper holds this pipe open. When it goes away, even by a crash, listening stops at once.
threading.Thread(target=lambda: (sys.stdin.buffer.read(), os._exit(0)), daemon=True).start()
names = ' and '.join(a['name'] for a in json.loads(pathlib.Path(args.config).read_text('utf-8'))['assistants'])
own = pathlib.Path(args.models) # the folder of the model itself works too. Without tokenizer.json the library would fetch one from the internet
model = WhisperModel(str(own) if all((own / n).is_file() for n in ('model.bin', 'config.json', 'tokenizer.json')) else args.model, device='cpu', compute_type='int8', cpu_threads=6, download_root=args.models, local_files_only=True)
CAN_CAP = 'max_new_tokens' in inspect.signature(model.transcribe).parameters # older versions of the library can't
def hear(a, expect='', **k): # waiting: since when the recognizer has been at it. The cap is far more than anybody says in that time: sometimes it repeats itself without end
    if CAN_CAP: k['max_new_tokens'] = 30 + 8 * len(a) // R
    waiting[0] = time.time(); s, _ = model.transcribe(a, language='en', beam_size=1, without_timestamps=True, condition_on_previous_text=False, **k, initial_prompt='A conversation with assistants called ' + names + '.' + expect); text = ' '.join(x.text.strip() for x in s if x.no_speech_prob < .8); waiting[0] = None; return text
hear(np.zeros(R, np.float32))
# Any loud sound could be speech, so a voice detector that comes with the recognizer has the last word: a door, keys or a cough must not silence an assistant. It takes about a millisecond.
# heard: the newest 0.64 s, or less after a pause, so that what was said before it doesn't count again. Without the detector (older versions of the library), loudness alone decides, as before.
heard = collections.deque(maxlen=32)
try:
    from faster_whisper.vad import get_vad_model
    detect = get_vad_model(); detect(np.zeros(N * 32, np.float32))
    def speech(): a = np.concatenate(heard); return int((np.asarray(detect(np.pad(a, (N * 32 - len(a), 0)))) > .7).sum()) >= 5 # at least 0.16 s of voice
except Exception: speech = lambda: True

def microphone():
    w = C.WinDLL('winmm')
    class F(C.Structure): _pack_ = 1; _fields_ = [('t', W.WORD), ('c', W.WORD), ('r', W.DWORD), ('b', W.DWORD), ('a', W.WORD), ('bits', W.WORD), ('x', W.WORD)]
    class H(C.Structure): _fields_ = [('d', C.c_void_p), ('n', W.DWORD), ('rec', W.DWORD), ('u', C.c_void_p), ('f', W.DWORD), ('l', W.DWORD), ('nx', C.c_void_p), ('rs', C.c_void_p)]
    class I(C.Structure): _fields_ = [('m', W.WORD), ('p', W.WORD), ('v', W.UINT), ('name', C.c_wchar * 32), ('fm', W.DWORD), ('ch', W.WORD), ('r', W.WORD)]
    for f in ('waveInPrepareHeader', 'waveInUnprepareHeader', 'waveInAddBuffer'): getattr(w, f).argtypes = [C.c_void_p, C.c_void_p, W.UINT]
    for f in ('waveInStart', 'waveInReset', 'waveInClose'): getattr(w, f).argtypes = [C.c_void_p]
    def connect(): # the open microphone and its buffers, or why not
        dev = 0xFFFFFFFF # Windows' default microphone
        if args.device:
            hit = []
            for i in range(w.waveInGetNumDevs()):
                c = I(); w.waveInGetDevCapsW(C.c_size_t(i), C.byref(c), C.sizeof(c)); hit += [i] if c.name.startswith(args.device[:31]) else []
            if len(hit) != 1: return 'microphone not found, or more than one matches'
            dev = hit[0]
        h = C.c_void_p(); bufs = []
        if w.waveInOpen(C.byref(h), W.UINT(dev), C.byref(F(1, 1, R, R * 2, 2, 16, 0)), 0, 0, 0): return 'could not open the microphone'
        for _ in range(50):
            b = C.create_string_buffer(N * 2); x = H(d=C.addressof(b), n=N * 2); bufs.append((b, x))
            if w.waveInPrepareHeader(h, C.byref(x), C.sizeof(x)) or w.waveInAddBuffer(h, C.byref(x), C.sizeof(x)): break
        else:
            if not w.waveInStart(h): return h, bufs
        close(h, bufs); return 'the microphone could not be started'
    def record(h, bufs): # until it gives nothing any more
        k = 0; last = time.time()
        while True:
            b, x = bufs[k]
            if not x.f & 1:
                if time.time() - last > 3: return
                time.sleep(.005); continue
            if x.rec < N * 2: return # handed back unfilled: the microphone is gone
            last = time.time(); yield np.frombuffer(b.raw, '<i2').astype(np.float32) / 32768; x.f &= ~1; k = (k + 1) % len(bufs)
            if w.waveInAddBuffer(h, C.byref(x), C.sizeof(x)): return
    kept = [] # what Windows didn't take back: it may still write into these buffers, so they are never freed
    def close(h, bufs):
        done = []
        def work():
            r = [w.waveInReset(h)] + [w.waveInUnprepareHeader(h, C.byref(x), C.sizeof(x)) for _, x in bufs]; r.append(w.waveInClose(h))
            if not any(r): done.append(True)
        t = threading.Thread(target=work, daemon=True); t.start(); t.join(2) # with the device gone, this could hang
        if not done: kept.append((h, bufs))
        if len(kept) >= 50: stop('the microphone could not be closed any more')
    now = connect(); away = False
    if isinstance(now, str): stop(now) # at the start, that is a wrong setting
    while True:
        for f in record(*now):
            if away: away = False; say(ev='back')
            yield f
        if not away: away = True; say(ev='gone')
        close(*now); now = None
        while True: # quiet in the meantime, so that a line that was cut off comes to its end
            for _ in range(50): time.sleep(N / R); yield np.zeros(N, np.float32)
            now = connect()
            if not isinstance(now, str): break
def practice():
    a = np.fromfile(args.file, '<i2').astype(np.float32) / 32768; t = time.time(); say(ev='playing')
    for i in range(0, len(a) - N, N): time.sleep(max(0, t + i / R - time.time())); yield a[i:i + N]
    while True: time.sleep(N / R); yield np.zeros(N, np.float32) # quiet after the end, like a microphone

jobs = queue.Queue(); pieces = collections.deque(maxlen=12); LONG = 2500; HEAD = 500 # pieces: (line, number, frames). Only looked at when no words are waiting
def understand(frames): # in parts of 15 to 25 seconds, parted where it is quietest: of 30 seconds or more at once, the recognizer left out most of the words
    said = []
    while len(frames) > 1250:
        e = np.convolve([float((f ** 2).sum()) for f in frames[750:1000]], np.ones(10), 'valid'); cut = 755 + int(e.argmin()); said.append(hear(np.concatenate(frames[:cut]))); frames = frames[cut:]
    return ' '.join(said + [hear(np.concatenate(frames))]).strip()
def recognize():
    try: work()
    except BaseException as x: print('the recognizer failed:', type(x).__name__, file=sys.stderr, flush=True); os._exit(3)
def work():
    while True:
        job = jobs.get()
        while not jobs.empty(): job = jobs.get() or job # only the newest line matters. None: there is a piece
        if job:
            v, frames, cut = job
            if not cut:
                more = dict(text=understand(frames)) # second: a short line that ends in "microphone" may be an order to mute it, whose first word is easily misheard. So it is looked at again, expecting that order
                if len(more['text'].split()) <= 6 and re.search(r'microphones?\W*$', more['text'], re.I): more['second'] = hear(np.concatenate(frames), expect=' Mute microphone. Unmute microphone.')
            else: # understood apart, so that the two sides of the gap can't make up a sentence. With few words at the end, a cut one could be among them: then a second, shorter look has to agree
                end = understand(frames[HEAD:]); more = dict(text=(understand(frames[:HEAD]) + ' ... ' + end).strip(' .'), ends=[end] + ([understand(frames[-1000:])] if len(end.split()) <= 12 else []))
            say(only=v, ev='words', **more)
        elif pieces: l, k, frames = pieces.popleft(); say(ev='piece', line=l, k=k, text=hear(np.concatenate(frames), temperature=0).strip()) # one try only: the library would otherwise repeat a doubtful one up to five times, and the next piece shows the same words again
        if pieces and jobs.empty(): jobs.put(None)
threading.Thread(target=recognize, daemon=True).start()
def piece(frames): global k; pieces.append((lines, k, list(frames))); k += 1; jobs.put(None)
lines = k = grown = 0; before = collections.deque(maxlen=50); line = []; talking = asked = False; loud = still = 0; cold = 99; recent = collections.deque(maxlen=250) # a second of lead-in keeps a short name before a pause
listening = False; zeros = 0 # None once there was any sound
for f in practice() if args.file else microphone():
    if not listening: listening = True; say(ev='ready') # only now is it sure that the microphone works
    if zeros is not None:
        if not f.any(): zeros += 1
        else:
            if zeros >= 500: say(ev='sound')
            zeros = None
        if zeros == 500: say(ev='silent')
    v = float(np.sqrt((f ** 2).mean())); recent.append(v); heard.append(f); hot = v > max(.01, 3 * float(np.percentile(recent, 10))) # a steady noise, such as a fan, stops counting as speech within seconds
    if waiting[0] and time.time() - waiting[0] > args.limit: print('the recognizer took too long', file=sys.stderr, flush=True); os._exit(4)
    if not talking:
        before.append(f); loud = loud + 1 if hot else 0; cold = 0 if loud >= 4 else cold + 1
        if cold < 15: # it was loud less than 0.3 s ago
            if not speech(): continue
            talking = True; asked = False; still = 0; line = list(before); before.clear(); lines += 1; k = grown = 0; say(True, ev='start')
        continue
    line.append(f)
    if len(line) > LONG: # keep the first 10 s, where the name is, and the last 40 s. Otherwise, after minutes without a pause, understanding the line takes too long
        if not grown: [piece(line[a:b]) for a, b in [(0, 500), (0, 750)] + [(a, a + 750) for a in range(250, 1751, 250)]]
        elif grown % 250 == 0: piece(line[-750:])
        grown += 1; del line[HEAD]
    still = 0 if hot else still + 1
    if hot and asked and speech(): asked = False; say(True, ev='again')
    if still * 20 >= args.quiet and not asked: asked = True; heard.clear(); jobs.put((turn[0], list(line), grown > 0))
    if still * 20 >= 1500: talking = False; loud = 0; cold = 99; heard.clear(); before.clear() # the line is over
