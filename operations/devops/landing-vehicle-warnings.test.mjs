// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2916 (t/2886, TL t/2884): the two WARN-ONLY landing-vehicle signals and the ticket-table scope.
//   1. ticketTableFacts counts tickets only in a table with a Ticket column (t/2886#3), proved on the REAL two-table body of merged #8191.
//   2. newTicketsAfterFirstReview: a ticket id that first appears in a commit committed after the PR's first review, proved on the REAL data of #7837.
//   3. changedLinesOverCap: more than 400 changed non-test, non-generated lines, proved on the REAL files of #7837 and at the 400/401 boundary.
//   4. The wiring in check-pr-vehicle.mjs: annotations only, never a different exit code, every unreadable list a visible warning.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PR_COMMITS_API_LIMIT, checkPrVehicle, readWarningFacts, runCheck, warningLines } from './check-pr-vehicle.mjs';
import { REQUIRES_ROLES, requiredRolesOfDescription } from './role-review-verdicts.mjs';
import {
  PR_FILES_API_LIMIT, SLICE_LINE_CAP, changedLinesOverCap, isGeneratedPath, isTestPath, landingWarnings, newTicketsAfterFirstReview, ticketIdsIn, ticketTableFacts, vehicleVerdict, warningAnnotation,
} from './landing-vehicle.mjs';

const FIX = new URL('./fixtures/landing-warnings/', import.meta.url);
const pr7837 = JSON.parse(readFileSync(new URL('pr7837.json', FIX), 'utf8'));
const twoTables = readFileSync(new URL('pr8191-two-tables-body.md', FIX), 'utf8');

// ── 1. ticketTableFacts: the per-ticket table only ───────────────────────────────────────────────────────────────────────────────
test('t/2886#3 on the REAL body of #8191 (ticket table + Behaviour to test table): only the 12 tickets of the ticket table count', () => {
  const f = ticketTableFacts(twoTables);
  assert.deepEqual(f.tickets, ['t/2307', 't/2690', 't/2691', 't/2692', 't/2731', 't/2736', 't/2777', 't/2780', 't/2815', 't/2816', 't/2862', 't/2900']);
  assert.equal(f.owners.length, 7);
  // Before the fix this body counted 14: t/543 and t/2828 come from the Behaviour table's Source cells. Neither is a row of the ticket table.
  assert.ok(!f.tickets.includes('t/543') && !f.tickets.includes('t/2828'));
});

test('the Behaviour to test table alone contributes no ticket and no owner (it has no Ticket column)', () => {
  const behaviour = twoTables.slice(twoTables.indexOf('## Behaviour to test'));
  assert.ok(/t\/543/.test(behaviour), 'the fixture really names tickets in that table');
  assert.deepEqual(ticketTableFacts(behaviour), { tickets: [], owners: [] });
});

test('a feature PR with 3 tickets only in a Behaviour table is TOO SMALL; the same body with a ticket table of 3 is a feature (vehicleVerdict, the enqueue path)', () => {
  const behaviourOnly = ['| Behaviour or condition | Source | Test |', '|---|---|---|', '| a | t/1 | x |', '| b | t/2 | y |', '| c | t/3 | z |'].join('\n');
  const pr = (body) => ({ headRefName: 'feat/t9-thing', author: 'someone', createdAt: '2026-12-22T00:00:00Z', body });
  assert.equal(vehicleVerdict({ pr: pr(behaviourOnly), nowIso: '2026-12-22T12:00:00Z' }).reason, 'feature_too_small');
  const ticketTable = ['| Ticket | Owner |', '|---|---|', '| t/1 | A |', '| t/2 | A |', '| t/3 | A |'].join('\n');
  assert.equal(vehicleVerdict({ pr: pr(ticketTable + '\n\n' + behaviourOnly), nowIso: '2026-12-22T12:00:00Z' }).reason, 'feature');
});

test('ticket column header variants are recognised (Ticket, Tickets, Ticket(s), bold, any case); other headers are not', () => {
  const body = (h) => [`| ${h} | Owner |`, '|---|---|', '| t/10 | A |'].join('\n');
  for (const h of ['Ticket', 'Tickets', 'ticket', 'TICKETS', '**Ticket**', 'Ticket(s)', '`Ticket`']) assert.deepEqual(ticketTableFacts(body(h)).tickets, ['t/10'], h);
  for (const h of ['Source', 'Ticketing', 'Ref', 'Issue', 'Tickets owned']) assert.deepEqual(ticketTableFacts(body(h)).tickets, [], h);
});

test('owners are unchanged by the scope fix: an Owner column counts wherever it is, a table without a Ticket column adds owners but no tickets', () => {
  const body = ['| Area | Owner |', '|---|---|', '| t/5 docs | Alice |', '| t/6 code | Bob |'].join('\n');
  assert.deepEqual(ticketTableFacts(body), { tickets: [], owners: ['alice', 'bob'] });
});

test('two tables each with a Ticket column both count (the ticket table is any table with that header), and a body with no table has nothing', () => {
  const body = ['| Ticket | Owner |', '|---|---|', '| t/1 | A |', '', 'text', '', '| Ticket | What |', '|---|---|', '| t/2 | x |'].join('\n');
  assert.deepEqual(ticketTableFacts(body).tickets, ['t/1', 't/2']);
  assert.deepEqual(ticketTableFacts('no table, t/9 in prose'), { tickets: [], owners: [] });
  assert.deepEqual(ticketTableFacts(undefined), { tickets: [], owners: [] });
});

