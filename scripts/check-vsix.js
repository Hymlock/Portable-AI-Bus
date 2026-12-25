#!/usr/bin/env node
'use strict';
/**
 * Assert that a packaged .vsix actually carries what the extension needs to RUN.
 *
 * "It packaged" is not "it will run". CI packaged with --no-dependencies for its whole
 * life, which produces a perfectly valid 1.35 MB VSIX with no node-pty in it at all. It
 * installs cleanly and throws the moment it spawns a brain, because there is no bundler
 * here - compile is plain tsc - and dist/brain/process-host.js requires node-pty at
 * runtime. The failure only shows up on the machine that installed the extension.
 *
 * This reads the zip central directory directly rather than shelling out to `unzip`.
 * The first version of this gate did shell out, and failed on windows-latest with
 * "has no node-pty" against an archive that contained 2340 node_modules files - the
 * message named a product defect and the cause was a missing tool. A check whose
 * failure mode is indistinguishable from the defect it looks for is worse than no check.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REQUIRED = [
  { prefix: 'extension/node_modules/node-pty/', why: 'the extension would throw when it spawns a brain' },
  { prefix: 'extension/dist/extension.js', why: 'there is no compiled entry point' },
  { prefix: 'extension/dist/jobs.js', why: 'capability runner requires the resource registry' },
  { prefix: 'extension/dist/outcome-eval.js', why: 'outcome evaluator is part of the upgrade' },
  { prefix: 'extension/dist/remote-relay.js', why: 'remote seat relay is part of the upgrade' },
  { prefix: 'extension/dist/remote-relay-token.js', why: 'optional scoped App token wrapper' },
  { prefix: 'extension/dist/remote-connection.js', why: 'remote capability negotiation planner' },
  { prefix: 'extension/dist/relay-dispatch.js', why: 'project relay and specialist runtime' },
  { prefix: 'extension/dist/remote-host-controller.js', why: 'project relay and specialist runtime' },
  { prefix: 'extension/dist/remote-host-cli.js', why: 'project relay and specialist runtime' },
  { prefix: 'extension/dist/shared-relay-results.js', why: 'project relay and specialist runtime' },
  { prefix: 'extension/dist/worker-client.js', why: 'transitive project relay runtime dependency' },
  { prefix: 'extension/dist/seat-name.js', why: 'transitive project relay runtime dependency' },
  { prefix: 'extension/dist/lock-owner.js', why: 'transitive project relay runtime dependency' },
  { prefix: 'extension/dist/mailbox.js', why: 'transitive project relay runtime dependency' },
  { prefix: 'extension/dist/workspace-key.js', why: 'transitive project relay runtime dependency' },
  { prefix: 'extension/dist/evidence.js', why: 'transitive project relay runtime dependency' },
  { prefix: 'extension/dist/claim-walk.js', why: 'transitive project relay runtime dependency' },
  { prefix: 'extension/dist/relay-activate.js', why: 'project relay and specialist runtime' },
  { prefix: 'extension/dist/specialist-jobs.js', why: 'project relay and specialist runtime' },
  { prefix: 'extension/dist/project-specialists.js', why: 'project relay and specialist runtime' },
  { prefix: 'extension/dist/reward-accounts.js', why: 'virtual reward and talent runtime' },
  { prefix: 'extension/dist/talent-directory.js', why: 'virtual reward and talent runtime' },
  { prefix: 'extension/dist/talent-playbooks.js', why: 'transferable specialist playbooks' },
  { prefix: 'extension/scripts/bus-supervise.js', why: 'the staged startup and restart scripts require the supervisor' }
];

/** Filenames listed in a zip's central directory. Throws if the file is not a zip. */
function zipEntryNames(file) {
  const buf = fs.readFileSync(file);

  // The end-of-central-directory record is last, but a trailing comment may follow it,
  // so scan backwards for its signature rather than assuming a fixed offset.
  const EOCD_SIG = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 0xffff; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${file} has no zip end-of-central-directory record`);

  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  if (offset === 0xffffffff) throw new Error(`${file} is zip64; this reader does not handle it`);

  const names = [];
  const CD_SIG = 0x02014b50;
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(offset) !== CD_SIG) {
      throw new Error(`${file} central directory entry ${i} has a bad signature`);
    }
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    names.push(buf.toString('utf8', offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

const repo = path.resolve(__dirname, '..');

/** The file of the present version. Older ones stay in the folder, because Git doesn't show them. */
function findVsix(dir) {
  const { name, version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  const file = path.join(dir, `${name}-${version}.vsix`);
  if (!fs.existsSync(file)) throw new Error(`${name}-${version}.vsix is not in ${dir}`);
  return file;
}

/** Everything that "Initialize Workspace" copies into a project. It stops at the first one that is missing. */
function stagedParts() {
  const source = fs.readFileSync(path.join(repo, 'src', 'bus.ts'), 'utf8');
  const parts = [...source.matchAll(/\{ from: '([^']+)'/g)].map((match) => match[1]);
  if (parts.length < 20) throw new Error('the list of copied parts was not found in src/bus.ts');
  return parts;
}

/** Files that nobody put into Git, such as notes or the output of a deleted source. The package takes them along. */
function unknownFiles(names, tracked) {
  const known = new Set(tracked.map((file) => `extension/${file}`.toLowerCase()));
  // The packing tool writes this one itself.
  known.add('extension/license.txt');
  return names.map((name) => name.toLowerCase()).filter((name) => name.startsWith('extension/') && !name.endsWith('/')
    && !name.startsWith('extension/node_modules/') && !known.has(name)
    && !known.has(name.replace(/^extension\/dist\/(.+?)(\.d\.ts|\.js)(\.map)?$/, 'extension/src/$1.ts')));
}

function main() {
  const target = process.argv[2] || process.cwd();
  const vsix = fs.statSync(target).isDirectory() ? findVsix(target) : target;

  const names = zipEntryNames(vsix);
  // A zip that parsed to zero entries would satisfy nothing below for the wrong reason.
  if (names.length === 0) throw new Error(`${vsix} lists no entries at all`);

  const parts = stagedParts().map((part) => ({ prefix: `extension/${part}`, why: 'Initialize Workspace copies it into the project' }));
  // The packing tool may change capitals, as in readme.md.
  const lower = names.map((name) => name.toLowerCase());
  const has = (prefix) => lower.some((name) => name === prefix || name.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));
  const missing = [...REQUIRED, ...parts].filter((r) => !has(r.prefix.toLowerCase()));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean);
  const unknown = unknownFiles(names, tracked);
  const label = `${path.basename(vsix)} (${names.length} entries)`;

  if (missing.length > 0) {
    for (const m of missing) {
      console.error(`::error::${label} is missing ${m.prefix} - ${m.why}`);
    }
  }
  for (const name of unknown) {
    console.error(`::error::${label} takes along ${name.slice('extension/'.length)}, which is not in Git. It may be private. Remove it, or empty dist and compile again.`);
  }
  if (missing.length > 0 || unknown.length > 0) process.exit(1);

  console.log(`${label} has every part it needs, and no file that isn't in Git`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}

module.exports = { zipEntryNames, unknownFiles, stagedParts };
