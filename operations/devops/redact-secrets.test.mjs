// t/2115 (Security p/275#195): the shared redactor, input -> exact output. The union of enqueue-audit.mjs's and the reference-transaction hook's cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { redactSecrets, REDACTED as R, REDACTION_FAILED, MAX_INPUT, TRUNCATED_MARK } from './redact-secrets.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => fs.readFileSync(path.join(here, ...p), 'utf8');

const CASES = [
  // [name, input, exact output]
  ['unchanged text with no secret', 'node enqueue-pr.mjs o/r 42 --by=lead-1', 'node enqueue-pr.mjs o/r 42 --by=lead-1'],
  ['empty string', '', ''],
  ['ghp token bare', 'x ghp_BAREonlyfake1234567890 y', `x ${R} y`],
  ['github_pat token bare', 'x github_pat_11BAREonly_fake99 y', `x ${R} y`],
  ['sk-ant key', 'k sk-ant-api03-FAKEkey_123 z', `k ${R} z`],
  ['AKIA key', 'k AKIAFAKEFAKEFAKE1234 z', `k ${R} z`],
  ['URL userinfo user:pass, host kept', 'git clone https://someuser:UrlPassOnlyFake@host/x', `git clone https://${R}@host/x`],
  ['URL userinfo token only, host kept', 'git clone https://ghp_abcdef1234567890abcdef@github.com/o/r', `git clone https://${R}@github.com/o/r`],
  ['x-access-token in a URL', 'https://x-access-token:ghp_LONGLINEFAKE1234567890abcdef@github.com/o/r', `https://${R}@github.com/o/r`],
  ['x-access-token oauth2-style, no scheme', 'x-access-token:XatOnlyFake123@host', `x-access-token:${R}@host`],
  ['oauth2 user in a URL', 'https://oauth2:glpat-FAKEFAKEFAKE@gitlab.com/o/r', `https://${R}@gitlab.com/o/r`],
  ['Authorization Bearer header', 'curl -H "Authorization: Bearer abc.def" u', `curl -H "Authorization: ${R}" u`],
  ['Authorization Bearer, no colon spacing', 'Authorization:Bearer abc.def', `Authorization:${R}`],
  ['Bearer on its own', 'Bearer BearerOnlyFakeValue next', `Bearer ${R} next`],
  ['Basic on its own', 'Basic dXNlcjpwYXNz next', `Basic ${R} next`],
  ['token <40 hex>', 'Authorization: token 0123456789abcdef0123456789abcdef01234567 end', `Authorization: ${R} end`],
  ['--token VALUE', 'run --token abc123 now', `run --token ${R} now`],
  ['--password=VALUE', 'x --password=PwOnlyFake123 y', `x --password=${R} y`],
  ['--api-key VALUE', 'x --api-key keyfake7 y', `x --api-key ${R} y`],
  ['-p / -u short flags', 'x -u userfake:pwfake4 -p pfake3 y', `x -u ${R} -p ${R} y`],
  ['GH_TOKEN=VALUE', 'GH_TOKEN=abc123 node x', `GH_TOKEN=${R} node x`],
  ['api_key: VALUE', 'cfg api_key: sekret-1 done', `cfg api_key: ${R} done`],
  ['a token followed by a NEWLINE stops at it (the second field survives)', 'GH_TOKEN=abc123\nOTHER=visible', `GH_TOKEN=${R}\nOTHER=visible`],
  ['a token followed by a DOUBLE QUOTE stops at it', 'x "--token abc123" y', `x "--token ${R}" y`],
  ['a token followed by a SINGLE QUOTE stops at it', "env 'TOKEN=abc123' next", `env 'TOKEN=${R}' next`],
  ['a query-style value stops at the ampersand', 'u?token=abc123&page=2', `u?token=${R}&page=2`],
  ['the match is not cut short inside the secret', 'GH_TOKEN=abcDEF123_456-789.xyz end', `GH_TOKEN=${R} end`],
  ['a value that REPEATS is redacted everywhere', 'a --token supersecret1 b supersecret1 c', `a --token ${R} b ${R} c`],
  ['two different secrets in one line', 'GH_TOKEN=aaaa1111 --password bbbb2222', `GH_TOKEN=${R} --password ${R}`],
  ['already redacted text is stable (idempotent)', `GH_TOKEN=${R} https://${R}@host`, `GH_TOKEN=${R} https://${R}@host`],
];
for (const [name, input, want] of CASES) test(`redactSecrets: ${name}`, () => assert.equal(redactSecrets(input), want));

