// When a conversation must end. Only decides. tick() gets the clock's time, so time the PC slept counts too.
export class Limits {
  // idle: ends after this long without words from the user. warn: says so this long before any limit. closed: how long a program must be gone. unsure: how long it may be unclear whether it runs. All in ms; idle 0: not used.
  constructor({ idle = 0, warn = 0, closed = 3000, unsure = 10000 } = {}) { Object.assign(this, { idle, warn, closed, unsure }); this.since = {}; this.warned = false; }
  // apps: name -> yes, gone, or anything else for "could not tell"
  tick(now, { until, spoke, apps = {}, owner = true }) {
    if (!owner) return { end: 'the program that started it is gone' };
    const quiet = this.idle ? spoke + this.idle - now : Infinity, rest = until - now;
    if (rest <= 0) return { end: 'the time was up' }; if (quiet <= 0) return { end: 'nobody had spoken for a while' };
    for (const [name, is] of Object.entries(apps)) { const was = this.since[name]; if (is === 'yes') { delete this.since[name]; continue; } const s = this.since[name] = was?.is === is ? was : { is, at: was?.at ?? now };
      if (now - s.at >= (is === 'gone' ? this.closed : this.unsure)) return { end: is === 'gone' ? name + ' was closed' : `it was unclear whether ${name} is open` }; }
    if (Math.min(quiet, rest) > this.warn) this.warned = false; else if (!this.warned) { this.warned = true; return { warn: true }; }
    return null;
  }
}
// The stop phrase from the settings, as a whole line, alone or with an assistant's name or "please" around it. Anything more, and it is not an order.
export function offPhrase(text, phrases, assistants) {
  const words = t => t.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').split(/\s+/).filter(Boolean), extra = new Set([...assistants.flatMap(a => [a.name, ...(a.aliases ?? [])]).map(n => n.toLowerCase()), 'please', 'hey', 'okay', 'ok', 'now']), w = words(text), all = phrases.map(p => words(p).join(' ')).filter(Boolean);
  while (w.length && !all.includes(w.join(' ')) && extra.has(w[0])) w.shift(); while (w.length && !all.includes(w.join(' ')) && extra.has(w.at(-1))) w.pop();
  return all.includes(w.join(' '));
}
