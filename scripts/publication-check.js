#!/usr/bin/env node
/**
 * Is this repository safe to publish?
 *
 * Written because my first attempt at this question was WRONG in the way that matters. I ran
 * `git diff --name-only origin/main..HEAD`, found no personal data, and reported the tree
 * clean. That command lists the files CHANGED in those commits; a push publishes the WHOLE
 * TREE. The real answer was 99 of 329 tracked files, including README.md.
 *
 * A check that answers a narrower question than the one asked, and reports it in the words of
 * the broader one. That is the defect class this project has spent a week closing in other
 * people's code, and it nearly published a contributor's machine layout to a public repo.
 *
 * So this asks the question the push actually asks: OF EVERY TRACKED FILE, does anything
 * identify a machine, a person, or a secret?
 *
 * It is deliberately NOISY rather than clever. A publication check that misses something is
 * worth less than one that makes you look at twenty harmless lines.
 *
 * It reads what Git holds, not what lies in the folder: that is what a push publishes.
 *
 *   node scripts/publication-check.js            # scan tracked files, as committed and as staged
 *   node scripts/publication-check.js --staged   # scan what is staged instead
 *   node scripts/publication-check.js --since origin/main   # scan every version of every file in the commits that a push would add
 *
 * Exit 0 clean, 1 findings, 2 misuse or a file that could not be read.
 */

const { execFileSync } = require('node:child_process');
const { PATTERNS, PLACEHOLDERS, KEY_FILE, invented, textOf } = require('./publication-patterns.js');

