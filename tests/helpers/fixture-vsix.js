'use strict';
// A small package file with every part that a real one needs. Own files are as in Git, the rest is empty.
const { REQUIRED, gitFiles, stagedParts } = require('../../scripts/check-vsix.js');

module.exports = function fixtureVsix(extra = {}) {
  const files = gitFiles();
  const lead = [...REQUIRED.map((item) => item.prefix), ...stagedParts().map((part) => `extension/${part}`)]
    .filter((name) => name.startsWith('extension/node_modules/')).map((name) => `${name.replace(/\/$/, '')}/index.js`);
  const contents = new Map([...[...files].map(([file, content]) => [`extension/${file}`, content]),
    ...[...files.keys()].filter((file) => /^src\/.*\.ts$/.test(file)).map((file) => [`extension/dist/${file.slice(4, -3)}.js`, Buffer.alloc(0)]),
    ...lead.map((name) => [name, Buffer.alloc(0)]), ...Object.entries(extra).map(([name, text]) => [name, Buffer.from(text)])]);
  const local = [], list = [];
  let at = 0;
  for (const [name, content] of contents) {
    const text = Buffer.from(name), head = Buffer.alloc(30), row = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(text.length, 26);
    row.writeUInt32LE(0x02014b50, 0);
    row.writeUInt32LE(content.length, 20);
    row.writeUInt32LE(content.length, 24);
    row.writeUInt16LE(text.length, 28);
    row.writeUInt32LE(at, 42);
    local.push(head, text, content);
    list.push(row, text);
    at += 30 + text.length + content.length;
  }
  const directory = Buffer.concat(list), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(contents.size, 8);
  end.writeUInt16LE(contents.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, directory, end]);
};
