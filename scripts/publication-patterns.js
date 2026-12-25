'use strict';
// What must not leave the computer. Used by publication-check.js for a push, and by check-vsix.js for a package.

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
  { name: 'sign-in in an npm or pip file', sensitive: true, re: /(?:_auth(?:Token)?|_password)\s{0,4}=\s{0,4}(?!\$\{)[^\s]{12,}/g },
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
const KEY_FILE = /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$)[^/]*)?|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:p12|pfx|jks|keystore|ppk))$/i;

/** The text of a file, or undefined if it holds something else. PowerShell 5 writes UTF-16. */
function textOf(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le', 2);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return Buffer.from(buffer.subarray(2, buffer.length - (buffer.length % 2))).swap16().toString('utf16le');
  return buffer.subarray(0, 4096).includes(0) ? undefined : buffer.toString('utf8');
}

/** The names of the keys in a file. Never the keys themselves. */
function keysIn(buffer) {
  const text = textOf(buffer);
  if (text === undefined) return [];
  return PATTERNS.filter(({ name, re, sensitive }) => sensitive && [...text.matchAll(re)].some((match) => !invented(name, match[0]))).map(({ name }) => name);
}

module.exports = { PATTERNS, PLACEHOLDERS, KEY_FILE, invented, textOf, keysIn };
