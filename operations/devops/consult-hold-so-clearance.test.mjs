// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/962 (t/439): consult-hold-guard requires a Second Opinion (SO) clearance at the exact head of a T2 PR created on
// or after SO_REVIEW_FROM. These tests run the REAL step script of .github/workflows/consult-hold-guard.yml under bash
// with a stub `gh` that answers repos/o/r/pulls/7 and repos/o/r/pulls/7/reviews?per_page=100&page=K, so there is no
// second implementation to drift. Sections: structure pins (Security's conditions), the rule, order, cut-over, fail
// closed, isolation from the T1/T2/merge-approval predicates.
// Run: node --test operations/devops/consult-hold-so-clearance.test.mjs
// T962_WORKFLOW=<path> runs the same tests against another copy of the workflow (red arms and mutants).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanText, applyAllowlist } from './last-line-guard-scan.mjs';
import { ruleT1Approval } from './merge-approval-verdict.mjs';
import { evaluateT1ApprovalGuard, T1_REVIEWER_ROLES, isT1ReviewerRole } from './t1-approval-guard-predicate.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const lf = (s) => s.replace(/\r\n/g, '\n');
const WF_PATH = process.env.T962_WORKFLOW ?? path.join(root, '.github', 'workflows', 'consult-hold-guard.yml');
const YML = lf(readFileSync(WF_PATH, 'utf8'));
const STEP = 'Refuse merge while a consult-hold label is present';

const nonComment = (s) => s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

/** The named step's `run: |` script (dedented) and its `env:` map. */
function stepParts(name) {
  const lines = YML.split('\n');
  const at = lines.findIndex((l) => l === `      - name: ${name}`);
  assert.ok(at >= 0, `step '${name}' not found`);
  const run = lines.findIndex((l, i) => i > at && /^ {8}run: \|$/.test(l));
  const env = {};
  let inEnv = false;
  for (const l of lines.slice(at + 1, run)) {
    if (/^ {8}env:$/.test(l)) { inEnv = true; continue; }
    const m = /^ {10}([A-Z_]+): (.*)$/.exec(l);
    if (inEnv && m) env[m[1]] = m[2].replace(/^'(.*)'$/, '$1');
  }
  const body = [];
  for (const l of lines.slice(run + 1)) {
    if (l !== '' && !l.startsWith('          ')) break;
    body.push(l.slice(10));
  }
  return { script: body.join('\n'), env };
}
const { script: RAW_SCRIPT, env: STEP_ENV } = stepParts(STEP);
const SCRIPT = RAW_SCRIPT.replaceAll('${{ github.event.pull_request.number }}', '7').replaceAll('${{ github.repository }}', 'o/r');

// ── bash + stub gh ──
function bashPath() {
  for (const p of ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) if (existsSync(p)) return p;
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['bash'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; }
}
const BASH = bashPath();
const HAS_JQ = !!BASH && spawnSync(BASH, ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const skip = (!BASH && 'no bash') || (!HAS_JQ && 'no jq');
const fwd = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):\//, (_, d) => `/${d.toLowerCase()}/`);

const HEAD = '0123456789abcdef0123456789abcdef01234567';
const OLD_HEAD = 'fedcba9876543210fedcba9876543210fedcba98';
const APP = REVIEWER_APP_REST_LOGIN;
const AFTER = '2026-12-04T00:00:00Z';   // on/after SO_REVIEW_FROM
const BEFORE = '2026-12-02T23:59:59Z';  // before it
const T2_BODY = 'Tier: T2\n\nA gate change.';

const resp = (status, body, headers = {}) => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body), headers });
const rev = ({ id, state = 'APPROVED', login = APP, commit = HEAD, body, at = '2026-12-04T01:00:00Z' }) => ({ id, state, user: { login }, commit_id: commit, body, submitted_at: at });
const soBody = (sha = HEAD) => `Approved (Second Opinion): ${sha}\n\nProceed.`;
const piBody = (sha = HEAD, ref = 't/439#6') => `Approved (PI via ticket): ${sha} ${ref}`;

/**
 * Runs the real step. `reviews` is the full list (paged by 100 for the stub) unless `pages` gives raw responses per page.
 * Returns { code, out, calls, paths } where `paths` are the gh api paths in call order.
 */
