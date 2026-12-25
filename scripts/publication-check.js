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
 *   node scripts/publication-check.js            # scan tracked files
 *   node scripts/publication-check.js --staged   # scan what is staged instead
 *
 * Exit 0 clean, 1 findings, 2 misuse or a file that could not be read.
 */

const { execFileSync } = require('node:child_process');

// Started in a subfolder, it still looks at everything.
let repo;
try { repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch {
  console.error('publication-check: this folder is not in a Git project');
  process.exit(2);
}
const stagedOnly = process.argv.includes('--staged');

/**
 * Patterns are intentionally general. `hymlo` is absent from this list on purpose: searching
 * for the identifier you already know about tells you only that you remembered it. These look
 * for the SHAPES that carry identity.
 */
const PATTERNS = [
  /**
   * `{1,2}` separators was a HOLE, found by grok on the first tree this tool was pointed at.
   * A JSON- or shell-escaped path carries more: tests/fixtures/grok-conpty-corrupted-event-99
   * contained a multiply-escaped Users/<name>/Downloads path and was therefore absent from the
   * 60-file report - a real leak, in a file the CI push would have published.
   *
   * Described rather than quoted: quoting it put the machine path back into the very tool
   * that exists to find machine paths. This tool caught that itself, on the tree it was
   * about to clear for publication.
   *
   * `+` instead. A separator run of any length is still a separator run, and this tool is
   * supposed to be noisy rather than clever.
   */
  { name: 'windows user directory', re: /[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s"'`<>]+)/gi, capture: 1 },
  // Escaped form with the drive letter stripped by an outer encoder, which is how the fixture
  // above actually appears once a transcript has been through JSON twice.
  { name: 'escaped users path', re: /[\\/]{2,}Users[\\/]+([^\\/\s"'`<>]+)/gi, capture: 1 },
  { name: 'unix home directory', re: /(?<![A-Za-z0-9])\/(?:home|Users)\/([A-Za-z0-9._-]+)/g, capture: 1 },
  { name: 'windows appdata path', re: /AppData[\\/]{1,2}(?:Local|Roaming)/gi },
  // The names left out here are the ones that every computer has, and those that our own examples use.
  { name: 'absolute drive path', re: /(?<![A-Za-z0-9\\])[A-Za-z]:[\\/]+(?!(?:Users|Program Files|Windows|Private[A-Za-z]*|work|kit|Projects[\\/]+Example)\b)[A-Za-z0-9 ._-]+[\\/]/g },
  { name: 'email address', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { name: 'bearer or api token', sensitive: true, re: /\b(?:sk|pk|ghp|gho|ghs|xox[baprs])[-_][A-Za-z0-9]{16,}/g },
  // GitHub's stateless installation token includes a numeric App ID and a compact JWT.
  { name: 'stateless GitHub App token', sensitive: true, re: /\bghs_[0-9]+_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g },
  // The usual keys, in the shape that each provider documents or that public scanners look for.
  { name: 'Anthropic key', sensitive: true, re: /\bsk-ant-[a-z0-9]{2,12}-[A-Za-z0-9_-]{20,}/g },
  { name: 'OpenAI key', sensitive: true, re: /\bsk-(?:proj|svcacct|admin|None)-[A-Za-z0-9_-]{20,}/g },
  { name: 'xAI key', sensitive: true, re: /\bxai-[A-Za-z0-9]{40,}/g },
  { name: 'Google key', sensitive: true, re: /\bAIza[A-Za-z0-9_-]{35}/g },
  { name: 'GitHub token', sensitive: true, re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g },
  { name: 'npm token', sensitive: true, re: /\bnpm_[A-Za-z0-9]{36}/g },
  { name: 'PyPI token', sensitive: true, re: /\bpypi-[A-Za-z0-9_-]{50,}/g },
  { name: 'Hugging Face token', sensitive: true, re: /\bhf_[A-Za-z0-9]{30,}/g },
  { name: 'Groq key', sensitive: true, re: /\bgsk_[A-Za-z0-9]{40,}/g },
  { name: 'Replicate token', sensitive: true, re: /\br8_[A-Za-z0-9]{30,}/g },
  { name: 'Slack token', sensitive: true, re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'Discord webhook', sensitive: true, re: /discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]{30,}/gi },
  { name: 'Telegram bot token', sensitive: true, re: /(?<![0-9A-Za-z])[0-9]{8,10}:AA[A-Za-z0-9_-]{32,}/g },
  { name: 'Stripe key', sensitive: true, re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { name: 'AWS access key', sensitive: true, re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: 'AWS secret key', sensitive: true, re: /aws_secret_access_key["' ]*[=:]["' ]*[A-Za-z0-9/+]{40}/gi },
  { name: 'Azure storage key', sensitive: true, re: /AccountKey=[A-Za-z0-9+/]{40,}={0,2}/g },
  { name: 'key of this bus', sensitive: true, re: /\bpab1\.[A-Za-z0-9_.-]{16,}/g },
  { name: 'address with a password', sensitive: true, re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'<>${}]{1,100}:[^\s:/@"'<>${}]{3,100}@[A-Za-z0-9.[-]+/gi },
  { name: 'private key block', sensitive: true, re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { name: 'unc network path', re: /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/g }
];

// Placeholders a scrub is expected to leave behind. These are the DESIRED end state, so
// matching one is not a finding - but the list is short and explicit so it cannot quietly
// grow into a way of suppressing real hits.
const PLACEHOLDERS = [/<you>/i, /<user>/i, /<username>/i, /YOUR-USER/i, /example\.(?:com|org|net|invalid)/i, /noreply@anthropic\.com/i];

/** Name and content as Git holds them. -z: names come exactly as they are, also with an accent. */
function fromGit() {
  const git = (args, input) => execFileSync('git', args, { cwd: repo, input, maxBuffer: 1024 * 1024 * 1024 });
  let entries = git(['ls-files', '-s', '-z']).toString('utf8').split('\0').filter(Boolean).map((line) => {
    const [mode, id, stage] = line.slice(0, line.indexOf('\t')).split(' ');
    return { mode, id, stage, file: line.slice(line.indexOf('\t') + 1) };
  }).filter((entry) => entry.mode !== '160000'); // another project, which has its own check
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

/** The text of a file, or undefined if it holds something else. PowerShell 5 writes UTF-16. */
function textOf(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le', 2);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return Buffer.from(buffer.subarray(2, buffer.length - (buffer.length % 2))).swap16().toString('utf16le');
  return buffer.subarray(0, 4096).includes(0) ? undefined : buffer.toString('utf8');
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
        if (!sensitive && PLACEHOLDERS.some((p) => p.test(hit))) continue;
        // For user-directory patterns the captured name is the identity. A placeholder there
        // is the whole point of a scrub.
        if (capture !== undefined && match[capture] && (/^(?:you|user|username|name|me|example)$/i.test(match[capture]) || PLACEHOLDERS.some((p) => p.test(match[capture])))) continue;
        findings.push({ file, line: i + 1, name, text: secretLines.has(i) ? '[credential-like line redacted]' : line.trim().slice(0, 140) });
        break; // one finding per pattern per line is enough to send someone looking
      }
    }
  }
}

console.log(`publication-check: scanned ${scanned} text file(s) of ${files.length} tracked`);
if (notText.length > 0) {
  console.log(`publication-check: NOT checked, because they hold no text: ${notText.slice(0, 20).join(', ')}${notText.length > 20 ? ` and ${notText.length - 20} more` : ''}`);
}

if (findings.length === 0) {
  console.log('publication-check: no machine, personal or secret identifiers found');
  console.log('             This is not a promise the repo is safe to publish. It is a promise');
  console.log('             that these patterns are absent. Read the diff too. Older commits were not checked,\n             and a push publishes them as well.');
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
