// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Run: node --test operations/devops/approval-reuse-shadow-run.test.mjs
// t/76 step 2 (TL go p/12#359, condition 3): the shadow can never move the guard's conclusion.
// Part 1 tests the runner (throw, hang, would_reuse all return a status and never reject).
// Part 2 tests the workflow: the step is separate, continue-on-error, time-boxed, loaded from the
// base tip, and makes no GitHub write call. Part 3 runs shadowForPr on real git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runShadowSafely, shadowForPr, formatShadowLine, makeReaders, MAX_REVIEW_PAGES, SHADOW_DEADLINE_MS } from './approval-reuse-shadow-run.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const workflow = readFileSync(resolve(here, '..', '..', '.github', 'workflows', 't1-approval-guard.yml'), 'utf8').replace(/\r\n/g, '\n');
const APP = 'reviewer-app[bot]';

// ---- Part 1: the runner never rejects, whatever the work does ----
function collector() {
  const log = { warn: [], notice: [] };
  return { log, opts: { warn: (m) => log.warn.push(m), notice: (m) => log.notice.push(m) } };
}

test('the deadline is 60 s or less (TL condition 2)', () => {
  assert.ok(SHADOW_DEADLINE_MS <= 60_000);
});

test('THROW: the work throws -> status threw, a WARN, ONE countable refuse line carrying what was known, and no rejection', async () => {
  const { log, opts } = collector();
  const context = { prNumber: 12, headSha: 'h'.repeat(40), approvedSha: 'a'.repeat(40) };
  const r = await runShadowSafely(async () => { throw new Error('boom\nsecond line'); }, { timeoutMs: 1000, context, ...opts });
  assert.equal(r.status, 'threw');
  assert.equal(log.warn.length, 1);
  assert.match(log.warn[0], /crashed and was ignored \(boom\).*conclusion is unaffected/);
  assert.ok(!/pr=/.test(log.warn[0]), 'a warning must not look like a tally line');
  assert.equal(log.notice.length, 1);
  assert.equal(log.notice[0], `t/76 shadow: pr=12 A=${'a'.repeat(40)} H=${'h'.repeat(40)} baseA=none baseH=none verdict=refuse reason=error: boom`);
});

test('THROW (synchronous): a fn that throws before returning a promise is also contained', async () => {
  const { opts } = collector();
  const r = await runShadowSafely(() => { throw new Error('sync boom'); }, { timeoutMs: 1000, ...opts });
  assert.equal(r.status, 'threw');
});

test('HANG: the work never finishes -> status timeout after the deadline, a WARN, ONE refuse line with reason=timeout, and it returns', async () => {
  const { log, opts } = collector();
  const context = { prNumber: 13, headSha: 'h'.repeat(40) };
  const t0 = Date.now();
  const r = await runShadowSafely(() => new Promise(() => {}), { timeoutMs: 60, context, ...opts });
  assert.equal(r.status, 'timeout');
  assert.ok(Date.now() - t0 < 2000, 'must return promptly after the deadline');
  assert.match(log.warn[0], /did not finish within 60 ms/);
  assert.ok(!/pr=/.test(log.warn[0]));
  assert.equal(log.notice.length, 1);
  assert.equal(log.notice[0], `t/76 shadow: pr=13 A=none H=${'h'.repeat(40)} baseA=none baseH=none verdict=refuse reason=timeout`);
});

test('the deadline timer is cleared on every path (no 60 s timer left to keep the step alive)', async () => {
  const timers = () => process.getActiveResourcesInfo().filter((n) => n === 'Timeout').length;
  const before = timers();
  await runShadowSafely(async () => ({ line: null }), { timeoutMs: 60_000 });
  await runShadowSafely(async () => { throw new Error('x'); }, { timeoutMs: 60_000 });
  assert.equal(timers(), before, 'a 60 s timer must not outlive a finished run');
});