async function guard({ labels = [], body = T2_BODY, created = AFTER, head = HEAD, base = 'main', reviews = [], pages = null, prRaw = null, env = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 't962-'));
  try {
    const pr = prRaw ?? resp(200, { number: 7, labels: labels.map((name) => ({ name })), auto_merge: null, body, created_at: created, head: { sha: head }, base: { ref: base } });
    const files = [{ key: 'pr', ...pr }];
    const pageList = pages ?? (() => { const out = []; for (let i = 0; i < Math.max(1, Math.ceil(reviews.length / 100)); i++) out.push(resp(200, reviews.slice(i * 100, i * 100 + 100))); return out; })();
    pageList.forEach((p, i) => files.push({ key: `rev${i + 1}`, ...p }));
    for (const f of files) {
      const hdrs = Object.entries(f.headers ?? {}).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      writeFileSync(path.join(dir, `${f.key}.resp`), f.network ? '' : `HTTP/2.0 ${f.status} X\r\nContent-Type: application/json\r\n${hdrs}\r\n${f.body}`);
      writeFileSync(path.join(dir, `${f.key}.rc`), f.network || f.status >= 400 ? '1' : '0');
    }
    const d = fwd(dir);
    writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash
echo "$*" >>"${d}/args"
p="\${@: -1}"
case "$p" in
  repos/o/r/pulls/7) k=pr ;;
  repos/o/r/pulls/7/reviews?per_page=100\\&page=*) k="rev\${p##*page=}" ;;
  *) echo "fake gh: unexpected path $p" >&2; exit 98 ;;