// ── 2. newTicketsAfterFirstReview ────────────────────────────────────────────────────────────────────────────────────────────────
test('t/2886#1 on the REAL commits and reviews of #7837: five tickets first appear after the first review, in order, each with its commit', () => {
  const r = newTicketsAfterFirstReview({ commits: pr7837.commits, reviews: pr7837.reviews });
  assert.equal(r.ok, true);
  assert.equal(r.firstReviewAt, '2026-12-17T19:06:27.000Z');
  assert.deepEqual(r.newTickets.map((n) => [n.ticket, n.sha.slice(0, 9)]), [['t/2505', '00766f58d'], ['t/2476', '74b8d5d9f'], ['t/2497', '72ff16ada'], ['t/2498', 'cc4c4b17d'], ['t/2519', 'cb37763ab']]);
  // tickets already named before the first review are NOT reported when they appear again later (t/2518, t/2520, t/2522, t/2523)
  for (const old of ['t/2518', 't/2520', 't/2521', 't/2522', 't/2523', 't/2489']) assert.ok(!r.newTickets.some((n) => n.ticket === old), old);
});

const c = (sha, headline, date) => ({ sha, headline, committerDate: date });
const rev = (t, state = 'APPROVED') => ({ state, submittedAt: t });

test('freeze boundary: a commit AT the first review time counts as before; one millisecond later counts as after', () => {
  const reviews = [rev('2026-12-17T10:00:00.000Z')];
  const at = newTicketsAfterFirstReview({ commits: [c('a'.repeat(40), 't/1: x', '2026-12-17T10:00:00Z'), c('b'.repeat(40), 't/2: y', '2026-12-17T10:00:00Z')], reviews });
  assert.deepEqual(at.newTickets, []);
  const after = newTicketsAfterFirstReview({ commits: [c('a'.repeat(40), 't/1: x', '2026-12-17T09:00:00Z'), c('b'.repeat(40), 't/2: y', '2026-12-17T10:00:00.001Z')], reviews });
  assert.deepEqual(after.newTickets.map((n) => n.ticket), ['t/2']);
});

test('freeze: the FIRST review is the earliest submitted one of any state; a pending review (no time) is ignored; no review means nothing to report', () => {
  const commits = [c('a'.repeat(40), 't/1: x', '2026-12-17T09:00:00Z'), c('b'.repeat(40), 't/2: y', '2026-12-17T11:00:00Z')];
  const r = newTicketsAfterFirstReview({ commits, reviews: [rev('2026-12-17T12:00:00Z'), rev('2026-12-17T10:00:00Z', 'CHANGES_REQUESTED'), { state: 'PENDING' }] });
  assert.equal(r.firstReviewAt, '2026-12-17T10:00:00.000Z');
  assert.deepEqual(r.newTickets.map((n) => n.ticket), ['t/2']);
  assert.deepEqual(newTicketsAfterFirstReview({ commits, reviews: [] }), { ok: true, firstReviewAt: null, newTickets: [] });
  assert.deepEqual(newTicketsAfterFirstReview({ commits, reviews: [{ state: 'PENDING' }] }), { ok: true, firstReviewAt: null, newTickets: [] });
  // t/2916#21: the STATE excludes a pending review even when it carries a time
  assert.deepEqual(newTicketsAfterFirstReview({ commits, reviews: [{ state: 'PENDING', submittedAt: '2026-12-17T10:00:00Z' }] }), { ok: true, firstReviewAt: null, newTickets: [] });
});

test('freeze: a ticket in several later commits is reported once, with the first of them; commits are ordered by time, not by list order', () => {
  const reviews = [rev('2026-12-17T10:00:00Z')];
  const commits = [c('c'.repeat(40), 't/3: later', '2026-12-17T12:00:00Z'), c('b'.repeat(40), 't/3: first', '2026-12-17T11:00:00Z'), c('a'.repeat(40), 't/1: before', '2026-12-17T09:00:00Z')];
  const r = newTicketsAfterFirstReview({ commits, reviews });
  assert.equal(r.newTickets.length, 1);
  assert.equal(r.newTickets[0].sha, 'b'.repeat(40));
});

test('freeze: a headline naming two tickets reports only the one that is new; a headline with no ticket reports none', () => {
  const r = newTicketsAfterFirstReview({ commits: [c('a'.repeat(40), 't/1 (PI): x', '2026-12-17T09:00:00Z'), c('b'.repeat(40), 't/1, t/4: tests', '2026-12-17T11:00:00Z'), c('d'.repeat(40), 'Merge branch main', '2026-12-17T11:30:00Z')], reviews: [rev('2026-12-17T10:00:00Z')] });
  assert.deepEqual(r.newTickets.map((n) => n.ticket), ['t/4']);
});

test('freeze: documented false positive of a warn-only signal: a rewritten branch (every commit re-committed after the review) reports every ticket', () => {
  const r = newTicketsAfterFirstReview({ commits: [c('a'.repeat(40), 't/1: x', '2026-12-18T09:00:00Z'), c('b'.repeat(40), 't/2: y', '2026-12-18T09:01:00Z')], reviews: [rev('2026-12-17T10:00:00Z')] });
  assert.deepEqual(r.newTickets.map((n) => n.ticket), ['t/1', 't/2']);
});