test('redactSecrets: no secret value survives in the union of the old callers\' fake secrets', () => {
  const fakes = ['hunterfake2', 'pfake3', 'pwfake4', 'azfake5', '0123456789abcdef0123456789abcdef01234567', 'sk-ant-api03-FAKEkey_123', 'AKIAFAKEFAKEFAKE1234', 'tokfake6', 'keyfake7'];
  const line = `--password ${fakes[0]} -p ${fakes[1]} -u userfake:${fakes[2]} -p ${fakes[3]} Authorization: token ${fakes[4]} ${fakes[5]} ${fakes[6]} --token ${fakes[7]} --api-key ${fakes[8]} ok-marker`;
  const out = redactSecrets(line);
  for (const f of fakes) assert.ok(!out.includes(f), `${f} survived: ${out}`);
  assert.ok(out.includes('ok-marker'), 'the rest of the line stays');
});

test('redactSecrets FAILS CLOSED: input that is not a string returns the fixed placeholder, never the input', () => {
  for (const v of [undefined, null, 42, {}, ['GH_TOKEN=abc'], Buffer.from('GH_TOKEN=abc')]) assert.equal(redactSecrets(v), REDACTION_FAILED);
});

test('redactSecrets FAILS CLOSED: a pattern that throws returns the placeholder, never the original text', () => {
  const orig = String.prototype.replace;
  try {
    String.prototype.replace = function () { throw new Error('boom'); };   // eslint-disable-line no-extend-native
    assert.equal(redactSecrets('GH_TOKEN=abc123'), REDACTION_FAILED);
  } finally { String.prototype.replace = orig; }   // eslint-disable-line no-extend-native
  assert.equal(redactSecrets('GH_TOKEN=abc123'), `GH_TOKEN=${R}`);
});

test('the module is pure: no I/O or environment access in the redaction function, and the patterns live only here', () => {
  const src = read('redact-secrets.mjs');
  const fn = src.slice(src.indexOf('export function redactSecrets'), src.indexOf('import { fileURLToPath }'));
  assert.ok(!/\b(fs|process\.env|execFile|spawn|fetch)\b/.test(fn), 'no I/O in redactSecrets');
});

