// The parts of the helper that decide by time and by the mute switch's answers. No processes here, so they can be tested alone.
const nap = ms => new Promise(r => setTimeout(r, ms));

// Lets one voice through: first everyone else must be confirmed silent, only then is the chosen one opened.
// ask(command) gives the mute switch's answer: ok, none, heard, left alone or failed. fail(why) must end the helper, which puts all sound back.
export class Speakers {
  constructor(assistants, ask, { fail, note = () => {}, limitMs = 1000, noneMs = 300, sleep = nap, now = Date.now }) { Object.assign(this, { all: assistants, ask, fail, note, limitMs, noneMs, sleep, now }); this.v = 0; }
  async sure(cmd, a, v) { const t = this.now(); for (;;) { const r = await this.ask(cmd + ' ' + a.app); if (v !== this.v) return false; this.note(a, r);
    if (r === 'ok' || r === 'left alone' || r === 'heard') return true;
    const gone = this.now() - t; if (r === 'none' && gone >= this.noneMs) return true; // no sound entry, so nothing to hear; if one appears, the mute switch treats it the same way within 0.2 s
    if (gone >= this.limitMs) { this.fail(`${a.name}'s sound could not be ${cmd === 'open' ? 'opened' : 'silenced'}`); return false; } await this.sleep(50); } }
  // A newer call always wins: an older one stops where it is.
  async show(ids) { const v = ++this.v, done = await Promise.all(this.all.filter(a => !ids.includes(a.id)).map(a => this.sure('silence', a, v))); if (v !== this.v || done.includes(false)) return false;
    for (const a of this.all) if (ids.includes(a.id) && !await this.sure('open', a, v)) return false; return true; }
}

// The questions to the mute switch. They are sent one at a time, so when the helper ends, at most one stands before the order to put the sound back. It counts as stuck when nothing at all has come back for `limitMs`, or when one question has waited `oldestMs` in all.
// So a question is not blamed for the time it stood in line. An answer that comes later than that, or that belongs to another question, doesn't count: it is stuck too.
export class Questions {
  constructor(send, { broken, slow = () => {}, limitMs = 3200, oldestMs = 6200, slowMs = 1000, now = () => performance.now(), later = setTimeout, cancel = clearTimeout }) { Object.assign(this, { send, broken, slow, limitMs, oldestMs, slowMs, now, later, cancel }); this.line = []; this.stuck = false; }
  ask(c) { return new Promise((ok, no) => { if (this.stuck) return no(new Error()); this.line.push({ c, ok, no, at: this.now() }); if (this.line.length === 1) this.next(); }); }
  next() { const q = this.line[0]; this.watch(); if (q) this.send(q.c); }
  stop() { this.stuck = true; this.cancel(this.timer); for (const x of this.line.splice(0)) x.no(new Error()); }
  answer(l) { const q = this.line[0]; if (!q) return; if (this.now() > this.due || !l.startsWith(q.c + ' ')) return this.fail(); this.line.shift(); const ms = Math.round(this.now() - q.at); if (ms >= this.slowMs) this.slow(q.c, ms); this.next(); q.ok(l.slice(q.c.length + 1)); }
  watch() { this.cancel(this.timer); const q = this.line[0]; if (!q) return; const t = this.now(); this.due = Math.min(t + this.limitMs, q.at + this.oldestMs); this.timer = this.later(() => this.fail(), Math.max(0, this.due - t)); }
  fail() { const q = this.line[0]; const ms = Math.round(this.now() - q.at); this.stop(); this.broken(q.c, ms); }
}