test('freeze fails SAFE on bad data (ok:false with a reason, never a throw and never a guess)', () => {
  const good = [c('a'.repeat(40), 't/1: x', '2026-12-17T09:00:00Z')];
  assert.equal(newTicketsAfterFirstReview({ commits: 'no', reviews: [] }).ok, false);
  assert.equal(newTicketsAfterFirstReview({ commits: good, reviews: null }).ok, false);
  assert.equal(newTicketsAfterFirstReview({}).ok, false);
  assert.equal(newTicketsAfterFirstReview().ok, false);
  assert.match(newTicketsAfterFirstReview({ commits: [{ sha: 'deadbeef1234', headline: 't/1: x' }], reviews: [] }).reason, /deadbeef1/);
  assert.match(newTicketsAfterFirstReview({ commits: good, reviews: [{ state: 'APPROVED', submittedAt: 'not a time' }] }).reason, /unreadable submitted time/);
});

test('ticketIdsIn: distinct ids in order of appearance, not parts of longer tokens', () => {
  assert.deepEqual(ticketIdsIn('t/2505 and t/2476, t/2505 again; at/12 and t/12x? t/7'), ['t/2505', 't/2476', 't/7']);
  assert.deepEqual(ticketIdsIn(undefined), []);
});

// ── 3. changedLinesOverCap ───────────────────────────────────────────────────────────────────────────────────────────────────────
test('t/2886#2 on the REAL files of #7837: 824 non-test lines in 28 files (21 test files not counted), over the 400 cap', () => {
  const r = changedLinesOverCap({ files: pr7837.files });
  assert.deepEqual(r, { ok: true, counted: 824, over: true, cap: 400, files: 28, excludedTest: 21, excludedGenerated: 0, truncated: false });
  assert.equal(r.files + r.excludedTest + r.excludedGenerated, pr7837.files.length);
  const all = pr7837.files.reduce((a, f) => a + f.additions + f.deletions, 0);
  assert.equal(all, pr7837.pr.additions + pr7837.pr.deletions, 'the fixture is the whole PR');
  assert.ok(all - r.counted > 0, 'the tests really were left out');
});

const file = (filename, additions, deletions = 0) => ({ filename, additions, deletions });

test('size boundary: exactly 400 changed lines does not warn, 401 does (additions + deletions)', () => {
  assert.equal(SLICE_LINE_CAP, 400);
  assert.equal(changedLinesOverCap({ files: [file('a.mjs', 400)] }).over, false);
  assert.equal(changedLinesOverCap({ files: [file('a.mjs', 401)] }).over, true);
  assert.equal(changedLinesOverCap({ files: [file('a.mjs', 200, 200)] }).over, false);
  assert.equal(changedLinesOverCap({ files: [file('a.mjs', 200, 201)] }).over, true);
  assert.equal(changedLinesOverCap({ files: [file('a.mjs', 150), file('b.mjs', 150), file('c.mjs', 101)] }).counted, 401);
  assert.equal(changedLinesOverCap({ files: [], cap: 0 }).over, false);
  assert.equal(changedLinesOverCap({ files: [file('a.mjs', 51)], cap: 50 }).over, true);
});

test('t/2916#3: test code and test data are recognised under this repo\'s REAL naming, test/ helpers included (paths are real tracked files)', () => {
  const real = [
    'summary-viewer/src/test/setupDataRootGuard.ts', 'operations/devops/cohesion/test/helpers/fixture.mjs', // the two the Lead named
    'lib/debate/promptParity/briefPreD.test.ts', 'tests/PrePushPwshDiscovery.Tests.ps1', 'scripts/ci/__tests__/stray-file-guard.test.mjs', 'taxonomy-editor/smoke/topic-pages.smoke.mjs',
    'lib/dictionary/__tests__/render_fixtures/x.json', 'tests/snapshots/prompts/a.txt', 'tests/fixtures/new-oped/a.json', 'tests/mutation-packets/p.json', 'lib/debate/harvestOnSave.mutation-packet.json',
    'lib/debate/promptParity/snapshots/turn-pipeline/briefStagePrompt@skeptic.txt', 'scripts/test_something.py', 'a/b/foo_test.go', 'a/b/foo-test.mjs', 'x/y/__mocks__/m.js',
    'a/test-support/s.ts', 'a/test-baselines/b.json', 'a/test-data/d.json', 'a/prompt-test/p.ts', 'a/load-test/l.js', 'a/x.fixture.json', 'a/x.snap',
  ];
  for (const p of real) assert.equal(isTestPath(p), true, p);
  const notTests = ['operations/devops/landing-vehicle.mjs', 'taxonomy-editor/src/server/index.ts', 'contest.mjs', 'lib/latest/x.ts', 'mytests/x.mjs', 'src/testing.ts', 'docs/testing.md', 'scripts/AITriad/Public/Test-Thing.ps1', 'src/attest/x.ts', 'a/protest.mjs'];
  for (const p of notTests) assert.equal(isTestPath(p), false, p);
  // the two helpers the Lead named do not count towards the cap
  assert.equal(changedLinesOverCap({ files: [file('summary-viewer/src/test/setupDataRootGuard.ts', 500), file('operations/devops/cohesion/test/helpers/fixture.mjs', 500)] }).over, false);
});

