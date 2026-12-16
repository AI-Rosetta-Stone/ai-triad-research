// t/2115 (Security p/275#195): the ONE place the repo's command-line / log-line secret patterns live. Used by enqueue-audit.mjs (parent command line) and by
// .githooks/reference-transaction (the caller's command line in the shared-checkout guard log, via this file's CLI). A new pattern is added HERE, once.
//
// PURE: a string in, a string out, no I/O, no environment. FAILS CLOSED: input that is not a string, or any pattern that throws, returns the fixed
// placeholder REDACTION_FAILED, never the original text.
//
// CLI (for the shell hook): `node redact-secrets.mjs` reads stdin and writes the redacted text to stdout; on any failure it writes REDACTION_FAILED and exits 0.
export const REDACTED = '<redacted>';
export const REDACTION_FAILED = '<redacted: the redactor failed>';

// A value ends at whitespace, a quote or (for query-style values) an ampersand: a token followed by a newline or a quote stops THERE, so a second field is never swallowed
// and the secret is never cut short inside itself.
// CodeQL js/incomplete-sanitization (#7293 alert): the placeholder is put into a RegExp, so escape the backslash AND every regex metacharacter, not only the angle brackets.
const escapeRe = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
// Quality's CHANGES_REQUESTED on #7634 (p/262#257): a QUOTED value (`--password "hunter2"`, `password='hunter2'`, `--password "two words"`) must be masked WHOLE, quotes included, as the old enqueue-audit maskSecrets and the
// old hook sed both did. A value is: a double-quoted string, a single-quoted string, an unquoted run, or (fail-safe) an UNTERMINATED quote followed by the REST OF ITS LINE, so a quote can never be the way past the rule
// (t/2340: it used to stop at the next space, so `--password "two words` left `words` visible). A closed quote is tried first, so this last alternative only ever sees a quote with no partner.
const V = `(?:"[^"]*"|'[^']*'|[^\\s'"]+|["'][^\\n]*)`;
const VQ = `(?:"[^"]*"|'[^']*'|[^\\s'"&]+|["'][^\\n]*)`;