esac
[ -f "${d}/$k.resp" ] || { echo "fake gh: no response for $k" >&2; exit 99; }
cat "${d}/$k.resp"
rc=$(cat "${d}/$k.rc"); [ "$rc" = 0 ] || echo "gh: request failed (fake $k)" >&2
exit "$rc"
`);
    writeFileSync(path.join(dir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(path.join(dir, 'gh'), 0o755);
    chmodSync(path.join(dir, 'sleep'), 0o755);
    writeFileSync(path.join(dir, 'step.sh'), SCRIPT);
    const r = await new Promise((resolve) => {
      const c = spawn(BASH, ['-c', `export PATH="${d}:$PATH"; bash -eo pipefail "${d}/step.sh"`], {
        env: { ...process.env, ...STEP_ENV, ...env, RUNNER_TEMP: d, GITHUB_OUTPUT: `${d}/output` },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      c.stdout.on('data', (b) => { out += b; });
      c.stderr.on('data', (b) => { out += b; });
      c.on('close', (status) => resolve({ status, out }));
    });
    const args = existsSync(path.join(dir, 'args')) ? readFileSync(path.join(dir, 'args'), 'utf8').split('\n').filter(Boolean) : [];
    return { code: r.status, out: r.out, calls: args.length, paths: args.map((a) => a.split(' ').at(-1)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const passes = (r) => { assert.equal(r.code, 0, r.out); assert.match(r.out, /guard OK — no consult-hold label present; reporting success\./); return r; };
const fails = (r, re) => { assert.equal(r.code, 1, r.out); if (re) assert.match(r.out, re); assert.doesNotMatch(r.out, /guard OK/); return r; };

describe('consult-hold-guard SO clearance (t/962)', { concurrency: 12 }, () => {
// ── structure pins: Security's four conditions (t/962#5, #6) and the t/439 on: requirement ──
test('structure: pull_request_review submitted/dismissed/edited is in on:, the lint:gated-events line and pull_request types are unchanged', async () => {
  const head = nonComment(YML.split('\njobs:\n')[0]);
  assert.match(head, /\n {2}pull_request_review:\n {4}types: \[submitted, dismissed, edited\]/);
  assert.match(head, /\n {2}pull_request:\n {4}branches: \[main\]\n {4}types: \[opened, synchronize, reopened, labeled, unlabeled, edited\]/);
  assert.ok(YML.includes('    # lint:gated-events: opened,synchronize,reopened,labeled,unlabeled,edited\n'));
  assert.doesNotMatch(head, /pull_request_target/);
});

test('structure (Security 4): base.ref is guarded IN the script, not by a job-level if (workflow-lint R2 forbids a job if: on a required-context job)', async () => {
  assert.doesNotMatch(YML, /\n {4}if:/, 'a job-level if: would make the context hang on an excluded event (workflow-lint R2)');
  assert.match(SCRIPT, /BASE_REF=\$\(echo "\$PR_JSON" \| jq -r '\.base\.ref \/\/ ""'\)/);
  assert.match(SCRIPT, /if \[ -n "\$BASE_REF" \] && \[ "\$BASE_REF" != "main" \]; then/);
});

test('structure (Security 1): permissions are pull-requests: read ONLY; no checkout, no uses:, no secrets reference anywhere', async () => {
  assert.equal(YML.split('\n').filter((l) => /^\s*permissions:/.test(l)).length, 1);
  assert.ok(YML.includes('    permissions:\n      pull-requests: read\n    steps:\n'));
  assert.doesNotMatch(nonComment(YML), /^\s*(- )?uses:/m);
  assert.doesNotMatch(YML, /actions\/checkout/);
  assert.doesNotMatch(YML, /secrets\./);
  assert.doesNotMatch(nonComment(YML), /pull_request_target/);
});

test('structure: the step keeps its name, begins with set -euo pipefail, and the script ends in a plain echo (t/937 scan clean)', async () => {
  const first = SCRIPT.split('\n').find((l) => l.trim() && !/^\s*#/.test(l));
  assert.equal(first, 'set -euo pipefail');
  const last = SCRIPT.split('\n').filter((l) => l.trim()).at(-1);
  assert.match(last, /^echo "guard OK — no consult-hold label present; reporting success\."$/);
  assert.deepEqual(applyAllowlist(scanText('.github/workflows/consult-hold-guard.yml', YML)).flagged, []);
  assert.equal(STEP_ENV.SO_REVIEW_FROM, '2026-12-03T00:00:00Z');
  assert.equal(STEP_ENV.SO_ORDER, 'latest');
});

test('structure: the header states the order rule, the residuals and the creation-date cut-over', async () => {
  const header = YML.split('\nname: consult-hold-guard')[0];
  assert.match(header, /LATEST verdict at the head/);
  assert.match(header, /only as strong\s+# as the gate-file protection/);
  assert.match(header, /ONE reviewer-App identity/);
  assert.match(header, /PI form is procedural \(format and head only\)/);
  assert.match(header, /Creation-date grandfathering/);
});

// ── no extra call when the rule does not apply ──
test('unchanged paths make NO reviews read: T0, T1, no Tier line, a label present, a T2 created before the cut-over', { skip }, async () => {
  for (const [label, o] of [['T0', { body: 'Tier: T0' }], ['T1', { body: 'Tier: T1' }], ['no Tier line', { body: 'Just words.' }], ['null body', { prRaw: resp(200, { number: 7, labels: [], auto_merge: null, body: null, created_at: AFTER, head: { sha: HEAD } }) }], ['T2 before the cut-over', { created: BEFORE }]]) {
    const r = passes(await guard(o));
    assert.deepEqual(r.paths, ['repos/o/r/pulls/7'], `${label}: only the PR is read`);
  }
  const held = fails(await guard({ labels: ['consult-hold'] }), /this PR carries the 'consult-hold' label/);
  assert.deepEqual(held.paths, ['repos/o/r/pulls/7']);
});

test('the tier reading matches extractTier: first line only, trimmed, `Tier: T2` with or without a space, T20 is not T2', { skip }, async () => {
  fails(await guard({ body: '  \n  Tier:T2 \nrest' }), /NO Second Opinion clearance/);
  passes(await guard({ body: 'Summary\nTier: T2' })); // not the first line: not T2
  passes(await guard({ body: 'Tier: T20' }));
  passes(await guard({ body: 'tier: t2' })); // extractTier is case-sensitive on `Tier:`
});

// ── the rule ──
test('pass: form (a) at the head', { skip }, async () => {
  const r = passes(await guard({ reviews: [rev({ id: 1, body: soBody() })] }));
  assert.match(r.out, /Second Opinion clearance OK — review 1 \(form: so\)/);
});

test('pass: form (b) at the head with t/N#M', { skip }, async () => {
  const r = passes(await guard({ reviews: [rev({ id: 2, body: piBody() })] }));
  assert.match(r.out, /review 2 \(form: pi\)/);
});

test('pass: the sha may be followed by whitespace/newline text; leading whitespace in the body is trimmed', { skip }, async () => {
  passes(await guard({ reviews: [rev({ id: 1, body: `  \n  Approved (Second Opinion): ${HEAD}   Proceed with conditions: c1` })] }));
});

test('fail: no review at all names the head, both accepted bodies, counts, and the re-stamp rule', { skip }, async () => {
  const r = fails(await guard({ reviews: [] }), /NO Second Opinion clearance at its current head/);
  assert.ok(r.out.includes(`'Approved (Second Opinion): ${HEAD}'`));
  assert.ok(r.out.includes(`'Approved (PI via ticket): ${HEAD} t/N#M'`));
  assert.match(r.out, /Seen at this head: 0 reviewer-App review\(s\), 0 mentioning Second Opinion \(states: none\)/);
  assert.match(r.out, /a delta re-stamp is a NEW review at the new head/);
});

test('fail: an SO review at an OLD head (commit_id differs) does not count, and the message counts none at this head', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, commit: OLD_HEAD, body: soBody(OLD_HEAD) })] }), /0 reviewer-App review\(s\)/);
});

test('fail: commit_id is the head but the body sha is an old one', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, body: soBody(OLD_HEAD) })] }), /1 reviewer-App review\(s\), 1 mentioning Second Opinion/);
});

test('fail: commit_id is old but the body sha is the head (the review is not bound to the head)', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, commit: OLD_HEAD, body: soBody(HEAD) })] }));
});

test('fail: short sha, non-hex sha, uppercase sha, a sha with a suffix', { skip }, async () => {
  for (const sha of [HEAD.slice(0, 7), HEAD.slice(0, 39), 'z'.repeat(40), HEAD.toUpperCase(), `${HEAD}0`, `${HEAD}x`]) {
    fails(await guard({ reviews: [rev({ id: 1, body: soBody(sha) })] }));
  }
});

test('fail: form (b) without t/N#M, with a malformed reference, or with no space', { skip }, async () => {
  for (const b of [`Approved (PI via ticket): ${HEAD}`, piBody(HEAD, 't/439'), piBody(HEAD, '#6'), piBody(HEAD, 't/#6'), piBody(HEAD, 't/12#'), piBody(HEAD, 'ticket 439#6'), `Approved (PI via ticket): ${HEAD}t/1#2`]) {
    fails(await guard({ reviews: [rev({ id: 1, body: b })] }));
  }
});

