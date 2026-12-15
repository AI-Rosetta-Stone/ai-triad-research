// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2079 (TL p/9#1709): a `Requires: <role>` line in a Tech Lead approval at the head makes that role's own approval at the SAME head a condition of the verdict. Run: node --test operations/devops/requires-line.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requiredRolesOfBody, requiresRefusalText, requiresVerdict } from './role-review-verdicts.mjs';
import { ruleT1Approval } from './merge-approval-verdict.mjs';
import { approvalFromApiVerdict } from './t1-approval-at-head.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const HEAD = 'a'.repeat(40); const OLD = 'b'.repeat(40); const APP = REVIEWER_APP_REST_LOGIN;
const NL = String.fromCharCode(10);
const tl = (extra = '') => `Approved (Tech Lead): read the diff.${extra ? NL + extra : ''}`;

// ---- the closed grammar ----
test('requiredRolesOfBody: only a Tech Lead approval carries a requirement; the grammar takes one or several roles, with or without stamp/approval and at-the-head, any case, a final period', () => {
  const ok = (body, roles) => assert.deepEqual(requiredRolesOfBody(body).roles, roles, body);
  ok(tl('Requires: Quality'), ['Quality']);
  ok(tl('Requires: Quality at this head'), ['Quality']);
  ok(tl('requires: quality stamp at the head.'), ['Quality']);
  ok(tl('Requires: Quality, Security'), ['Quality', 'Security']);
  ok(tl('Requires: Quality and Design approval'), ['Quality', 'Design']);
  ok(tl('Requires: Quality; Security & Design'), ['Quality', 'Security', 'Design']);
  ok(tl('Requires: Quality-TechLead'), ['Quality']);
  ok('Approved (Tech Lead): Requires: Quality at this head', ['Quality']);
  ok(tl('Requires: Quality' + NL + 'Requires: Security'), ['Quality', 'Security']);
  ok(tl('Requires: Quality, Quality'), ['Quality']);
  assert.deepEqual(requiredRolesOfBody(tl()).roles, []);
  for (const b of ['Approved (Security): Requires: Quality', 'Approved (Quality): Requires: Security', 'Requires: Quality', '', undefined, 'Changes requested (Tech Lead): Requires: Quality']) assert.equal(requiredRolesOfBody(b).isTechLead && requiredRolesOfBody(b).roles.length > 0, false, String(b));
});

test('requiredRolesOfBody: an unknown role name is reported, never ignored; Second Opinion is named but left to consult-hold-guard; a requires line mid-sentence is not a line', () => {
  assert.deepEqual(requiredRolesOfBody(tl('Requires: Quality, Wizard')).unknown, ['Wizard']);
  assert.deepEqual(requiredRolesOfBody(tl('Requires: Quality, Wizard')).roles, ['Quality']);
  assert.deepEqual(requiredRolesOfBody(tl('Requires: Dave')).unknown, ['Dave']);
  assert.deepEqual(requiredRolesOfBody(tl('Requires:')).unknown, ['(empty)']);
  assert.deepEqual(requiredRolesOfBody(tl('Requires: Second Opinion')), { isTechLead: true, roles: [], ignored: ['Second Opinion'], unknown: [] });
  assert.deepEqual(requiredRolesOfBody(tl('He Requires: Quality here')).roles, [], 'not at the start of a line');
  assert.deepEqual(requiredRolesOfBody(tl('The reviewer requires a rebase.')).unknown, []);
});

// ---- the verdict on reviews (predicate shape) ----
const rv = (body, over = {}) => ({ state: 'APPROVED', commitId: HEAD, body, login: APP, ...over });

