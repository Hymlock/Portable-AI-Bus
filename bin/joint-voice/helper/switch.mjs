// Decides whose real voice may be heard while everyone hears the user. show(ids) says which assistants are audible.
import { addressed, isStop, Floor } from '../extension/core.js';
export class Switch {
  constructor(assistants, show, { fallback = null, followUpMs = 60000, noName = [], note = () => {} } = {}) { this.noName = noName; // the answering order when nobody is named, or several are. Whoever can't hold back an answer belongs first.
    this.all = assistants; this.show = show; this.note = note; this.rules = new Floor(assistants, { deliver() {}, gate() {}, fallback, followUpMs }); for (const a of assistants) this.rules.join(a.id); this.on = null; this.line = []; this.had = []; this.talking = false; this.asked = 0; }
  open(id, why) { this.on = id; if (!this.talking) this.before = id; // what a cough goes back to
    this.note(id, why); this.show(id ? [id] : []); }
  // had: who has had a turn with this line. They may add something, as long as the one whose turn it is stays silent (see Added).
  also(ids) { if (this.on) this.show([this.on, ...ids]); }
  start() { this.talking = true; this.open(null, 'user talking'); }
  resumed() { this.talking = true; this.open(null, 'user talking'); }
  // Nobody is heard, and what was still waiting for a turn is dropped.
  hush(why) { this.talking = false; this.line = []; this.had = []; this.rules.holder = null; this.before = null; this.open(null, why); }
  // text of the whole line so far; done when the user has clearly finished
  heard(text) {
    const words = text.replace(/[^\w' ]/g, '').trim(); this.talking = false; if (!words) return this.open(this.before, 'nothing said'); this.asked++; // each line with words is a new question, a cough isn't
    if (isStop(text, this.all)) { this.line = []; this.had = []; this.rules.holder = null; this.hushed = true; return this.open(null, 'stopped'); }
    const r = this.rules.route(text); if (this.hushed && !r.to.length) return this.open(null, 'quiet until somebody is named'); this.hushed = false; // after "stop" the user can talk to anybody in the room
    if (!r.to.length && this.noName.length && !/\s/.test(words)) { const id = this.before ?? this.noName[0]; this.rules.holder = id; this.rules.last = Date.now(); return this.open(id, 'one word'); } // "Yes" or a stray word is no new question to everybody. It goes to the one who was heard last, and who waits for a turn still gets it
    const all = !r.to.length && this.noName.length, place = x => (this.noName.indexOf(x) + 1) || 99, to = all ? this.noName : [...r.to].sort((a, b) => place(a) - place(b)), why = all ? 'nobody named' : r.why, id = to[0] ?? r.pick; this.line = to.slice(1); this.had = []; this.rules.holder = id; this.rules.last = Date.now(); this.open(id, why);
  }
  finished(id) { this.rules.last = Date.now(); if (id === this.on && this.line.length) { this.had.push(id); this.on = this.line.shift(); this.rules.holder = this.on; this.open(this.on, 'next in line'); } }
}