// Several are to answer in turn: says when the next one's turn has come. tick() is called every `step` ms with who can be seen making sound.
//  - The first has spoken and then been quiet for `end`, or has made no sound within `wait`.
//  - The next one may have started its own early answer. If that was going on when the first stopped, it stays silenced until it has rested, so no half answer is heard.
//    Sound it starts after that is its real answer, and may begin a little before `end` is over.
//  - After no more than `short` of speech, such as "Let me check", the real answer is still to come: then the next one waits for `patience` instead of `end`, and does not begin sooner.
//  - Nothing waits for ever: not an early answer (`tail`), not a steady noise with no gaps, as speech has (`noise`), not a very long turn (`turn`).
export class Handover {
  constructor({ step = 200, end: quiet = 1600, wait = 10000, tail = 15000, rest = 800, begin = 1000, short = 2000, noise = 20000, turn = 120000, looks = 5 } = {}) { const n = x => Math.round(x / step); Object.assign(this, { n, looks, end: n(quiet), wait: n(wait), tail: n(tail), rest: n(rest), begin: n(begin), short: n(short), patience: 0, noise: n(noise), turn: n(turn) }); this.reset(); }
  // ms: how long this first one must be quiet before it counts as finished. Longer for one that says "Let me check" and then goes on.
  // patience: the same after a short answer. 0: a short answer is like any other.
  reset(ms, patience) { if (ms) { this.end = this.n(ms); this.patience = Math.max(this.end, this.n(patience ?? 0)); } this.said = this.spoke = this.quiet = this.idle = this.held = this.still = this.solid = this.age = this.seen = 0; this.rested = false; }
  // steps: how much time this look stands for. Silence counts as time, but also needs `looks` separate looks: a single slow one proves nothing.
  tick(first, next, steps = 1) {
    this.age += steps; this.still = next ? 0 : this.still + 1;
    if (first) { this.spoke++; this.said += steps; this.solid++; this.quiet = this.idle = this.held = this.seen = 0; this.rested = this.still >= this.rest; if (this.solid >= this.noise) return 'steady noise from the first'; return this.age >= this.turn ? 'the first took very long' : null; }
    this.solid = 0; this.seen++; const spoke = this.spoke > 1, sure = this.seen >= this.looks, brief = this.said < this.short && this.patience > this.end; if (spoke) this.quiet += steps; else { this.idle += steps; this.spoke = this.said = 0; }
    const over = sure && (spoke ? this.quiet >= (brief ? this.patience : this.end) : this.idle >= this.wait); if (spoke ? this.still >= this.rest : over && this.still >= this.rest) this.rested = true;
    if (spoke && !brief && this.rested && next && sure && this.quiet >= this.begin) return 'the next one has begun';
    if (!over) return this.age >= this.turn ? 'the first took very long' : null;
    if (this.rested) return spoke ? 'the first finished' : 'no answer from the first';
    return (this.held += steps) >= this.tail ? 'the early answer never ended' : null;
  }
}

// Several answer in turn, and one who has had its turn wants to add something. It is heard whenever that doesn't cover up the one whose turn it is:
// while that one hasn't begun yet, and after it has finished. As soon as that one speaks, it has the floor alone, so everybody asked gets a turn.
export class Added {
  constructor({ step = 200, end = 1600, rest = 800 } = {}) { this.end = Math.round(end / step); this.rest = Math.round(rest / step); this.reset(); }
  reset() { this.begun = false; this.loud = this.quiet = 0; this.still = {}; this.open = []; this.held = []; }
  // on: whether the one whose turn it is can be seen making sound. had: { id: the same } for those who have had theirs. Says who of them may be heard now.
  tick(on, had) {
    if (on) { if (this.open.length) this.held = this.open; this.open = []; this.quiet = 0; if (++this.loud > 1) { this.begun = true; this.held = []; } } // silenced at the first sound
    else { this.loud = 0; this.quiet++; this.open = [...this.open, ...this.held]; this.held = []; } // that was only a short one, such as a notification: go on as before
    const free = !on && (!this.begun || this.quiet >= this.end);
    for (const [id, loud] of Object.entries(had)) { this.still[id] = loud ? 0 : (this.still[id] ?? 0) + 1; if (free && !this.open.includes(id) && this.still[id] >= this.rest) this.open = [...this.open, id]; } // never from the middle of a sentence
    return this.open;
  }
}

// Notices when one who has had its turn goes on speaking while it is silenced, because another one has the floor: nobody hears that, so it has to be said again. Reported once a turn, after a second of speech.
export class Lost {
  constructor({ step = 200, after = 1000 } = {}) { this.after = Math.round(after / step); this.reset(); }
  reset() { this.loud = 0; this.told = false; }
  tick(silenced, loud) { if (!silenced || !loud || this.told) return false; return this.told = ++this.loud >= this.after; }
}

// Notices when the one who is to answer makes no sound at all, as after a call that its service has ended. It can't be told apart from an assistant that has nothing to say, so it is only a hint, and it goes when that one is heard again.
export class Unheard {
  constructor(tell, ms = 30000) { this.tell = tell; this.ms = ms; this.id = null; }
  asked(id, t) { this.id = id; this.at = t; }
  stop() { this.id = null; }
  missed(id) { this.stop(); this.tell(id, true); }
  heard(id) { this.stop(); this.tell(id, false); }
  look(t) { if (this.id !== null && t - this.at > this.ms) this.missed(this.id); }
}
