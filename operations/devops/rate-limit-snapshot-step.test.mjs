// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/314 (t/313 observability): the rate-limit snapshot step is inline in every per-PR guard
// (some guards have no checkout), so this test is what keeps it ONE helper:
//   1. every guard workflow carries operations/devops/rate-limit-snapshot-step.yml verbatim, as
//      the last step of its guard job;
//   2. the step's script, run under bash against a fake `gh`, records the numbers when it can
//      read them and only WARNs (exit 0, no summary) when it can't.
// Run: node --test operations/devops/rate-limit-snapshot-step.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { SNAPSHOT_TARGETS, jobBlock, firstStepBlock } from './rate-limit-snapshot-targets.mjs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const lf = (s) => s.replace(/\r\n/g, '\n');
const CANONICAL = lf(readFileSync(path.join(here, 'rate-limit-snapshot-step.yml'), 'utf8'));
// t/318: the target list (file + job) is shared with the insertion helper, so the jobs that carry
// the step and the jobs this test checks can never drift apart.
test('every target job carries the canonical rate-limit snapshot step verbatim, as its final step', () => {
  for (const [file, job] of SNAPSHOT_TARGETS) {
    const text = lf(readFileSync(path.join(root, '.github', 'workflows', file), 'utf8'));
    const block = jobBlock(text, job);
    assert.ok(block, `${file}: job '${job}' not found`);
    assert.ok(block.endsWith(CANONICAL.trimEnd()), `${file}:${job}: the snapshot step is missing, differs from operations/devops/rate-limit-snapshot-step.yml, or is not the job's last step (it records end-of-job usage)`);
  }
});

test('jobBlock finds a job between its key and the next job, excluding trailing blank lines', () => {
  const wf = 'name: x\non: push\njobs:\n  a:\n    runs-on: u\n    steps:\n      - run: one\n\n  b:\n    steps:\n      - run: two\n';
  assert.equal(jobBlock(wf, 'a'), '  a:\n    runs-on: u\n    steps:\n      - run: one');
  assert.equal(jobBlock(wf, 'b'), '  b:\n    steps:\n      - run: two');
  assert.equal(jobBlock(wf, 'c'), null);
});

