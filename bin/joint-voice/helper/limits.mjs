// When a conversation must end. Only decides. tick() gets the clock's time, so time the PC slept counts too.
export class Limits {
  // idle: ends after this long without words from the user. warn: says so this long before any limit. closed: how long a program must be gone. unsure: how long it may be unclear whether it runs. All in ms; idle 0: not used.
  constructor({ idle = 0, warn = 0, closed = 3000, unsure = 10000 } = {}) { Object.assign(this, { idle, warn, closed, unsure }); this.since = {}; this.warned = false; }
  // apps: name -> yes, gone, or anything else for "could not tell"
  tick(now, { until, spoke, apps = {}, owner = true }) {
    if (!owner) return { end: 'the program that started it is gone' };
    const quiet = this.idle ? spoke + this.idle - now : Infinity, rest = until - now;
    if (rest <= 0) return { end: 'the time was up' }; if (quiet <= 0) return { end: 'it had not been used for a while' };
    for (const [name, is] of Object.entries(apps)) { const was = this.since[name]; if (is === 'yes') { delete this.since[name]; continue; } const s = this.since[name] = was?.is === is ? was : { is, at: was?.at ?? now };
      if (now - s.at >= (is === 'gone' ? this.closed : this.unsure)) return { end: is === 'gone' ? name + ' was closed' : `it was unclear whether ${name} is open` }; }
    if (Math.min(quiet, rest) > this.warn) this.warned = false; else if (!this.warned) { this.warned = true; return { warn: true }; }
    return null;
  }
}
// The stop phrase from the settings, as a whole line, alone or with an assistant's name, "please" or a thank-you around it. Anything more, and it is not an order.
// After other sentences it counts too, but only the first phrase in the settings: the others are what is often heard in its place, and "And joint voice." can also be meant as said. Then it must not be asked ("What do I say? End joint voice?") or come after "Do not."
const wordsOf = t => t.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').split(/\s+/).filter(Boolean), NOT = /\b(?:not|don't|dont|never)[^\p{L}]*$/iu, BACK = /^[^\p{L}]*(?:actually|wait|no|not|don't|never|sorry|or|is|just)\b/iu;
// What the recognizer writes for sounds ("[Music]") says nothing, and a thank-you changes nothing.
const sentences = t => t.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]/g, ' ').replace(/\bthank you\b(?: (?:so|very) much)?|\bthanks\b(?: a lot)?/gi, ' ').trim().split(/(?<=[.?!])\s+/).filter(x => /[\p{L}\p{N}]/u.test(x));
function isPhrase(text, phrases, assistants) {
  const extra = new Set([...assistants.flatMap(a => [a.name, ...(a.aliases ?? [])]).map(n => n.toLowerCase()), 'please', 'hey', 'okay', 'ok', 'now']), after = new Set([...extra, 'guys', 'both', 'everyone', 'bye', 'goodbye']), w = wordsOf(text), all = phrases.map(p => wordsOf(p).join(' ')).filter(Boolean);
  while (w.length && !all.includes(w.join(' ')) && extra.has(w[0])) w.shift(); while (w.length && !all.includes(w.join(' ')) && after.has(w.at(-1))) w.pop();
  return all.includes(w.join(' '));
}
export function offPhrase(text, phrases, assistants) {
  const s = sentences(text), rest = i => s.slice(i).join(' '); if (isPhrase(rest(0), phrases, assistants)) return true;
  const i = s.findIndex((_, i) => i && isPhrase(rest(i), phrases.slice(0, 1), assistants)); return i > 0 && !rest(i).includes('?') && !NOT.test(s[i - 1]);
}
// Only for a line that has become too long to be understood as a whole (see ear.py). There the phrase can count in the middle too, as a sentence of its own that isn't taken back. But said once, it may just be talked about, so it must be said twice within a minute.
// The line comes in pieces that overlap. A piece may begin or end in the middle of a sentence ("Don't / end joint voice"), so two in a row must have the phrase. One that was said once is in no more than three in a row, so it is a second time when one piece has it twice, or when it is there again three pieces later.
export class LongLine {
  constructor(phrases, assistants) { Object.assign(this, { phrases, assistants, line: null, had: [] }); }
  piece({ line, k, text }) {
    if (line !== this.line) { this.line = line; this.had = []; }
    const s = sentences(text), n = this.had[k] = s.filter((x, i) => isPhrase(x, this.phrases, this.assistants) && !x.includes('?') && !NOT.test(s[i - 1] ?? '') && !BACK.test(s[i + 1] ?? '')).length, before = this.had[k - 1] ?? 0;
    if (!n || !before) return false; if (n > 1 || before > 1) return true;
    for (let i = Math.max(1, k - 12); i <= k - 3; i++) if (this.had[i] && this.had[i - 1]) return true; return false;
  }
}
// Why the recognizer ended, from what it wrote last. No ". " inside a reason: voice.py takes it up to there.
const CAUSES = [
  ['could not open the microphone', 'Windows did not open the microphone (in Settings, Privacy & security, Microphone, desktop apps must be allowed)'],
  ['microphone not found', 'the "microphone" in the settings was not found, or its name fits more than one'],
  ['the microphone stopped', 'the microphone stopped, for example because the PC slept or it was unplugged'],
  ['No module named', 'the Python in the settings has no faster-whisper, or a part of it is missing'],
  ['LocalEntryNotFoundError', 'the speech model base.en was not found in the "models" folder'],
  ['could not be started', 'the Python in the settings could not be started'],
  ['the recognizer', 'the speech recognition failed or took too long']
];
export const because = text => CAUSES.find(([sign]) => text.includes(sign))?.[1] ?? 'a part of the helper stopped';
// Calls done(reason) once, when a program has ended and its last words have been read. They may come after its end, but are waited for no longer than a second.
export function whenEnded(p, done, pass = () => {}) {
  let said = '', over = false; const finish = () => { if (!over) { over = true; done(because(said)); } };
  p.stderr.on('data', d => { pass(d); said = (said + d).slice(-4000); }); p.once('error', () => { said += 'could not be started'; finish(); }); p.once('close', finish); p.once('exit', () => setTimeout(finish, 1000).unref());
}

