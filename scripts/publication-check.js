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
 *   node scripts/publication-check.js --since origin/main   # scan every version of every file in the commits that a push would add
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
const since = process.argv.includes('--since') ? process.argv[process.argv.indexOf('--since') + 1] ?? '' : undefined;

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
  // GitHub's stateless installation token includes a numeric App ID and a compact JWT.
  { name: 'stateless GitHub App token', sensitive: true, re: /\bghs_[0-9]+_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g },
  // The usual keys. Hardly any provider documents a length, so most rules say "at least".
  { name: 'Anthropic key or sign-in token', sensitive: true, re: /(?<![A-Za-z0-9])sk-ant-[a-z]{2,12}[0-9]{2}-[A-Za-z0-9_-]{40,}/g },
  { name: 'OpenAI key', sensitive: true, re: /(?<![A-Za-z0-9])sk-(?:(?:proj|svcacct|admin|service)-[A-Za-z0-9_-]{40,}|[A-Za-z0-9_-]{16,180}T3BlbkFJ[A-Za-z0-9_-]{16,})/g },
  { name: 'xAI key', sensitive: true, re: /(?<![A-Za-z0-9])xai-[A-Za-z0-9_]{60,}/g },
  { name: 'Google API key', sensitive: true, re: /(?<![A-Za-z0-9])(?:AIza[A-Za-z0-9_-]{35}|AQ\.Ab[A-Za-z0-9_-]{48})(?![A-Za-z0-9_-])/g },
  { name: 'Mistral key', sensitive: true, re: /mistral[A-Za-z_.-]{0,24}["']?\s{0,4}[:=]\s{0,4}["']?[A-Za-z0-9]{32}(?![A-Za-z0-9])/gi },
  { name: 'Groq key', sensitive: true, re: /(?<![A-Za-z0-9])gsk_[A-Za-z0-9]{40,}/g },
  { name: 'Hugging Face token', sensitive: true, re: /(?<![A-Za-z0-9])(?:hf|api_org)_[A-Za-z0-9]{34}(?![A-Za-z0-9])/g },
  { name: 'Replicate token', sensitive: true, re: /(?<![A-Za-z0-9])r8_[A-Za-z0-9_-]{37}(?![A-Za-z0-9_-])/g },
  { name: 'ElevenLabs key', sensitive: true, re: /(?<![A-Za-z0-9])sk_[a-f0-9]{48}(?![A-Za-z0-9])/g },
  { name: 'GitHub token', sensitive: true, re: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/g },
  { name: 'GitHub fine-grained token', sensitive: true, re: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{60,}/g },
  { name: 'npm token', sensitive: true, re: /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g },
  { name: 'PyPI token', sensitive: true, re: /(?<![A-Za-z0-9])pypi-AgE[A-Za-z0-9_-]{50,}/g },
  { name: 'Slack token', sensitive: true, re: /(?<![A-Za-z0-9])(?:xox[a-z]-[0-9][A-Za-z0-9-]{15,}|xapp-[0-9]-[A-Za-z0-9-]{40,})/g },
  { name: 'Slack webhook', sensitive: true, re: /hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/+_-]{30,}/g },
  { name: 'Discord bot token', sensitive: true, re: /(?<![A-Za-z0-9])(?:[MNO][DTjz][AEIMQUYcgk][wxyz0-5]){5,6}[A-Za-z0-9]{0,3}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,}/g },
  { name: 'Discord webhook', sensitive: true, re: /discord(?:app)?\.com\/api\/(?:v[0-9]{1,2}\/)?webhooks\/[0-9]{17,20}\/[A-Za-z0-9_-]{50,}/g },
  { name: 'Telegram bot token', sensitive: true, re: /(?<![0-9])[0-9]{8,12}:AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])/g },
  { name: 'Stripe secret key', sensitive: true, re: /(?<![A-Za-z0-9])[sr]k_(?:org_)?(?:live|test)_[A-Za-z0-9]{16,}/g },
  { name: 'AWS key ID', sensitive: true, re: /(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}(?![A-Za-z0-9])/g },
  { name: 'AWS secret key', sensitive: true, re: /secret_?access_?key["']?\s{0,4}[:=]\s{0,4}["']?[A-Za-z0-9\/+]{40}(?![A-Za-z0-9\/+=])/gi },
  { name: 'Azure storage key', sensitive: true, re: /AccountKey=[A-Za-z0-9+\/]{86}==/g },
  { name: 'private key block', sensitive: true, re: /-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g },
  { name: 'database address with password', sensitive: true, re: /(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver):\/\/[^\s\/:@"'`<>]{0,64}:[^\s\/@"'`<>]{3,100}@[^\s\/"'`<>]{1,200}/gi },
  { name: 'bus token', sensitive: true, re: /(?<![A-Za-z0-9])pab1\.[A-Za-z0-9_.-]{1,80}\.[A-Za-z0-9_-]{40,}/g },
  { name: 'unc network path', re: /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+/g }
];

// Placeholders a scrub is expected to leave behind. These are the DESIRED end state, so
// matching one is not a finding - but the list is short and explicit so it cannot quietly
// grow into a way of suppressing real hits.
const PLACEHOLDERS = [/<you>/i, /<user>/i, /<username>/i, /YOUR-USER/i, /example\.(?:com|org|net|invalid)/i, /noreply@anthropic\.com/i];

/** Invented keys, as guides and tests use them. A real key looks like chance: many different characters, no word, no alphabet. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz 0123456789012345 ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const NO_PASSWORD = /^(?:\$\{|\$\(|\$[A-Z_]+$|%[A-Z_]+%$|\{|\[|\*+$|(?:my|your|db|the)?[_-]?(?:pass(?:word|wd)?|pwd|secret|user(?:name)?|root|admin|test|example|changeme|postgres|mysql|redis|guest|x+)$)/i;
function invented(name, hit) {
  if (name === 'private key block' || name === 'stateless GitHub App token') return false;
  if (name === 'database address with password') return NO_PASSWORD.test(hit.replace(/^[^:]+:\/\/[^:]*:/, '').replace(/@[^@]*$/, ''));
  // The key of Azure's emulator, which Microsoft prints and which opens nothing.
  if (name === 'Azure storage key' && hit.startsWith('AccountKey=Eby8vdM02xNOcqFl')) return true;
  if (new Set(hit.slice(name === 'AWS key ID' ? -16 : -24)).size < 7) return true;
  if (/example|placeholder|redacted|your[_-]/i.test(hit)) return true;
  for (let i = 0; i + 8 <= hit.length; i += 1) if (ALPHABET.includes(hit.slice(i, i + 8))) return true;
  return false;
}

/** Files whose name alone says that they hold a key. */
const KEY_FILE = /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$)[^/]*)?|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:p12|pfx|jks|keystore|ppk))$/i;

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
  if (KEY_FILE.test(file.replace(/ \(version [0-9a-f]+\)$/, ''))) findings.push({ file, line: 1, name: 'file that usually holds a key', text: 'look at it, and take it out of Git' });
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
