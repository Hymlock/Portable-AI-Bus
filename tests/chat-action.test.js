'use strict';

require('./helpers/require-fresh-dist')();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// The chat parser only needs the list of phases; VS Code itself isn't there in a plain Node test.
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? {} : load.call(this, name, ...rest); };
const { parseChatAction } = require('../dist/chat-action.js');
Module._load = load;
const said = (prompt, command) => parseChatAction({ prompt, command }).kind;

test('words in the chat never remove the bus', () => {
  for (const words of ['remove the bus', 'delete the bus', 'uninstall', 'please delete the old login page', 'How do I remove a seat?', 'delete everything', "don't delete the bus", 'remove']) {
    assert.notEqual(said(words), 'remove', words);
  }
  assert.equal(said('delete the bus'), 'removeHint');
  assert.equal(said('please delete the old login page'), 'help');
});

test('the /remove command still asks for it, and the question comes before anything is deleted', () => {
  assert.equal(said('', 'remove'), 'remove');
  const source = fs.readFileSync(path.join(__dirname, '../src/extension.ts'), 'utf8');
  assert.equal(source.split('bus.remove(').length - 1, 1, 'one place deletes');
  const place = source.slice(source.indexOf("registerCommand('portableAiBus.remove'"));
  const question = place.indexOf("confirmed !== 'Delete the Bus'");
  assert.ok(question > 0 && question < place.indexOf('bus.remove('));
});

test('the other words still work', () => {
  assert.equal(said('show status'), 'status');
  assert.equal(said('suspend the bus'), 'suspend');
  assert.equal(said('Pause the bus.'), 'pauseBus');
  assert.equal(said('please continue the bus'), 'continueBus');
  assert.equal(said('initialize the bus for this repo'), 'init');
  assert.deepEqual(parseChatAction({ prompt: 'set phase to planning' }), { kind: 'setPhase', phase: 'PLANNING' });
  assert.deepEqual(parseChatAction({ prompt: 'start task: fix it goal: works' }), { kind: 'start', task: 'fix it', goal: 'works', validation: undefined });
});

test('a question is not an order', () => {
  for (const words of ['Can I continue tomorrow?', 'How do I pause the bus?', "Don't suspend the bus", 'why did you pause', 'How do I install Codex?', 'restore my old login page', 'How do I start a task to fix it?', 'How do I change phase to PLANNING?']) {
    assert.equal(said(words), 'help', words);
  }
});