test('requiresVerdict: no line = unchanged (ok); the line with the role MISSING refuses; the role at the head passes; the role at an OLD head refuses; an unknown role refuses', () => {
  assert.equal(requiresVerdict({ reviews: [rv(tl())], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
  const missing = requiresVerdict({ reviews: [rv(tl('Requires: Quality'))], headSha: HEAD, reviewerAppLogin: APP });
  assert.deepEqual([missing.ok, missing.missing], [false, ['Quality']]);
  assert.match(requiresRefusalText(missing, HEAD), /Requires: Quality; no reviewer-App approval at aaaaaaaaa from: Quality/);
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), rv('Approved (Quality): ok')], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
  const old = requiresVerdict({ reviews: [rv(tl('Requires: Quality')), rv('Approved (Quality): ok', { commitId: OLD })], headSha: HEAD, reviewerAppLogin: APP });
  assert.deepEqual([old.ok, old.missing], [false, ['Quality']]);
  const unk = requiresVerdict({ reviews: [rv(tl('Requires: Wizard')), rv('Approved (Quality): ok')], headSha: HEAD, reviewerAppLogin: APP });
  assert.deepEqual([unk.ok, unk.unknown], [false, ['Wizard']]); assert.match(requiresRefusalText(unk, HEAD), /does not know \(Wizard\)/);
});

test('requiresVerdict: every named role must be there (Quality AND Security); the wrong state, login or role does not satisfy; a TL approval at an OLD head requires nothing; a comment never satisfies', () => {
  const two = [rv(tl('Requires: Quality, Security'))];
  assert.deepEqual(requiresVerdict({ reviews: [...two, rv('Approved (Quality): ok')], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Security']);
  assert.equal(requiresVerdict({ reviews: [...two, rv('Approved (Quality): ok'), rv('Approved (Security): ok')], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
  for (const bad of [rv('Approved (Quality): ok', { state: 'COMMENTED' }), rv('Approved (Quality): ok', { state: 'CHANGES_REQUESTED' }), rv('Approved (Quality): ok', { state: 'DISMISSED' }), rv('Approved (Quality): ok', { login: 'someone' }), rv('Approved (Security): ok'), rv('Quality approves this', {}), rv('Changes requested (Quality): x')]) {
    assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), bad], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality'], JSON.stringify(bad));
  }
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Quality'), { commitId: OLD })], headSha: HEAD, reviewerAppLogin: APP }).ok, true, 'a requirement made at an old head is not this head\'s');
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Quality'), { state: 'COMMENTED' })], headSha: HEAD, reviewerAppLogin: APP }).ok, true, 'only an APPROVED TL review carries a requirement');
});

test('requiresVerdict: Design-exempt satisfies Design (and only Design); a later TL approval without the line does not clear an earlier requirement at the same head; Second Opinion is not enforced here', () => {
  const need = rv(tl('Requires: Design'));
  assert.equal(requiresVerdict({ reviews: [need, rv('Design-exempt (Design): not user facing')], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), rv('Design-exempt (Design): x')], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality']);
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), rv(tl())], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality']);
  const so = requiresVerdict({ reviews: [rv(tl('Requires: Second Opinion'))], headSha: HEAD, reviewerAppLogin: APP });
  assert.deepEqual([so.ok, so.ignored], [true, ['Second Opinion']]);
});

// ---- merge-approval rule B ----
const restReview = (body, over = {}) => ({ id: 1, user: { login: APP }, state: 'APPROVED', body, commit_id: HEAD, submitted_at: '2026-11-20T10:00:00Z', author_association: 'NONE', ...over });
const prIn = (reviews) => ({ number: 7, headSha: HEAD, body: 'Tier: T1\n', headRefName: 'devops/t2079-x', files: [{ filename: 'docs/readme.md' }], filesTruncated: false, scriptsGatePaths: [], reviews, comments: [], labels: [] });

test('rule B (merge-approval): the TL approval WITHOUT a line is unchanged; WITH the line it fails until the named role approves at the same head, and the detail names the missing role', () => {
  assert.equal(ruleT1Approval(prIn([restReview(tl())])).ok, true);
  const fail = ruleT1Approval(prIn([restReview(tl('Requires: Quality'))]));
  assert.equal(fail.ok, false); assert.match(fail.detail, /^T1, its Tech Lead approval says Requires: Quality; no reviewer-App approval at aaaaaaaaa from: Quality/);
  assert.equal(ruleT1Approval(prIn([restReview(tl('Requires: Quality')), restReview('Approved (Quality): ok', { id: 2 })])).ok, true);
  const old = ruleT1Approval(prIn([restReview(tl('Requires: Quality')), restReview('Approved (Quality): ok', { id: 2, commit_id: OLD })]));
  assert.equal(old.ok, false); assert.match(old.detail, /from: Quality/);
  const unk = ruleT1Approval(prIn([restReview(tl('Requires: Wizard')), restReview('Approved (Quality): ok', { id: 2 })]));
  assert.equal(unk.ok, false); assert.match(unk.detail, /does not know \(Wizard\)/);
  assert.equal(ruleT1Approval({ ...prIn([restReview(tl('Requires: Quality'))]), body: 'Tier: T0\n' }).ok, true, 'a declared T0 needs no approval and so no requirement');
});

// ---- enqueue-pr and the sweeps (approvalFromApiVerdict) ----
const inputsOf = (reviews) => ({ error: null, pr: { head: { sha: HEAD, ref: 'devops/t2079-x' }, body: 'Tier: T1\n', commits: 1, user: { login: 'a' } }, commits: [], files: [], comments: [], reviews });
const verdict = (reviews) => approvalFromApiVerdict({ tier: 'T1', isDraft: false, headSha: HEAD, inputs: inputsOf(reviews) });

test('approvalFromApiVerdict (enqueue-pr, T1 sweep): the TL line refuses with reason requires_missing naming the role; the role at the head allows; the role at an old head still refuses; no line is unchanged', () => {
  assert.equal(verdict([restReview(tl())]).reason, 'approved_at_head');
  const v = verdict([restReview(tl('Requires: Quality'))]);
  assert.deepEqual([v.allow, v.reason], [false, 'requires_missing']); assert.match(v.detail, /Requires: Quality; no reviewer-App approval at aaaaaaaaa from: Quality/);
  assert.equal(verdict([restReview(tl('Requires: Quality')), restReview('Approved (Quality): ok', { id: 2 })]).reason, 'approved_at_head');
  assert.equal(verdict([restReview(tl('Requires: Quality')), restReview('Approved (Quality): ok', { id: 2, commit_id: OLD })]).reason, 'requires_missing');
  assert.equal(verdict([restReview(tl('Requires: Wizard')), restReview('Approved (Quality): ok', { id: 2 })]).reason, 'requires_missing');
  assert.equal(approvalFromApiVerdict({ tier: 'T0', isDraft: false, headSha: HEAD, inputs: inputsOf([restReview(tl('Requires: Quality'))]) }).reason, 'tier_exempt');
});

// ---- the T1 sweep skips with the missing role named; enqueue-pr's refusal text carries reason and detail ----
import { selectT1Candidates } from './t1-enqueue-sweep.mjs';

test('T1 sweep: a PR whose TL approval says Requires: Quality is SKIPPED with the missing role in the reason, and is selected once Quality approves at the head', () => {
  const green = ['ci-gate', 'CodeQL Analysis', 'joint-gv-guard', 'consult-hold-guard'].map((name) => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-11-09T10:00:00Z' }));
  const gql = (body, commitId = HEAD, login = 'ai-triad-reviewer-jpsnover') => ({ body, login, commitId, submittedAt: '2026-11-09T10:29:00Z' });
  const mk = (reviews, restReviews) => ({ number: 1, body: 'Tier: T1\n\nx', headRefOid: HEAD, headRefName: 'devops/t2079-x', baseRefName: 'main', isDraft: false, isInMergeQueue: false, mergeStateStatus: 'BLOCKED', author: 'a', labels: [], isCrossRepository: false, autoMergeRequest: null, contexts: green, reviewDataError: false, files: ['x.mjs'], reviews, comments: [], queueEvents: [], approvalInputs: inputsOf(restReviews) });
  const t = (body) => restReview(body); const q = restReview('Approved (Quality): ok', { id: 2 });
  const skipped = selectT1Candidates([mk([gql(tl('Requires: Quality'))], [t('Approved (Tech Lead): read the diff.' + NL + 'Requires: Quality')])]);
  assert.deepEqual(skipped.enqueue, []); assert.match(skipped.skip[0].reason, /^approval at head is requires_missing: its Tech Lead approval says Requires: Quality; no reviewer-App approval at aaaaaaaaa from: Quality/);
  const both = selectT1Candidates([mk([gql(tl('Requires: Quality')), gql('Approved (Quality): ok')], [t('Approved (Tech Lead): read the diff.' + NL + 'Requires: Quality'), q])]);
  assert.deepEqual(both.enqueue.map((e) => e.number), [1]);
});

test('t/2079 pins: Design-exempt never satisfies another role; the requirement is the UNION over every TL approval at the head, in any order', () => {
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), rv('Design-exempt (Quality): x')], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality']);
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Security')), rv('Design-exempt (Security): x')], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Security']);
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl()), rv(tl('Requires: Quality'))], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality'], 'the second TL approval carries the line');
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), rv(tl())], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality']);
});

