// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Run: node --test operations/devops/approval-reuse-shadow.test.mjs
// Real git in a temp repo (no mocks of git): each case builds the commits it needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  approvalReuseVerdict, pickReusableApproval, countDiffFiles, verbatimPatchId, REUSE, REFUSE,
} from './approval-reuse-shadow.mjs';

const APP = 'reviewer-app[bot]';

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 't76-'));
  const run = (args, opts = {}) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', input: opts.input, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } });
  const must = (args) => { const r = run(args); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  must(['init', '-q', '-b', 'main']);
  const write = (file, text) => writeFileSync(join(dir, file), text);
  const commit = (msg) => { must(['add', '-A']); must(['commit', '-q', '-m', msg]); return must(['rev-parse', 'HEAD']); };
  return { dir, run, must, write, commit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const review = (id, state, commit, at, login = APP) => ({ id, state, commit_id: commit, submitted_at: at, user: { login } });
const readDiffOf = (repo) => (base, head) => repo.must(['diff', '--no-color', base, head]) + '\n';
const verdictFor = (repo, { A, H, baseA, baseH, reviews, extra = {} }) => approvalReuseVerdict({
  reviews: reviews ?? [review(1, 'APPROVED', A, '2026-01-02T00:00:00Z')],
  reviewerAppLogin: APP, headSha: H, baseA, baseH,
  readDiff: readDiffOf(repo), git: (args, o) => repo.run(args, o), ...extra,
});

const WORKFLOW = [
  'jobs:', '  prod:', '    steps:', '      - run: build', '      - run: test', '  staging:', '    steps:', '      - run: build', '      - run: test', '',
].join('\n');

// Two blocks with identical 3-line context on both sides of the insertion point (SO t/76#3), so a
// hunk added to either block has the same --verbatim patch-id.
const DUP_BLOCK = ['p1', 'p2', 'p3', 'S1', 'S2', 'S3', ''].join('\n');

// base c0: workflow + notes + dup. A = branch change. main then advances (c1 touches notes only).
function scenario(repo) {
  repo.write('wf.yml', WORKFLOW);
  repo.write('notes.txt', 'one\ntwo\nthree\n');
  repo.write('dup.txt', DUP_BLOCK + 'x\n' + DUP_BLOCK);
  const c0 = repo.commit('c0');
  return c0;
}

test('WOULD REUSE: a clean rebase onto a main that moved elsewhere (same change, new base)', () => {
  const r = makeRepo();
  try {
    const c0 = scenario(r);
    r.must(['checkout', '-q', '-b', 'pr']);
    r.write('wf.yml', WORKFLOW.replace('      - run: build\n      - run: test\n  staging', '      - run: build\n      - run: test\n      - run: lint\n  staging'));
    const A = r.commit('A: add lint to prod');
    r.must(['checkout', '-q', 'main']);
    r.write('notes.txt', 'one\ntwo\nthree\nfour\n');
    const c1 = r.commit('c1: unrelated');
    r.must(['checkout', '-q', '-b', 'rebased', c1]);
    r.must(['cherry-pick', A]);
    const H = r.must(['rev-parse', 'HEAD']);
    const v = verdictFor(r, { A, H, baseA: c0, baseH: c1 });
    assert.equal(v.verdict, REUSE, v.reason);
    assert.equal(v.approvedSha, A);
  } finally { r.cleanup(); }
});

test('REFUSE: the head carries an extra change beyond the approved one', () => {
  const r = makeRepo();
  try {
    const c0 = scenario(r);
    r.must(['checkout', '-q', '-b', 'pr']);
    r.write('notes.txt', 'one\ntwo\nthree\nA\n');
    const A = r.commit('A');
    r.must(['checkout', '-q', 'main']);
    r.write('wf.yml', WORKFLOW + '# main moved\n');
    const c1 = r.commit('c1');
    r.must(['checkout', '-q', '-b', 'rebased', c1]);
    r.must(['cherry-pick', A]);
    r.write('notes.txt', 'one\ntwo\nthree\nA\nEVIL\n');
    const H = r.commit('H: extra');
    const v = verdictFor(r, { A, H, baseA: c0, baseH: c1 });
    assert.equal(v.verdict, REFUSE);
    assert.match(v.reason, /patch-ids differ/);
  } finally { r.cleanup(); }
});

test('REFUSE (moved hunk, both arms): equal patch-ids, but the change landed in the other identical block', () => {
  const r = makeRepo();
  try {
    const c0 = scenario(r);
    // A adds EVIL in the first block; H adds the same line in the second. Same base, same context.
    const block = DUP_BLOCK;
    const withEvil = ['p1', 'p2', 'p3', 'EVIL', 'S1', 'S2', 'S3', ''].join('\n');
    r.must(['checkout', '-q', '-b', 'pr']);
    r.write('dup.txt', withEvil + 'x\n' + block);
    const A = r.commit('A: first block');
    r.must(['checkout', '-q', '-b', 'moved', c0]);
    r.write('dup.txt', block + 'x\n' + withEvil);
    const H = r.commit('H: second block');
    // Arm 1: the pre-filter alone is fooled (this is why it is only a pre-filter).
    const dA = readDiffOf(r)(c0, A); const dH = readDiffOf(r)(c0, H);
    const git = (a, o) => r.run(a, o);
    assert.equal(verbatimPatchId(dA, git), verbatimPatchId(dH, git), 'precondition: --verbatim collides on a moved hunk');
    // Arm 2: the re-apply proof refuses it.
    const v = verdictFor(r, { A, H, baseA: c0, baseH: c0 });
    assert.equal(v.verdict, REFUSE);
    assert.equal(v.patchIdMatch, true);
    assert.match(v.reason, /re-applied tree differs/);
  } finally { r.cleanup(); }
});

test('REFUSE: re-applying onto the new base conflicts', () => {
  const r = makeRepo();
  try {
    const c0 = scenario(r);
    r.must(['checkout', '-q', '-b', 'pr']);
    r.write('notes.txt', 'one\nTWO-A\nthree\n');
    const A = r.commit('A');
    r.must(['checkout', '-q', 'main']);
    r.write('notes.txt', 'one\nTWO-MAIN\nthree\n');
    const c1 = r.commit('c1 touches the same line');
    r.must(['checkout', '-q', '-b', 'resolved', c1]);
    r.write('notes.txt', 'one\nTWO-A\nthree\n');
    const H = r.commit('H: resolved to A');
    const v = verdictFor(r, { A, H, baseA: c0, baseH: c1 });
    assert.equal(v.verdict, REFUSE);
    assert.match(v.reason, /conflicts|patch-ids differ/);
  } finally { r.cleanup(); }
});

test('REFUSE: approval already at the head (nothing to reuse)', () => {
  const r = makeRepo();
  try {
    const c0 = scenario(r);
    r.write('notes.txt', 'x\n');
    const A = r.commit('A');
    const v = verdictFor(r, { A, H: A, baseA: c0, baseH: c0 });
    assert.equal(v.verdict, REFUSE);
    assert.match(v.reason, /already at the head/);
  } finally { r.cleanup(); }
});

test('pickReusableApproval: dismissed, comment-only, changes-requested, later changes-requested, another login, none', () => {
  const H = 'h'.repeat(40);
  const A = 'a'.repeat(40);
  const pick = (reviews) => pickReusableApproval({ reviews, reviewerAppLogin: APP, headSha: H });
  assert.match(pick([]).refusal, /no reviewer-App review/);
  assert.match(pick([review(1, 'DISMISSED', A, '2026-01-01T00:00:00Z')]).refusal, /no APPROVED/);
  assert.match(pick([review(1, 'COMMENTED', A, '2026-01-01T00:00:00Z')]).refusal, /no APPROVED/);
  assert.match(pick([review(1, 'APPROVED', A, '2026-01-01T00:00:00Z'), review(2, 'CHANGES_REQUESTED', A, '2026-01-02T00:00:00Z')]).refusal, /requests changes/);
  assert.match(pick([review(1, 'APPROVED', A, '2026-01-01T00:00:00Z', 'someone-else')]).refusal, /no reviewer-App review/);
  assert.match(pick([review(1, 'APPROVED', null, '2026-01-01T00:00:00Z')]).refusal, /no commit id/);
  assert.equal(pick([review(1, 'APPROVED', A, '2026-01-01T00:00:00Z')]).review.commit_id, A);
  // An older changes-requested that the app later approved over does not block.
  assert.equal(pick([review(1, 'CHANGES_REQUESTED', A, '2026-01-01T00:00:00Z'), review(2, 'APPROVED', A, '2026-01-02T00:00:00Z')]).review.id, 2);
});

test('FAIL CLOSED: a diff read that throws, an empty diff, and a truncated file count all refuse', () => {
  const r = makeRepo();
  try {
    const c0 = scenario(r);
    r.write('notes.txt', 'x\n');
    const A = r.commit('A');
    r.write('notes.txt', 'y\n');
    const H = r.commit('H');
    const base = { A, H, baseA: c0, baseH: c0 };
    const throwing = verdictFor(r, { ...base, extra: { readDiff: () => { throw new Error('HTTP 503'); } } });
    assert.equal(throwing.verdict, REFUSE);
    assert.match(throwing.reason, /could not evaluate: HTTP 503/);
    const empty = verdictFor(r, { ...base, extra: { readDiff: () => '' } });
    assert.match(empty.reason, /empty/);
    const truncated = verdictFor(r, { ...base, extra: { expectedFilesA: 5 } });
    assert.match(truncated.reason, /truncated/);
  } finally { r.cleanup(); }
});

test('FAIL CLOSED: an unreadable commit (never fetched) and malformed shas refuse', () => {
  const r = makeRepo();
  try {
    const c0 = scenario(r);
    r.write('notes.txt', 'x\n');
    const A = r.commit('A');
    const ghost = 'f'.repeat(40);
    const v = verdictFor(r, { A, H: ghost, baseA: c0, baseH: c0, extra: { readDiff: readDiffOf(r) } });
    assert.equal(v.verdict, REFUSE);
    const bad = verdictFor(r, { A, H: A + 'x', baseA: c0, baseH: c0 });
    assert.equal(bad.verdict, REFUSE);
    const noBase = approvalReuseVerdict({ reviews: [review(1, 'APPROVED', A, '2026-01-02T00:00:00Z')], reviewerAppLogin: APP, headSha: ghost, baseA: undefined, baseH: c0, readDiff: readDiffOf(r), git: (a, o) => r.run(a, o) });
    assert.match(noBase.reason, /baseA/);
  } finally { r.cleanup(); }
});

test('SO condition 3: the file-count check catches a diff cut short; countDiffFiles counts file headers', () => {
  const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-a\n+b\n';
  assert.equal(countDiffFiles(diff), 2);
  assert.equal(countDiffFiles(''), 0);
  assert.equal(countDiffFiles(undefined), 0);
});

test('shadow only: the module has no write path (no push, no review, no label, no fetch)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./approval-reuse-shadow.mjs', import.meta.url), 'utf8');
  for (const bad of ['push', 'fetch', 'gh ', 'POST', 'createReview', 'addLabels']) {
    assert.ok(!new RegExp(`['"\`]${bad}`).test(src.replace(/\/\/.*$/gm, '')), `must not reference ${bad}`);
  }
});
