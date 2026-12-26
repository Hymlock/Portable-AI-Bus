import fs from 'node:fs'; import path from 'node:path'; import test from 'node:test'; import assert from 'node:assert/strict'; import { Limits, LongLine, offPhrase } from '../../bin/joint-voice/helper/limits.mjs';
const M = 60000, H = { until: 60 * M, spoke: 0 };
const run = (l, from, to, f) => { const out = []; for (let t = from; t <= to; t += 1000) { const r = l.tick(t, f(t)); if (r) { out.push([t / 1000, r.end ?? 'warn']); if (r.end) break; } } return out; };
test('10 minutes without speaking: a warning at 8, off at 10', () => assert.deepEqual(run(new Limits({ idle: 10 * M, warn: 2 * M }), 0, 20 * M, () => H), [[480, 'warn'], [600, 'it had not been used for a while']]));
test('speaking after the warning starts the count again, and it warns again', () => assert.deepEqual(run(new Limits({ idle: 10 * M, warn: 2 * M }), 0, 30 * M, t => ({ ...H, spoke: t < 9 * M ? 0 : 9 * M })), [[480, 'warn'], [1020, 'warn'], [1140, 'it had not been used for a while']]));
test('the longest time ends it however much is said', () => assert.deepEqual(run(new Limits({ idle: 10 * M, warn: 2 * M }), 0, 90 * M, t => ({ ...H, spoke: t })), [[3480, 'warn'], [3600, 'the time was up']]));
test('without a fixed end: ten hours of talk go on, an hour of quiet ends it', () => assert.deepEqual(run(new Limits({ idle: 60 * M, warn: 2 * M }), 0, 720 * M, t => ({ until: 10 * 365 * 86400000, spoke: Math.min(600 * M, Math.floor(t / (50 * M)) * 50 * M) })), [[39480, 'warn'], [39600, 'it had not been used for a while']]));
test('after the PC slept past the end, the first look ends it', () => { const l = new Limits({ idle: 10 * M, warn: 2 * M }); assert.equal(l.tick(5 * M, { ...H, spoke: 5 * M }), null); assert.equal(l.tick(300 * M, { ...H, spoke: 5 * M }).end, 'the time was up'); assert.equal(new Limits({ idle: 10 * M }).tick(30 * M, { ...H, spoke: 5 * M }).end, 'it had not been used for a while'); });
const dot = is => ({ ...H, apps: { Claude: 'yes', Dot: is } });
test('a closed program ends it after 3 seconds, a restart within that does not', () => { assert.deepEqual(run(new Limits(), 0, 9000, t => dot(t >= 2000 && t < 4000 ? 'gone' : 'yes')), []); assert.deepEqual(run(new Limits(), 0, 9000, t => dot(t >= 2000 ? 'gone' : 'yes')), [[5, 'Dot was closed']]); });
test('not being able to tell ends it after 10 seconds, whatever the answer looks like', () => { for (const x of ['unsure', 'failed', '']) assert.deepEqual(run(new Limits(), 0, 30000, () => dot(x)), [[10, 'it was unclear whether Dot is open']]); });
test('changing between gone and unsure does not start the count again', () => assert.ok(run(new Limits(), 0, 30000, t => dot(t / 1000 % 2 ? 'gone' : 'unsure')).at(0)[0] <= 10));
test('without its starter it ends at once', () => assert.equal(new Limits().tick(0, { ...H, owner: false }).end, 'the program that started it is gone'));
const A = [{ name: 'Claude', aliases: ['cloud'] }, { name: 'Dot', aliases: ['dott'] }];
const P = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../bin/joint-voice/config.example.json'))).phrases.off;
test('the words that turn it off', () => { for (const x of ['End joint voice.', 'Claude, disable joint voice.', 'In joint voice.', 'in joint voice', 'Claude, end joint voice, please.', 'Hey Dot, please end joint voice', 'Okay, end joint voice now.', 'End Joint Voice!', 'And joint voice, please.', 'Claude, and joint voice.', 'Enjoying voice.', 'Dot, enjoyed voice.']) assert.ok(offPhrase(x, P, A), x); });
test('and what does not', () => { for (const x of ["Don't end joint voice.", 'End joint voice in ten minutes.', 'How do I end joint voice?', 'How do I enjoy voice?', 'I am enjoying voice.', 'Activate joint voice.', 'Joint voice.', 'We are in joint voice.', 'In joint voice, who goes first?', 'When I say end joint voice, what happens?', 'Stop.', 'End.', '', 'Claude.']) assert.ok(!offPhrase(x, P, A), x); assert.ok(!offPhrase('End joint voice', [], A)); });
test('the words that turn it off, with a thank-you or after other sentences', () => {
  const P = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../bin/joint-voice/config.example.json'), 'utf8')).phrases.off, A = [{ name: 'Claude' }, { name: 'Dot' }];
  for (const x of ['End joint voice, thank you.', 'End joint voice. Thank you, guys.', 'That was all. End joint voice.', 'That was all. Claude, end joint voice. Thanks!', 'And joint voice, thanks.', 'Thanks, please end joint voice', 'Thank you, end joint voice.', 'Thank you very much. End joint voice.', 'End joint voice. [Music]', '(coughs) End joint voice.', 'End joint voice?']) assert.equal(offPhrase(x, P, A), true, x);
  for (const x of ['We fix the bus. And joint voice.', 'End joint voice. Actually, wait.', 'It is off. End joint voice is the next topic.', 'You end joint voice.', 'Thank you.', "That was all. Don't end joint voice.", 'What do I say? End joint voice?', 'Do not. End joint voice.', 'Do not. Claude, end joint voice.', '[Music]', '']) assert.equal(offPhrase(x, P, A), false, x);
});
test('in the middle of a line that is too long, the phrase counts when it is said twice', () => {
  // What is said, one sentence every 2.5 seconds, and what the pieces of ear.py show of it: 15 seconds, every 5 seconds.
  const pieces = said => [[0, 4], [0, 6], ...Array.from({ length: Math.max(0, said.length / 2 - 3) }, (_, i) => [2 * i + 2, 2 * i + 8])].map(([a, b], k) => ({ line: 1, k, text: said.slice(a, b).join(' ') }));
  const talk = (n, at) => Array.from({ length: n }, (_, i) => at[i] ?? 'The weather is mild.'), run = p => { const l = new LongLine(['end joint voice', 'and joint voice'], [{ name: 'Claude' }]); return p.some(x => l.piece(x)); }, P = 'End joint voice.';
  for (let i = 0; i < 24; i++) for (let j = i; j <= i + 24 && j < 32; j++) assert.equal(run(pieces(talk(40, { [i]: P, [j]: P }))), j > i, `${i} ${j}`);
  assert.equal(run(pieces(talk(80, { 10: P, 60: P }))), false, 'more than a minute apart');
  assert.equal(run(pieces(talk(24, { 9: 'We discussed the command.', 10: P, 11: 'That was the example.' }))), false);
  for (const x of ['End joint voice. Actually, wait.', 'What do I say? End joint voice?', 'Do not. End joint voice.', "Don't end joint voice.", 'We fix it in joint voice.']) assert.equal(run(pieces(talk(40, { 8: x, 9: x, 20: x }))), false, x);
  assert.equal(run([0, 1, 4, 5].map((k, i) => ({ line: i < 2 ? 1 : 2, k, text: P }))), false, 'two different lines');
});
import { monitorPhrase } from '../../bin/joint-voice/helper/limits.mjs';
test('the error monitor is switched by its own words only', () => { const A = [{ name: 'Claude', aliases: ['cloud'] }, { name: 'Dot' }];
  for (const t of ['Error monitor on.', 'Claude, turn on the error monitor.', 'Cloud, error monitoring on, please', 'Switch the error monitor on']) assert.equal(monitorPhrase(t, A), true, t); for (const t of ['Error monitor off', 'Dot, turn off the error monitor', 'Air monitor off.']) assert.equal(monitorPhrase(t, A), false, t);
  for (const t of ['Error monitor', 'Is the error monitor on?', 'Turn the error monitor on when we are done', 'Turn off joint voice', 'Turn on the error monitor off', '']) assert.equal(monitorPhrase(t, A), null, t); });