// Each rule: [regex, replacement]. `capture` rules also feed the "repeated value" pass (index of the secret group).
const RULES = [
  // t/2324: a PEM private key spans lines; mask from BEGIN to END, or to the end of the text when the END marker is missing (an input cut by MAX_INPUT must not leave the key body behind)
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, to: REDACTED },
  // token shapes, anywhere
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]+/g, to: REDACTED },
  { re: /\bgithub_pat_[A-Za-z0-9_]+/g, to: REDACTED },
  { re: /\bsk-ant-[A-Za-z0-9_-]+/g, to: REDACTED },
  { re: /\bsk-[A-Za-z0-9]{20,}/g, to: REDACTED },
  { re: /\bAKIA[0-9A-Z]{16}/g, to: REDACTED },
  // userinfo in a URL: https://user:pass@host and https://token@host -> https://<redacted>@host (the host stays)
  { re: /(:\/\/)[^/@\s'"]+@/g, to: `$1${REDACTED}@` },
  // x-access-token:VALUE@ with no scheme
  { re: /\b(x-access-token:)[^@\s'"]+@/gi, to: `$1${REDACTED}@` },
  // Authorization: [Bearer|Basic|token] VALUE  (also =)
  { re: new RegExp(`\\b(authorization\\s*[=:]\\s*)(?:(?:bearer|basic|token)\\s+)?(${V})`, 'gi'), to: `$1${REDACTED}`, capture: 2 },
  // Bearer VALUE / Basic VALUE on their own
  { re: new RegExp(`\\b(bearer|basic)([\\s\\\\]+)(${V})`, 'gi'), to: `$1$2${REDACTED}`, capture: 3 },
  // token <40 hex>
  { re: /\b(token\s+)[0-9a-f]{40}\b/gi, to: `$1${REDACTED}` },
  // flags: --password VALUE, --token=VALUE, --api-key VALUE ...
  { re: new RegExp(`(--?[A-Za-z0-9_-]*(?:password|passwd|pass|token|secret|api-?key|access-?token|auth|key))(\\s+|=)(${V})`, 'gi'), to: `$1$2${REDACTED}`, capture: 3 },
  // short flags -p VALUE / -u VALUE
  { re: new RegExp(`(\\s-[pPu])(\\s+)(${V})`, 'g'), to: `$1$2${REDACTED}`, capture: 3 },
  // NAME=VALUE / NAME: VALUE where NAME ends in a secret-ish word (GH_TOKEN=..., api_key=..., password: ...)
  { re: new RegExp(`\\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?token|authorization|key))(\\s*[=:]\\s*)(?!${escapeRe(REDACTED)})(${VQ})`, 'gi'), to: `$1$2${REDACTED}`, capture: 3 },
  // t/2324 (Security's #7634 read): Azure SAS tokens carry the secret in `sig=` (`?sv=..&sig=abc%2B..`) and in `SharedAccessSignature sr=..&sig=..`. `sig` and `signature` as WHOLE names only (\b before it), so `design=x` is left alone.
  { re: new RegExp(`(\\b(?:sig|signature)\\s*=\\s*)(${VQ})`, 'gi'), to: `$1${REDACTED}`, capture: 2 },
  // BARE `secretword VALUE` (a space, no = or :): enqueue-audit's old rule masked `token abc`, `password hunter2`, `api_key abc` (separator `\s+`), and the shared rules above only handle `--flag VALUE`, `NAME=VALUE` and
  // `bearer VALUE`. Restored (Lead p/233#1550 note 1) for the EXACT secret words only (not any name that merely ends in `key`), skipping a flag-looking value and the placeholder. Fail-safe cost: prose such as
  // `the token expired` loses its next word in an audit or hook log line; that is accepted and pinned.
  { re: new RegExp(`\\b(token|secret|password|passwd|api[_-]?key|access[_-]?token|authorization)(\\s+)(?![-<]|(?:bearer|basic)\\b)(${VQ})`, 'gi'), to: `$1$2${REDACTED}`, capture: 3 },
];

// t/2324: a long unbroken run (a minified blob, a base64 file) made some rules quadratic. A command line or log line is never legitimately this long, so the input is cut to
// MAX_INPUT characters BEFORE the rules run and TRUNCATED_MARK says so. The cut keeps the head: a secret that straddles the cut is masked by its shape on the part that remains.
export const MAX_INPUT = 8192;
export const TRUNCATED_MARK = '<redacted: input truncated>';

/** PURE. `text` with every credential-looking value replaced by REDACTED; REDACTION_FAILED when the input is not a string or anything throws. */
export function redactSecrets(text) {
  if (typeof text !== 'string') return REDACTION_FAILED;
  try {
    let out = text.length > MAX_INPUT ? text.slice(0, MAX_INPUT) + TRUNCATED_MARK : text;
    const seen = new Set();
    for (const rule of RULES) {
      out = out.replace(rule.re, (...m) => {
        if (rule.capture) { const v = m[rule.capture]; if (typeof v === 'string' && v && v !== REDACTED) { seen.add(v); if (/^["']/.test(v)) seen.add(v.replace(/^["']/, '').replace(/["']$/, '')); } }   // a quoted secret's bare text goes everywhere it repeats too
        return m[0].replace(new RegExp(rule.re.source, rule.re.flags.replace('g', '')), rule.to);
      });
    }
    // a value that repeats: once a secret has been found, every other occurrence of the same text goes too
    for (const v of [...seen].filter((s) => s.length >= 4).sort((a, b) => b.length - a.length)) out = out.split(v).join(REDACTED);
    return out;
  } catch {
    return REDACTION_FAILED;
  }
}

import { fileURLToPath } from 'node:url';
import path from 'node:path';
if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('error', () => { process.stdout.write(REDACTION_FAILED); });
  process.stdin.on('end', () => { process.stdout.write(redactSecrets(Buffer.concat(chunks).toString('utf8'))); });
}
