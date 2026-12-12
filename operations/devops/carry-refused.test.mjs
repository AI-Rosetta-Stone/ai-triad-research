// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2106 (TL p/143#303, #6874): the merge-approval check says WHY an earlier approval was not carried to the head, instead of showing nothing.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { REFUSED_LINES_MAX, carryApprovals, carryRefusedLines, prBodyHasOptIn } from './approval-carry-over.mjs';
import { evaluatePullRequest } from './merge-approval-verdict.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const sha = (c) => c.repeat(40);
const C1 = sha('1'); const C2 = sha('2');
const APP = REVIEWER_APP_REST_LOGIN;
const rv = (over = {}) => ({ id: 11, state: 'APPROVED', commit_id: C1, submitted_at: '2026-12-11T10:00:00Z', user: { login: APP }, body: 'Approved (Tech Lead): read the diff.', ...over });
const cmp = () => ({ status: 'ahead', ahead_by: 1, behind_by: 0, merge_base_commit: { sha: C1 }, files: [{ filename: 'lib/__tests__/a.test.ts', status: 'modified' }] });
const carry = (reviews) => carryApprovals({ reviews, headSha: C2, prCommits: [C1, C2], mergeShas: [], compareFn: cmp, reviewerLogin: APP });

// the real #6874 shapes (bodies shortened to the sentence the grammar tripped on)
const TL_6874 = 'Approved (Tech Lead): T1 at bb44bf26c (t/1590 step 4).\nI read the moves against the removed code:\n- saveSteps.ts: kept.\nOn the survivor: a tests-only pin commit would void this approval unless the PR body carries the line `Carry-over: allowed` (t/2058).\nRequires: Quality';
const QUALITY_6874 = 'Approved (Quality): #6874 at bb44bf26c\n\nReview at bb44bf26c (t/1590 step 4).\n- Survivors, as the gate classified them and I read them: three string literals inside an erased type (equivalent), and one real one: `await enterClarificationOrBegin(get);` in createConflictDebate removed passes every test.';

test('carryRefusedLines: an empty or unreadable refused list is no lines; one line per role (the newest of that role), each with its reason, head and review id', () => {
  for (const x of [[], undefined, null, 'x', [null, 5]]) assert.deepEqual(carryRefusedLines(x, C2), []);
  const lines = carryRefusedLines([
    { id: 1, role: 'Tech Lead', from: C1, why: 'old reason' },
    { id: 2, role: 'Quality', from: C1, why: 'the delta touches a gate file' },
    { id: 3, role: 'Tech Lead', from: C1, why: 'the delta is not test-only' },
  ], C2);
  assert.deepEqual(lines, [
    `Approval carry-over: Quality review 2 at 111111111 NOT carried to 222222222: the delta touches a gate file`,
    `Approval carry-over: Tech Lead review 3 at 111111111 NOT carried to 222222222: the delta is not test-only`,
  ].sort((a, b) => lines.indexOf(a) - lines.indexOf(b)), 'newest per role');
  assert.ok(lines.some((l) => l.includes('Tech Lead review 3')) && !lines.some((l) => l.includes('review 1 ')), 'the older Tech Lead review is not listed');
  assert.match(carryRefusedLines([{ role: null, from: null, why: null }], C2)[0], /^Approval carry-over: unknown role review id unknown at  NOT carried to 222222222: no reason recorded$/);
});

test('carryRefusedLines: at most REFUSED_LINES_MAX role lines plus one "more" line; a long reason is cut; whitespace is folded to one line', () => {
  const many = Array.from({ length: REFUSED_LINES_MAX + 3 }, (_, i) => ({ id: i, role: `Role${i}`, from: C1, why: 'x' }));
  const lines = carryRefusedLines(many, C2);
  assert.equal(lines.length, REFUSED_LINES_MAX + 1);
  assert.equal(lines.at(-1), 'Approval carry-over: 3 more role(s) not carried');
  const long = carryRefusedLines([{ id: 1, role: 'Tech Lead', from: C1, why: `a${'b'.repeat(500)}\n  and more` }], C2)[0];
  assert.ok(long.length < 330 && !long.includes('\n'), long.length);
});