test('fail: a COMMENTED review, a PENDING or DISMISSED one with the right body is not a clearance', { skip }, async () => {
  for (const state of ['COMMENTED', 'PENDING', 'DISMISSED']) {
    fails(await guard({ reviews: [rev({ id: 1, state, body: soBody() })] }), /NO Second Opinion clearance/);
  }
});

test('fail: a comment-only clearance after the cut-over (no review): a review list without the App, e.g. a human saying the words', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, login: 'jpsnover', body: soBody() })] }));
});

test('fail: another login (Design, Security, a human) writing the SO body does not count', { skip }, async () => {
  for (const login of ['design-bot[bot]', 'ai-triad-security[bot]', 'jpsnover', 'ai-triad-reviewer-jpsnover']) {
    fails(await guard({ reviews: [rev({ id: 1, login, body: soBody() }), rev({ id: 2, login, body: piBody() })] }));
  }
});

test('fail: the reviewer App with a wrong role slug (Design, Quality, Security) does not count', { skip }, async () => {
  for (const role of ['Design', 'Quality', 'Security', 'Tech Lead', 'Second-Opinion', 'second opinion', 'SO']) {
    fails(await guard({ reviews: [rev({ id: 1, body: `Approved (${role}): ${HEAD}` })] }));
  }
});

test('fail: the SO text is not on the FIRST line', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, body: `Some preamble\nApproved (Second Opinion): ${HEAD}` })] }));
});

test('delta re-stamp: the old review stops counting at the new head; a new review at the new head passes', { skip }, async () => {
  const old = rev({ id: 1, commit: OLD_HEAD, body: soBody(OLD_HEAD), at: '2026-12-04T01:00:00Z' });
  fails(await guard({ head: HEAD, reviews: [old] }));
  passes(await guard({ head: HEAD, reviews: [old, rev({ id: 5, body: soBody(HEAD), at: '2026-12-04T05:00:00Z' })] }));
});