test('t/2916#6: REAL design, docs and harness files under mocks/, smoke/ and docs/ are NOT test material: >400 changed lines in them must warn', () => {
  // real tracked paths (git ls-files, 2026-12-22): docs/ux/mocks holds 50 HTML design mocks; taxonomy-editor/smoke holds the Playwright harness beside the *.smoke.* specs
  const real = [
    'docs/ux/mocks/debate-statement-after.html', 'docs/ux/mocks/debate-statement-before.html', 'docs/ux/mocks/debate-statement-initial.html',
    'taxonomy-editor/smoke/serve-topics.mjs', 'taxonomy-editor/smoke/playwright.config.mjs', 'taxonomy-editor/smoke/run-smoke.mjs', 'taxonomy-editor/smoke/README.md',
    'taxonomy-editor/smoke/computed-style-invariance.manifest.mjs', 'taxonomy-editor/smoke/invariance-capture.mjs',
  ];
  for (const p of real) {
    assert.equal(isTestPath(p), false, p);
    const size = changedLinesOverCap({ files: [file(p, 401)] });
    assert.deepEqual([size.over, size.counted, size.files, size.excludedTest], [true, 401, 1, 0], p);
  }
  // directory names never make something under docs/ test material (documentation and design), only a test FILE NAME does
  for (const p of ['docs/ux/mocks/x.html', 'docs/design/fixtures/a.json', 'docs/design/snapshots/a.png', 'docs/anything/tests/plan.md', 'docs/testing/test-data/notes.md', 'DOCS/ux/__tests__/x.html']) {
    assert.equal(isTestPath(p), false, p);
    assert.equal(changedLinesOverCap({ files: [file(p, 500)] }).over, true, p);
  }
  assert.equal(isTestPath('docs/specs/thing.test.md'), true, 'a test FILE NAME still counts under docs/');
  // the broad names that ARE test data in this repo still are, outside docs/
  for (const p of ['lib/debate/promptParity/snapshots/turn-pipeline/briefStagePrompt@skeptic.txt', 'operations/devops/fixtures/pr-facts/pr-6185-approvals-stale-after-push.json',
    'lib/debate/promptParity/fixtures/taxonomy-mini/taxonomy/Origin/skeptic.json', 'lib/extraction/fixtures/t1474-truncated-reply.txt', 'research/comp-linguist/fixtures/saf-167-repro.json',
    'taxonomy-editor/smoke/topic-pages.smoke.mjs', 'taxonomy-editor/smoke/fixtures/computed-style-invariance.json']) {
    assert.equal(isTestPath(p), true, p);
    assert.equal(changedLinesOverCap({ files: [file(p, 10_000)] }).over, false, p);
  }
  // a mixed PR: 450 lines of design mocks and 3,000 lines of snapshots = over, counted 450
  const mixed = changedLinesOverCap({ files: [file('docs/ux/mocks/debate-statement-after.html', 450), file('lib/debate/promptParity/snapshots/turn-pipeline/a.txt', 3000)] });
  assert.deepEqual([mixed.counted, mixed.over, mixed.files, mixed.excludedTest], [450, true, 1, 1]);
});

test('size: test files and generated files are not counted; look-alikes are', () => {
  const lots = 10_000;
  for (const p of ['x.test.mjs', 'a/b/x.spec.ts', 'tests/helper.mjs', 'a/__tests__/s.js', 'tests/Foo.Tests.ps1', 'Foo.Tests.ps1', 'x.test.mjs'.toUpperCase().toLowerCase()]) {
    assert.equal(isTestPath(p), true, p);
    assert.equal(changedLinesOverCap({ files: [file(p, lots)] }).over, false, p);
  }
  for (const p of ['a.generated.ts', 'lib/x.generated.json', 'package-lock.json', 'deploy/function/package-lock.json', 'pnpm-lock.yaml', 'a/yarn.lock']) {
    assert.equal(isGeneratedPath(p), true, p);
    assert.equal(changedLinesOverCap({ files: [file(p, lots)] }).over, false, p);
  }
  for (const p of ['contest.mjs', 'latest/x.mjs', 'mytests/x.mjs', 'src/tests-helper.mjs', 'generated.ts', 'a.generatedx.ts', 'package-lock.json.md', 'docs/testing.md']) {
    assert.equal(isTestPath(p) || isGeneratedPath(p), false, p);
    assert.equal(changedLinesOverCap({ files: [file(p, 401)] }).over, true, p);
  }
  const mixed = changedLinesOverCap({ files: [file('a.mjs', 300), file('a.test.mjs', 900), file('package-lock.json', 700)] });
  assert.deepEqual([mixed.counted, mixed.files, mixed.excludedTest, mixed.excludedGenerated, mixed.over], [300, 1, 1, 1, false]);
});