test('WOULD_REUSE: a would_reuse result is only a notice line, and the call resolves ok', async () => {
  const { log, opts } = collector();
  const line = formatShadowLine({ prNumber: 7, approvedSha: 'a'.repeat(40), headSha: 'b'.repeat(40), baseA: 'c'.repeat(40), baseH: 'd'.repeat(40), verdict: 'would_reuse', reason: 'ok' });
  const r = await runShadowSafely(async () => ({ line }), { timeoutMs: 1000, ...opts });
  assert.equal(r.status, 'ok');
  assert.deepEqual(log.notice, [line]);
  assert.equal(log.warn.length, 0);
});

test('a null line (no candidate, or a non-main PR) prints nothing', async () => {
  const { log, opts } = collector();
  const r = await runShadowSafely(async () => ({ line: null }), { timeoutMs: 1000, ...opts });
  assert.equal(r.status, 'ok');
  assert.equal(log.notice.length, 0);
  assert.equal(log.warn.length, 0);
});

test('the tally line carries PR, A, H, both bases, verdict and reason as key=value pairs (TL condition 4)', () => {
  const line = formatShadowLine({ prNumber: 5150, approvedSha: 'a1', headSha: 'b2', baseA: 'c3', baseH: 'd4', verdict: 'refuse', reason: 'a  reason\nwith newline' });
  assert.equal(line, 't/76 shadow: pr=5150 A=a1 H=b2 baseA=c3 baseH=d4 verdict=refuse reason=a reason with newline');
  assert.match(formatShadowLine({ prNumber: 1, verdict: 'refuse', reason: 'x' }), /A=none H=none baseA=none baseH=none/);
});