// ── block + order ──
test('block: SO CHANGES_REQUESTED at the head is Do not proceed, naming the review', { skip }, async () => {
  const r = fails(await guard({ reviews: [rev({ id: 9, state: 'CHANGES_REQUESTED', body: 'Changes requested (Second Opinion): Do not proceed.' })] }), /DO NOT PROCEED \(review 9,/);
  assert.match(r.out, /SO_ORDER=latest/);
});

test('block: any first-line mention of Second Opinion in a CHANGES_REQUESTED review blocks (unrecognised shape fails closed)', { skip }, async () => {
  for (const body of ['second opinion says no', 'Do not proceed (SECOND OPINION)', '**Changes requested (Second Opinion)**']) {
    fails(await guard({ reviews: [rev({ id: 3, state: 'CHANGES_REQUESTED', body })] }), /DO NOT PROCEED/);
  }
});

test('a CHANGES_REQUESTED review that does NOT name Second Opinion (Quality) is not an SO block and not a clearance', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 3, state: 'CHANGES_REQUESTED', body: 'Changes requested (Quality): x' })] }), /NO Second Opinion clearance/);
  passes(await guard({ reviews: [rev({ id: 3, state: 'CHANGES_REQUESTED', body: 'Changes requested (Quality): x', at: '2026-12-04T01:00:00Z' }), rev({ id: 4, body: soBody(), at: '2026-12-04T02:00:00Z' })] }));
});

test('an SO block at an OLD head does not block the new head', { skip }, async () => {
  passes(await guard({ reviews: [rev({ id: 1, commit: OLD_HEAD, state: 'CHANGES_REQUESTED', body: 'Changes requested (Second Opinion): no', at: '2026-12-04T00:30:00Z' }), rev({ id: 2, body: soBody(), at: '2026-12-04T01:00:00Z' })] }));
});

const blockR = (id, at) => rev({ id, state: 'CHANGES_REQUESTED', body: 'Changes requested (Second Opinion): Do not proceed', at });
test('order (latest wins): SO approved then SO block later -> block', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, body: soBody(), at: '2026-12-04T01:00:00Z' }), blockR(2, '2026-12-04T02:00:00Z')] }), /DO NOT PROCEED \(review 2,/);
});
test('order (latest wins): SO block then a PI form later -> pass (the PI ruled on the dissent)', { skip }, async () => {
  passes(await guard({ reviews: [blockR(1, '2026-12-04T01:00:00Z'), rev({ id: 2, body: piBody(), at: '2026-12-04T02:00:00Z' })] }));
});
test('order (latest wins): a PI form then an SO block later -> block', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, body: piBody(), at: '2026-12-04T01:00:00Z' }), blockR(2, '2026-12-04T02:00:00Z')] }), /DO NOT PROCEED/);
});
test('order: ties on submitted_at break by id, and the API list order does not matter', { skip }, async () => {
  const t = '2026-12-04T01:00:00Z';
  passes(await guard({ reviews: [rev({ id: 8, body: soBody(), at: t }), blockR(7, t)] }));
  fails(await guard({ reviews: [blockR(8, t), rev({ id: 7, body: soBody(), at: t })] }));
});

