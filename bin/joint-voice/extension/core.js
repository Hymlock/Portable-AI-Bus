// Turn-taking rules. No browser APIs here, so it can be tested on its own.
const FILLER = new Set('hey hi hello ok okay so now and alright right well yeah yes no thanks thank you um uh please but then'.split(' '));
const NOT_ADDRESS_NEXT = new Set("said says say is was has had told thinks thought will would did does can could should might and's s heard hears never just also already and or".split(' '));
const NOT_ADDRESS_PREV = new Set('to from with by about for and or like of the a an that than told tell ask asked says is was not as at on in connect every'.split(' '));
const EVERYONE = /\b(both of you|you both|you two|everyone|everybody|all of you|you all|you guys)\b|^\s*(hey\s+|okay\s+|ok\s+)?both\b/i;

const AUX = /^(can|could|will|would|did|does|do|is|are|was|has|have|had|should|might|may)$/, PRONOUN = /^(you|i|we|they|he|she)$/, SUBJECT = /^(it|the|that|this|these|those|my|our|your|there|any|anyone|anything)$/;
// "Dot can you help" talks to Dot; "Dot can do it" talks about Dot.
const asks = (toks, j, question) => AUX.test(toks[j]?.w ?? '') && (PRONOUN.test(toks[j + 1]?.w ?? '') || (question && SUBJECT.test(toks[j + 1]?.w ?? '')));
const WH = /^(what|how|when|where|why|who|which)$/, TELL = /^(say|tell|give|check|look|listen|help|please|introduce|explain|show|start|stop|wait|go|let's)$/;
const tells = (toks, j) => TELL.test(toks[j]?.w ?? '') || (WH.test(toks[j]?.w ?? '') && toks.slice(j + 1, j + 4).some((t, k, a) => AUX.test(t.w) && a[k + 1] && PRONOUN.test(a[k + 1].w)));
const plainWords = text => text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').split(/\s+/).filter(Boolean);
const STOPPING = /^(?:(?:hey|ok|okay|no|please|both|both of you|you two|everyone|everybody|all of you|guys|you guys|now|just|for|a|second|minute|moment|talking|it|there)\s+)*(?:stop|wait|hold on|hang on|quiet|be quiet|pause|shush|enough)(?:\s+(?:stop|wait|please|both|both of you|you two|everyone|everybody|all of you|guys|you guys|now|just|for|a|second|minute|moment|talking|it|there|hold on))*$/;
// "Stop", "Dot, wait", "hold on a second": nothing else in the line, so everyone goes quiet. "Wait, I meant Tuesday" is a correction instead.
export function isStop(text, assistants) { const names = new Set(assistants.flatMap(a => [a.name.toLowerCase(), ...(a.aliases || [])])); return STOPPING.test(plainWords(text).filter(w => !names.has(w)).join(' ')); }
// Who answers now. Anyone named goes first. If several were taking turns, the rest keep their places; a lone speaker who was cut off gives way.
export function reorder(to, owed, pick) { if (!to.length) return owed.length ? owed : pick ? [pick] : []; return [...to, ...(owed.length > 1 ? owed.filter(x => !to.includes(x)) : [])]; }
// Passes speech on as it arrives. If that assistant has gone, it stops and says so instead of waiting for it.
export function passOn(u, buf, play) { while (u.sent < buf.length) { if (!play(u.to, buf[u.sent])) { u.to = null; u.sent = 0; return false; } u.sent++; } return true; }
// Long speech is recognized in pieces, split at the quietest moment near the end of each, so nothing is dropped.
export function pieces(frames, max = 2500, look = 500) { const out = []; let i = 0; const loud = f => { let e = 0; for (const v of f) e += v * v; return e; };
  while (frames.length - i > max) { let cut = i + max, best = Infinity; for (let k = i + max - look; k < i + max; k++) { const e = loud(frames[k]); if (e < best) { best = e; cut = k; } } cut = Math.max(cut, i + 1); out.push(frames.slice(i, cut)); i = cut; } out.push(frames.slice(i)); return out; }

const plain = w => w === "can't" ? 'can' : w === "won't" ? 'will' : w.replace(/(n't|'s|'ll|'d)$/, ''); // didn't: did
const STRAY = new Set("i'm im i the".split(' '));
const ARTICLE = /^(a|an|the|another|every|each|my|your|its)$/;
const QUIET = /\b(?:(?:stay|be|keep) (?:quiet|silent)|say nothing|(?:don't|do not) (?:answer|say anything|speak)|wait|hold on|stop)\b/;
// Who a line is for. Several sentences may each name someone: all of them are meant, except one who is only told to keep quiet.
export function addressed(text, assistants, self = null) {
  const byAlias = new Map();
  for (const a of assistants) if (a.id !== self) for (const w of [a.name.toLowerCase(), ...(a.aliases || [])]) byAlias.set(w, a.id);
  const isCanonical = w => assistants.some(a => a.id !== self && a.name.toLowerCase() === w);
  const isAWord = id => assistants.some(a => a.id === id && (a.alsoAWord ?? /^dot$/i.test(a.name)));
  let result = [], quiet = [];
  const to = (ids, sentence) => { const hush = QUIET.test(sentence.toLowerCase()); for (const id of ids) { result = result.filter(x => x !== id); quiet = quiet.filter(x => x !== id); (hush ? quiet : result).push(id); } };
  for (const sentence of text.split(/(?<=[.?!;])\s+/)) {
    const toks = [...sentence.toLowerCase().matchAll(/([a-z']+)([^a-z']*)/g)].map(m => ({ w: m[1], after: m[2] }));
    if (!toks.length) continue;
    let i = 0; while (i < toks.length && FILLER.has(toks[i].w)) i++;
    if (STRAY.has(toks[i]?.w) && toks[i + 1] && isCanonical(toks[i + 1].w) && /,/.test(toks[i + 1].after) && !(ARTICLE.test(toks[i].w) && isAWord(byAlias.get(toks[i + 1].w)))) i++; // "I'm Claude, what is next?": speech recognition puts a word before the name now and then
    const hits = []; let j = i, and = false;
    while (j < toks.length) {
      if (byAlias.has(toks[j].w)) { hits.push(byAlias.get(toks[j].w)); j++; if (toks[j]?.w === 'and' && byAlias.has(toks[j + 1]?.w)) { j++; and = true; } else if (!byAlias.has(toks[j]?.w)) break; } else break;
    }
    if (hits.length) {
      const last = toks[j - 1], next = toks[j];
      // "Claude, Dot did not answer", "Dot, Claude missed my question": said to the first, about the other. Both only if joined by "and",
      // set apart ("Claude, Dot, say hello"), or clearly asked or told something ("Claude, Dot can you", "what should we", "say hello").
      if (hits.length > 1 && !and && next && !/[,.?!:;-]/.test(last.after)) { to(asks(toks, j, /\?\s*$/.test(sentence)) || tells(toks, j) ? [...new Set(hits)] : hits.slice(0, -1), sentence); continue; }
      if (!next || /[,.?!:;-]/.test(last.after) || asks(toks, j, /\?\s*$/.test(sentence)) || (!NOT_ADDRESS_NEXT.has(plain(next.w)) && isCanonical(last.w))) { to([...new Set(hits)], sentence); continue; }
    }
    // "a blue dot", "the last dot": a thing, not a name, unless a comma sets it apart. Only for names that are also a word (alsoAWord in the settings).
    const end = toks[toks.length - 1], prev = toks[toks.length - 2], thing = assistants.some(a => a.id === byAlias.get(end.w) && (a.alsoAWord ?? /^dot$/i.test(a.name))) && toks.slice(-4, -1).some(t => ARTICLE.test(t.w));
    if (prev && byAlias.has(end.w) && (/,/.test(prev.after) || (isCanonical(end.w) && !thing && /\?\s*$/.test(sentence) && !NOT_ADDRESS_PREV.has(prev.w)))) { to([byAlias.get(end.w)], sentence); continue; }
    if (!self && EVERYONE.test(sentence)) to(assistants.map(a => a.id), sentence);
  }
  return result.length ? result : quiet;
}

// Decides who gets the next words. deliver(id, item, background, turn) hands speech to exactly one assistant; gate(id|null) says whose voice may be heard.
// An item is { from: 'user' | assistant id, clip, text }.
export class Floor {
  constructor(assistants, { deliver, gate, note = () => {}, maxHops = 2, catchUp = true, fallback = null, followUpMs = 60000, now = Date.now }) { Object.assign(this, { all: assistants, deliver, gate, note, maxHops, catchUp, fallback, followUpMs, now }); this.last = -Infinity; this.present = []; this.holder = null; this.open = null; this.queue = []; this.hops = 0; this.past = []; this.seen = {}; this.n = 0; this.pending = null; this.talking = false; this.waiting = 0; this.cut = null; this.late = null; this.stash = null; this.turn = 0; }
  join(id) { if (!this.present.includes(id)) this.present.push(id); this.seen[id] = this.n; }
  leave(id) { this.present = this.present.filter(x => x !== id); this.queue = this.queue.filter(q => q.id !== id); if (this.pending) { this.pending.to = this.pending.to.filter(x => x !== id); if (!this.pending.to.length) this.pending = null; } if (this.holder === id) this.holder = null; if (this.cut === id) this.cut = this.late = null; if (this.open === id) { this.setOpen(null, 'left'); this.next(); } }
  get busy() { return this.talking || this.waiting > 0; } // the user is speaking, or their words aren't known yet: nobody may start
  start() { this.talking = true; if (this.open) { this.cut = this.open; this.late = null; } this.setOpen(null, 'user talking'); }
  end() { this.talking = false; this.waiting++; }
  here() { return this.all.filter(a => this.present.includes(a.id)); }
  setOpen(id, why) { this.open = id; this.note(id, why); this.gate(id); }
  keep(item) { item.n = ++this.n; this.past.push(item); this.past = this.past.slice(-4); return item; }
  missed(id, item) { return this.past.filter(p => p.n > this.seen[id] && p !== item && p.from !== id); }
  needs(text, id) { return /\b(that|those|agree|heard|(he|she|they) said|what do you think|your (take|opinion|view))\b/i.test(text) || this.here().some(a => a.id !== id && new RegExp('\\b' + a.name + '\\b', 'i').test(text)); }
  hand(id, item, why, back) { back ??= this.catchUp && item.from === 'user' && this.needs(item.text, id) ? this.missed(id, item).slice(-1) : []; this.seen[id] = this.n; this.last = this.now(); this.turn++; this.setOpen(id, why); this.deliver(id, item, back, this.turn); }
  // Nobody named: a recent conversation carries on with the same assistant, then a topic from the settings decides, then the default.
  route(text) {
    const to = addressed(text, this.here()); if (to.length) return { to, why: to.length > 1 ? 'several named' : 'named' };
    if (this.holder && this.present.includes(this.holder) && this.now() - this.last < this.followUpMs) return { to: [], pick: this.holder, why: 'follow-up' };
    const w = new Set(text.toLowerCase().match(/[a-z']+/g)), t = this.here().map(a => [a.id, (a.topics || []).filter(x => w.has(x)).length]).sort((a, b) => b[1] - a[1])[0];
    if (t?.[1]) return { to: [], pick: t[0], why: 'topic' }; return { to: [], pick: this.present.includes(this.fallback) ? this.fallback : this.present[0] ?? null, why: 'default' };
  }
  user(item) {
    this.waiting = Math.max(0, this.waiting - 1); const said = i => plainWords(i.text).join(' ');
    if (isStop(item.text, this.all)) { this.queue = []; this.cut = this.late = this.stash = this.pending = null; this.keep(item); this.setOpen(null, 'stopped'); return []; }
    if (this.stash) { item = said(item) ? { ...item, text: this.stash.text + ' ' + item.text, before: this.stash } : this.stash; this.stash = null; }
    const words = said(item); if (this.busy) { if (words) this.stash = item; return; } // already speaking again: wait for the rest
    const { cut, late } = this; this.cut = this.late = null;
    if (!words) { if (cut) { this.setOpen(cut, 'nothing said'); if (late) this.spoke(cut, late); } else if (!this.open) this.next(); return; }
    if (late) this.keep(late); const owed = [...(cut && !late ? [cut] : []), ...this.queue.map(q => q.id)].filter(x => this.present.includes(x));
    let { to, why, pick } = this.route(item.text);
    if (to.length && words.split(' ').filter(w => !FILLER.has(w)).length <= to.length && !EVERYONE.test(item.text)) { this.pending = { to, item }; this.holder = to[0]; this.note(to[0], 'name only, waiting for the rest'); return to; } // "Claude," then a pause
    if (this.pending) { if (!to.length) { to = this.pending.to; why = 'named'; } item = { ...item, before: this.pending.item }; this.pending = null; }
    const order = reorder(to, owed, pick); this.hops = 0; this.holder = order[0] ?? null;
    this.queue = order.slice(1).map(id => ({ id, item })); this.keep(item); if (this.holder) this.hand(this.holder, item, why); return to;
  }
  flushPending() { const p = this.pending; if (!p || this.busy) return; this.pending = null; this.hops = 0; this.queue = p.to.slice(1).map(id => ({ id, item: p.item })); this.keep(p.item); this.hand(p.to[0], p.item, 'only the name'); }
  // turn: the number deliver() gave with the question this answers. An answer to an earlier question changes nothing.
  spoke(id, item, turn = this.turn) {
    if (turn !== this.turn) return;
    if (this.busy && id === this.cut) { this.late = item; return; } // it had finished just as the user began
    if (id !== this.open) return; this.last = this.now(); this.keep(item); this.seen[id] = this.n;
    if (this.queue.length) return this.next();
    const to = addressed(item.text, this.here(), id); if (!to.length) return;
    if (this.hops >= this.maxHops) { this.setOpen(null, 'exchange limit'); return; }
    this.hops++; this.hand(to[0], item, 'named by ' + id);
  }
  next() { if (this.busy) return; const q = this.queue.shift(); if (!q) return; this.hand(q.id, q.item, 'next in line', this.past.filter(p => p.n > q.item.n && p.from !== 'user')); }
}
