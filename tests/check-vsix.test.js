// What a package must hold, and what must never go along.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { unknownFiles, stagedParts } = require('../scripts/check-vsix.js');

test('a file that is not in Git is named, whether it is a note or the output of a deleted source', () => {
  const tracked = ['README.md', 'docs/GUIDE.md', 'src/bus.ts', 'src/brain/cli.ts', 'LICENSE'];
  const good = ['extension.vsixmanifest', 'extension/readme.md', 'extension/LICENSE.txt', 'extension/docs/GUIDE.md', 'extension/dist/bus.js', 'extension/dist/bus.js.map',
    'extension/dist/brain/cli.js', 'extension/node_modules/x/y.js'];
  assert.deepEqual(unknownFiles(good, tracked), []);
  assert.deepEqual(unknownFiles([...good, 'extension/docs/audit-evidence/me.txt', 'extension/dist/old.js'], tracked),
    ['extension/docs/audit-evidence/me.txt', 'extension/dist/old.js']);
});

test('the check knows every part that Initialize Workspace copies', () => {
  const parts = stagedParts();
  for (const part of ['dist/harness.js', 'dist/foreign-text.js', 'dist/brain', 'brains', 'providers', 'templates', 'bin', 'node_modules/@anthropic-ai/sdk']) assert.ok(parts.includes(part), part);
});