// ---- Quality p/262#212: six must-pins on #6824 ----
test('Quality #212 (1): the union is over EVERY Tech Lead approval at the head: A requires Quality, B requires Security, only Quality is present => refused naming Security', () => {
  const v = requiresVerdict({ reviews: [rv(tl('Requires: Quality'), { id: 1 }), rv(tl('Requires: Security'), { id: 2 }), rv('Approved (Quality): ok')], headSha: HEAD, reviewerAppLogin: APP });
  assert.deepEqual([v.ok, v.required, v.missing], [false, ['Quality', 'Security'], ['Security']]);
  assert.match(requiresRefusalText(v, HEAD), /Requires: Quality, Security; no reviewer-App approval at aaaaaaaaa from: Security/);
  const rev = requiresVerdict({ reviews: [rv(tl('Requires: Security')), rv(tl('Requires: Quality')), rv('Approved (Security): ok')], headSha: HEAD, reviewerAppLogin: APP });
  assert.deepEqual(rev.missing, ['Quality'], 'the order of the two TL approvals does not matter');
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), rv(tl('Requires: Security')), rv('Approved (Quality): ok'), rv('Approved (Security): ok')], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
});

test('Quality #212 (2): a role stamp counts only when the body STARTS with Approved (<role>): a review that merely quotes it mid-text does not satisfy', () => {
  for (const quoting of ['see Approved (Security): #1 earlier', 'Approved (Quality): ok, and Approved (Security): quoted', 'Quality: fine. Approved (Security): x', 'x' + NL + 'Approved (Security): on its own line']) {
    const v = requiresVerdict({ reviews: [rv(tl('Requires: Security')), rv(quoting)], headSha: HEAD, reviewerAppLogin: APP });
    assert.deepEqual(v.missing, ['Security'], quoting);
  }
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Security')), rv('  Approved (Security): ok')], headSha: HEAD, reviewerAppLogin: APP }).ok, true, 'leading blanks are fine');
});