test('t/2916#3: a file list cut at the API limit is ALWAYS an annotation, even when what was read is under the cap, all tests, or has no added lines', () => {
  const mk = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const cases = [
    ['3000 small files, far under the cap in lines (0 added)', mk(PR_FILES_API_LIMIT, (i) => file(`f${i}.mjs`, 0, 0))],
    ['3000 TEST files only (nothing counted)', mk(PR_FILES_API_LIMIT, (i) => file(`tests/t${i}.test.mjs`, 50))],
    ['3000 generated files only', mk(PR_FILES_API_LIMIT, (i) => file(`g${i}.generated.ts`, 50))],
    ['3000 files, 100 counted lines', mk(PR_FILES_API_LIMIT, (i) => file(`f${i}.mjs`, i < 100 ? 1 : 0))],
  ];
  for (const [label, files] of cases) {
    const size = changedLinesOverCap({ files });
    assert.equal(size.truncated, true, label);
    assert.equal(size.over, false, label);
    const w = landingWarnings({ size, prNumber: 9 });
    assert.equal(w.length, 1, label);
    assert.match(w[0], /^::warning title=landing-vehicle%3A slice size incomplete::/, label);
    assert.match(w[0], /may be cut/, label);
    assert.match(w[0], /says nothing about the files not read/, label);
  }
  // one file fewer than the limit is complete: no annotation when under the cap
  assert.deepEqual(landingWarnings({ size: changedLinesOverCap({ files: mk(PR_FILES_API_LIMIT - 1, (i) => file(`f${i}.mjs`, 0)) }), prNumber: 9 }), []);
  // cut AND over the cap: ONE annotation that says both
  const both = landingWarnings({ size: changedLinesOverCap({ files: mk(PR_FILES_API_LIMIT, (i) => file(`f${i}.mjs`, 1)) }), prNumber: 9 });
  assert.equal(both.length, 1);
  assert.match(both[0], /3000 non-test, non-generated changed lines in 3000 file\(s\).*already exceeds the cap/);
  // and through the public production function with the real reader on a 3000-file list
  const facts = readWarningFacts('o/r', 9, fakeGh({ fileCount: PR_FILES_API_LIMIT }).exec);
  const lines = warningLines({ facts, prNumber: 9, freeze: false });
  assert.equal(lines.filter((l) => /slice size incomplete/.test(l)).length, 1);
});

test('size: a file list as long as the API limit may be cut (truncated), and unusable counts fail safe', () => {
  assert.equal(PR_FILES_API_LIMIT, 3000);
  const many = Array.from({ length: PR_FILES_API_LIMIT }, (_, i) => file(`f${i}.mjs`, 1));
  assert.equal(changedLinesOverCap({ files: many }).truncated, true);
  assert.equal(changedLinesOverCap({ files: many.slice(1) }).truncated, false);
  for (const bad of [file('a.mjs', '5'), file('a.mjs', 5.5), file('a.mjs', -1), { additions: 1, deletions: 1 }, null]) assert.equal(changedLinesOverCap({ files: [bad] }).ok, false);
  assert.equal(changedLinesOverCap({ files: 'no' }).ok, false);
  assert.equal(changedLinesOverCap().ok, false);
});

// ── 4. annotations and the check-pr-vehicle wiring ───────────────────────────────────────────────────────────────────────────────
test('warningAnnotation escapes the title and the message so a headline cannot inject a workflow command', () => {
  const a = warningAnnotation('t:itle,x', '50% done\r\n::error::injected');
  assert.equal(a, '::warning title=t%3Aitle%2Cx::50%25 done%0D%0A::error::injected');
  assert.ok(!a.includes('\n'));
  assert.equal(a.split('\n').length, 1);
});