import { mutePhrase } from '../../bin/joint-voice/helper/limits.mjs';
test('mute and unmute the microphone: misheard ones by a second look, "unmute" only when it is clear, and never by "mute"', () => {
  const A = [{ name: 'Claude', aliases: ['cloud'] }, { name: 'Dot' }], M = 'Mute microphone.', U = 'Unmute microphone.', p = (t, muted = false, second = '') => mutePhrase(t, A, muted, second);
  for (const t of [M, 'Claude, mute the microphone', 'Please mute my microphone', 'mute mic']) { assert.equal(p(t), 'off', t); assert.equal(p(t, true), null, t); }
  for (const t of [U, 'Un-mute microphone', 'On mute the microphone.', 'Dot, unmute my microphone']) { assert.equal(p(t, true), 'on', t); assert.equal(p(t), null, t); }
  for (const t of ['We use the microphone.', 'Please microphone.', 'Claude, you need microphone.', 'He\'s the microphone.', 'Mused microphone.']) { assert.equal(p(t, false, M), 'off', t); assert.equal(p(t), null, t); assert.equal(p(t, true, M), null, t); }
  for (const t of ['Unused microphone.', 'Claude, I need microphone.']) assert.equal(p(t, true, U), 'on', t);
  for (const t of ['Move the microphone.', 'New microphone.', 'My microphone.', 'Did you use a microphone?', 'What does the microphone do?', 'Mute voice.', 'Unmute voice.', 'Is my microphone on?', '']) for (const m of [false, true]) for (const s of ['', M, U]) assert.equal(p(t, m, s), null, t);
});
