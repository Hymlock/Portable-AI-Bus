// Decides whose real voice may be heard while everyone hears the user. show(ids) says which assistants are audible.
import { addressed, isStop, Floor } from '../extension/core.js';
export class Switch {
  constructor(assistants, show, { fallback = null, followUpMs = 60000, noName = [], note = () => {} } = {}) { this.noName = noName; // the answering order when nobody is named, or several are. Whoever can't hold back an answer belongs first.
    this.all = assistants; this.show = show; this.note = note; this.rules = new Floor(assistants, { deliver() {}, gate() {}, fallback, followUpMs }); for (const a of assistants) this.rules.join(a.id); this.on = null; this.line = []; this.talking = false; }
  open(id, why) { this.on = id; if (!this.talking) this.before = id; // what a cough goes back to
    this.note(id, why); this.show(id ? [id] : []); }
  start() { this.talking = true; this.open(null, 'user talking'); }
  resumed() { this.talking = true; this.open(null, 'user talking'); }
  // text of the whole line so far; done when the user has clearly finished
  heard(text) {
    const words = text.replace(/[^\w' ]/g, '').trim(); this.talking = false; if (!words) return this.open(this.before, 'nothing said');
    if (isStop(text, this.all)) { this.line = []; this.rules.holder = null; return this.open(null, 'stopped'); }
    const r = this.rules.route(text), all = !r.to.length && this.noName.length, place = x => (this.noName.indexOf(x) + 1) || 99, to = all ? this.noName : [...r.to].sort((a, b) => place(a) - place(b)), why = all ? 'nobody named' : r.why, id = to[0] ?? r.pick; this.line = to.slice(1); this.rules.holder = id; this.rules.last = Date.now(); this.open(id, why);
  }
  finished(id) { this.rules.last = Date.now(); if (id === this.on && this.line.length) { this.on = this.line.shift(); this.rules.holder = this.on; this.open(this.on, 'next in line'); } }
}