test('Quality #212 (3): a Requires: in the middle of a sentence is prose, not a line: no requirement and no unknown role', () => {
  for (const prose of ['this change Requires: Security attention', 'The rebase Requires: Quality at this head to be re-read.', 'note: Requires: Design']) {
    const x = requiredRolesOfBody(tl(prose));
    assert.deepEqual([x.roles, x.unknown], [[], []], prose);
    assert.equal(requiresVerdict({ reviews: [rv(tl(prose))], headSha: HEAD, reviewerAppLogin: APP }).ok, true, prose);
  }
});

test('Quality #212 (4): only a body that STARTS with the Tech Lead head is a TL approval: a Quality body that quotes Approved (Tech Lead): ... Requires: Design imposes nothing', () => {
  const quoting = 'Approved (Quality): ok. For the record the TL wrote:' + NL + 'Approved (Tech Lead): fine' + NL + 'Requires: Design';
  assert.equal(requiredRolesOfBody(quoting).isTechLead, false); assert.deepEqual(requiredRolesOfBody(quoting).roles, []);
  assert.equal(requiresVerdict({ reviews: [rv(quoting)], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
  assert.deepEqual(requiredRolesOfBody('See Approved (Tech Lead): x' + NL + 'Requires: Design').roles, []);
  assert.equal(requiresVerdict({ reviews: [rv('Approved (Security): ok' + NL + 'Approved (Tech Lead): x' + NL + 'Requires: Design')], headSha: HEAD, reviewerAppLogin: APP }).required.length, 0);
});

test('Quality #212 (5): a final period is natural prose: "Requires: Security." names Security (not an unknown role "Security."), also with a list, a stamp suffix and at-the-head', () => {
  for (const [line, roles] of [['Requires: Security.', ['Security']], ['Requires: Quality, Security.', ['Quality', 'Security']], ['Requires: Quality stamp.', ['Quality']], ['Requires: Quality at this head.', ['Quality']], ['Requires: Quality and Security approval.', ['Quality', 'Security']], ['Requires: Design.', ['Design']]]) {
    const x = requiredRolesOfBody(tl(line)); assert.deepEqual([x.roles, x.unknown], [roles, []], line);
  }
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Security.')), rv('Approved (Security): ok')], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
  const two = requiredRolesOfBody(tl('Requires: Security..')); assert.deepEqual([two.roles, two.unknown.length], [[], 1], 'two periods are not a role');
});

test('Quality #212 (6): Tech Lead is an enforceable role: a TL approval naming Tech Lead is satisfied by a Tech Lead approval at the head, and is not an unknown-role refusal', () => {
  const x = requiredRolesOfBody(tl('Requires: Tech Lead')); assert.deepEqual([x.roles, x.unknown], [['Tech Lead'], []]);
  const v = requiresVerdict({ reviews: [rv(tl('Requires: Tech Lead'))], headSha: HEAD, reviewerAppLogin: APP });
  assert.deepEqual([v.ok, v.required, v.unknown, v.missing], [true, ['Tech Lead'], [], []]);
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Tech Lead'), { commitId: OLD })], headSha: HEAD, reviewerAppLogin: APP }).required, [], 'a TL line at an old head requires nothing');
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Quality, Tech Lead')), rv('Approved (Quality): ok')], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
});

test('Quality #212 equivalents pinned together: the stamp/approval suffix is stripped after the list AND on each item (so a mutant dropping both fails)', () => {
  for (const line of ['Requires: Quality stamp, Security approval', 'Requires: Quality stamps and Security approvals', 'Requires: Quality stamp, Security approval at this head.']) assert.deepEqual(requiredRolesOfBody(tl(line)).roles, line.includes('Security') ? ['Quality', 'Security'] : ['Quality'], line);
  assert.deepEqual(requiredRolesOfBody(tl('Requires: Quality stamp, Security approval')).unknown, []);
});

// ---- t/2103 (TL p/143#301): a Design exemption is a COMMENTED reviewer-App review (it is not an approval) and must satisfy `Requires: Design` ----
// #6755 at fe815e96f: rule D passed on the exemption, rule B refused 'no reviewer-App approval ... from: Design'. The earlier tests posted the exemption as APPROVED, which hid it.
const needDesign = () => rv(tl('Requires: Design'));
const designOk = (extra) => requiresVerdict({ reviews: [needDesign(), ...extra], headSha: HEAD, reviewerAppLogin: APP });

test('t/2103: every FORM that satisfies Requires: Design at the head does (the COMMENTED exemption as it is really posted, an APPROVED exemption, a comma after the role, Approved (Design))', () => {
  for (const r of [
    rv('Design-exempt (Design): behaviour-preserving, no user-facing change', { state: 'COMMENTED' }),
    rv('Design-exempt (Design): not user facing', { state: 'APPROVED' }),
    rv('Design-exempt (Design), comma then reason', { state: 'COMMENTED' }),
    rv('Approved (Design): looks right', { state: 'APPROVED' }),
  ]) { const v = designOk([r]); assert.equal(v.ok, true, JSON.stringify(r)); assert.deepEqual(v.missing, []); }
});

test('t/2103: every form that must NOT satisfy it does not: empty reason, another head, another login, another role, a blocked or dismissed review, an Approved (Design) that is only COMMENTED', () => {
  for (const r of [
    rv('Design-exempt (Design):', { state: 'COMMENTED' }),
    rv('Design-exempt (Design):    ', { state: 'COMMENTED' }),
    rv('Design-exempt (Design)', { state: 'COMMENTED' }),
    rv('Design-exempt (Design): x', { state: 'COMMENTED', commitId: OLD }),
    rv('Design-exempt (Design): x', { state: 'COMMENTED', login: 'jpsnover' }),
    rv('Design-exempt (Quality): x', { state: 'COMMENTED' }),
    rv('Design-exempt (Design): x', { state: 'CHANGES_REQUESTED' }),
    rv('Design-exempt (Design): x', { state: 'DISMISSED' }),
    rv('Design-exempt (Design): x', { state: 'PENDING' }),
    rv('Approved (Design): looks right', { state: 'COMMENTED' }),
    rv('Approved (Quality): ok', { state: 'APPROVED' }),
  ]) { const v = designOk([r]); assert.deepEqual(v.missing, ['Design'], JSON.stringify(r)); assert.equal(v.ok, false); }
});

test('t/2103 exempt-unanchored (Quality): a Design-exempt that is NOT at the START of the review body does not satisfy Design: a note that merely contains the phrase, in any position, leaves Design missing', () => {
  for (const body of [
    'Quality note: not the Design-exempt (Design): x line',
    'Note: Design-exempt (Design): fine',
    'see below\nDesign-exempt (Design): on a later line',
    '> Design-exempt (Design): quoted',
    'x Design-exempt (Design): x',
  ]) {
    for (const state of ['COMMENTED', 'APPROVED']) {
      const v = designOk([rv(body, { state })]);
      assert.deepEqual(v.missing, ['Design'], `${state}: ${JSON.stringify(body)}`);
      assert.equal(v.ok, false);
    }
  }
  assert.equal(designOk([rv('Design-exempt (Design): at the start', { state: 'COMMENTED' })]).ok, true, 'the same phrase at the start still satisfies it');
  assert.equal(designOk([rv('  Design-exempt (Design): leading spaces are fine', { state: 'COMMENTED' })]).ok, true);
});

test('t/2103: the COMMENTED Design exemption satisfies Design ONLY: it never stands in for Quality or Security, and an exemption for those roles satisfies nothing', () => {
  const ex = rv('Design-exempt (Design): x', { state: 'COMMENTED' });
  for (const role of ['Quality', 'Security']) assert.deepEqual(requiresVerdict({ reviews: [rv(tl(`Requires: ${role}`)), ex], headSha: HEAD, reviewerAppLogin: APP }).missing, [role], role);
  const exQ = rv('Design-exempt (Quality): x', { state: 'COMMENTED' });
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Quality')), exQ], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality']);
  assert.deepEqual(requiresVerdict({ reviews: [rv(tl('Requires: Quality, Design')), ex], headSha: HEAD, reviewerAppLogin: APP }).missing, ['Quality'], 'Design is met, Quality is still owed');
});

test('t/2103: a COMMENTED review never CARRIES a requirement (only an APPROVED TL review does), and the same shape works through rule B and approvalFromApiVerdict (#6755)', () => {
  assert.equal(requiresVerdict({ reviews: [rv(tl('Requires: Design'), { state: 'COMMENTED' })], headSha: HEAD, reviewerAppLogin: APP }).ok, true);
  const ex = restReview('Design-exempt (Design): behaviour-preserving, no user-facing change', { id: 3, state: 'COMMENTED' });
  assert.equal(ruleT1Approval(prIn([restReview(tl('Requires: Design')), ex])).ok, true, 'rule B');
  assert.equal(ruleT1Approval(prIn([restReview(tl('Requires: Design'))])).ok, false);
  assert.equal(verdict([restReview(tl('Requires: Design')), ex]).reason, 'approved_at_head', 'enqueue-pr / sweeps');
  assert.equal(verdict([restReview(tl('Requires: Design')), { ...ex, commit_id: OLD }]).reason, 'requires_missing');
  assert.equal(verdict([restReview(tl('Requires: Design')), { ...ex, body: 'Design-exempt (Design):' }]).reason, 'requires_missing');
});

// ---- t/2257: the PR DESCRIPTION's Requires lines, ONE parser ----------------------------------------------------------------------------------------------------------
import { requiredRolesOfDescription } from './role-review-verdicts.mjs';

test('t/2257: requiredRolesOfDescription reads the same grammar and role list as a Tech Lead approval (one parser): every form gives the same roles either way', () => {
  for (const line of ['Requires: Quality', 'Requires: Quality, Security', 'requires: quality and security at this head.', 'Requires: Quality stamp', 'Requires: Security & Tech Lead; Design', 'Requires: Second Opinion, Quality']) {
    const viaDescription = requiredRolesOfDescription(`Tier: T0\n\nwhat\n${line}\nmore text`);
    const viaApproval = requiredRolesOfBody(`Approved (Tech Lead): ok\n${line}`);
    assert.deepEqual({ roles: viaDescription.roles, ignored: viaDescription.ignored, unknown: viaDescription.unknown }, { roles: viaApproval.roles, ignored: viaApproval.ignored, unknown: viaApproval.unknown }, line);
  }
  assert.deepEqual(requiredRolesOfDescription('Requires: Quality, Security').roles, ['Quality', 'Security']);
  assert.deepEqual(requiredRolesOfDescription('Requires: Second Opinion').ignored, ['Second Opinion']);
});

test('t/2257: a description with no Requires line requires nothing; a line that merely CONTAINS the word does not count; an unknown role goes to unknown; CRLF is fine', () => {
  assert.deepEqual(requiredRolesOfDescription('Tier: T0\n\nFix a thing.'), { roles: [], ignored: [], unknown: [] });
  assert.deepEqual(requiredRolesOfDescription(null), { roles: [], ignored: [], unknown: [] });
  assert.deepEqual(requiredRolesOfDescription('This change requires: Quality to look'), { roles: [], ignored: [], unknown: [] }, 'mid-sentence is prose, not a line');
  assert.deepEqual(requiredRolesOfDescription('Requires: Quality, Platform Wizard').unknown, ['Platform Wizard']);
  assert.deepEqual(requiredRolesOfDescription('Tier: T0\r\n\r\nRequires: Quality\r\n').roles, ['Quality']);
});

test('t/2257: requiresVerdict with a description: an unmet role is missing and the refusal names the PR description; met by a reviewer-App approval at the head passes; no description line changes nothing', () => {
  const APP = 'app';
  const approval = (role, commitId = 'H') => ({ login: APP, state: 'APPROVED', commitId, body: `Approved (${role}): ok` });
  const unmet = requiresVerdict({ reviews: [], headSha: 'H', reviewerAppLogin: APP, description: 'Tier: T0\n\nRequires: Quality' });
  assert.equal(unmet.ok, false); assert.deepEqual(unmet.missing, ['Quality']);
  assert.match(requiresRefusalText(unmet, 'H'), /^the PR description says Requires: Quality; no reviewer-App approval at H from: Quality/);
  // both sources at once: the wording names both
  const both = requiresVerdict({ reviews: [{ login: APP, state: 'APPROVED', commitId: 'H', body: 'Approved (Tech Lead): ok\nRequires: Security' }], headSha: 'H', reviewerAppLogin: APP, description: 'Requires: Quality' });
  assert.deepEqual(both.required.sort(), ['Quality', 'Security']);
  assert.match(requiresRefusalText(both, 'H'), /^the PR description or its Tech Lead approval says Requires: Quality, Security;/);
  assert.equal(requiresVerdict({ reviews: [approval('Quality')], headSha: 'H', reviewerAppLogin: APP, description: 'Requires: Quality' }).ok, true, 'met');
  assert.equal(requiresVerdict({ reviews: [approval('Quality', 'OLD')], headSha: 'H', reviewerAppLogin: APP, description: 'Requires: Quality' }).ok, false, 'an approval at an old head does not meet it');
  assert.equal(requiresVerdict({ reviews: [approval('Security')], headSha: 'H', reviewerAppLogin: APP, description: 'Requires: Quality' }).ok, false, "another role's approval does not meet it");
  assert.equal(requiresVerdict({ reviews: [], headSha: 'H', reviewerAppLogin: APP, description: 'Tier: T0\n\nnothing' }).ok, true);
  assert.equal(requiresVerdict({ reviews: [], headSha: 'H', reviewerAppLogin: APP }).ok, true, 'no description argument: as before');
  // the old TL-approval-only wording is unchanged when nothing comes from a description
  const tl = requiresVerdict({ reviews: [{ login: APP, state: 'APPROVED', commitId: 'H', body: 'Approved (Tech Lead): ok\nRequires: Quality' }], headSha: 'H', reviewerAppLogin: APP });
  assert.match(requiresRefusalText(tl, 'H'), /^its Tech Lead approval says Requires: Quality/);
});