test('landingWarnings: nothing for a clean result; one line per new ticket; one for the size; "at least" when truncated', () => {
  assert.deepEqual(landingWarnings({ freeze: { ok: true, firstReviewAt: null, newTickets: [] }, size: { ok: true, over: false }, prNumber: 1 }), []);
  assert.deepEqual(landingWarnings({}), []);
  const w = landingWarnings({ freeze: newTicketsAfterFirstReview({ commits: pr7837.commits, reviews: pr7837.reviews }), size: changedLinesOverCap({ files: pr7837.files }), prNumber: 7837 });
  assert.equal(w.length, 6);
  assert.ok(w.every((l) => l.startsWith('::warning title=landing-vehicle%3A ') && !l.includes('\n')));
  assert.match(w[0], /#7837: t\/2505 first appears in commit 00766f58d/);
  assert.match(w[5], /changes 824 non-test, non-generated lines in 28 file\(s\) \(cap 400; 21 test and 0 generated/);
  const cut = landingWarnings({ size: { ok: true, over: true, counted: 9999, files: 5, cap: 400, excludedTest: 0, excludedGenerated: 0, truncated: true }, prNumber: 2 });
  assert.equal(cut.length, 1);
  assert.match(cut[0], /slice size incomplete/);
  assert.match(cut[0], /hold 9999 non-test, non-generated changed lines.*already exceeds the cap/);
  assert.match(w[0], /Warning only/);
});

/** A fake `gh api --paginate <path> --jq .[]|tojson` serving the #7837 fixture in the REST shapes, so readWarningFacts' real parsing runs. */
function fakeGh({ failPath = null, commitCount = null, fileCount = null } = {}) {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    assert.equal(cmd, 'gh');
    assert.equal(args[0], 'api');
    assert.ok(args.includes('--paginate'));
    const p = args[args.indexOf('--paginate') + 1];
    if (failPath && p.includes(failPath)) throw Object.assign(new Error(`gh: ${failPath} failed`), { stderr: 'HTTP 502' });
    if (p.includes('/commits')) {
      const base = pr7837.commits.map((x) => ({ sha: x.sha, commit: { message: `${x.headline}\n\nbody line`, committer: { date: x.committerDate }, author: { date: x.authorDate } } }));
      const list = commitCount ? Array.from({ length: commitCount }, (_, i) => base[i % base.length]) : base;
      return list.map((x) => JSON.stringify(x)).join('\n');
    }
    if (p.includes('/reviews')) return pr7837.reviews.map((r) => JSON.stringify({ state: r.state, submitted_at: r.submittedAt, commit_id: r.commitId })).join('\n');
    if (p.includes('/files')) {
      const base = pr7837.files.map((f) => ({ filename: f.filename, additions: f.additions, deletions: f.deletions, status: f.status }));
      const list = fileCount ? Array.from({ length: fileCount }, (_, i) => base[i % base.length]) : base;
      return list.map((x) => JSON.stringify(x)).join('\n');
    }
    throw new Error('unexpected path ' + p);
  };
  return { exec, calls };
}

test('readWarningFacts parses the REST lists (headline = first line of the message) and asks for exactly the three pull-request lists', () => {
  const { exec, calls } = fakeGh();
  const facts = readWarningFacts('AI-Rosetta-Stone/ai-triad-research', 7837, exec);
  assert.deepEqual(facts.errors, []);
  assert.equal(facts.commits.length, 27);
  assert.equal(facts.commits[0].headline, pr7837.commits[0].headline);
  assert.equal(facts.reviews.length, 15);
  assert.equal(facts.files.length, 49);
  assert.deepEqual(calls.map((c) => c[c.indexOf('--paginate') + 1]).sort(), [
    'repos/AI-Rosetta-Stone/ai-triad-research/pulls/7837/commits?per_page=100',
    'repos/AI-Rosetta-Stone/ai-triad-research/pulls/7837/files?per_page=100',
    'repos/AI-Rosetta-Stone/ai-triad-research/pulls/7837/reviews?per_page=100',
  ]);
  assert.ok(calls.every((c) => c.includes('--jq') && c.includes('.[]|tojson')));
});

test('readWarningFacts isolates failures: one unreadable list leaves the other two, and says which', () => {
  for (const [path, nullKey] of [['/reviews', 'reviews'], ['/commits', 'commits'], ['/files', 'files']]) {
    const facts = readWarningFacts('o/r', 5, fakeGh({ failPath: path }).exec);
    assert.equal(facts[nullKey], null, nullKey);
    assert.equal(facts.errors.length, 1, nullKey);
    assert.match(facts.errors[0], new RegExp(`could not read the ${nullKey === 'files' ? 'changed files' : nullKey}`));
    for (const other of ['commits', 'reviews', 'files'].filter((k) => k !== nullKey)) assert.ok(Array.isArray(facts[other]), `${other} still read`);
  }
});

test('readWarningFacts: a commit list at the API limit is NOT used (it may be cut); a malformed repo or number reads nothing and never calls gh', () => {
  const limited = readWarningFacts('o/r', 5, fakeGh({ commitCount: PR_COMMITS_API_LIMIT }).exec);
  assert.equal(limited.commits, null);
  assert.match(limited.errors[0], /250 entries, the API's limit/);
  const calls = [];
  const never = (...a) => { calls.push(a); throw new Error('must not be called'); };
  for (const [repo, n] of [['', 5], ['no slash', 5], ['o/r', 0], ['o/r', 1.5], ['o/r', '5'], [undefined, 5]]) {
    const f = readWarningFacts(repo, n, never);
    assert.deepEqual([f.commits, f.reviews, f.files], [null, null, null]);
    assert.equal(f.errors.length, 1);
  }
  assert.equal(calls.length, 0);
  assert.equal(readWarningFacts('o/r', 5, () => 'not json at all').commits, null);
});

test('warningLines on the real #7837 data: five freeze warnings and one size warning, no "not evaluated" noise', () => {
  const facts = readWarningFacts('o/r', 7837, fakeGh().exec);
  const w = warningLines({ facts, prNumber: 7837 });
  assert.equal(w.length, 6);
  assert.equal(w.filter((l) => /new ticket after the first review/.test(l)).length, 5);
  assert.equal(w.filter((l) => /large slice/.test(l)).length, 1);
  assert.ok(!w.some((l) => /not fully evaluated/.test(l)));
});

test('warningLines: every unreadable or unusable list is ONE visible warning that names it; the other signal still runs', () => {
  const noCommits = readWarningFacts('o/r', 7837, fakeGh({ failPath: '/commits' }).exec);
  const w = warningLines({ facts: noCommits, prNumber: 7837 });
  assert.equal(w.filter((l) => /large slice/.test(l)).length, 1, 'the size signal still runs');
  assert.equal(w.filter((l) => /new ticket after/.test(l)).length, 0);
  const note = w.filter((l) => /not fully evaluated/.test(l));
  assert.equal(note.length, 1);
  assert.match(note[0], /could not read the commits/);
  assert.match(note[0], /warnings only, so this check is not affected/);
  // unusable data (a commit without a date, a file without counts) is named too, not skipped
  const bad = warningLines({ facts: { commits: [{ sha: 'abc', headline: 't/1: x' }], reviews: [], files: [{ filename: 'a.mjs', additions: 'x', deletions: 1 }], errors: [] }, prNumber: 3 });
  assert.equal(bad.length, 1);
  assert.match(bad[0], /no usable date/);
  assert.match(bad[0], /no usable line counts/);
  assert.match(warningLines({ facts: null, prNumber: 3 })[0], /no data was read/);
});

const envFor = (over = {}) => ({ PR_HEAD_REF: 'train/renderer-20261218a', PR_AUTHOR: 'someone', PR_NUMBER: '7837', PR_IS_DRAFT: 'true', PR_CREATED_AT: '2026-12-17T18:57:38Z', PR_BODY: '', GITHUB_REPOSITORY: 'AI-Rosetta-Stone/ai-triad-research', ...over });
const NOW = '2026-12-22T12:00:00Z';

test('runCheck: the warnings are added and the verdict is UNCHANGED (exit 0, same lines) for a train and a feature PR', () => {
  const readFacts = (repo, n) => readWarningFacts(repo, n, fakeGh().exec);
  const without = runCheck(envFor(), NOW, { readFacts: () => ({ commits: [], reviews: [], files: [], errors: [] }) });
  const withW = runCheck(envFor(), NOW, { readFacts });
  assert.equal(withW.code, 0);
  assert.equal(without.code, 0);
  assert.deepEqual(withW.lines, without.lines);
  assert.equal(withW.warnings.length, 6);
  assert.deepEqual(without.warnings, []);
  const feat = runCheck(envFor({ PR_HEAD_REF: 'feat/t7837-big-thing' }), NOW, { readFacts });
  assert.equal(feat.code, 0);
  assert.equal(feat.warnings.length, 1, 'a feature PR gets the size warning only (t/2886#1: the freeze rule is for trains)');
  assert.match(feat.warnings[0], /large slice/);
  assert.ok(!feat.warnings.some((w) => /new ticket after the first review/.test(w)));
});

test('runCheck asks the reader for the freeze data ONLY for a train, and the real reader then makes exactly one API call (the file list) for a feature PR', () => {
  const asked = [];
  const spy = (repo, n, opts) => { asked.push(opts); return { commits: [], reviews: [], files: [], errors: [] }; };
  runCheck(envFor(), NOW, { readFacts: spy });
  runCheck(envFor({ PR_HEAD_REF: 'feat/t7837-big-thing' }), NOW, { readFacts: spy });
  assert.deepEqual(asked, [{ freeze: true }, { freeze: false }]);
  const { exec, calls } = fakeGh();
  const facts = readWarningFacts('o/r', 7837, exec, { freeze: false });
  assert.equal(calls.length, 1);
  assert.match(calls[0][calls[0].indexOf('--paginate') + 1], /\/files\?per_page=100$/);
  assert.deepEqual([facts.commits, facts.reviews, facts.errors], [null, null, []]);
  assert.equal(facts.files.length, 49);
  // a facts object that DOES carry commits and reviews never produces freeze warnings when freeze is off
  const all = readWarningFacts('o/r', 7837, fakeGh().exec);
  assert.equal(warningLines({ facts: all, prNumber: 7837, freeze: false }).length, 1);
  assert.equal(warningLines({ facts: all, prNumber: 7837 }).length, 6);
});

test('runCheck: a refused vehicle, a non-train/feature branch and an incident get no warning reads at all', () => {
  let reads = 0;
  const readFacts = () => { reads += 1; return { commits: [], reviews: [], files: [], errors: [] }; };
  const refused = runCheck(envFor({ PR_HEAD_REF: 'some-random-branch' }), NOW, { readFacts });
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.warnings, []);
  const incident = runCheck(envFor({ PR_HEAD_REF: 'incident/t5-outage' }), NOW, { readFacts });
  assert.deepEqual(incident.warnings, []);
  assert.equal(reads, 0);
});

test('runCheck: a throwing reader, a missing PR number or a missing repo become a visible warning and NEVER change the exit code', () => {
  const boom = runCheck(envFor(), NOW, { readFacts: () => { throw new Error('socket hang up\nstack'); } });
  assert.equal(boom.code, 0);
  assert.equal(boom.warnings.length, 1);
  assert.match(boom.warnings[0], /^::warning title=landing-vehicle%3A warning checks not evaluated::#7837: socket hang up stack/);
  const noNumber = runCheck(envFor({ PR_NUMBER: '' }), NOW, { readFacts: () => { throw new Error('must not be called'); } });
  assert.equal(noNumber.code, 0);
  assert.match(noNumber.warnings[0], /PR_NUMBER is missing or invalid/);
  const noRepo = runCheck(envFor({ GITHUB_REPOSITORY: '' }), NOW);
  assert.equal(noRepo.code, 0);
  assert.match(noRepo.warnings[0], /repository or the PR number is missing or malformed/);
});

test('the CLI as GitHub runs it (a real node process, no gh on PATH): exit 0, the verdict line, and one visible warning instead of silence', () => {
  const script = fileURLToPath(new URL('./check-pr-vehicle.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script], { env: { ...envFor({ PR_HEAD_REF: 'train/devops-20261222a' }), PATH: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /landing vehicle: train\/devops-20261222a is allowed \(train\)\./);
  const w = r.stdout.split('\n').filter((l) => l.startsWith('::warning'));
  assert.equal(w.length, 1);
  assert.match(w[0], /warning checks not fully evaluated::#7837: could not read the commits/);
  assert.match(w[0], /could not read the reviews/);
  assert.match(w[0], /could not read the changed files/);
});

// ---- t/2865 (TL t/2865#11): the two PR-open checks -- the feature ticket table and unknown roles in Requires: lines ----

const T2865_NOW = '2026-12-24T12:00:00Z';   // after the cutover (2026-11-25) and the grandfather window, so no grandfather applies
const prF = (over = {}) => ({ headRefName: 'feat/t2865-check', author: 'jsnov', createdAt: '2026-12-24T00:00:00Z', number: 4242, isDraft: false, body: '', ...over });

test('t/2865: a feat/ PR with too small a ticket table FAILS when ready, with the vehicleRefusalMessage text enqueue-pr prints', () => {
  const r = checkPrVehicle({ pr: prF({ body: 'Tier: T1\n\nA one-ticket change with no ticket table.\n' }), repo: 'o/r', nowIso: T2865_NOW });
  assert.equal(r.ok, false);
  assert.match(r.lines[0], /^enqueue-pr: refusing to arm\/enqueue #4242 on o\/r \(feature_too_small\)\./);
  assert.match(r.lines[0], /a feature PR needs 3\+ tickets or 2\+ owners/);
});

test('t/2865: the same PR as a DRAFT passes with a ::warning:: annotation (the body may be unfinished)', () => {
  const r = checkPrVehicle({ pr: prF({ isDraft: true, body: 'Tier: T1\n\nA one-ticket change with no ticket table.\n' }), repo: 'o/r', nowIso: T2865_NOW });
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /^::warning title=/);
  assert.match(r.lines[0], /feature_too_small/);
});

test('t/2865: a feat/ PR whose ticket table names 3+ tickets passes (the rule is really checked at PR open now)', () => {
  const body = 'Tier: T1\n\n| Ticket | Owner |\n| --- | --- |\n| t/1 | a |\n| t/2 | b |\n| t/3 | a |\n';
  const r = checkPrVehicle({ pr: prF({ body }), repo: 'o/r', nowIso: T2865_NOW });
  assert.equal(r.ok, true);
  assert.match(r.lines[0], /feature branch; its ticket table was checked at PR open and is complete/);
});

test('t/2865: an incident branch keeps its pass (the INCIDENT-ticket rule stays an enqueue-time check)', () => {
  const r = checkPrVehicle({ pr: prF({ headRefName: 'incident/t9-x', body: '' }), repo: 'o/r', nowIso: T2865_NOW });
  assert.equal(r.ok, true);
  assert.match(r.lines[0], /INCIDENT-ticket rule is checked when it is enqueued/);
});

test('t/2865: an unknown role in a Requires: line fails a ready PR and warns a draft, naming what was written, the known roles and the form to write', () => {
  // The two REAL fixtures from the edit history (GraphQL userContentEdits): #7853's original line and #7849's original body line.
  const fixtures = [
    ['#7853', 'Requires: Quality (review at the head)'],
    ['#7849', 'Requires: Quality. Tests run: moveRelations, restatement, debateTitle, resynthesizeSaved (207 passed); pre-push delta run 9,440 passed.'],
  ];
  for (const [name, line] of fixtures) {
    const parsed = requiredRolesOfDescription(`Tier: T1\n\n${line}\n`);
    assert.ok(parsed.unknown.length >= 1, `${name}: the parser must put something in unknown`);
    const ready = checkPrVehicle({ pr: prF({ headRefName: 'train/devops-20261224c', body: `Tier: T1\n\n${line}\n` }), repo: 'o/r', nowIso: T2865_NOW });
    assert.equal(ready.ok, false, name);
    assert.match(ready.lines[0], /naming a role this check does not know/);
    assert.match(ready.lines[0], new RegExp(`known roles: ${REQUIRES_ROLES.join(', ')}`));
    assert.match(ready.lines[0], /write the line as: Requires: Quality, Security/);
    const draft = checkPrVehicle({ pr: prF({ headRefName: 'train/devops-20261224c', isDraft: true, body: `Tier: T1\n\n${line}\n` }), repo: 'o/r', nowIso: T2865_NOW });
    assert.equal(draft.ok, true, name);
    assert.match(draft.lines[0], /^::warning title=/);
  }
});

test('t/2865: a clean Requires: line adds no finding, and Second Opinion is ignored (left to another gate), not unknown', () => {
  // A feat/ PR with a complete ticket table AND a clean Requires line: no finding, the check passes.
  const body = 'Tier: T1\n\n| Ticket | Owner |\n| --- | --- |\n| t/1 | a |\n| t/2 | b |\n| t/3 | a |\n\nRequires: Quality, Security\n';
  const r = checkPrVehicle({ pr: prF({ body }), repo: 'o/r', nowIso: T2865_NOW });
  assert.equal(r.ok, true);
  assert.match(r.lines[0], /ticket table was checked at PR open and is complete/);
  const so = requiredRolesOfDescription('Requires: Second Opinion');
  assert.deepEqual(so.unknown, []);
  assert.deepEqual(so.ignored, ['Second Opinion']);
});