test('carryRefusedLines: a request-word refusal adds ONE hint (opt-in in the REVIEW body, strong words never carry); other reasons do not; the PR body carrying the line adds ONE note', () => {
  const body = carryRefusedLines([{ id: 1, role: 'Tech Lead', from: C1, why: 'a sentence contains a request word and is not a stamp-only sentence: "x"' }], C2);
  assert.equal(body.length, 2);
  assert.match(body[1], /the REVIEW body needs a line that is exactly "Carry-over: allowed" and no strong word \(please, must, need, until, unless, should, require, pending/);
  assert.equal(carryRefusedLines([{ id: 1, role: 'Tech Lead', from: C1, why: 'the delta touches a gate file' }], C2).length, 1, 'no hint for another reason');
  const withPrLine = carryRefusedLines([{ id: 1, role: 'Tech Lead', from: C1, why: 'the delta touches a gate file' }], C2, { prBody: 'Tier: T1\n\nCarry-over: allowed\n' });
  assert.equal(withPrLine.length, 2);
  assert.equal(withPrLine[1], 'Approval carry-over: the PR body has a line "Carry-over: allowed"; it is read only from a REVIEW body, never from the PR body');
});

test('prBodyHasOptIn: only a PHYSICAL line that is exactly the opt-in (trimmed), not a sentence, not another case, not a trailing period', () => {
  assert.equal(prBodyHasOptIn('x\nCarry-over: allowed\ny'), true);
  assert.equal(prBodyHasOptIn('  Carry-over: allowed  '), true);
  for (const b of ['the line `Carry-over: allowed` is', 'carry-over: allowed', 'Carry-over: allowed.', 'Carry-over: allowed please', '', null, undefined]) assert.equal(prBodyHasOptIn(b), false, String(b));
});

test('#6874 replay: the TL and Quality approvals at bb44bf26c are refused with their REAL reasons (a request word), and carryApprovals hands those reasons to the caller', () => {
  const r = carry([rv({ id: 6311957276, body: TL_6874 }), rv({ id: 6311961664, body: QUALITY_6874 })]);
  assert.deepEqual(r.carried, []);
  assert.deepEqual(r.refused.map((x) => [x.id, x.role]), [[6311957276, 'Tech Lead'], [6311961664, 'Quality']]);
  assert.ok(r.refused.every((x) => /request word/.test(x.why)), JSON.stringify(r.refused));
  const lines = carryRefusedLines(r.refused, C2, { prBody: 'Tier: T1\n\nCarry-over: allowed\n' });
  assert.ok(lines.some((l) => l.startsWith('Approval carry-over: Tech Lead review 6311957276 at 111111111 NOT carried to 222222222: a sentence contains a request word')), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('Approval carry-over: Quality review 6311961664')));
  assert.ok(lines.some((l) => /the REVIEW body needs a line/.test(l)) && lines.some((l) => /the PR body has a line/.test(l)));
});

// ---- the verdict (the check summary) ----
const prWith = (over = {}) => ({
  number: 7, headSha: C2, body: 'Tier: T1\n', headRefName: 'devops/t2106-x', files: [{ filename: 'docs/readme.md', status: 'modified' }], filesTruncated: false, scriptsGatePaths: [],
  reviews: [], comments: [], labels: [], carried: [], ...over,
});
const tierConfig = JSON.parse(readFileSync(new URL('../../.github/ci/tier-paths.json', import.meta.url), 'utf8'));
const refusedTL = [{ id: 5, role: 'Tech Lead', from: C1, why: 'a sentence contains a request word and is not a stamp-only sentence: "x"' }];

test('evaluatePullRequest: on a FAILING verdict the summary lists why an earlier approval was not carried; on a PASSING one it does not (old approvals are not noise); a missing field changes nothing', () => {
  const failing = evaluatePullRequest(prWith({ carryRefused: refusedTL, body: 'Tier: T1\n\nCarry-over: allowed\n' }), { tierConfig });
  assert.equal(failing.ok, false);
  assert.ok(failing.lines.some((l) => l === '  Approval carry-over: Tech Lead review 5 at 111111111 NOT carried to 222222222: a sentence contains a request word and is not a stamp-only sentence: "x"'), failing.lines.join('\n'));
  assert.ok(failing.lines.some((l) => /^ {2}Approval carry-over: the PR body has a line/.test(l)));
  const none = evaluatePullRequest(prWith({}), { tierConfig });
  assert.ok(!none.lines.some((l) => /NOT carried/.test(l)));
  const approvedAtHead = { id: 9, user: { login: APP }, state: 'APPROVED', commit_id: C2, submitted_at: '2026-12-12T09:00:00Z', author_association: 'NONE', body: 'Approved (Tech Lead): read the diff.' };
  const t0 = evaluatePullRequest(prWith({ reviews: [approvedAtHead], carryRefused: refusedTL }), { tierConfig });
  assert.equal(t0.ok, true);
  assert.ok(!t0.lines.some((l) => /NOT carried/.test(l)), 'a passing verdict stays short');
  const bad = evaluatePullRequest(prWith({ carryRefused: 'nope' }), { tierConfig });
  assert.ok(!bad.lines.some((l) => /NOT carried/.test(l)));
});

test('merge-approval-run hands carry.refused to the verdict input as carryRefused (the reason is no longer thrown away)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./merge-approval-run.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('carryRefused: carry.refused,'), 'the PR input carries the refusals');
});

// ---- t/2108: Quality's four optional pins on #6879 (survivors; no verdict changes) ----
test('t/2108 pins: REFUSED_LINES_MAX is 6; nothing refused returns [] even when the PR body has the opt-in line; the reason\'s whitespace is folded exactly; the request-word hint appears when ANY refused entry has one', () => {
  assert.equal(REFUSED_LINES_MAX, 6);
  assert.deepEqual(carryRefusedLines([], C2, { prBody: 'Carry-over: allowed\n' }), [], 'no PR-body note when there is nothing to explain');
  const folded = carryRefusedLines([{ id: 1, role: 'Tech Lead', from: C1, why: 'a   b\n  c\td' }], C2);
  assert.equal(folded[0], 'Approval carry-over: Tech Lead review 1 at 111111111 NOT carried to 222222222: a b c d');
  const mixed = [{ id: 1, role: 'Quality', from: C1, why: 'the delta touches a gate file' }, { id: 2, role: 'Tech Lead', from: C1, why: 'a sentence contains a request word and is not a stamp-only sentence: "x"' }];
  assert.ok(carryRefusedLines(mixed, C2).some((l) => /the REVIEW body needs a line/.test(l)), 'one entry with a request word is enough');
  assert.ok(carryRefusedLines([...mixed].reverse(), C2).some((l) => /the REVIEW body needs a line/.test(l)), 'in either order');
  assert.ok(!carryRefusedLines([mixed[0]], C2).some((l) => /the REVIEW body needs a line/.test(l)), 'no entry with a request word: no hint');
});