test('CLI: stdin in, redacted stdout out (what the shell hook calls)', () => {
  const r = spawnSync(process.execPath, [path.join(here, 'redact-secrets.mjs')], { input: 'git push https://u:pw123456@h/x --token abc123\n', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `git push https://${R}@h/x --token ${R}\n`);
});

// ---- (3) the callers test: a third private masker cannot appear unnoticed ----
test('both callers import the shared function and keep no patterns of their own', () => {
  const audit = read('enqueue-audit.mjs');
  assert.match(audit, /import \{ redactSecrets \} from '\.\/redact-secrets\.mjs'/);
  assert.match(audit, /export const maskSecrets = redactSecrets|export function maskSecrets\(text\) \{\s*return redactSecrets\(/);
  assert.ok(!/ghp\|gho|github_pat_|\(\?:token\|secret/.test(audit.replace(/\/\/.*$/gm, '')), 'enqueue-audit.mjs holds no pattern of its own');
  const hook = fs.readFileSync(path.join(here, '..', '..', '.githooks', 'reference-transaction'), 'utf8');
  assert.match(hook, /operations\/devops\/redact-secrets\.mjs/);
  assert.ok(!/ghp\|gho\|ghs|github_pat_\[A-Za-z0-9_\]\+\/<redacted>/.test(hook), 'the hook holds no sed pattern list of its own');
  // any other masker in the tree: a file that names github_pat_ or AKIA patterns must be this module, its test, a test fixture or the hook's caller list
  // pr-facts.mjs keeps its OWN masker, named here on purpose: it redacts QUOTED values with spaces, JSON-style values and escaped quotes (t/1836, ~12 tests) which this module does not yet do; folding it in is a follow-up (t/2115#4). Adding any OTHER file to this list needs Security.
  const SELF = new Set(['redact-secrets.mjs', 'redact-secrets.test.mjs', 'pr-facts.mjs']);
  const strays = fs.readdirSync(here).filter((f) => /\.mjs$/.test(f) && !SELF.has(f) && !/\.test\.mjs$/.test(f)).filter((f) => /github_pat_\[|AKIA\[0-9A-Z\]/.test(fs.readFileSync(path.join(here, f), 'utf8')));
  assert.deepEqual(strays, [], 'a private secret masker appeared in: ' + strays.join(', '));
});

// CodeQL js/incomplete-sanitization on #7293 (redact-secrets.mjs, the placeholder escaped for a RegExp without escaping backslashes). The placeholder is escaped with a real regex-escape now.
test('t/2115 CodeQL: an already-redacted NAME=<redacted> is left alone (the placeholder lookahead still matches), a real value after it is not', () => {
  assert.equal(redactSecrets(`API_KEY=${R}`), `API_KEY=${R}`);
  assert.equal(redactSecrets('API_KEY=abc123'), `API_KEY=${R}`);
  assert.equal(redactSecrets(`GH_TOKEN=${R} other_secret=zzz`), `GH_TOKEN=${R} other_secret=${R}`);
});
test('t/2115 CodeQL: the placeholder is escaped by a function that escapes the backslash and the regex metacharacters (a source pin, so the incomplete escape cannot return)', () => {
  const src = read('redact-secrets.mjs');
  // the exact escape: the character class starts with the escaped backslash, then the metacharacters, and the replacement puts a backslash back in front
  assert.ok(src.includes(String.raw`const escapeRe = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');`), 'escapeRe escapes the backslash and every regex metacharacter');
  assert.doesNotMatch(src, /REDACTED\.replace\(/, 'no inline partial escape of the placeholder');
  assert.match(src, /\(\?!\$\{escapeRe\(REDACTED\)\}\)/, 'the lookahead uses escapeRe');
});

// Lead p/233#1550 note 1: the old enqueue-audit rule masked a BARE `secretword VALUE` (separator \s+); the shared module must not lose that. Restored for the exact secret words, with its limits pinned.
test('bare `secretword VALUE` (no dash, no = or :) is masked, as enqueue-audit\'s old rule did', () => {
  for (const [input, out] of [
    ['token abc123', `token ${R}`], ['password hunter2', `password ${R}`], ['secret xyz', `secret ${R}`], ['api_key abc', `api_key ${R}`],
    ['passwd hunter2', `passwd ${R}`], ['access-token abc', `access-token ${R}`],
    ['curl -H Authorization Bearer abc.def', `curl -H Authorization Bearer ${R}`],
  ]) assert.equal(redactSecrets(input), out, input);
});
test('the bare-word rule is narrow: exact words only, not a flag, not the placeholder, not a longer word', () => {
  for (const same of ['tokenizer foo', 'monkey banana', 'mytoken abc', 'token --verbose', `password ${R}`, 'node enqueue-pr.mjs o/r 42 --by=lead-1']) assert.equal(redactSecrets(same), same, same);
});
test('accepted fail-safe cost, pinned so it is a decision and not an accident: prose after a secret word loses its next word', () => {
  assert.equal(redactSecrets('the token expired'), `the token ${R}`);
});

// Quality's CHANGES_REQUESTED on #7634 (p/262#257, [defect]): a QUOTED secret value came out unmasked; the old enqueue-audit maskSecrets and the old hook sed masked all of these.
test('a double-quoted, single-quoted or space-containing quoted value is masked WHOLE (quotes included) by the flag, NAME=VALUE, bare-word and Authorization rules', () => {
  for (const [input, out] of [
    ['--password "hunter2"', `--password ${R}`], ["--password 'hunter2'", `--password ${R}`], ['--password "two words here"', `--password ${R}`],
    ['password="hunter2"', `password=${R}`], ["token='abc123def'", `token=${R}`], ['api_key="has space"', `api_key=${R}`], ['GH_TOKEN: "abc 123"', `GH_TOKEN: ${R}`],
    ['--token "abc def" next', `--token ${R} next`], ["cmd -p 'pw1 pw2' after", `cmd -p ${R} after`], ['Authorization: "Bearer abc.def"', `Authorization: ${R}`],
    ['password "hunter2" tail', `password ${R} tail`],
  ]) assert.equal(redactSecrets(input), out, input);
});
test('an UNTERMINATED quote still masks its run (a quote is never the way past a rule), and a quoted secret is masked where it repeats', () => {
  assert.equal(redactSecrets('--token "abc'), `--token ${R}`);
  assert.equal(redactSecrets('cmd -p "abc'), `cmd -p ${R}`, 'the short-flag rule alone: only the V fallback can mask it');
  assert.equal(redactSecrets('--password "hunter2" then echo hunter2 done'), `--password ${R} then echo ${R} done`);
});
// t/2340 (Quality p/262#259): the unterminated-quote fallback took only the next run, so a second word stayed visible, and no test pinned the fallback (a mutant survived).
test('t/2340: an UNTERMINATED quote masks to the END OF ITS LINE (a second word never survives), for every rule that takes a value, and not past the newline', () => {
  for (const [input, out] of [
    ['--password "two words', `--password ${R}`], ["--password 'two words", `--password ${R}`], ['cmd -p "pw1 pw2 pw3', `cmd -p ${R}`],
    ['password "hunter2 extra', `password ${R}`], ['api_key="a b', `api_key=${R}`], ['GH_TOKEN: \'a b c', `GH_TOKEN: ${R}`],
    ['Authorization: "Bearer abc def', `Authorization: ${R}`], ['--token "abc\nnext line stays', `--token ${R}\nnext line stays`],
  ]) assert.equal(redactSecrets(input), out, input);
});
// t/2324 (Security's #7634 read)
test('t/2324: Azure SAS: the sig= value is masked (URL query, header form), `sig` only as a whole name', () => {
  assert.equal(redactSecrets('https://a.blob.core.windows.net/c/b?sv=2024-01-01&sr=b&sig=AbC%2BdEf%3D&se=2027'), `https://a.blob.core.windows.net/c/b?sv=2024-01-01&sr=b&sig=${R}&se=2027`);
  assert.equal(redactSecrets('Authorization: SharedAccessSignature sr=x&sig=ZZtop123&se=1'), `Authorization: ${R} sr=x&sig=${R}&se=1`);
  assert.equal(redactSecrets('SIGNATURE=abc123 next'), `SIGNATURE=${R} next`);
  for (const same of ['design=dark', 'assign=lead-1 now', 'sigma=3']) assert.equal(redactSecrets(same), same, same);
});
test('t/2324: a multi-line PEM private key is masked whole; an unterminated one (END cut off) is masked to the end of the text; a PUBLIC key is left alone', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1\nQWERTYfake\n-----END RSA PRIVATE KEY-----';
  assert.equal(redactSecrets(`before\n${pem}\nafter`), `before\n${R}\nafter`);
  assert.equal(redactSecrets('-----BEGIN PRIVATE KEY-----\nMIIfake\nnoend'), R);
  assert.equal(redactSecrets('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\n-----END OPENSSH PRIVATE KEY-----'), R);
  const pub = '-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----';
  assert.equal(redactSecrets(pub), pub);
});
test('t/2324: input longer than MAX_INPUT is cut BEFORE the rules (marked), a secret inside the kept head is still masked, and a long unbroken run finishes fast', () => {
  const long = `GH_TOKEN=abc123 ${'x'.repeat(MAX_INPUT * 4)}`;
  const out = redactSecrets(long);
  assert.ok(out.startsWith(`GH_TOKEN=${R} `), out.slice(0, 40));
  assert.ok(out.endsWith(TRUNCATED_MARK) && out.length < MAX_INPUT + 200, 'cut to about MAX_INPUT (a masked value may be a few characters longer than what it replaced)');
  const t0 = Date.now(); redactSecrets('a'.repeat(1_000_000) + '"'); redactSecrets(`--password ${'"'.repeat(200000)}`);
  assert.ok(Date.now() - t0 < 2000, 'a huge input must not take quadratic time');
  assert.equal(redactSecrets('x'.repeat(MAX_INPUT)), 'x'.repeat(MAX_INPUT), 'exactly MAX_INPUT is not cut');
});
test('quoted NON-secret values and quotes elsewhere in a command line are left alone', () => {
  for (const same of ['--title "a b c"', "--name 'x y'", 'echo "hello" --by=lead-1', 'monkeys="banana"']) assert.equal(redactSecrets(same), same, same);
});