// "Error monitor on" and "error monitor off", also with a name first or as "turn on the error monitor". Gives true, false, or null when the line says something else.
// The recognizer also hears "error" as "air" or "arrow".
export function monitorPhrase(text, assistants = []) {
  let t = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const names = assistants.flatMap(a => [a.name, ...(a.aliases ?? [])]).map(x => x.toLowerCase()); const first = t.split(' ')[0]; if (names.includes(first)) t = t.slice(first.length).trim();
  const m = /^(?:please )?(?:(?:turn|switch) (?:(on|off) )?)?(?:the )?(?:error|errors|air|arrow) monitor(?:ing)?(?: (on|off))?(?: please)?$/.exec(t);
  return m && !m[1] !== !m[2] ? (m[1] ?? m[2]) === 'on' : null;
}

// "Mute microphone" and "unmute microphone", also with a name first. Gives 'off' or 'on' for the microphones, or null.
// second: what the recognizer understood when it was told to expect these words (see ear.py). That alone is not enough, because then it also hears them in "move the microphone". The first try has to sound like it: "we use the microphone", "I need microphone".
// Only a clear "unmute" switches them on. "Mute microphone" while they are off does nothing: whoever says it twice wants to be sure that nobody hears them.
export function mutePhrase(text, assistants = [], muted = false, second = '') {
  const names = assistants.flatMap(a => [a.name, ...(a.aliases ?? [])]).map(x => x.toLowerCase());
  const plain = t => { t = t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); if (names.includes(t.split(' ')[0])) t = t.slice(t.split(' ')[0].length).trim(); return t; };
  const order = t => { const m = /^(?:please )?(un ?|on )?mute (?:the |my |your )?(?:microphones?|mic|mike)(?: please)?$/.exec(t); return m && (m[1] ? 'on' : 'off'); };
  const first = plain(text), alike = !/\?\s*$/.test(text) && /^(?:\p{L}+ ){1,4}microphones?$/u.test(first) && /\b(?:un|on)?(?:mute|use|used|uses|mused|muse|unused|unuse|need|needs|he s|please)\b/.test(first);
  const got = order(first) ?? (alike ? order(plain(second ?? '')) : null); return got === (muted ? 'on' : 'off') ? got : null;
}