// Started in a subfolder, it still looks at everything.
let repo;
try { repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch {
  console.error('publication-check: this folder is not in a Git project');
  process.exit(2);
}
const stagedOnly = process.argv.includes('--staged');
const since = process.argv.includes('--since') ? process.argv[process.argv.indexOf('--since') + 1] ?? '' : undefined;

/** A key that was taken out again is still in the older commits, and a push publishes them all. */
function inNewCommits(git) {
  const from = git(['rev-parse', '--verify', '--end-of-options', `${since}^{commit}`]).toString().trim();
  const rows = git(['-c', 'core.quotePath=false', 'rev-list', '--objects', `${from}..HEAD`]).toString('utf8').split('\n').filter((line) => line.includes(' '))
    .map((line) => ({ id: line.slice(0, line.indexOf(' ')), file: line.slice(line.indexOf(' ') + 1) }));
  if (rows.length === 0) return [];
  const kinds = git(['cat-file', '--batch-check=%(objecttype)'], `${rows.map((row) => row.id).join('\n')}\n`).toString().split('\n');
  return rows.filter((row, i) => kinds[i] === 'blob').map((row) => ({ ...row, file: `${row.file} (version ${row.id.slice(0, 8)})` }));
}

/** Name and content as Git holds them. -z: names come exactly as they are, also with an accent. */
function fromGit() {
  const git = (args, input) => execFileSync('git', args, { cwd: repo, input, maxBuffer: 1024 * 1024 * 1024 });
  let entries = since !== undefined ? inNewCommits(git) : git(['ls-files', '-s', '-z']).toString('utf8').split('\0').filter(Boolean).map((line) => {
    const [mode, id, stage] = line.slice(0, line.indexOf('\t')).split(' ');
    return { mode, id, stage, file: line.slice(line.indexOf('\t') + 1) };
  }).filter((entry) => entry.mode !== '160000'); // another project, which has its own check
  if (since === undefined && !stagedOnly) {
    // A push sends what is committed. A repair that is only staged doesn't help there.
    const now = new Set(entries.map((entry) => `${entry.id} ${entry.file}`));
    let committed = '';
    try { committed = git(['ls-tree', '-r', '-z', '--full-tree', 'HEAD']).toString('utf8'); } catch { /* nothing is committed yet */ }
    for (const line of committed.split('\0').filter(Boolean)) {
      const [mode, , id] = line.slice(0, line.indexOf('\t')).split(' '), file = line.slice(line.indexOf('\t') + 1);
      if (mode !== '160000' && !now.has(`${id} ${file}`)) entries.push({ id, file: `${file} (as committed)` });
    }
  }
  if (stagedOnly) {
    const names = new Set(git(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=d', '-z']).toString('utf8').split('\0'));
    entries = entries.filter((entry) => names.has(entry.file));
  }
  if (entries.length === 0) return entries;
  const out = git(['cat-file', '--batch'], `${entries.map((entry) => entry.id).join('\n')}\n`);
  let at = 0;
  for (const entry of entries) {
    const end = out.indexOf(10, at);
    const size = /^[0-9a-f]+ blob ([0-9]+)$/.exec(out.toString('utf8', at, end));
    if (!size) throw new Error(`${entry.file} could not be read`);
    entry.content = out.subarray(end + 1, end + 1 + Number(size[1]));
    at = end + 2 + Number(size[1]);
  }
  return entries;
}

let files;
try {
  files = fromGit();
} catch (error) {
  console.error(`publication-check: nothing was checked: ${error.message}`);
  process.exit(2);
}

const findings = [];
let scanned = 0;

const notText = [];
for (const { file, content } of files) {
  if (KEY_FILE.test(file.replace(/ \((?:version [0-9a-f]+|as committed)\)$/, ''))) findings.push({ file, line: 1, name: 'file that usually holds a key', text: 'look at it, and take it out of Git' });
  const text = textOf(content);
  if (text === undefined) { notText.push(file); continue; }
  scanned += 1;
  const lines = text.split(/\r?\n/);

  // Do not echo credential-like lines even when a second, non-secret rule
  // also finds a path or email on that line. A scanner must not be a leak.
  const secretLines = new Set();
  const secretRules = PATTERNS.filter(p => p.sensitive).map(p => new RegExp(p.re.source, p.re.flags.replace('g', '')));
  for (let i = 0; i < lines.length; i += 1) {
    if (secretRules.some(rule => rule.test(lines[i]))) secretLines.add(i);
  }
  for (const { name, re, capture, sensitive } of PATTERNS) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(line)) !== null) {
        const hit = match[0];
        if (sensitive ? invented(name, hit) : PLACEHOLDERS.some((p) => p.test(hit))) continue;
        // For user-directory patterns the captured name is the identity. A placeholder there
        // is the whole point of a scrub.
        if (capture !== undefined && match[capture] && (/^(?:you|user|username|name|me|example)$/i.test(match[capture]) || PLACEHOLDERS.some((p) => p.test(match[capture])))) continue;
        findings.push({ file, line: i + 1, name, text: secretLines.has(i) ? '[credential-like line redacted]' : line.trim().slice(0, 140) });
        break; // one finding per pattern per line is enough to send someone looking
      }
    }
  }
}

console.log(`publication-check: scanned ${scanned} text file(s) of ${files.length} ${since === undefined ? 'tracked' : `in the commits since ${since}`}`);
if (notText.length > 0) {
  console.log(`publication-check: NOT checked, because they hold no text: ${notText.slice(0, 20).join(', ')}${notText.length > 20 ? ` and ${notText.length - 20} more` : ''}`);
}

if (findings.length === 0) {
  console.log('publication-check: no machine, personal or secret identifiers found');
  console.log('             This is not a promise the repo is safe to publish. It is a promise');
  console.log(`             that these patterns are absent. Read the diff too. ${since === undefined ? 'Older commits were not checked,\n             and a push publishes them as well: use --since origin/main.' : 'Their texts were not checked.'}`);
  process.exit(0);
}

const byFile = new Map();
for (const f of findings) {
  if (!byFile.has(f.file)) byFile.set(f.file, []);
  byFile.get(f.file).push(f);
}

console.error(`\npublication-check: ${findings.length} finding(s) in ${byFile.size} file(s)\n`);
for (const [file, hits] of [...byFile.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.error(`  ${file}  (${hits.length})`);
  for (const hit of hits.slice(0, 3)) {
    console.error(`    ${hit.line}: [${hit.name}] ${hit.text}`);
  }
  if (hits.length > 3) console.error(`    ... and ${hits.length - 3} more`);
}
console.error('\nA push publishes the WHOLE TREE, not the diff. Scrub these before publishing.');
process.exit(1);
