'use strict';

require('./helpers/require-fresh-dist')();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { plainError, taskToReplace } = require('../dist/person-texts.js');
const { BusHaltedError, ClaimPathMissingError, ClaimReasonRequiredError, MailboxStore } = require('../dist/mailbox.js');

async function realErrors(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-person-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MailboxStore(root);
  await store.ensureInitialized(['codex', 'claude']);
  const notSeated = await store.send({ from: 'my.seat', to: 'codex', kind: 'note', subject: 's', body: 'b' }).catch((error) => error.message);
  return [
    [notSeated, /"my\.seat" has no place on this bus\. Choose one of these: claude, codex\./],
    [new BusHaltedError('I check the export.\nWait.').message, /paused: I check the export\.\nWait\.\. Nothing was sent/],
    [new ClaimPathMissingError(['src/new.ts', 'my notes. No claim.txt']).message, /project: src\/new\.ts, my notes\. No claim\.txt\. Nothing was reserved/],
    [new ClaimReasonRequiredError().message, /what you reserve it for/]
  ];
}

test('errors are in plain words, with every name, reason and path', async (t) => {
  for (const [message, expected] of await realErrors(t)) {
    assert.match(plainError(message), expected);
    assert.doesNotMatch(plainError(message), /overlay|harness|ledger|--/i);
  }
  assert.equal(plainError('Something else went wrong.'), 'Something else went wrong.');
});

// These are thrown in src/bus.ts and src/harness.ts, which need VS Code or a running server. Whoever changes them there sees it here.
test('the texts that are translated are still the ones that the bus uses', () => {
  const source = ['bus.ts', 'harness.ts'].map((name) => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8')).join('\n');
  for (const start of ['Open a workspace folder', 'Missing required AI Bus file: ', 'Portable AI Bus is suspended.', 'Resume or remove the suspended overlay',
    'A harness server already owns', 'External overlay ownership evidence is missing', 'Refusing to overwrite a file created while suspended: ']) {
    assert.ok(source.includes(start), start);
    assert.notEqual(plainError(`${start}x`), `${start}x`, start);
  }
  assert.ok(source.includes('Another process (${owner.pid}) owns the overlay'));
});

test('only a real task is asked about before a new one replaces it', () => {
  const first = /## Current task\r?\n(.+)/.exec(fs.readFileSync(path.join(__dirname, '../templates/docs/ai-status.md'), 'utf8'))[1].trim();
  assert.equal(taskToReplace(first), undefined);
  assert.equal(taskToReplace(undefined), undefined);
  assert.equal(taskToReplace('Fix the login'), 'Fix the login');
});
