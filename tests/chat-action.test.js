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
  assert.ok(place.indexOf("confirmed !== 'Remove'") > 0 && place.indexOf("confirmed !== 'Remove'") < place.indexOf('bus.remove('));
});

test('the other words still work', () => {
  assert.equal(said('show status'), 'status');
  assert.equal(said('suspend the bus'), 'suspend');
  assert.deepEqual(parseChatAction({ prompt: 'set phase to planning' }), { kind: 'setPhase', phase: 'PLANNING' });
  assert.deepEqual(parseChatAction({ prompt: 'start task: fix it goal: works' }), { kind: 'start', task: 'fix it', goal: 'works', validation: undefined });
});
