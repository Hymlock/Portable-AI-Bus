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

// Several are to answer in turn: says when the next one's turn has come. tick() is called every `step` ms with who can be seen making sound.
//  - The first has spoken and then been quiet for `end`, or has made no sound within `wait`.
//  - The next one may have started its own early answer. If that was going on when the first stopped, it stays silenced until it has rested, so no half answer is heard.
//    Sound it starts after that is its real answer, and may begin a little before `end` is over.
//  - Nothing waits for ever: not an early answer (`tail`), not a steady noise with no gaps, as speech has (`noise`), not a very long turn (`turn`).
export class Handover {
  constructor({ step = 200, end: quiet = 1600, wait = 10000, tail = 15000, rest = 800, begin = 1000, noise = 20000, turn = 120000, looks = 5 } = {}) { const n = x => Math.round(x / step); Object.assign(this, { n, looks, end: n(quiet), wait: n(wait), tail: n(tail), rest: n(rest), begin: n(begin), noise: n(noise), turn: n(turn) }); this.reset(); }
  // ms: how long this first one must be quiet before it counts as finished. Longer for one that says "Let me check" and then goes on.
  reset(ms) { if (ms) this.end = this.n(ms); this.spoke = this.quiet = this.idle = this.held = this.still = this.solid = this.age = this.seen = 0; this.rested = false; }
  // steps: how much time this look stands for. Silence counts as time, but also needs `looks` separate looks: a single slow one proves nothing.
  tick(first, next, steps = 1) {
    this.age += steps; this.still = next ? 0 : this.still + 1;
    if (first) { this.spoke++; this.solid++; this.quiet = this.idle = this.held = this.seen = 0; this.rested = this.still >= this.rest; if (this.solid >= this.noise) return 'steady noise from the first'; return this.age >= this.turn ? 'the first took very long' : null; }
    this.solid = 0; this.seen++; const spoke = this.spoke > 1, sure = this.seen >= this.looks; if (spoke) this.quiet += steps; else { this.idle += steps; this.spoke = 0; }
    const over = sure && (spoke ? this.quiet >= this.end : this.idle >= this.wait); if (spoke ? this.still >= this.rest : over && this.still >= this.rest) this.rested = true;
    if (spoke && this.rested && next && sure && this.quiet >= this.begin) return 'the next one has begun';
    if (!over) return this.age >= this.turn ? 'the first took very long' : null;
    if (this.rested) return spoke ? 'the first finished' : 'no answer from the first';
    return (this.held += steps) >= this.tail ? 'the early answer never ended' : null;
  }
}