// ── the two named constants flip the result (the TL's answer is a one-line change) ──
test('FLIP SO_ORDER: the same reviews (SO block, then PI form) pass under latest and fail under block-wins', { skip }, async () => {
  const reviews = [blockR(1, '2026-12-04T01:00:00Z'), rev({ id: 2, body: piBody(), at: '2026-12-04T02:00:00Z' })];
  passes(await guard({ reviews, env: { SO_ORDER: 'latest' } }));
  fails(await guard({ reviews, env: { SO_ORDER: 'block-wins' } }), /DO NOT PROCEED \(review 1,/);
});
test('SO_ORDER: an unknown value fails closed, naming the setting', { skip }, async () => {
  fails(await guard({ reviews: [rev({ id: 1, body: soBody() })], env: { SO_ORDER: 'oldest' } }), /SO_ORDER='oldest' is not one of latest\|block-wins/);
});
test('FLIP SO_REVIEW_FROM: the same T2 PR with no review passes when created before the date and fails when the date moves earlier (and the reverse)', { skip }, async () => {
  const o = { created: '2026-12-02T12:00:00Z', reviews: [] };
  passes(await guard({ ...o, env: { SO_REVIEW_FROM: '2026-12-03T00:00:00Z' } }));
  fails(await guard({ ...o, env: { SO_REVIEW_FROM: '2026-12-02T00:00:00Z' } }), /NO Second Opinion clearance/);
  fails(await guard({ created: AFTER, env: { SO_REVIEW_FROM: '2026-12-03T00:00:00Z' } }));
  passes(await guard({ created: AFTER, env: { SO_REVIEW_FROM: '2026-12-05T00:00:00Z' } }));
});
test('cut-over edge: created exactly at SO_REVIEW_FROM is enforced; one second earlier is exempt', { skip }, async () => {
  fails(await guard({ created: '2026-12-03T00:00:00Z' }), /NO Second Opinion clearance/);
  passes(await guard({ created: '2026-12-02T23:59:59Z' }));
});
test('cut-over: a T2 created before the date makes NO reviews read, one created after reads them', { skip }, async () => {
  assert.equal((await guard({ created: BEFORE })).calls, 1);
  assert.deepEqual((await guard({ reviews: [rev({ id: 1, body: soBody() })] })).paths, ['repos/o/r/pulls/7', 'repos/o/r/pulls/7/reviews?per_page=100&page=1']);
});

// ── Security condition 4 as a behaviour: a PR whose base is not main is not judged; an unknown base is ──
test('base guard: a T2 PR created after the cut-over with NO review passes without reading reviews when its base is not main', { skip }, async () => {
  const r = passes(await guard({ base: 'feature/x', reviews: [] }));
  assert.deepEqual(r.paths, ['repos/o/r/pulls/7']);
  assert.match(r.out, /this PR's base is 'feature\/x', not main/);
});
test('base guard: base main is enforced; a payload with no base.ref (unknown) is ALSO enforced (fail closed)', { skip }, async () => {
  fails(await guard({ base: 'main' }), /NO Second Opinion clearance/);
  fails(await guard({ prRaw: resp(200, { number: 7, labels: [], auto_merge: null, body: T2_BODY, created_at: AFTER, head: { sha: HEAD } }) }), /NO Second Opinion clearance/);
});
test('base guard: the label still blocks whatever the base (the label check is first and unchanged)', { skip }, async () => {
  fails(await guard({ labels: ['consult-hold'], base: 'feature/x' }), /this PR carries the 'consult-hold' label/);
});

// ── fail closed ──
test('fail closed: a reviews read that returns 502 on every attempt', { skip }, async () => {
  const bad = resp(502, '{"message":"bad gateway"}');
  const r = fails(await guard({ pages: [bad, bad, bad] }), /could NOT read the PR after 3 attempts/);
  assert.match(r.out, /NOT a missing Second Opinion clearance/);
});
test('fail closed: a 404 on the reviews read fails at once; a network failure fails', { skip }, async () => {
  fails(await guard({ pages: [resp(404, '{"message":"Not Found"}')] }), /could NOT read the PR \(HTTP 404\)/);
  fails(await guard({ pages: [{ network: true }, { network: true }, { network: true }] }));
});
test('fail closed: a rate limit on the reviews read is the shared INFRA line, not a policy verdict', { skip }, async () => {
  const reset = Date.parse('2026-12-04T03:00:00Z') / 1000;
  const r = fails(await guard({ pages: [resp(403, '{"message":"API rate limit exceeded"}', { 'X-Ratelimit-Remaining': '0', 'X-Ratelimit-Reset': String(reset), 'X-Ratelimit-Resource': 'core' })] }), /INFRA rate-limit: GitHub API quota exhausted \(pool=core\)/);
  assert.doesNotMatch(r.out, /NO Second Opinion clearance|DO NOT PROCEED/);
});
test('fail closed: a non-list page (an object, null, a string) is refused, not read as no reviews', { skip }, async () => {
  for (const body of ['{"message":"x"}', 'null', '"text"']) {
    fails(await guard({ pages: [resp(200, body)] }), /payload is not a JSON list/);
  }
});
test('fail closed: a review list that jq cannot classify (an element that is not an object) fails', { skip }, async () => {
  fails(await guard({ pages: [resp(200, '[1,2]')] }), /reviews could not be classified/);
});
test('paging: reviews on page 2 are read; a full 5th page (more than 500) fails closed', { skip }, async () => {
  const filler = (n, from) => Array.from({ length: n }, (_, i) => rev({ id: from + i, login: 'someone', body: 'x' }));
  const two = await guard({ pages: [resp(200, filler(100, 1)), resp(200, [rev({ id: 500, body: soBody(), at: '2026-12-04T09:00:00Z' })])] });
  passes(two);
  assert.deepEqual(two.paths.slice(1), ['repos/o/r/pulls/7/reviews?per_page=100&page=1', 'repos/o/r/pulls/7/reviews?per_page=100&page=2']);
  const full = [1, 2, 3, 4, 5].map((i) => resp(200, filler(100, i * 100)));
  fails(await guard({ pages: full }), /more than 500 reviews/);
});
test('fail closed: a T2 PR whose payload has no head sha or an unparseable created_at', { skip }, async () => {
  fails(await guard({ prRaw: resp(200, { number: 7, labels: [], body: T2_BODY, created_at: AFTER }) }), /head sha \/ created_at could not be read/);
  fails(await guard({ created: 'not a date' }), /head sha \/ created_at could not be read/);
});

// ── isolation: SO and PI reviews are never the T1 / T2 / merge-approval approval (spec point 2) ──
const restReview = (o) => ({ ...rev(o), author_association: 'NONE' });
const maPr = (body, reviews) => ({ number: 7, headSha: HEAD, body, headRefName: 'devops/worker/t962', files: [], filesTruncated: false, scriptsGatePaths: [], reviews, comments: [], labels: [] });
test('isolation: T1_REVIEWER_ROLES has neither role, and the role predicate rejects both', async () => {
  assert.ok(!T1_REVIEWER_ROLES.includes('Second Opinion'));
  assert.ok(!T1_REVIEWER_ROLES.includes('PI via ticket'));
  assert.equal(isT1ReviewerRole('Second Opinion'), false);
  assert.equal(isT1ReviewerRole('PI via ticket'), false);
  assert.equal(isT1ReviewerRole('Quality'), true);
});
test('isolation: an SO or PI-form review is NOT the T1 approval (real t1-approval-guard predicate) and NOT the T2 approval (merge-approval rule B)', async () => {
  for (const body of [soBody(), piBody()]) {
    const r = restReview({ id: 1, body });
    const toPredicate = { submittedAt: r.submitted_at, login: r.user.login, body: r.body, commitId: r.commit_id, state: r.state };
    const t1 = evaluateT1ApprovalGuard({ body: 'Tier: T1', headRefName: 'devops/worker/t962', headSha: HEAD, lastPushAt: '2026-12-04T00:00:00Z', approvalComments: [], botReviews: [toPredicate], reviewerAppLogin: APP });
    assert.equal(t1.pass, false, `T1 predicate must not approve on: ${body.slice(0, 30)}`);
    for (const tier of ['Tier: T1', 'Tier: T2']) {
      const ma = ruleT1Approval(maPr(`${tier}\n\nx`, [r]), { reviewerLogin: APP });
      assert.equal(ma.ok, false, `${tier} rule B must not approve on: ${body.slice(0, 30)}`);
    }
  }
});
test('isolation control: the predicates are not vacuous -- a T1-role approval passes rule B for T1, and SO+TL at the head passes for T2 (t/2578)', async () => {
  const q = restReview({ id: 2, body: `Approved (Quality): ${HEAD}` });
  assert.equal(ruleT1Approval(maPr('Tier: T1\n\nx', [q]), { reviewerLogin: APP }).ok, true, 'T1 + a T1-role approval at the head passes');
  const so = restReview({ id: 3, body: soBody() });
  const tl = restReview({ id: 4, body: `Approved (Tech Lead): ${HEAD}` });
  assert.equal(ruleT1Approval(maPr('Tier: T2\n\nx', [so, tl]), { reviewerLogin: APP }).ok, true, 'T2 + SO + TL at the head passes');
});
test('isolation (observed, pinned): an SO CHANGES_REQUESTED review DOES register as a block in merge-approval rule B (any reviewer-App changes-request blocks)', async () => {
  const ok = restReview({ id: 2, body: `Approved (Quality): ${HEAD}`, at: '2026-12-04T01:00:00Z' });
  const so = restReview({ id: 3, state: 'CHANGES_REQUESTED', body: 'Changes requested (Second Opinion): Do not proceed', at: '2026-12-04T02:00:00Z' });
  const r = ruleT1Approval(maPr('Tier: T2\n\nx', [ok, so]), { reviewerLogin: APP });
  assert.equal(r.ok, false);
  assert.match(r.detail, /changes-request outstanding/);
});
});