test('the canonical step can never fail or block a guard', () => {
  assert.match(CANONICAL, /^ {8}continue-on-error: true$/m);
  assert.match(CANONICAL, /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
  // Second-Opinion (#5029): continue-on-error does not cover a HANG. Without a step timeout a
  // stalled `gh api` holds a required guard pending for the 360-minute job default.
  assert.match(CANONICAL, /^ {8}timeout-minutes: 1$/m);
});

// ── run the step's script under bash with a fake `gh` ──
function runScript(step = CANONICAL) {
  const lines = step.split('\n');
  const start = lines.findIndex((l) => /^ {8}run: \|$/.test(l));
  return lines.slice(start + 1).filter((l) => l.startsWith('          ') || l === '').map((l) => l.slice(10)).join('\n');
}

function bashPath() {
  for (const p of ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) if (existsSync(p)) return p;
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['bash'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; }
}
const BASH = bashPath();

function runWithFakeGh(ghBody, step = CANONICAL, extraEnv = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 't314-'));
  try {
    writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash\n${ghBody}\n`);
    chmodSync(path.join(dir, 'gh'), 0o755);
    writeFileSync(path.join(dir, 'step.sh'), runScript(step));
    const summary = path.join(dir, 'summary.md');
    // Git Bash on Windows: a `C:/...` entry would split PATH at the drive colon, so use the MSYS
    // form `/c/...`. Linux paths are unchanged.
    const fwd = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):\//, (_, d) => `/${d.toLowerCase()}/`);
    const r = spawnSync(BASH, ['-c', `export PATH="${fwd(dir)}:$PATH"; bash "${fwd(path.join(dir, 'step.sh'))}"`], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: fwd(summary), GITHUB_WORKFLOW: 'joint-gv-guard', GITHUB_JOB: 'joint-gv-guard', ...extraEnv },
    });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('readable /rate_limit: one greppable log line and a summary table, exit 0', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(`echo '812,188,1000,1794371400,40,4960,5000'`);
  assert.equal(r.code, 0);
  assert.match(r.out, /t\/314 rate-limit: workflow=joint-gv-guard job=joint-gv-guard core used=812 remaining=188 limit=1000 reset=\d\d:\d\d:\d\dZ graphql used=40 remaining=4960 limit=5000/);
  assert.match(r.summary, /\| REST core \| 812 \| 188 \| 1000 \|/);
  assert.match(r.summary, /\| GraphQL \| 40 \| 4960 \| 5000 \|/);
});

test('gh fails (e.g. the quota itself is gone): WARN only, exit 0, no summary', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(`echo 'HTTP 403: API rate limit exceeded for installation' >&2; exit 1`);
  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::t\/314: could not read GET \/rate_limit/);
  assert.equal(r.summary, '');
});

test('gh prints something that is not seven numbers: WARN only, never a bogus table', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(`echo 'unexpected shape of response from server'`);
  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::t\/314/);
  assert.equal(r.summary, '');
});

// Quality, #5028 review: with whitespace-split reads an EMPTY field shifted the later values
// (used=6 remaining=7 limit="") and still passed a concatenated-digits check.
test('an empty field (e.g. graphql.used missing) WARNs instead of shifting later values into the wrong columns', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(`echo '812,188,1000,1794371400,,4960,5000'`);
  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::t\/314/);
  assert.doesNotMatch(r.out, /t\/314 rate-limit:/);
  assert.equal(r.summary, '');
});

test('null (jq tostring -> "null") or an extra field WARNs, never a table', { skip: !BASH && 'no bash' }, () => {
  for (const line of ['812,188,1000,1794371400,null,4960,5000', '812,188,1000,1794371400,40,4960,5000,9']) {
    const r = runWithFakeGh(`echo '${line}'`);
    assert.equal(r.code, 0, line);
    assert.match(r.out, /::warning::t\/314/, line);
    assert.equal(r.summary, '', line);
  }
});

// ── t/318 (TL p/9#46): the App-token variant, for the enqueue sweep's own pool ──
const APP_STEP = lf(readFileSync(path.join(here, 'rate-limit-snapshot-step-app.yml'), 'utf8'));
const stepOf = (s) => s.slice(s.indexOf('      - name: '));
// The ONLY allowed differences from the canonical step. Anything else (e.g. a parse fix landed in
// one copy but not the other) fails parity.
function toAppVariant(canonicalStep) {
  return canonicalStep
    .replace('      - name: Rate-limit snapshot (t/314)', '      - name: Rate-limit snapshot, App token (t/318)')
    .replace("        if: ${{ !cancelled() }}", "        if: ${{ !cancelled() && steps.app.outputs.token != '' }}")
    .replace('          GH_TOKEN: ${{ github.token }}', '          GH_TOKEN: ${{ steps.app.outputs.token }}')
    .replace('          TOKEN_NAME: GITHUB_TOKEN', '          TOKEN_NAME: DEPENDABOT_MERGE_APP')
    .replace('echo "t/314 rate-limit: workflow=', 'echo "t/314 rate-limit: pool=app workflow=')
    .replace('### GITHUB_TOKEN rate limit at end of job (t/314)', '### GitHub App installation token rate limit at end of job (t/318)')
    .replace('::warning::t/314: could not read GET /rate_limit, so no rate-limit snapshot', '::warning::t/318: could not read GET /rate_limit with the App token, so no App-pool snapshot');
}

test('App variant = canonical step with only the token and label substitutions (parity)', () => {
  assert.equal(stepOf(APP_STEP), toAppVariant(stepOf(CANONICAL)));
  assert.match(APP_STEP, /^ {8}continue-on-error: true$/m);
  assert.match(APP_STEP, /^ {8}timeout-minutes: 1$/m);
});

test('enqueue-sweep: the App variant sits immediately before the canonical step at the end of the sweep job', () => {
  const block = jobBlock(lf(readFileSync(path.join(root, '.github', 'workflows', 'enqueue-sweep.yml'), 'utf8')), 'sweep');
  assert.ok(block.endsWith(`${APP_STEP.trimEnd()}\n\n${CANONICAL.trimEnd()}`), 'enqueue-sweep.yml sweep: expected <App variant><blank line><canonical step> at the end of the job');
});

test('App variant script: readable /rate_limit logs a pool=app line, exit 0', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(`echo '120,4880,5000,1794371400,900,4100,5000'`, APP_STEP);
  assert.equal(r.code, 0);
  assert.match(r.out, /t\/314 rate-limit: pool=app workflow=joint-gv-guard job=joint-gv-guard core used=120 remaining=4880 limit=5000/);
  assert.match(r.summary, /GitHub App installation token rate limit/);
});

// ── t/563: the start-of-job snapshot, the FIRST step of every target job ──
const START = lf(readFileSync(path.join(here, 'rate-limit-snapshot-start-step.yml'), 'utf8'));

test('t/563: every target job starts with the canonical start-of-job snapshot verbatim (its first step)', () => {
  for (const [file, job] of SNAPSHOT_TARGETS) {
    const text = lf(readFileSync(path.join(root, '.github', 'workflows', file), 'utf8'));
    const first = firstStepBlock(text, job);
    assert.ok(first, `${file}: job '${job}' has no steps`);
    assert.equal(first, START.trimEnd(), `${file}:${job}: the first step is not operations/devops/rate-limit-snapshot-start-step.yml verbatim`);
  }
});

test('t/563: the start step can never fail or hang a job, and uses only GITHUB_TOKEN to read /rate_limit', () => {
  assert.match(START, /^ {8}continue-on-error: true$/m);
  assert.match(START, /^ {8}timeout-minutes: 1$/m);
  assert.match(START, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}$/m);
  assert.doesNotMatch(START, /GITHUB_STEP_SUMMARY/, 'one log line, no summary');
});

test('t/563: readable /rate_limit at job start -> one greppable line with core and graphql used and resets, exit 0', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(`echo '812,1794371400,40,1794372000'`, START);
  assert.equal(r.code, 0);
  assert.match(r.out, /t\/563 rate-limit-start: workflow=joint-gv-guard job=joint-gv-guard core used=812 reset=\d\d:\d\d:\d\dZ graphql used=40 graphql_reset=1794372000/);
  assert.equal(r.summary, '');
});

test('t/563: an unreadable /rate_limit at job start WARNs only (exit 0), never a bogus line', { skip: !BASH && 'no bash' }, () => {
  for (const body of [`echo 'HTTP 403' >&2; exit 1`, `echo 'garbage'`, `echo '1,2,3'`, `echo '1,2,3,4,5'`, `echo '1,,3,4'`]) {
    const r = runWithFakeGh(body, START);
    assert.equal(r.code, 0, body);
    assert.match(r.out, /::warning::t\/563: could not read GET \/rate_limit at job start/, body);
    assert.doesNotMatch(r.out, /rate-limit-start:/, body);
  }
});

test('SO p/136#62: a multi-line gh error stays on ONE ::warning:: line in all three copies (no injected workflow command)', { skip: !BASH && 'no bash' }, () => {
  // gh prints a CRLF and an LF; the second line tries to start a workflow command of its own.
  const body = `printf 'HTTP 502\\r\\n::add-mask::secret\\n::set-env name=X::1\\n' >&2; exit 1`;
  for (const [name, step] of [['start', START], ['end', CANONICAL], ['app', APP_STEP]]) {
    const r = runWithFakeGh(body, step);
    assert.equal(r.code, 0, name);
    const lines = r.out.split('\n');
    // t/886: the warning carries the status line (the FIRST line), not the injected lines after it; and it is still ONE line.
    assert.ok(lines.some((l) => /^::warning::t\/(563|314|318): could not read GET \/rate_limit/.test(l) && l.includes('HTTP 502') && !l.includes('::add-mask::secret') && !l.includes('::set-env')), `${name}: one warning line with the status line only\n${r.out}`);
    assert.ok(!lines.some((l) => /^::(add-mask|set-env)/.test(l)), `${name}: no line may start a workflow command\n${r.out}`);
  }
});

test('t/563: firstStepBlock returns the first step only, not the comments of the next', () => {
  const wf = 'jobs:\n  a:\n    steps:\n      # c1\n      - name: one\n        run: x\n\n      # c2\n      - name: two\n';
  assert.equal(firstStepBlock(wf, 'a'), '      # c1\n      - name: one\n        run: x');
});

// ── t/881: the snapshot lines name the token (never its value) and carry the x-ratelimit-* response headers ──
const APP_TOKEN_VALUE = 'ghs_FAKE-CANARY-not-a-token';   // visibly fake and NOT token-shaped (t/2263): used only to prove the step never prints its token value
/** A fake `gh api -i rate_limit --jq ...`: CRLF headers, a blank line, then the --jq result, as the real gh prints. */
const withHeaders = (jqLine, { resource = 'core', used = '1155', reset = '1794371400', extra = '' } = {}) =>
  `printf 'HTTP/2.0 200 OK\\r\\nContent-Type: application/json; charset=utf-8\\r\\nX-Ratelimit-Limit: 5000\\r\\nX-Ratelimit-Remaining: 3845\\r\\nX-Ratelimit-Reset: ${reset}\\r\\nX-Ratelimit-Resource: ${resource}\\r\\nX-Ratelimit-Used: ${used}\\r\\n${extra}\\r\\n%s\\n' '${jqLine}'`;
const TOKEN_ENV = { GH_TOKEN: APP_TOKEN_VALUE, TOKEN_NAME: 'GITHUB_TOKEN' };

test('t/881 start step: the line ends with token=<NAME>, token_env, and the x-ratelimit resource/used/reset headers; fields before them are unchanged', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(withHeaders('812,1794371400,40,1794372000'), START, TOKEN_ENV);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /t\/563 rate-limit-start: workflow=joint-gv-guard job=joint-gv-guard core used=812 reset=\d\d:\d\d:\d\dZ graphql used=40 graphql_reset=1794372000 token=GITHUB_TOKEN token_env=GH_TOKEN resource=core header_used=1155 header_reset=1794371400 identity=not-exposed/);
  assert.doesNotMatch(r.out, new RegExp(APP_TOKEN_VALUE), 'the token VALUE is never printed');
});

test('t/881 end step: the t/314 line and the summary carry the token name and the headers; no token value anywhere', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(withHeaders('812,188,1000,1794371400,40,4960,5000', { resource: 'graphql', used: '5000' }), CANONICAL, TOKEN_ENV);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /t\/314 rate-limit: workflow=joint-gv-guard job=joint-gv-guard core used=812 remaining=188 limit=1000 reset=\d\d:\d\d:\d\dZ graphql used=40 remaining=4960 limit=5000 token=GITHUB_TOKEN token_env=GH_TOKEN resource=graphql header_used=5000 header_reset=1794371400 identity=not-exposed/);
  assert.match(r.summary, /Token: GITHUB_TOKEN \(read via GH_TOKEN\); response headers: resource=graphql used=5000 reset=1794371400; identity not exposed by rate_limit\./);
  assert.match(r.summary, /\| REST core \| 812 \| 188 \| 1000 \|/, 'the old table is intact');
  assert.doesNotMatch(r.out + r.summary, new RegExp(APP_TOKEN_VALUE));
});

test('t/881 App variant: its line names DEPENDABOT_MERGE_APP, keeps pool=app, never the value', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(withHeaders('120,4880,5000,1794371400,900,4100,5000', { used: '120' }), APP_STEP, { GH_TOKEN: APP_TOKEN_VALUE, TOKEN_NAME: 'DEPENDABOT_MERGE_APP' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /t\/314 rate-limit: pool=app workflow=joint-gv-guard job=joint-gv-guard core used=120 remaining=4880 limit=5000 reset=\d\d:\d\d:\d\dZ graphql used=900 remaining=4100 limit=5000 token=DEPENDABOT_MERGE_APP token_env=GH_TOKEN resource=core header_used=120/);
  assert.doesNotMatch(r.out + r.summary, new RegExp(APP_TOKEN_VALUE));
});

test('t/881: the two counters a job can read are told apart by the line (same job, GITHUB_TOKEN then an App token)', { skip: !BASH && 'no bash' }, () => {
  const a = runWithFakeGh(withHeaders('812,188,1000,1794371400,40,4960,5000', { used: '4812' }), CANONICAL, { GH_TOKEN: 'x', TOKEN_NAME: 'GITHUB_TOKEN' });
  const b = runWithFakeGh(withHeaders('812,188,1000,1794371423,40,4960,5000', { used: '5000' }), CANONICAL, { GH_TOKEN: 'y', TOKEN_NAME: 'MERGE_APPROVAL_APP' });
  assert.match(a.out, /token=GITHUB_TOKEN /);
  assert.match(b.out, /token=MERGE_APPROVAL_APP /);
  assert.match(a.out, /header_reset=\d+/);
});

test('t/881: with only GITHUB_TOKEN set gh resolves that name; with neither, token_env=none; no TOKEN_NAME -> token=unknown', { skip: !BASH && 'no bash' }, () => {
  const only = runWithFakeGh(withHeaders('812,1794371400,40,1794372000'), START, { GH_TOKEN: '', GITHUB_TOKEN: APP_TOKEN_VALUE, TOKEN_NAME: 'GITHUB_TOKEN' });
  assert.match(only.out, /token_env=GITHUB_TOKEN /);
  assert.doesNotMatch(only.out, new RegExp(APP_TOKEN_VALUE));
  const none = runWithFakeGh(withHeaders('812,1794371400,40,1794372000'), START, { GH_TOKEN: '', GITHUB_TOKEN: '', TOKEN_NAME: '' });
  assert.match(none.out, /token=unknown token_env=none /);
});

test('t/881: a response without headers (an older gh, a stub) still logs the numbers, with resource=unknown; a header value with odd characters is cut to unknown', { skip: !BASH && 'no bash' }, () => {
  const plain = runWithFakeGh(`echo '812,1794371400,40,1794372000'`, START, TOKEN_ENV);
  assert.match(plain.out, /graphql_reset=1794372000 token=GITHUB_TOKEN token_env=GH_TOKEN resource=unknown header_used=unknown header_reset=unknown identity=not-exposed/);
  const odd = runWithFakeGh(withHeaders('812,1794371400,40,1794372000', { resource: 'core ::add-mask::x' }), START, TOKEN_ENV);
  assert.match(odd.out, /resource=unknown /);
  assert.doesNotMatch(odd.out, /::add-mask::x/);
});

test('t/881: a failing gh WARNs on one line exactly as before and prints no token fields or value', { skip: !BASH && 'no bash' }, () => {
  for (const step of [START, CANONICAL, APP_STEP]) {
    const r = runWithFakeGh(`echo 'HTTP 403: API rate limit exceeded for installation' >&2; exit 1`, step, TOKEN_ENV);
    assert.equal(r.code, 0);
    assert.match(r.out, /::warning::t\/(563|314|318): could not read GET \/rate_limit/);
    assert.doesNotMatch(r.out, /token_env=|rate-limit-start:|t\/314 rate-limit:/);
    assert.doesNotMatch(r.out, new RegExp(APP_TOKEN_VALUE));
  }
});

test('t/881: every workflow copy of the steps carries TOKEN_NAME with the right name, and no step prints a token value', () => {
  for (const [file, job] of SNAPSHOT_TARGETS) {
    const text = lf(readFileSync(path.join(root, '.github', 'workflows', file), 'utf8'));
    const block = jobBlock(text, job);
    const names = [...block.matchAll(/^ {10}TOKEN_NAME: (\S+)$/gm)].map((m) => m[1]);
    assert.ok(names.length >= 2, `${file}:${job}: the start and end steps carry TOKEN_NAME`);
    for (const n of names) assert.match(n, /^[A-Z][A-Z0-9_]+$/, `${file}:${job}: TOKEN_NAME is a NAME`);
  }
  assert.match(APP_STEP, /^ {10}TOKEN_NAME: DEPENDABOT_MERGE_APP$/m);
  // No canonical step echoes the token variables.
  for (const step of [START, CANONICAL, APP_STEP]) {
    const body = runScript(step);
    assert.doesNotMatch(body, /echo[^\n]*\$\{?(GH_TOKEN|GITHUB_TOKEN)\b/, 'a snapshot step must never echo a token variable');
    assert.doesNotMatch(body, /printf[^\n]*\$\{?(GH_TOKEN|GITHUB_TOKEN)\b/);
    assert.doesNotMatch(body, /\bset -x\b/);
  }
});

// ── t/886: a failed `gh api -i rate_limit` call warns with the status line, gh's own error line and the header VALUES, not the whole header block ──
const FAIL_WITH_HEADERS = `printf 'HTTP/2.0 403 Forbidden\\r\\nAccess-Control-Allow-Origin: *\\r\\nContent-Type: application/json; charset=utf-8\\r\\nX-Github-Request-Id: AAAA:BBBB:1:2:3\\r\\nX-Ratelimit-Limit: 5000\\r\\nX-Ratelimit-Remaining: 0\\r\\nX-Ratelimit-Reset: 1794371400\\r\\nX-Ratelimit-Resource: core\\r\\nX-Ratelimit-Used: 5000\\r\\n\\r\\n{"message":"API rate limit exceeded"}\\n'; echo 'gh: API rate limit exceeded for installation. (HTTP 403)' >&2; exit 1`;

test('t/886: a failed call (403 with a full header block) warns with the status line, gh\'s error line and resource/used/reset only', { skip: !BASH && 'no bash' }, () => {
  for (const [name, step, tag] of [['start', START, '563'], ['end', CANONICAL, '314'], ['app', APP_STEP, '318']]) {
    const r = runWithFakeGh(FAIL_WITH_HEADERS, step, TOKEN_ENV);
    assert.equal(r.code, 0, name);
    const warn = r.out.split('\n').filter((l) => l.startsWith(`::warning::t/${tag}: could not read GET /rate_limit`));
    assert.equal(warn.length, 1, `${name}: exactly one warning line\n${r.out}`);
    assert.match(warn[0], /HTTP\/2\.0 403 Forbidden/);
    assert.match(warn[0], /gh: API rate limit exceeded for installation\. \(HTTP 403\)/);
    assert.match(warn[0], /\(resource=core used=5000 reset=1794371400\)/);
    // NOT the header block
    for (const noise of ['Access-Control-Allow-Origin', 'Content-Type', 'X-Github-Request-Id', 'X-Ratelimit-Limit', 'application/json']) assert.ok(!warn[0].includes(noise), `${name}: warning must not carry ${noise}`);
    assert.equal(r.summary, '', `${name}: no summary on failure`);
    assert.doesNotMatch(r.out, new RegExp(APP_TOKEN_VALUE), `${name}: no token value`);
  }
});

test('t/886: a failed call with no HTTP response (network down, gh missing) still warns on one line with gh\'s text and unknown header values', { skip: !BASH && 'no bash' }, () => {
  const r = runWithFakeGh(`echo 'gh: could not connect to api.github.com (dial tcp: i/o timeout)' >&2; exit 1`, START, TOKEN_ENV);
  const warn = r.out.split('\n').filter((l) => l.startsWith('::warning::t/563'));
  assert.equal(warn.length, 1);
  assert.match(warn[0], /gh: could not connect to api\.github\.com \(dial tcp: i\/o timeout\) \| gh: could not connect/);
  assert.match(warn[0], /\(resource=unknown used=unknown reset=unknown\)/);
});

test('t/886: an over-long status or gh line is cut to 200 characters each, and odd header values are cut to unknown', { skip: !BASH && 'no bash' }, () => {
  const long = 'x'.repeat(500);
  const r = runWithFakeGh(`printf 'HTTP/2.0 502 ${long}\\r\\nX-Ratelimit-Resource: core ::add-mask::x\\r\\n\\r\\n'; echo 'gh: ${long}' >&2; exit 1`, START, TOKEN_ENV);
  const warn = r.out.split('\n').filter((l) => l.startsWith('::warning::t/563'));
  assert.equal(warn.length, 1);
  assert.ok(warn[0].length < 520, `bounded: ${warn[0].length}`);
  assert.match(warn[0], /\(resource=unknown used=unknown reset=unknown\)/);
  assert.ok(!warn[0].includes('::add-mask::x'));
});

test('t/886: every workflow copy has the new failure block verbatim (the old whole-block line is gone everywhere)', () => {
  for (const f of ['rate-limit-snapshot-start-step.yml', 'rate-limit-snapshot-step.yml', 'rate-limit-snapshot-step-app.yml']) {
    const t = lf(readFileSync(path.join(here, f), 'utf8'));
    assert.match(t, /# t\/886: a failed call warns with the HTTP status line/);
    assert.doesNotMatch(t, /\|\| out=\$raw/);
  }
  for (const [file] of SNAPSHOT_TARGETS) {
    const t = lf(readFileSync(path.join(root, '.github', 'workflows', file), 'utf8'));
    assert.doesNotMatch(t, /\[ "\$rc" -eq 0 \] \|\| out=\$raw/, file);
  }
});
