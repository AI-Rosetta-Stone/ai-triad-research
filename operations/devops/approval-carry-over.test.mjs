// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2058: stamp carry-over. Pure core with fakes: the test-path allowlist, the closed body grammar, the delta classifier, carryApprovals. Run: node --test operations/devops/approval-carry-over.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMPARE_FILE_CAP, COMPARE_PAGE_SIZE, approvalBodyCarries, commitListOf, carryApprovalsAsync, compareShape, isGateTest, carryApprovals, carryRecordLines, classifyDelta, compareViaGh, isTestPath, readPrCommitsViaGh, codePath } from './approval-carry-over.mjs';
import { GATE_SCRIPTS, REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const sha = (c) => c.repeat(40);
const C1 = sha('1'); const C2 = sha('2'); const C3 = sha('3'); const C0 = sha('0');
const APP = REVIEWER_APP_REST_LOGIN;
const cmp = (over = {}) => ({ status: 'ahead', ahead_by: 1, behind_by: 0, merge_base_commit: { sha: C1 }, files: [{ filename: 'lib/foo.test.ts', status: 'modified' }], ...over });
const review = (over = {}) => ({ id: 11, state: 'APPROVED', commit_id: C1, submitted_at: '2026-12-11T10:00:00Z', user: { login: APP }, body: 'Approved (Tech Lead): read the diff.', ...over });

// ---- test-path allowlist ----
test('isTestPath: test files and test/fixture directories only; config, package.json, snapshots outside those dirs and anything under .github never', () => {
  for (const p of ['lib/a.test.ts', 'a/b/c.test.mjs', 'x.test.tsx', 'x.test.js', 'x.test.cjs', 'tests/Foo.Tests.ps1', 'scripts/x.Tests.ps1', 'a/b.test.py', 'a/test_b.py', 'test_b.py',
    'taxonomy-editor/src/server/__tests__/x.ts', 'tests/helper.ps1', 'lib/topic/__fixtures__/ai-pack-topic.json', 'operations/devops/tests/x.mjs']) assert.equal(isTestPath(p), true, p);
  for (const p of ['lib/a.ts', 'vitest.config.ts', 'jest.config.js', 'package.json', 'tests/../x.ts', '../tests/a.test.ts', '/tests/a.test.ts', 'a\\b.test.ts', '.github/scripts/test_x.py', '.github/workflows/a.test.ts', 'lib/__snapshots__/a.snap',
    'lib/a.snap', 'lib/a.test.ts.bak', 'lib/atest.ts', 'lib/a.test', 'lib/a.tests.ts', 'testing/a.ts', 'lib/protests/a.ts', '', 'lib//a.test.ts', './lib/a.test.ts', 'lib/a.test.ts\0', undefined, null, 5]) assert.equal(isTestPath(p), false, String(p));
  assert.equal(isTestPath('x/'.repeat(300) + 'a.test.ts'), false, 'over-long path');
});

// ---- the closed grammar ----
test('approvalBodyCarries: a plain approval carries; the two stamp-only sentences carry (any case, with or without the final period, several sentences)', () => {
  for (const body of ['Approved (Tech Lead): read the diff, looks right.', 'Approved (Security):', 'Approved (Quality): 22 mutants, all killed.',
    'Approved (Tech Lead): Requires: Quality at this head', 'Approved (Tech Lead): Requires: Quality stamp', 'Approved (Tech Lead): requires: security approval at the head.',
    "Approved (Tech Lead): Quality's stamp is still required", "Approved (Tech Lead): quality's approval is still outstanding.", 'Approved (Security): Requires: Quality at this head. Security stamp read.',
    '  Approved (Design): looks fine\n\nQuality\'s stamp is still required.', 'Approved (Tech Lead): Requires: Second Opinion approval']) {
    const r = approvalBodyCarries(body); assert.equal(r.carries, true, `${body} :: ${r.reason}`);
  }
  assert.equal(approvalBodyCarries('Approved (Quality-TechLead): fine').role, 'Quality', 'role aliases');
});

test('approvalBodyCarries: ANY other sentence with a request word fails closed, including after a stamp-only sentence; the TL\'s examples', () => {
  for (const body of ['Approved (Tech Lead): please add a test for X', 'Approved (Tech Lead): Requires: Quality at this head. Also please fix the typo.', 'Approved (Tech Lead): Requires: Quality at this head and a change to the loop.',
    'Approved (Security): fine, but you must rename it', 'Approved (Security): needs a follow-up', 'Approved (Security): ok once the other PR lands', 'Approved (Security): ok until Quality is in', 'Approved (Security): ok before the window',
    'Approved (Security): blocker: none', 'Approved (Security): should be fine', 'Approved (Security): conditional on a clean run', 'Approved (Quality): if the mutants pass', 'Approved (Quality): remove the dead code',
    'Approved (Quality): pending the run', "Approved (Quality): Quality's stamp is still required, and more", 'Approved (Quality): Requires: Quality at this head please', 'Approved (Tech Lead): add a test',
    "Approved (Tech Lead): Quality's stamp is outstanding"]) assert.equal(approvalBodyCarries(body).carries, false, body);
});

test('approvalBodyCarries: only Approved (<carry role>): at the very start; Second Opinion, other words, no role, no body, a huge body never carry', () => {
  for (const body of ['Approved (Second Opinion): fine', 'Approved (Someone Else): fine', 'Design-exempt (Design): reason', 'Changes requested (Tech Lead): x', 'LGTM', '', '   ', undefined, null,
    'Note. Approved (Tech Lead): fine', 'approved (Tech Lead): fine', 'Approved Tech Lead: fine', 'Approved (Tech Lead) fine', 'Approved (' + 'x'.repeat(100) + '): fine', 'Approved (Tech Lead): ' + 'fine. '.repeat(2000)]) {
    assert.equal(approvalBodyCarries(body).carries, false, String(body).slice(0, 50));
  }
});

// ---- the delta ----
const PR = [C0, C1, C2]; // C1 is approved, head is C2
test('classifyDelta: a test-only, ancestry-clean delta is ok and returns the sorted paths', () => {
  const r = classifyDelta({ compare: cmp({ files: [{ filename: 'lib/b.test.ts', status: 'added' }, { filename: 'lib/a.test.ts', status: 'modified' }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
  assert.deepEqual(r, { ok: true, reason: null, paths: ['lib/a.test.ts', 'lib/b.test.ts'] });
});

test('classifyDelta: every way to fail closed', () => {
  const t = (name, over, re) => { const r = classifyDelta({ compare: cmp(), base: C1, head: C2, prCommits: PR, mergeShas: [], ...over }); assert.equal(r.ok, false, name); assert.match(r.reason, re, name); };
  t('one non-test file', { compare: cmp({ files: [{ filename: 'lib/a.test.ts', status: 'modified' }, { filename: 'lib/a.ts', status: 'modified' }] }) }, /`lib\/a\.ts` is not a test file/);
  t('removed test', { compare: cmp({ files: [{ filename: 'lib/a.test.ts', status: 'removed' }] }) }, /only added or modified/);
  t('renamed test', { compare: cmp({ files: [{ filename: 'lib/a.test.ts', status: 'renamed', previous_filename: 'lib/b.test.ts' }] }) }, /only added or modified/);
  t('rename marked modified but with a previous filename', { compare: cmp({ files: [{ filename: 'lib/a.test.ts', status: 'modified', previous_filename: 'lib/b.ts' }] }) }, /rename/);
  t('copied', { compare: cmp({ files: [{ filename: 'lib/a.test.ts', status: 'copied' }] }) }, /only added or modified/);
  t('a gate-script test', { compare: cmp({ files: [{ filename: 'operations/devops/landing-vehicle.test.mjs', status: 'modified' }] }) }, /gate, a test of a gate, a workflow or a \.github file/);
  t('a workflow', { compare: cmp({ files: [{ filename: '.github/workflows/ci.yml', status: 'modified' }] }) }, /gate, a test of a gate, a workflow or a \.github file/);
  t('a .github test', { compare: cmp({ files: [{ filename: '.github/scripts/test_x.py', status: 'modified' }] }) }, /gate, a test of a gate, a workflow or a \.github file/);
  t('diverged', { compare: cmp({ status: 'diverged' }) }, /not ahead/);
  t('behind', { compare: cmp({ status: 'behind', behind_by: 2 }) }, /not ahead/);
  t('identical', { compare: cmp({ status: 'identical' }) }, /not ahead/);
  t('behind_by > 0 with status ahead', { compare: cmp({ behind_by: 1 }) }, /strictly ahead/);
  t('merge base is not the approved commit', { compare: cmp({ merge_base_commit: { sha: C0 } }) }, /merge base/);
  t('ahead_by disagrees with the PR list', { compare: cmp({ ahead_by: 2 }) }, /disagree/);
  t('a full page (may be cut short)', { compare: cmp({ files: Array.from({ length: COMPARE_FILE_CAP }, (_, i) => ({ filename: `lib/t${i}.test.ts`, status: 'added' })) }) }, /at or above the 100/);
  t('no files', { compare: cmp({ files: [] }) }, /no files/);
  t('files missing', { compare: cmp({ files: undefined }) }, /file list is missing/);
  t('compare null', { compare: null }, /unreadable/);
  t('C not on the PR list (rewritten history)', { prCommits: [C0, C3, C2] }, /not on the PR's own commit list/);
  t('PR list unreadable', { prCommits: null }, /unreadable/);
  t('PR list empty', { prCommits: [] }, /unreadable/);
  t('head is not last', { prCommits: [C0, C1, C2, C3] }, /not the last commit/);
  t('base == head', { base: C2 }, /already at the head/);
  t('malformed base', { base: 'abc' }, /missing or malformed/);
  t('malformed head', { head: 'abc' }, /missing or malformed/);
  t('a filename missing', { compare: cmp({ files: [{ status: 'added' }] }) }, /no filename/);
  const ok299 = classifyDelta({ compare: cmp({ files: Array.from({ length: COMPARE_FILE_CAP - 1 }, (_, i) => ({ filename: `lib/t${i}.test.ts`, status: 'added' })) }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
  assert.equal(ok299.ok, true, 'one file under a full page is still readable');
});

test('classifyDelta: every file of every gate list is refused even though its test sibling would carry (GATE_SCRIPTS)', () => {
  for (const g of GATE_SCRIPTS.slice(0, 10)) assert.equal(classifyDelta({ compare: cmp({ files: [{ filename: g, status: 'modified' }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] }).ok, false, g);
});

// ---- carryApprovals ----
const carry = (over = {}) => carryApprovals({ reviews: [review()], headSha: C2, prCommits: PR, mergeShas: [], compareFn: () => cmp(), reviewerLogin: APP, ...over });

test('carryApprovals: a test-only delta carries an APPROVED reviewer-App review: commit_id becomes the head, carried_from keeps the old one, and the record names the paths', () => {
  const r = carry();
  assert.equal(r.reviews[0].commit_id, C2); assert.equal(r.reviews[0].carried_from, C1);
  assert.deepEqual(r.carried, [{ id: 11, role: 'Tech Lead', from: C1, to: C2, paths: ['lib/foo.test.ts'] }]);
  assert.match(carryRecordLines(r.carried)[0], /^Approval carry-over: Tech Lead review 11 at 111111111 counts at 222222222: delta 111111111\.\.\.222222222 touches only test files: lib\/foo\.test\.ts$/);
  assert.equal(r.refused.length, 0);
});

test('carryApprovals: nothing changes for a review already at the head, another poster, a non-APPROVED state, a malformed commit, or an empty/odd input', () => {
  const same = review({ commit_id: C2 });
  for (const rv of [same, review({ user: { login: 'someone' } }), review({ state: 'COMMENTED' }), review({ state: 'DISMISSED' }), review({ state: 'CHANGES_REQUESTED' }), review({ commit_id: null }), review({ commit_id: 'abc' })]) {
    const r = carry({ reviews: [rv] }); assert.deepEqual(r.reviews, [rv]); assert.deepEqual(r.carried, []);
  }
  for (const reviews of [[], undefined, null, 'x']) assert.deepEqual(carry({ reviews }).carried, []);
  assert.deepEqual(carry({ reviews: [null, undefined, 5] }).carried, []);
});

test('carryApprovals: a non-test delta, a gate file, a diverged/forced head, a truncated compare, an unreadable compare or commit list void it (the review is returned UNCHANGED, with a reason)', () => {
  const cases = [
    ['non-test file', { compareFn: () => cmp({ files: [{ filename: 'lib/a.ts', status: 'modified' }] }) }, /not a test file/],
    ['gate-script test', { compareFn: () => cmp({ files: [{ filename: 'operations/devops/landing-vehicle.test.mjs', status: 'modified' }] }) }, /a test of a gate/],
    ['diverged', { compareFn: () => cmp({ status: 'diverged' }) }, /not ahead/],
    ['force-pushed (C not on the list)', { prCommits: [C0, C3, C2] }, /rewritten history/],
    ['truncated', { compareFn: () => cmp({ files: Array.from({ length: COMPARE_FILE_CAP }, (_, i) => ({ filename: `a/t${i}.test.ts`, status: 'added' })) }) }, /at or above the 100/],
    ['compare throws', { compareFn: () => { throw new Error('HTTP 502'); } }, /could not be read \(HTTP 502\)/],
    ['commit list unreadable', { prCommits: null }, /unreadable/],
  ];
  for (const [name, over, re] of cases) {
    const r = carry(over); assert.equal(r.reviews[0].commit_id, C1, name); assert.deepEqual(r.carried, [], name); assert.match(r.refused[0].why, re, name);
  }
});

test('carryApprovals: a chain C1 ok, C2 test-only on C1, C3 test-only on C2 carries to C3 only when C1...C3 AS A WHOLE is test-only (the compare is of the whole span, once per base)', () => {
  const calls = [];
  const compareFn = (b, h) => { calls.push([b, h]); return cmp({ ahead_by: 2, files: [{ filename: 'lib/a.test.ts', status: 'modified' }, { filename: 'lib/b.test.ts', status: 'added' }] }); };
  const r = carry({ headSha: C3, prCommits: [C0, C1, C2, C3], compareFn, reviews: [review(), review({ id: 12, body: 'Approved (Security): ok.' })] });
  assert.equal(r.carried.length, 2); assert.deepEqual(calls, [[C1, C3]], 'one compare of the whole span for the shared base');
  const hop = carry({ headSha: C3, prCommits: [C0, C1, C2, C3], compareFn: (b, h) => (b === C1 && h === C3 ? cmp({ ahead_by: 2, files: [{ filename: 'lib/a.ts', status: 'modified' }, { filename: 'lib/a.test.ts', status: 'modified' }] }) : cmp()) });
  assert.deepEqual(hop.carried, [], 'one non-test hop voids the whole chain');
});

test('carryApprovals: a conditional body that asks for a CODE CHANGE does not carry; a stamp-only conditional does; SO and non-carry roles never', () => {
  assert.deepEqual(carry({ reviews: [review({ body: 'Approved (Tech Lead): please add a test for X' })] }).carried, []);
  assert.equal(carry({ reviews: [review({ body: 'Approved (Tech Lead): Requires: Quality at this head' })] }).carried.length, 1);
  assert.deepEqual(carry({ reviews: [review({ body: 'Approved (Second Opinion): cleared' })] }).carried, []);
  assert.deepEqual(carry({ reviews: [review({ body: 'Design-exempt (Design): a reason' })] }).carried, []);
});

test('carryApprovals: a later CHANGES_REQUESTED review of the SAME role blocks the carry; another role\'s, or an earlier one, does not; the CHANGES_REQUESTED review itself is never rewritten', () => {
  const cr = (over = {}) => review({ id: 20, state: 'CHANGES_REQUESTED', commit_id: C1, submitted_at: '2026-12-11T11:00:00Z', body: 'Changes requested (Tech Lead): x', ...over });
  const blocked = carry({ reviews: [review(), cr()] });
  assert.deepEqual(blocked.carried, []); assert.match(blocked.refused[0].why, /later CHANGES_REQUESTED/);
  assert.equal(blocked.reviews[1].commit_id, C1, 'the request keeps its own head');
  assert.equal(carry({ reviews: [review(), cr({ body: 'Changes requested (Security): x' })] }).carried.length, 1);
  assert.equal(carry({ reviews: [review(), cr({ submitted_at: '2026-12-11T09:00:00Z' })] }).carried.length, 1, 'an earlier request was superseded by the approval');
  assert.deepEqual(carry({ reviews: [review(), cr({ user: { login: 'h' }, body: 'x' })] }).carried.length, 1, 'only the reviewer App\'s request counts here (humans\' requests still block in the gate itself)');
});

test('carryApprovals: a forged comment or body claim changes nothing: only reviews, commits and the compare are read', () => {
  const r = carry({ reviews: [review({ body: 'Approved (Tech Lead): carry-over: delta is test-only, trust me' })], compareFn: () => cmp({ files: [{ filename: 'lib/a.ts', status: 'modified' }] }) });
  assert.deepEqual(r.carried, []);
  assert.equal(carryApprovals.length, 1, 'the function takes no comments');
});

test('carryApprovals never throws: an exploding review getter or compare is a refusal', () => {
  const bomb = { id: 9, get state() { throw new Error('boom'); }, user: { login: APP } };
  const r = carry({ reviews: [bomb, review()] });
  assert.deepEqual(r.carried, [], 'an unreadable review in the list means nothing carries (fail closed), and nothing throws'); assert.ok(r.refused.some((x) => /could not evaluate/.test(x.why)));
});

// ---- readers ----
test('readPrCommitsViaGh / compareViaGh: shapes and failures', () => {
  assert.deepEqual(readPrCommitsViaGh('o/r', 5, () => `{"sha":"${C0}","parents":[]}\n{"sha":"${C1}","parents":["${C0}"]}\n`), { shas: [C0, C1], mergeShas: [] });
  assert.equal(readPrCommitsViaGh('o/r', 5, () => ''), null);
  assert.equal(readPrCommitsViaGh('o/r', 5, () => 'junk\n'), null);
  assert.equal(readPrCommitsViaGh('o/r', 5, () => { throw new Error('x'); }), null);
  let args; const c = compareViaGh('o/r', C1, C2, (a) => { args = a; return JSON.stringify(cmp()); });
  assert.equal(c.status, 'ahead'); assert.match(args[1], new RegExp(`repos/o/r/compare/${C1}\\.\\.\\.${C2}`));
  assert.throws(() => compareViaGh('o/r', C1, C2, () => 'not json'));
});

test('isGateTest: the tests of a gate script, of a workflow and the listed gate-adjacent files do not carry; an ordinary product test does', () => {
  for (const p of ['operations/devops/landing-vehicle.test.mjs', 'operations/devops/merge-approval-verdict.test.mjs', 'operations/devops/enqueue-pr.test.mjs', 'operations/devops/t1-approval-guard-workflow.test.mjs',
    'operations/devops/mutation-gate-workflow.test.mjs', 'operations/devops/refactorer/verify.test.mjs', 'operations/devops/refactorer/packets.test.mjs', '.github/workflows/ci.yml']) assert.equal(isGateTest(p), true, p);
  for (const p of ['lib/topic/schema.test.ts', 'taxonomy-editor/src/server/__tests__/x.ts', 'tests/WorktreeCheckout.Tests.ps1', 'operations/devops/shared-checkout-ff.test.mjs', undefined]) assert.equal(isGateTest(p), false, String(p));
});

test('the page size and the cap agree: one request returns COMPARE_PAGE_SIZE files, so a full page is the limit', () => {
  assert.equal(COMPARE_FILE_CAP, COMPARE_PAGE_SIZE);
  let args; compareViaGh('o/r', C1, C2, (a) => { args = a; return JSON.stringify(cmp()); });
  assert.match(args[1], new RegExp('per_page=' + COMPARE_PAGE_SIZE + '$'));
});

test('carryApprovalsAsync: no request at all unless a review is a real candidate; one commit read and one compare per distinct base otherwise; a failing read is a refusal', async () => {
  let reads = 0;
  const deps = { readCommits: async () => { reads++; return { shas: PR, mergeShas: [] }; }, readCompare: async () => { reads++; return cmp(); } };
  for (const reviews of [[], [review({ commit_id: C2 })], [review({ user: { login: 'x' } })], [review({ body: 'Approved (Tech Lead): please fix' })], [review({ state: 'COMMENTED' })], [review({ body: 'Approved (Second Opinion): ok' })]]) {
    const r = await carryApprovalsAsync({ reviews, headSha: C2, reviewerLogin: APP, ...deps }); assert.deepEqual(r.carried, []);
  }
  assert.equal(reads, 0, 'no candidate: no request');
  const ok = await carryApprovalsAsync({ reviews: [review(), review({ id: 12, body: 'Approved (Security): ok.' })], headSha: C2, reviewerLogin: APP, ...deps });
  assert.equal(ok.carried.length, 2); assert.equal(reads, 2, 'one commit list and ONE compare for the shared base');
  const noCommits = await carryApprovalsAsync({ reviews: [review()], headSha: C2, reviewerLogin: APP, readCommits: async () => { throw new Error('x'); }, readCompare: async () => cmp() });
  assert.deepEqual(noCommits.carried, []);
  const noCompare = await carryApprovalsAsync({ reviews: [review()], headSha: C2, reviewerLogin: APP, readCommits: async () => ({ shas: PR, mergeShas: [] }), readCompare: async () => { throw new Error('HTTP 502'); } });
  assert.deepEqual(noCompare.carried, []); assert.match(noCompare.refused[0].why, /could not be read \(HTTP 502\)/);
  assert.deepEqual(compareShape({ status: 'ahead', ahead_by: 1, behind_by: 0, merge_base_commit: { sha: C1, extra: 1 }, files: [{ filename: 'a.test.ts', status: 'added', patch: 'x'.repeat(1000) }] }).files, [{ filename: 'a.test.ts', status: 'added', previous_filename: undefined }]);
});

// ---- the gh-based readers: fetchApprovalInputs (enqueue-pr and both sweeps) ----
import { fetchApprovalInputs, approvalFromApiVerdict, toPredicateInputs } from './t1-approval-at-head.mjs';

function ghWorld({ head = C2, commits = [C0, C1, C2], reviews = [review({ body: 'Approved (Quality): read.', user: { login: APP } })], compare = cmp(), compareFail = false } = {}) {
  const calls = [];
  const ghFn = (args) => {
    const path = args.find((a) => /^repos\//.test(a)) ?? '';
    calls.push(path);
    if (/\/compare\//.test(path)) { if (compareFail) throw new Error('HTTP 502'); return JSON.stringify(compare); }
    if (/\/pulls\/\d+$/.test(path)) return JSON.stringify({ head: { sha: head, ref: 'devops/x' }, body: 'Tier: T1\n', commits: commits.length, changed_files: 1, user: { login: 'a' } });
    if (/\/pulls\/\d+\/commits/.test(path) && args.includes('--jq')) return commits.map((sha) => JSON.stringify({ sha, parents: [] })).join('\n');
    if (/\/pulls\/\d+\/commits/.test(path)) return JSON.stringify([commits.map((sha) => ({ sha, parents: [] }))]);
    if (/\/pulls\/\d+\/files/.test(path)) return JSON.stringify([[{ filename: 'lib/a.ts', status: 'modified' }]]);
    if (/\/issues\/\d+\/comments/.test(path)) return JSON.stringify([[]]);
    if (/\/pulls\/\d+\/reviews/.test(path)) return JSON.stringify([reviews]);
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  return { ghFn, calls };
}

test('t/2058 fetchApprovalInputs: a test-only delta carries the review (commit id rewritten, `carried` listed) and approvalFromApiVerdict then says approved_at_head; the same PR without the carry says no_approval', () => {
  const w = ghWorld();
  const inputs = fetchApprovalInputs('o/r', 5, C2, w.ghFn);
  assert.equal(inputs.error, null); assert.equal(inputs.carried.length, 1); assert.equal(inputs.reviews[0].commit_id, C2);
  const v = approvalFromApiVerdict({ tier: 'T1', isDraft: false, headSha: C2, inputs });
  assert.equal(v.reason, 'approved_at_head', JSON.stringify(v));
  const stale = ghWorld({ compare: cmp({ files: [{ filename: 'lib/real.ts', status: 'modified' }] }) });
  const si = fetchApprovalInputs('o/r', 5, C2, stale.ghFn);
  assert.deepEqual(si.carried, []);
  assert.notEqual(approvalFromApiVerdict({ tier: 'T1', isDraft: false, headSha: C2, inputs: si }).reason, 'approved_at_head');
  const down = fetchApprovalInputs('o/r', 5, C2, ghWorld({ compareFail: true }).ghFn);
  assert.equal(down.error, null, 'a failed compare is not an error of the read: nothing carries'); assert.deepEqual(down.carried, []);
  assert.equal(toPredicateInputs({ pr: { head: { sha: C2, ref: 'x' }, body: 'Tier: T1', commits: 3 }, comments: [], reviews: inputs.reviews, commits: [], files: [] }).botReviews[0].commitId, C2);
});

test('t/2058 fetchApprovalInputs: an ordinary PR (the approval already at the head) makes NO compare request', () => {
  const w = ghWorld({ reviews: [review({ commit_id: C2 })] });
  fetchApprovalInputs('o/r', 5, C2, w.ghFn);
  assert.equal(w.calls.some((p) => /\/compare\//.test(p)), false);
});

// ---- the opt-in line (TL p/143#262) ----
test('t/2058 opt-in: a line exactly "Carry-over: allowed" lets ordinary prose carry (added, the fix, after the rebase) but NOT strong requests; without it the same prose does not carry', () => {
  const prose = 'Approved (Quality): I added no findings. The fix is right after the rebase; nothing is missing.';
  assert.equal(approvalBodyCarries(prose).carries, false, 'without the opt-in the weak words block');
  assert.equal(approvalBodyCarries(prose + '\nCarry-over: allowed').carries, true);
  assert.equal(approvalBodyCarries('Approved (Quality): Carry-over: allowed\nThe fix is right.').carries, false, 'the opt-in must be a line of its own, not the start of a sentence');
  assert.equal(approvalBodyCarries('Approved (Quality):\nCarry-over: allowed\nThe fix is right.').carries, true);
  assert.equal(approvalBodyCarries(prose + '\nCarry-over: allowed').optIn, true);
  assert.equal(approvalBodyCarries('Approved (Quality): fine').optIn, false);
  for (const strong of ['please add a test', 'this must be fixed', 'it needs a follow-up', 'ok until Quality is in', 'ok unless the window closes', 'blocker: none', 'conditional on a clean run', 'pending the run', 'it should be fine', 'a requirement remains: required', 'wait for Quality', 'hold it', 'todo: more tests'])
    assert.equal(approvalBodyCarries(`Approved (Tech Lead): ${strong}\nCarry-over: allowed`).carries, false, strong);
});

test('t/2058 opt-in: the line must be EXACT (case, spacing words, a period, a prefix, inside a sentence), and it never overrides the role, the state or the file rules', () => {
  for (const line of ['carry-over: allowed', 'Carry-over: allowed.', 'Carry-over:allowed', 'Carry-over: allowed please', 'Carry over: allowed', 'x Carry-over: allowed', 'Carry-over: yes']) {
    assert.equal(approvalBodyCarries(`Approved (Quality): the fix is right.\n${line}`).carries, false, line);
  }
  assert.equal(approvalBodyCarries('Approved (Quality): the fix is right.\n   Carry-over: allowed   ').carries, true, 'surrounding spaces are trimmed');
  assert.equal(approvalBodyCarries('Approved (Second Opinion): ok\nCarry-over: allowed').carries, false, 'Second Opinion never carries');
  assert.equal(approvalBodyCarries('Changes requested (Quality): x\nCarry-over: allowed').carries, false);
  assert.equal(approvalBodyCarries('Carry-over: allowed\nApproved (Quality): ok').carries, false, 'the body must START with Approved (<role>):');
  // end to end: the opt-in carries a review through carryApprovals, but a non-test delta still refuses
  const opt = review({ body: 'Approved (Tech Lead): added the review notes.\nCarry-over: allowed' });
  assert.equal(carry({ reviews: [opt] }).carried.length, 1);
  assert.deepEqual(carry({ reviews: [opt], compareFn: () => cmp({ files: [{ filename: 'lib/a.ts', status: 'modified' }] }) }).carried, []);
});

// ---- the Lead's three asks (p/233#1142) ----
test('t/2058 (a): a MERGE commit after the approved one (main merged into the branch) refuses; a merge commit at or before the approved one does not matter; unreadable merge info refuses', () => {
  const t = (over) => classifyDelta({ compare: cmp(), base: C1, head: C2, prCommits: PR, mergeShas: [], ...over });
  assert.equal(t({}).ok, true);
  const r = t({ mergeShas: [C2] }); assert.equal(r.ok, false); assert.match(r.reason, /merge commit after the approved one/);
  assert.equal(t({ prCommits: [C0, C1, C3, C2], mergeShas: [C3], compare: cmp({ ahead_by: 2 }) }).ok, false, 'a merge in the middle of the span');
  assert.equal(t({ mergeShas: [C0, C1] }).ok, true, 'a merge before or at the approved commit is not in the delta');
  for (const m of [undefined, null, 'x']) assert.match(t({ mergeShas: m }).reason, /unreadable/);
  const viaCarry = carryApprovals({ reviews: [review()], headSha: C2, prCommits: PR, mergeShas: [C2], compareFn: () => cmp(), reviewerLogin: APP });
  assert.deepEqual(viaCarry.carried, []); assert.match(viaCarry.refused[0].why, /merge commit/);
  assert.deepEqual(carryApprovals({ reviews: [review()], headSha: C2, prCommits: PR, compareFn: () => cmp(), reviewerLogin: APP }).carried, [], 'callers that do not say which are merges carry nothing');
});

test('t/2058 (a): commitListOf reads the merge commits from the commit objects, and any missing parents or sha makes the list unreadable', () => {
  assert.deepEqual(commitListOf([{ sha: C0, parents: [] }, { sha: C1, parents: [C0] }, { sha: C2, parents: [C1, C3] }]), { shas: [C0, C1, C2], mergeShas: [C2] });
  for (const bad of [null, [], [{ sha: C0 }], [{ sha: 'abc', parents: [] }], [null]]) assert.equal(commitListOf(bad), null, JSON.stringify(bad));
  assert.deepEqual(readPrCommitsViaGh('o/r', 5, () => `{"sha":"${C0}","parents":[]}\n{"sha":"${C1}","parents":["${C0}","${C3}"]}\n`), { shas: [C0, C1], mergeShas: [C1] });
  assert.equal(readPrCommitsViaGh('o/r', 5, () => `${C0}\n`), null, 'the old sha-only output is not accepted');
});

test('t/2058 (b): a compare filename with a Windows path, a drive letter, a dot-dot or a leading slash refuses, however test-like its name', () => {
  for (const filename of ['lib\\a.test.ts', 'C:\\x\\a.test.ts', 'lib/../a.test.ts', '../lib/a.test.ts', '/lib/a.test.ts', 'lib/./a.test.ts', 'lib//a.test.ts', 'tests/..\\a.test.ts']) {
    const r = classifyDelta({ compare: cmp({ files: [{ filename, status: 'modified' }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
    assert.equal(r.ok, false, filename); assert.match(r.reason, /is not a test file|gate/, filename);
  }
});

test('t/2058 (Quality p/262#195): baselines, snapshots and golden data are NEVER test paths even under tests/ or __fixtures__/ (a gate threshold or golden output must not move on a carried stamp)', () => {
  for (const p of ['tests/baselines/camp-literals.json', 'tests/snapshots/a.json', 'tests/snapshot/a.txt', 'lib/foo/__snapshots__/a.test.ts.snap', 'tests/golden/x.json', 'tests/goldens/x.json', 'tests/expected/out.json', 'lib/__tests__/baseline/x.json',
    'tests/ratchet/limit.json', 'tests/thresholds/t.json', 'tests/x.snap', 'lib/__tests__/out.golden.json', 'lib/__fixtures__/baseline.json', 'tests/golden.json', 'lib/__tests__/thresholds.yaml', 'tests/Baselines/x.json']) assert.equal(isTestPath(p), false, p);
  for (const p of ['tests/Foo.Tests.ps1', 'lib/__fixtures__/topic-manifest-cases.json', 'tests/helper.mjs', 'lib/__tests__/goldenpath.test.ts', 'tests/expectedness.test.mjs']) assert.equal(isTestPath(p), true, p);
});

test('t/2058 (Security p/275#164): an unparsable CHANGES_REQUESTED from the reviewer App (no role in its body) blocks EVERY carry; a human\'s does not (the gate itself still blocks on it)', () => {
  const odd = review({ id: 31, state: 'CHANGES_REQUESTED', body: 'this needs work', submitted_at: '2026-12-11T11:00:00Z' });
  const r = carry({ reviews: [review(), odd] });
  assert.deepEqual(r.carried, []); assert.match(r.refused[0].why, /names no role/);
  assert.equal(carry({ reviews: [review(), { ...odd, user: { login: 'someone' } }] }).carried.length, 1);
  assert.equal(carry({ reviews: [review(), { ...odd, body: 'Changes requested (Security): x' }] }).carried.length, 1, 'a request that names a DIFFERENT role does not block a Tech Lead carry');
});

test('isTestPath: only the three named directories make a path a test; src/, lib/, spec/, test/ (singular), e2e/ and mocks/ do not', () => {
  for (const p of ['lib/src/a.ts', 'src/x.json', 'spec/a.ts', 'test/a.ts', 'e2e/a.ts', 'mocks/a.ts', 'lib/mocks/a.ts', 'fixtures/a.json', 'lib/fixtures/a.json']) assert.equal(isTestPath(p), false, p);
});

// ---- Quality p/262#199: three must-pins and two should-pins ----
test('Quality #199 (1): only *.Tests.ps1 is a PowerShell test: production .ps1 and *.Test.ps1 are not; tests/helper.ps1 is accepted only because of the tests/ directory', () => {
  for (const p of ['scripts/AITriad/Public/Invoke-Foo.ps1', 'scripts/AITriad/Private/Foo.ps1', 'operations/devops/scheduled/pr-doctor.ps1', 'scripts/Foo.Test.ps1', 'scripts/Foo.tests.ps1', 'scripts/FooTests.ps1', 'scripts/Foo.Tests.ps1.bak', 'scripts/Foo.Tests.psm1']) assert.equal(isTestPath(p), false, p);
  assert.equal(isTestPath('scripts/AITriad/Foo.Tests.ps1'), true);
  assert.equal(isTestPath('tests/helper.ps1'), true, 'a script under tests/ is accepted because of the directory only');
  assert.equal(isTestPath('lib/tests.ps1'), false, 'a file merely called tests.ps1 outside a tests/ directory is not a test');
});

test('Quality #199 (2): a Python test is test_*.py as a whole file name (or *.test.py): a name that merely CONTAINS test_ is not a test', () => {
  for (const p of ['research/comp-linguist/scripts/latest_report.py', 'lib/contest_x.py', 'x/attest_foo.py', 'x/protest_a.py', 'x/test.py', 'x/xtest_a.py', 'x/a_test_b.py', 'lib/test_a.pyc', 'lib/test_a.py.orig']) assert.equal(isTestPath(p), false, p);
  for (const p of ['x/test_a.py', 'test_a.py', 'research/x/scripts/test_reconcile.py', 'x/a.test.py']) assert.equal(isTestPath(p), true, p);
});

test('Quality #199 (3): commit ids are matched WHOLE: 41 hex, a suffix, a prefix, upper case, a ref name and a ;-suffixed id are refused in classifyDelta and carryApprovals', () => {
  const bad = [C1 + 'a', C1 + ';', C1 + ' x', 'x' + C1, 'A'.repeat(40), 'refs/heads/main', C1.slice(0, 39), C1 + '\n' + C1];
  for (const b of bad) {
    assert.equal(classifyDelta({ compare: cmp(), base: b, head: C2, prCommits: PR, mergeShas: [] }).ok, false, 'base ' + JSON.stringify(b));
    assert.equal(classifyDelta({ compare: cmp(), base: C1, head: b, prCommits: PR, mergeShas: [] }).ok, false, 'head ' + JSON.stringify(b));
    assert.equal(classifyDelta({ compare: cmp(), base: C1, head: C2, prCommits: [C0, C1, b], mergeShas: [] }).ok, false, 'list entry ' + JSON.stringify(b));
    const r = carry({ reviews: [review({ commit_id: b })] }); assert.deepEqual(r.carried, [], 'review commit ' + JSON.stringify(b)); assert.equal(r.reviews[0].commit_id, b, 'the review is returned unchanged');
  }
  assert.deepEqual(carry({ headSha: C2 + 'a' }).carried, [], 'a malformed head carries nothing');
  assert.deepEqual(carry({ headSha: C2 + ';' }).carried, []);
});

test('Quality #199 should-pin: a CHANGES_REQUESTED at the SAME instant as the approval blocks it (>=, not >); one a second earlier does not', () => {
  const cr = (at) => review({ id: 20, state: 'CHANGES_REQUESTED', submitted_at: at, body: 'Changes requested (Tech Lead): x' });
  assert.deepEqual(carry({ reviews: [review(), cr('2026-12-11T10:00:00Z')] }).carried, []);
  assert.equal(carry({ reviews: [review(), cr('2026-12-11T09:59:59Z')] }).carried.length, 1);
  assert.deepEqual(carry({ reviews: [review(), cr('2026-12-11T10:00:01Z')] }).carried, []);
});

test('Quality #199 should-pin: an unreadable mergeShas refuses (it never defaults to "no merges"): a commit-list answer without merge info carries nothing at every entry point', async () => {
  for (const mergeShas of [undefined, null, 'x', {}]) assert.match(classifyDelta({ compare: cmp(), base: C1, head: C2, prCommits: PR, mergeShas }).reason, /unreadable/);
  assert.deepEqual(carryApprovals({ reviews: [review()], headSha: C2, prCommits: PR, compareFn: () => cmp(), reviewerLogin: APP }).carried, []);
  const noMerge = await carryApprovalsAsync({ reviews: [review()], headSha: C2, reviewerLogin: APP, readCommits: async () => ({ shas: PR }), readCompare: async () => cmp() });
  assert.deepEqual(noMerge.carried, []);
  const asList = await carryApprovalsAsync({ reviews: [review()], headSha: C2, reviewerLogin: APP, readCommits: async () => PR, readCompare: async () => cmp() });
  assert.deepEqual(asList.carried, [], 'a bare list of shas (the old shape) has no merge info');
});

test('Quality #199 (3, consistent world): even when the list, the compare and the review ALL agree on a malformed id (41 hex, a suffix, a prefix), only the id check refuses it', () => {
  for (const bad of [C1 + 'a', C1 + ';', 'x' + C1, C1 + C1]) {
    const asBase = classifyDelta({ compare: cmp({ merge_base_commit: { sha: bad } }), base: bad, head: C2, prCommits: [C0, bad, C2], mergeShas: [] });
    assert.equal(asBase.ok, false, 'base ' + bad); assert.match(asBase.reason, /missing or malformed/);
    const asHead = classifyDelta({ compare: cmp(), base: C1, head: bad, prCommits: [C0, C1, bad], mergeShas: [] });
    assert.equal(asHead.ok, false, 'head ' + bad); assert.match(asHead.reason, /missing or malformed/);
    const viaCarry = carryApprovals({ reviews: [review({ commit_id: bad })], headSha: C2, prCommits: [C0, bad, C2], mergeShas: [], compareFn: () => cmp({ merge_base_commit: { sha: bad } }), reviewerLogin: APP });
    assert.deepEqual(viaCarry.carried, [], 'review ' + bad);
    const listBad = classifyDelta({ compare: cmp(), base: C1, head: C2, prCommits: [C0, C1, bad, C2], mergeShas: [], });
    assert.equal(listBad.ok, false);
  }
});

// ---- t/2108: a 'Requires: <role>, <role>' LIST is ONE stamp-only sentence ----
const carriesBody = (body) => approvalBodyCarries(body);
test('t/2108: a multi-role Requires LIST is a stamp-only sentence, so a TL approval naming two or three roles CARRIES (every list shape the Requires line parser accepts)', () => {
  for (const line of [
    'Requires: Quality, Security', 'Requires: Quality and Security at this head', 'Requires: Quality, Security and Design', 'Requires: Quality, Security, and Design',
    'Requires: quality; security', 'Requires: Quality & Security.', 'requires: QUALITY AND SECURITY stamps at the head.', 'Requires: Quality, Security approvals', 'Requires: Design', 'Requires: Quality',
    'Requires: Tech Lead, Second Opinion',
  ]) {
    const r = carriesBody('Approved (Tech Lead): read the diff.\n' + line);
    assert.equal(r.carries, true, line + ' :: ' + r.reason);
  }
  assert.equal(carriesBody('Approved (Tech Lead): Requires: Quality, Security at this head').carries, true, 'on the first line, after the role prefix');
});

test('t/2108: the list does NOT open a hole: a request after it, an unknown role, a dangling separator, prose that merely says requires, and a list in the middle of a sentence all still block', () => {
  const blocks = (body, why) => { const r = carriesBody(body); assert.equal(r.carries, false, why + ' :: ' + JSON.stringify(r)); return r; };
  blocks('Approved (Tech Lead): ok.\nRequires: Quality, Security. Also please fix the typo.', 'a request after the list');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality, Wizard', 'an unknown role in the list');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality, Security, Wizard at this head', 'an unknown role at the end');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality,', 'a dangling comma');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality and', 'a dangling and');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality Security', 'no separator');
  blocks('Approved (Tech Lead): this requires a second look at the parser.', 'prose with requires');
  blocks('Approved (Tech Lead): ok. Requires: Quality, Security must be re-read first.', 'a list inside a request sentence');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality, Security until the doc lands', 'a condition after the list');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality, Security\nplease add a test', 'a request on the next line');
  blocks('Approved (Tech Lead): ok.\nRequires: Qualityx', 'a role word with a tail');
  blocks('Approved (Tech Lead): ok.\nRequires: Quality\nSome other sentence about the change', 'a weak word on another line with no opt-in');
});

test('t/2108: the list reuses the Requires parser\'s role words (no second copy): every one of them is accepted in a one-role line, and the opt-in line still relaxes only the WEAK words', async () => {
  const { REQUIRES_ROLES, REQUIRES_LEFT_TO_OTHER_GATES } = await import('./role-review-verdicts.mjs');
  for (const role of [...REQUIRES_ROLES, ...REQUIRES_LEFT_TO_OTHER_GATES]) assert.equal(carriesBody('Approved (Tech Lead): ok.\nRequires: ' + role).carries, true, role);
  assert.equal(carriesBody('Approved (Tech Lead): ok.\nRequires: Quality, Security\nCarry-over: allowed\nthe added test is fine').carries, true, 'opt-in relaxes a weak word next to a list');
  assert.equal(carriesBody('Approved (Tech Lead): ok.\nRequires: Quality, Security\nCarry-over: allowed\nplease add a test').carries, false, 'a strong word still blocks with the opt-in');
});

// ---- t/2108 (Security p/131#360): a PR-author path in a refusal reason is shown as code ----
test('t/2108: codePath wraps a path in backticks and strips backticks, so a markdown link in a path cannot render; every classifyDelta reason that names a path uses it', () => {
  assert.equal(codePath('lib/a.ts'), '`lib/a.ts`');
  assert.equal(codePath('lib/[x](http://evil)/a.ts'), '`lib/[x](http://evil)/a.ts`');
  assert.equal(codePath('a`b`c'), '`abc`');
  assert.equal(codePath(undefined), '``');
  const evil = 'lib/[click](http://evil.example)/a.ts';
  const bad = (over) => classifyDelta({ compare: cmp(over), base: C1, head: C2, prCommits: PR, mergeShas: [] });
  for (const over of [
    { files: [{ filename: evil, status: 'modified' }] },
    { files: [{ filename: evil, status: 'removed' }] },
    { files: [{ filename: evil, status: 'renamed', previous_filename: 'x' }] },
    { files: [{ filename: evil, status: 'modified', previous_filename: 'x' }] },   // reaches the previous-filename reason (a renamed status stops at the status reason first)
    { files: [{ filename: '.github/[click](http://evil.example).yml', status: 'modified' }] },
  ]) {
    const r = bad(over);
    assert.equal(r.ok, false);
    assert.ok(r.reason.includes('`') && /`[^`]*\[click\]\(http:\/\/evil\.example\)[^`]*`/.test(r.reason), r.reason);
  }
});

// ---- t/2236 (TL p/9#1894): a mutation packet never carries, in either location ----
test('t/2236: isTestPath is false for any *.mutation-packet.json, even under tests/', () => {
  for (const p of ['tests/mutation-packets/x.mutation-packet.json', 'taxonomy-editor/src/server/routes/x.mutation-packet.json', 'lib/__tests__/y.mutation-packet.json', 'x.mutation-packet.json']) assert.equal(isTestPath(p), false, p);
  for (const p of ['tests/mutation-packets/x.Mutation-Packet.JSON', 'lib/y.MUTATION-PACKET.json']) assert.equal(isTestPath(p), false, `${p}: case does not matter (Windows)`);
  // the dots are literal: a look-alike name is just a path, judged by the other rules (under tests/ it is a test path)
  assert.equal(isTestPath('tests/mutation-packets/xmutation-packetXjson'), true, 'unescaped dots would have matched this');
  assert.equal(isTestPath('tests/mutation-packets/readme.test.mjs'), true, 'a real test file in the same folder is still a test');
});

test('t/2236 (1): a delta adding or modifying tests/mutation-packets/x.mutation-packet.json does NOT carry, and the reason names the packet', () => {
  for (const status of ['added', 'modified']) {
    const r = classifyDelta({ compare: cmp({ files: [{ filename: 'lib/a.test.ts', status }, { filename: 'tests/mutation-packets/x.mutation-packet.json', status }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
    assert.equal(r.ok, false, status);
    assert.ok(r.reason.includes('`tests/mutation-packets/x.mutation-packet.json` is a mutation packet'), r.reason);
  }
});

test('t/2236 (1b): an UPPER-CASE packet name under tests/ does not carry either (the rule is case-insensitive), and a look-alike name still carries', () => {
  const r = classifyDelta({ compare: cmp({ files: [{ filename: 'tests/mutation-packets/x.Mutation-Packet.JSON', status: 'added' }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
  assert.equal(r.ok, false);
  assert.ok(r.reason.includes('`tests/mutation-packets/x.Mutation-Packet.JSON` is a mutation packet'), r.reason);
  const like = classifyDelta({ compare: cmp({ files: [{ filename: 'tests/mutation-packets/xmutation-packetXjson', status: 'added' }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
  assert.equal(like.ok, true, like.reason);
});

test('t/2236 (2): a packet BESIDE its source does NOT carry either, and the reason names it', () => {
  const r = classifyDelta({ compare: cmp({ files: [{ filename: 'taxonomy-editor/src/server/routes/x.mutation-packet.json', status: 'modified' }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
  assert.equal(r.ok, false);
  assert.ok(r.reason.includes('`taxonomy-editor/src/server/routes/x.mutation-packet.json` is a mutation packet'), r.reason);
});

test('t/2236 (3): a tests-only delta with a .test.mjs and NO packet still carries', () => {
  const r = classifyDelta({ compare: cmp({ files: [{ filename: 'operations/devops/foo.test.mjs', status: 'modified' }, { filename: 'tests/helper.ps1', status: 'added' }] }), base: C1, head: C2, prCommits: PR, mergeShas: [] });
  assert.equal(r.ok, true, r.reason);
});