// ---- Part 2: the workflow step ----
function shadowStep() {
  const start = workflow.indexOf('      - name: "Shadow: approval reuse (t/76, report-only)"');
  assert.ok(start > 0, 'the shadow step must exist');
  const rest = workflow.slice(start + 10);
  const next = rest.search(/\n      (?:#[^\n]*\n)*      - name:/);
  return workflow.slice(start, next > 0 ? start + 10 + next : undefined);
}
function evaluateStep() {
  const start = workflow.indexOf('      - name: Evaluate T1 approval');
  // End at the shadow step's own comment block, which sits between the two steps.
  return workflow.slice(start, workflow.indexOf('      # t/76 step 2 (TL go'));
}

test('WORKFLOW: the shadow step is separate, after Evaluate, continue-on-error, and time-boxed to 2 minutes', () => {
  const step = shadowStep();
  assert.match(step, /\n        continue-on-error: true\n/);
  assert.match(step, /\n        timeout-minutes: 2\n/);
  assert.match(step, /\n        if: \$\{\{ !cancelled\(\) \}\}\n/);
  assert.ok(workflow.indexOf('Evaluate T1 approval') < workflow.indexOf('Shadow: approval reuse'));
});

test('WORKFLOW: the Evaluate step knows nothing about the shadow (it cannot read or depend on it)', () => {
  const ev = evaluateStep();
  assert.ok(ev.length > 1000, 'sanity: the Evaluate step was found');
  assert.ok(!/shadow|approval-reuse|t\/76/i.test(ev.replace(/\/\/.*$/gm, '')), 'Evaluate must not mention the shadow');
});

test('WORKFLOW: the shadow step writes nothing to GitHub and cannot fail the job', () => {
  const code = shadowStep().split('\n').filter((l) => !/^\s*(\/\/|#)/.test(l)).join('\n');
  assert.ok(!/setFailed/.test(code), 'no setFailed');
  assert.ok(!/postCheckRun|postVerdictComment/.test(code), 'no verdict writers');
  assert.ok(!/\.(create|update|delete|add|set|remove|dismiss|merge)[A-Za-z]*\(/.test(code.replace(/mkdtempSync|writeFileSync/g, '')), 'no REST write call');
  assert.ok(!/github\.rest\.(checks|issues)\./.test(code), 'no checks or issues API');
  assert.ok(!/method:\s*['"](POST|PUT|PATCH|DELETE)/i.test(code), 'no write request');
  assert.ok(!/gh\s+(pr|api)\s/.test(code), 'no gh CLI');
});

test('WORKFLOW: modules come from the BASE tip via git show, never the PR; the fetch is objects only', () => {
  const code = shadowStep();
  assert.match(code, /git fetch origin main/);
  assert.match(code, /git show \$\{tip\}:operations\/devops\/\$\{f\}/);
  assert.match(code, /'approval-reuse-shadow\.mjs', 'approval-reuse-shadow-run\.mjs'/);
  assert.match(code, /'--no-tags', '--depth=1', '--filter=blob:none', 'origin'/);
  assert.ok(!/git (checkout|switch|merge|rebase|pull)\b/.test(code), 'no checkout of PR files');
  assert.ok(!/pull_request\.head\.(ref|sha)\}?[^\n]*git show/.test(code), 'never git show the PR head');
});

test('WORKFLOW: ONE hard 60 s clock starts at the top of the step and caps every git and Octokit call (TL t/76#21 item 2)', () => {
  const code = shadowStep();
  assert.match(code, /const startedAt = Date\.now\(\);\n\s+const DEADLINE_MS = 60_000;/);
  assert.match(code, /const remaining = \(\) => Math\.max\(1, DEADLINE_MS - \(Date\.now\(\) - startedAt\)\);/);
  assert.match(code, /AbortSignal\.timeout\(remaining\(\)\)/);
  assert.match(code, /runShadowSafely\([\s\S]*timeoutMs: remaining\(\)/);
  // The clock starts BEFORE the main fetch, the git show calls and the import.
  assert.ok(code.indexOf('const startedAt') < code.indexOf('git fetch origin main'));
  assert.ok(code.indexOf('const startedAt') < code.indexOf('await import('));
  // Every execSync/spawnSync is capped by what is left of the clock.
  const syncCalls = [...code.matchAll(/(?:execSync|spawnSync)\([^\n]*\)/g)];
  assert.ok(syncCalls.length >= 4, `found ${syncCalls.length} sync calls`);
  for (const m of syncCalls) assert.match(m[0], /timeout: Math\.min\([^)]*remaining\(\)/, `uncapped: ${m[0].slice(0, 90)}`);
  // Every Octokit read goes through makeReaders, whose calls carry the abort signal and retries: 0 (tested below).
  assert.match(code, /const abortable = \(\) => \(\{ signal: AbortSignal\.timeout\(remaining\(\)\), retries: 0 \}\);/);
  assert.match(code, /makeReaders\(\{ github, owner, repo, abortable \}\)/);
  assert.ok(!/github\.(?:rest\.|paginate|request)/.test(code.replace(/makeReaders\(\{ github,/, '')), 'no direct Octokit call may bypass the readers');
  assert.ok(!/paginate/.test(code), 'github.paginate ignores the abort signal (live probe): not used');
});

test('WORKFLOW: the silent exits each print one line: base is <ref> (skip), and a catch line when the runner cannot load (TL t/76#21 item 1)', () => {
  const code = shadowStep();
  assert.match(code, /pr\.base\.ref !== 'main'\) return \{ line: formatShadowLine\(\{ prNumber, headSha: pr\.head\.sha, verdict: 'skip', reason: `base is \$\{pr\.base\.ref\}` \}\) \};/);
  assert.match(code, /core\.notice\(`t\/76 shadow: pr=\$\{prNumber\} A=none H=none baseA=none baseH=none verdict=refuse reason=error: \$\{why\}`\)/);
  assert.match(code, /return \{ line: result\.line \};/, 'the work always returns the runner\'s line');
  assert.match(code, /timeoutMs: remaining\(\), context: ctx/);
});

test('WORKFLOW: the step uses the SAME reviewer-App login as the Evaluate step (a drift would silently find no approvals)', () => {
  const re = /const REVIEWER_APP_LOGIN = '([^']+)';/;
  const ev = evaluateStep().match(re);
  const sh = shadowStep().match(re);
  assert.ok(ev && sh, 'both steps define REVIEWER_APP_LOGIN');
  assert.equal(sh[1], ev[1]);
});

// ---- Part 3: shadowForPr on real git ----
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 't76run-'));
  const run = (args, opts = {}) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', input: opts.input, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } });
  const must = (args) => { const r = run(args); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  must(['init', '-q', '-b', 'main']);
  const write = (f, t) => writeFileSync(join(dir, f), t);
  const commit = (m) => { must(['add', '-A']); must(['commit', '-q', '-m', m]); return must(['rev-parse', 'HEAD']); };
  return { dir, run, must, write, commit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const review = (id, state, commit, at) => ({ id, state, commit_id: commit, submitted_at: at, user: { login: APP } });

test('shadowForPr on real git: a clean rebase is would_reuse; a changed head refuses; no older approval is not a candidate', async () => {
  const r = makeRepo();
  try {
    r.write('notes.txt', 'one\ntwo\nthree\n');
    r.write('other.txt', 'x\n');
    const c0 = r.commit('c0');
    r.must(['checkout', '-q', '-b', 'pr']);
    r.write('notes.txt', 'one\ntwo\nthree\nA\n');
    const A = r.commit('A');
    r.must(['checkout', '-q', 'main']);
    r.write('other.txt', 'x\ny\n');
    const c1 = r.commit('c1');
    r.must(['checkout', '-q', '-b', 'rebased', c1]);
    r.must(['cherry-pick', A]);
    const H = r.must(['rev-parse', 'HEAD']);
    const bases = { [A]: c0, [H]: c1 };
    const common = {
      prNumber: 9, reviewerAppLogin: APP,
      getMergeBase: async (sha) => bases[sha],
      fetchObjects: async () => {},
      readDiff: async (b, h) => r.must(['diff', '--no-color', b, h]) + '\n',
      git: (args, o) => r.run(args, o),
    };
    const ok = await shadowForPr({ ...common, headSha: H, reviews: [review(1, 'APPROVED', A, '2026-01-02T00:00:00Z')] });
    assert.equal(ok.candidate, true);
    assert.equal(ok.verdict, 'would_reuse');
    assert.match(ok.line, new RegExp(`^t/76 shadow: pr=9 A=${A} H=${H} baseA=${c0} baseH=${c1} verdict=would_reuse`));

    r.write('notes.txt', 'one\ntwo\nthree\nA\nEVIL\n');
    const H2 = r.commit('H2: extra change');
    const bad = await shadowForPr({ ...common, headSha: H2, getMergeBase: async (sha) => (sha === A ? c0 : c1), reviews: [review(1, 'APPROVED', A, '2026-01-02T00:00:00Z')] });
    assert.equal(bad.verdict, 'refuse');
    assert.match(bad.line, /reason=the patch-ids differ, so the code changed/);

    const none = await shadowForPr({ ...common, headSha: H, reviews: [review(1, 'APPROVED', H, '2026-01-02T00:00:00Z')] });
    assert.equal(none.candidate, false, 'an approval already at the head is not a reuse candidate');
    const noApp = await shadowForPr({ ...common, headSha: H, reviews: [] });
    assert.equal(noApp.candidate, false);
    assert.match(noApp.line, /verdict=skip reason=not a candidate/);
  } finally { r.cleanup(); }
});

test('shadowForPr: a merge-base, fetch or diff read that fails is a refuse line, never a throw', async () => {
  const A = 'a'.repeat(40);
  const H = 'b'.repeat(40);
  const reviews = [review(1, 'APPROVED', A, '2026-01-02T00:00:00Z')];
  const base = { prNumber: 3, headSha: H, reviews, reviewerAppLogin: APP, getMergeBase: async () => 'c'.repeat(40), fetchObjects: async () => {}, readDiff: async () => 'diff --git a/x b/x\n', git: () => ({ status: 1, stdout: '', stderr: 'x' }) };
  const a = await shadowForPr({ ...base, getMergeBase: async () => { throw new Error('HTTP 502'); } });
  assert.equal(a.verdict, 'refuse');
  assert.match(a.line, /could not read the commits: HTTP 502/);
  const b = await shadowForPr({ ...base, fetchObjects: async () => { throw new Error('git fetch failed: nope'); } });
  assert.match(b.line, /could not read the commits: git fetch failed/);
  const c = await shadowForPr({ ...base, readDiff: async () => { throw new Error('HTTP 406 diff too large'); } });
  assert.match(c.line, /could not read a diff: HTTP 406/);
});

test('shadowForPr: the changed-head refusal names its reason, and a MOVED HUNK is refused at merge-tree even though the patch-ids match (TL t/76#21 item 3)', async () => {
  const r = makeRepo();
  try {
    const block = ['p1', 'p2', 'p3', 'S1', 'S2', 'S3', ''].join('\n');
    const withEvil = ['p1', 'p2', 'p3', 'EVIL', 'S1', 'S2', 'S3', ''].join('\n');
    r.write('dup.txt', block + 'x\n' + block);
    const c0 = r.commit('c0');
    r.must(['checkout', '-q', '-b', 'pr']);
    r.write('dup.txt', withEvil + 'x\n' + block);
    const A = r.commit('A: first block');
    r.must(['checkout', '-q', '-b', 'moved', c0]);
    r.write('dup.txt', block + 'x\n' + withEvil);
    const H = r.commit('H: second block');
    const common = {
      prNumber: 21, reviewerAppLogin: APP, headSha: H,
      reviews: [review(1, 'APPROVED', A, '2026-01-02T00:00:00Z')],
      getMergeBase: async () => c0,
      fetchObjects: async () => {},
      readDiff: async (b, h) => r.must(['diff', '--no-color', b, h]) + '\n',
      git: (args, o) => r.run(args, o),
    };
    // Precondition: the two diffs have the SAME --verbatim patch-id, so the pre-filter passes.
    const idOf = (b, h) => r.run(['patch-id', '--verbatim'], { input: r.must(['diff', '--no-color', b, h]) + '\n' }).stdout.split(/\s+/)[0];
    assert.equal(idOf(c0, A), idOf(c0, H), 'precondition: the patch-ids collide');
    const moved = await shadowForPr(common);
    assert.equal(moved.verdict, 'refuse');
    assert.match(moved.line, /verdict=refuse reason=the re-applied tree differs from the head tree/, 'refused AT merge-tree, not at the pre-filter');
    assert.doesNotMatch(moved.line, /patch-ids differ/);

    // A changed head: the line says WHY (the patch-ids differ), so an error cannot pass for it.
    r.must(['checkout', '-q', 'pr']);
    r.write('dup.txt', withEvil + 'x\n' + block + 'EXTRA\n');
    const H2 = r.commit('H2: A plus an extra line');
    const changed = await shadowForPr({ ...common, headSha: H2 });
    assert.equal(changed.verdict, 'refuse');
    assert.match(changed.line, /verdict=refuse reason=the patch-ids differ, so the code changed/);
  } finally { r.cleanup(); }
});

test('shadowForPr: no older approval prints a SKIP line (not a candidate), so the tally can tell "not applicable" from "never ran"', async () => {
  const H = 'b'.repeat(40);
  const res = await shadowForPr({ prNumber: 30, headSha: H, reviews: [], reviewerAppLogin: APP, getMergeBase: async () => { throw new Error('must not be called'); }, fetchObjects: async () => {}, readDiff: async () => '', git: () => ({ status: 1 }) });
  assert.equal(res.candidate, false);
  assert.equal(res.verdict, 'skip');
  assert.equal(res.line, `t/76 shadow: pr=30 A=none H=${H} baseA=none baseH=none verdict=skip reason=not a candidate: no reviewer-App review on this PR`);
  const ctx = {};
  await shadowForPr({ prNumber: 31, headSha: H, reviews: [review(1, 'APPROVED', 'a'.repeat(40), '2026-01-02T00:00:00Z')], reviewerAppLogin: APP, getMergeBase: async () => { throw new Error('HTTP 504'); }, fetchObjects: async () => {}, readDiff: async () => '', git: () => ({ status: 1 }), ctx });
  assert.deepEqual({ pr: ctx.prNumber, A: ctx.approvedSha }, { pr: 31, A: 'a'.repeat(40) }, 'ctx carries what is known, for a timeout or crash line');
});

// ---- Part 4: makeReaders against a fake Octokit that records every call's options ----
function fakeGithub({ reviewPages = [[]] } = {}) {
  const calls = [];
  const rec = (name, args, result) => { calls.push({ name, args }); return result; };
  return {
    calls,
    rest: {
      pulls: {
        get: async (a) => rec('pulls.get', a, { data: { head: { sha: 'h' }, base: { ref: 'main' } } }),
        listReviews: async (a) => rec('pulls.listReviews', a, { data: reviewPages[a.page - 1] ?? [] }),
      },
      repos: { compareCommitsWithBasehead: async (a) => rec('compare', a, { data: { merge_base_commit: { sha: 'mb' } } }) },
    },
    request: async (route, a) => rec('request', { route, ...a }, { data: ['diff --git a/x b/x', ''].join('\n') }),
  };
}
const abortable = () => ({ signal: AbortSignal.timeout(5000), retries: 0 });

test('makeReaders: EVERY call carries request.signal (an AbortSignal) and retries: 0 (live probe: a 0.4 s abort took 14.4 s under plugin-retry without it)', async () => {
  const gh = fakeGithub();
  const r = makeReaders({ github: gh, owner: 'o', repo: 'r', abortable });
  await r.getPull(7);
  await r.listReviews(7);
  assert.equal(await r.getMergeBase('abc'), 'mb');
  assert.match(await r.readDiff('b', 'h'), /^diff --git/);
  assert.deepEqual(gh.calls.map((c) => c.name), ['pulls.get', 'pulls.listReviews', 'compare', 'request']);
  for (const c of gh.calls) {
    assert.ok(c.args.request?.signal instanceof AbortSignal, `${c.name} must carry an AbortSignal`);
    assert.equal(c.args.request.retries, 0, `${c.name} must disable plugin-retry`);
  }
  assert.equal(gh.calls[3].args.mediaType.format, 'diff');
  assert.match(gh.calls[2].args.basehead, /^main\.\.\.abc$/);
});

test('makeReaders.listReviews: pages explicitly (github.paginate ignores the signal), stops on a short page, refuses an endless list', async () => {
  const page = (n, len) => Array.from({ length: len }, (_, i) => ({ id: `${n}-${i}` }));
  const a = fakeGithub({ reviewPages: [page(1, 100), page(2, 20)] });
  assert.equal((await makeReaders({ github: a, owner: 'o', repo: 'r', abortable }).listReviews(1)).length, 120);
  assert.deepEqual(a.calls.map((c) => c.args.page), [1, 2]);
  const exact = fakeGithub({ reviewPages: [page(1, 100)] });
  assert.equal((await makeReaders({ github: exact, owner: 'o', repo: 'r', abortable }).listReviews(1)).length, 100);
  assert.deepEqual(exact.calls.map((c) => c.args.page), [1, 2], 'a full page is followed by one more read');
  const endless = fakeGithub({ reviewPages: Array.from({ length: MAX_REVIEW_PAGES }, (_, i) => page(i + 1, 100)) });
  await assert.rejects(() => makeReaders({ github: endless, owner: 'o', repo: 'r', abortable }).listReviews(1), /more than 1000 reviews/);
});

test('makeReaders: a failing read rejects (so shadowForPr or runShadowSafely turns it into a countable line)', async () => {
  const gh = fakeGithub();
  gh.rest.pulls.get = async () => { throw new Error('HTTP 502'); };
  await assert.rejects(() => makeReaders({ github: gh, owner: 'o', repo: 'r', abortable }).getPull(1), /HTTP 502/);
});
