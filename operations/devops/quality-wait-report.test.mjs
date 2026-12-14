// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2072: the Quality-wait report. Pure core with fake PR data. Run: node --test operations/devops/quality-wait-report.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main, approvedRole, classOf, fetchPrs, firstStampCohorts, firstStamps, waitingSince, queueOf, renderReport, restampPairs, reviewedSha, stampsOf, stats, summarize, wasDraftAt } from './quality-wait-report.mjs';

const H = (c) => c.repeat(40);
const iso = (d, h, m = 0) => `2026-12-${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`;
const rev = (commit, at, body = 'Approved (Quality): ok', state = 'APPROVED') => ({ state, submittedAt: at, body, commit });
const pr = (over = {}) => ({ number: 1, title: 't', state: 'OPEN', isDraft: false, createdAt: iso('10', 8), headRefOid: H('b'), reviews: [], commits: [{ oid: H('a'), committedDate: iso('10', 9) }, { oid: H('b'), committedDate: iso('10', 12) }], readyEvents: [], ...over });

test('approvedRole: Quality and its aliases; other roles as written; no role is null', () => {
  for (const b of ['Approved (Quality): x', 'Approved (Quality-TechLead): x', 'Approved (Quality TechLead): x', ' Approved (quality): x']) assert.equal(approvedRole(b), 'Quality', b);
  assert.equal(approvedRole('Approved (Security): x'), 'Security'); assert.equal(approvedRole('Changes requested (Quality): x'), null); assert.equal(approvedRole(''), null); assert.equal(approvedRole(undefined), null);
});

test('stats: median and nearest-rank p90; empty and non-finite handled', () => {
  assert.deepEqual(stats([]), { n: 0, median: null, p90: null });
  assert.deepEqual(stats([3, 1, 2]), { n: 3, median: 2, p90: 3 });
  assert.deepEqual(stats([1, 2, 3, 4]), { n: 4, median: 2.5, p90: 4 });
  assert.equal(stats(Array.from({ length: 10 }, (_, i) => i + 1)).p90, 9);
  assert.deepEqual(stats([NaN, 5, Infinity]), { n: 1, median: 5, p90: 5 });
});

test('stampsOf: wait = stamp minus the head commit time; only Quality APPROVED reviews; the FIRST per head; a stamp at an unknown commit is skipped', () => {
  const p = pr({ reviews: [rev(H('a'), iso('10', 13)), rev(H('a'), iso('10', 15)), rev(H('b'), iso('10', 18)), rev(H('b'), iso('10', 19), 'Approved (Security): x'), rev(H('b'), iso('10', 20), 'Approved (Quality): x', 'COMMENTED'), rev(H('z'), iso('10', 20))] });
  const s = stampsOf(p).stamps;
  assert.deepEqual(s.map((x) => [x.head === H('a') ? 'a' : 'b', x.waitHours]), [['a', 4], ['b', 6]]);
});

test('stampsOf: a draft is not waiting: the wait starts at the latest ready-for-review event before the stamp (never negative)', () => {
  const p = pr({ draftEvents: [{ at: iso('10', 14), type: 'ready' }, { at: iso('10', 17), type: 'ready' }], reviews: [rev(H('b'), iso('10', 18))] });
  const [s] = stampsOf(p).stamps; assert.equal(s.waitHours, 1); assert.equal(s.wasDraft, true);
  const early = pr({ draftEvents: [{ at: iso('10', 8), type: 'ready' }], reviews: [rev(H('b'), iso('10', 18))] });
  assert.equal(stampsOf(early).stamps[0].waitHours, 6); assert.equal(stampsOf(early).stamps[0].wasDraft, false);
  const before = pr({ reviews: [rev(H('b'), iso('10', 10))] });
  assert.equal(stampsOf(before).stamps[0].waitHours, 0, 'a stamp dated before the commit (clock skew, a rebase) is 0, not negative');
});

test('summarize: per UTC day, and BEFORE/AFTER the cutoff', () => {
  const st = (at, w) => ({ at: Date.parse(at), waitHours: w });
  const r = summarize([st(iso('10', 10), 2), st(iso('10', 20), 4), st(iso('11', 17), 6), st(iso('11', 19), 1), st(iso('12', 2), 3)], Date.parse('2026-12-11T18:00:00Z'));
  assert.deepEqual(r.days.map((d) => [d.day, d.n, d.median]), [['2026-12-10', 2, 3], ['2026-12-11', 2, 3.5], ['2026-12-12', 1, 3]]);
  assert.equal(r.before.n, 3); assert.equal(r.after.n, 2); assert.equal(r.after.median, 2); assert.equal(r.all.n, 5);
});

test('queueOf: open non-draft PRs whose CURRENT head has no Quality stamp, oldest first; a stamp at an older head still queues; merged, closed and draft PRs never', () => {
  const now = Date.parse('2026-12-11T20:00:00Z');
  const rows = queueOf([
    pr({ number: 1 }),
    pr({ number: 2, reviews: [rev(H('b'), iso('10', 14))] }),
    pr({ number: 3, reviews: [rev(H('a'), iso('10', 10))], commits: [{ oid: H('a'), committedDate: iso('10', 9) }, { oid: H('b'), committedDate: iso('11', 8) }] }),
    pr({ number: 4, isDraft: true }), pr({ number: 5, state: 'MERGED' }), pr({ number: 6, state: 'CLOSED' }),
    pr({ number: 7, draftEvents: [{ at: iso('11', 12), type: 'ready' }] }),
  ], now);
  assert.deepEqual(rows.map((r) => r.pr), [1, 3, 7]);
  assert.equal(rows[0].ageHours, 32); assert.equal(rows[2].readySince, '2026-12-11T12:00:00.000Z');
});

test('queueOf: a Dependabot PR is never in the queue (it is not waiting for Quality), whatever its age; other PRs still are', () => {
  const now = Date.parse('2026-12-11T20:00:00Z');
  const rows = queueOf([pr({ number: 1, author: 'dependabot[bot]' }), pr({ number: 2, author: 'dependabot' }), pr({ number: 3, author: 'someone' })], now);
  assert.deepEqual(rows.map((r) => r.pr), [3]);
});

test('restampPairs: consecutive Quality-stamped heads of one PR', () => {
  const stamps = [{ pr: 1, head: H('a'), at: 1 }, { pr: 1, head: H('b'), at: 2 }, { pr: 1, head: H('c'), at: 3 }, { pr: 2, head: H('d'), at: 1 }];
  assert.deepEqual(restampPairs({ number: 1 }, stamps), [{ pr: 1, from: H('a'), to: H('b') }, { pr: 1, from: H('b'), to: H('c') }]);
  assert.deepEqual(restampPairs({ number: 2 }, stamps), []);
});

test('renderReport: the tables, the queue, the carry-over line (available or not) and every caveat are printed', () => {
  const summary = summarize([{ at: Date.parse(iso('10', 10)), waitHours: 2 }, { at: Date.parse(iso('12', 10)), waitHours: 4 }], Date.parse('2026-12-11T18:00:00Z'));
  const md = renderReport({ repo: 'o/r', generatedAt: '2026-12-12T00:00:00Z', cutoff: '2026-12-11T18:00:00Z', summary, queue: [{ pr: 9, readySince: iso('11', 1), ageHours: 3.04, head: H('e'), title: 'x' }], restamps: { available: false, count: null, pairs: [] }, prCount: 2, stampCount: 2, first: [], cohorts: { t1: { before: { n: 4, queued: 1, unstampedShare: 0.25, stamped: { median: 1, p90: 2 }, lowerBound: { median: 2, p90: 5 }, byClass: { T1: 4 } }, after: { n: 2, queued: 1, unstampedShare: 0.5, stamped: { median: 3, p90: 3 }, lowerBound: { median: 6, p90: 6 }, byClass: { T1: 2 } } }, all: { before: { n: 5, queued: 1, unstampedShare: 0.2, stamped: { median: 1, p90: 2 }, lowerBound: { median: 2, p90: 5 }, byClass: { T1: 4, T0: 1 } }, after: { n: 2, queued: 1, unstampedShare: 0.5, stamped: { median: 3, p90: 3 }, lowerBound: { median: 6, p90: 6 }, byClass: { T1: 2 } } } }, excluded: { other_role: 7, not_approved: 2, draft: 1, no_commit_time: 0, duplicate_head: 3 } });
  for (const re of [/\| 2026-12-10 \| 1 \| 2\.0 \| 2\.0 \|/, /\| BEFORE 2026-12-11T18:00:00Z \| 1 \|/, /\| AFTER 2026-12-11T18:00:00Z \| 1 \|/, /\| #9 \| .* \| 3\.0 \| eeeeeeeee \| x \|/, /not available: approval-carry-over\.mjs is not on this tree/,
    /committedDate is author-controlled/, /review request or ping is not in the API/, /Quality may stamp as a PR comment on the data repos/, /heavy-run lock queue/, /EXCLUDED 13 review\(s\): 7 approvals by another role.*2 not APPROVED.*1 given while the PR was a draft.*3 repeat stamps/, /AFTER the cutoff there are only 1 stamps/, /STAMPED SO FAR vs INCLUDING THE QUEUE AS LOWER BOUNDS/, /a lower bound: the true median is this or higher/, /The PI decides on the second column/, /\| BEFORE, T1\+T2 only \| 4 \(1 queued, 25%\) \| 1\.0 \/ 2\.0 \| 2\.0 \/ 5\.0 \|/, /\| AFTER, every class \| 2 \(1 queued, 50%\) \| 3\.0 \/ 3\.0 \| 6\.0 \/ 6\.0 \|/, /Classes in each cohort/]) assert.match(md, re);
  const md2 = renderReport({ repo: 'o/r', generatedAt: 'x', cutoff: 'c', summary, queue: [], restamps: { available: true, count: 1, pairs: [{ pr: 3, from: H('a'), to: H('b'), avoided: true }, { pr: 3, from: H('b'), to: H('c'), avoided: false }] }, prCount: 0, stampCount: 0 });
  assert.match(md2, /1 of 2 consecutive Quality-stamped head pairs/); assert.match(md2, /- #3: aaaaaaaaa -> bbbbbbbbb/); assert.doesNotMatch(md2, /bbbbbbbbb -> ccccccccc/);
});

test('fetchPrs: pages through the search, maps the GraphQL nodes, and sends a read-only query (no mutation)', () => {
  const calls = [];
  const node = (n) => ({ number: n, title: 'T', state: 'OPEN', isDraft: false, createdAt: iso('10', 1), mergedAt: null, headRefOid: H('a'), reviews: { nodes: [{ state: 'APPROVED', submittedAt: iso('10', 5), body: 'Approved (Quality): ok', commit: { oid: H('a') } }] },
    commits: { nodes: [{ commit: { oid: H('a'), committedDate: iso('10', 2), parents: { totalCount: 1 } } }] }, timelineItems: { nodes: [{ __typename: 'ReadyForReviewEvent', createdAt: iso('10', 3) }] } });
  const pages = [{ pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [node(1), {}] }, { pageInfo: { hasNextPage: false }, nodes: [node(2)] }];
  const ghText = (args) => { calls.push(args); return JSON.stringify({ data: { search: pages[calls.length - 1] } }); };
  const prs = fetchPrs('o/r', '2026-12-09', ghText);
  assert.deepEqual(prs.map((p) => p.number), [1, 2]); assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => !/mutation/i.test(c.join(' ')))); assert.ok(calls[0].includes('q=repo:o/r is:pr updated:>=2026-12-09')); assert.ok(calls[1].includes('cursor=c1'));
  assert.deepEqual(prs[0].draftEvents, [{ at: iso('10', 3), type: 'ready' }]); assert.equal(prs[0].commits[0].parents, 1); assert.equal(prs[0].reviews[0].commit, H('a'));
});

test('t/2072 (Lead p/233#1148): only a body starting "Approved (Quality" counts; every other role, state, draft and repeat is EXCLUDED and counted by reason', () => {
  const p = pr({ reviews: [
    rev(H('b'), iso('10', 14), 'Approved (Tech Lead): x'), rev(H('b'), iso('10', 14), 'Approved (Security): x'), rev(H('b'), iso('10', 14), 'Approved (Design): x'), rev(H('b'), iso('10', 14), 'Approved (Second Opinion): x'),
    rev(H('b'), iso('10', 15), 'Approved (Quality): x', 'COMMENTED'), rev(H('b'), iso('10', 15), 'Changes requested (Quality): x', 'CHANGES_REQUESTED'),
    rev(H('b'), iso('10', 16)), rev(H('b'), iso('10', 17), 'Approved (Quality): again'),
  ] });
  const r = stampsOf(p);
  assert.equal(r.stamps.length, 1); assert.equal(r.stamps[0].waitHours, 4);
  assert.deepEqual(r.excluded, { other_role: 4, not_approved: 2, draft: 0, no_commit_time: 0, duplicate_head: 1 });
});

test('t/2072: a stamp given while the PR was a DRAFT is excluded (events: converted to draft then ready; or draft with no events)', () => {
  const stamp = rev(H('b'), iso('10', 15));
  const ev = [{ at: iso('10', 13), type: 'convert' }, { at: iso('10', 17), type: 'ready' }];
  assert.deepEqual(stampsOf(pr({ draftEvents: ev, reviews: [stamp] })).excluded.draft, 1);
  assert.equal(stampsOf(pr({ draftEvents: ev, reviews: [rev(H('b'), iso('10', 18))] })).stamps.length, 1, 'after the ready event it counts');
  assert.equal(stampsOf(pr({ draftEvents: ev, reviews: [rev(H('b'), iso('10', 12))] })).stamps.length, 1, 'before the conversion it was ready');
  assert.equal(stampsOf(pr({ isDraft: true, reviews: [stamp] })).excluded.draft, 1, 'a draft now with no events was a draft');
  assert.equal(wasDraftAt(pr({ draftEvents: [{ at: iso('10', 13), type: 'ready' }] }), Date.parse(iso('10', 12))), true, 'a first event of ready means it started as a draft');
  assert.equal(wasDraftAt(pr({ draftEvents: [{ at: iso('10', 13), type: 'convert' }] }), Date.parse(iso('10', 12))), false);
});

test('t/2072: the wait runs from the commit the review NAMES ("#N at <sha>"), not the head it was bound to when posted; an unknown or ambiguous sha falls back to the bound commit', () => {
  const commits = [{ oid: H('a') , committedDate: iso('10', 9) }, { oid: 'b'.repeat(39) + '1', committedDate: iso('10', 12) }, { oid: 'b'.repeat(39) + '2', committedDate: iso('10', 12) }];
  assert.equal(reviewedSha('Approved (Quality): #6620 at aaaaaaaaa foo', commits), H('a'));
  assert.equal(reviewedSha('Approved (Quality): at bbbbbbbbb', commits), null, 'ambiguous prefix');
  assert.equal(reviewedSha('Approved (Quality): at deadbeef0', commits), null); assert.equal(reviewedSha('Approved (Quality): nothing', commits), null);
  const p = pr({ commits: [{ oid: H('a'), committedDate: iso('10', 9) }, { oid: H('b'), committedDate: iso('10', 13) }], reviews: [rev(H('b'), iso('10', 15), 'Approved (Quality): #1 at aaaaaaaaa all read')] });
  assert.equal(stampsOf(p).stamps[0].waitHours, 6, 'from the reviewed commit (09:00), not the bound head (13:00)');
});

test('t/2072: firstStamps measures a PR from its creation (or first ready time) to its FIRST Quality stamp', () => {
  const p = pr({ createdAt: iso('10', 8), reviews: [rev(H('a'), iso('10', 13)), rev(H('b'), iso('10', 18))] });
  assert.deepEqual(firstStamps([p]).map((x) => [x.pr, x.waitHours]), [[1, 5]]);
  const d = pr({ createdAt: iso('10', 8), draftEvents: [{ at: iso('10', 12), type: 'ready' }], isDraft: false, reviews: [rev(H('b'), iso('10', 14))] });
  assert.equal(firstStamps([d])[0].waitHours, 2, 'a draft converted at 12:00 waits from 12:00');
  assert.deepEqual(firstStamps([pr()]), []);
});

test('t/2072 classOf: dependabot by author, T0/T1/T2 by the first body line, else no-tier', () => {
  assert.equal(classOf({ author: 'dependabot[bot]', body: 'Tier: T0' }), 'dependabot');
  const NL = String.fromCharCode(10);
  for (const [b, c] of [['Tier: T1' + NL + NL + 'x', 'T1'], [NL + '  Tier: T2', 'T2'], ['Tier: T0', 'T0'], ['no tier here', 'no-tier'], ['x' + NL + 'Tier: T1', 'no-tier'], ['', 'no-tier'], [undefined, 'no-tier']]) assert.equal(classOf({ author: 'a', body: b }), c, String(b));
});

test('t/2072 waitingSince: the later of creation and the latest ready event (optionally not after a time)', () => {
  const p = pr({ createdAt: iso('10', 8), draftEvents: [{ at: iso('10', 12), type: 'ready' }, { at: iso('10', 20), type: 'ready' }] });
  assert.equal(waitingSince(p), Date.parse(iso('10', 20))); assert.equal(waitingSince(p, Date.parse(iso('10', 15))), Date.parse(iso('10', 12))); assert.equal(waitingSince(pr({ createdAt: iso('10', 8) })), Date.parse(iso('10', 8)));
});

test('t/2072 CENSORING (Lead p/233#1150): unstamped open PRs are counted as waits of AT LEAST their age, the lower bound is never below the stamped-only median, the unstamped share is printed, T0/Dependabot are never queued, drafts are not waiting', () => {
  const cutoff = Date.parse(iso('11', 18)); const now = Date.parse(iso('12', 6));
  const t1 = (n, over = {}) => pr({ number: n, body: 'Tier: T1', author: 'a', createdAt: iso('11', 20), commits: [{ oid: H('a'), committedDate: iso('11', 20) }], headRefOid: H('a'), ...over });
  const prs = [
    t1(1, { reviews: [rev(H('a'), iso('11', 22))] }),
    t1(2, { reviews: [rev(H('a'), iso('12', 2))] }),
    t1(3), t1(4),
    t1(5, { isDraft: true }),
    t1(6, { state: 'MERGED' }),
    pr({ number: 7, body: 'Tier: T0', author: 'a', createdAt: iso('11', 20) }), pr({ number: 8, body: 'Tier: T1', author: 'dependabot[bot]', createdAt: iso('11', 20) }),
    t1(9, { createdAt: iso('10', 20), commits: [{ oid: H('a'), committedDate: iso('10', 20) }], reviews: [rev(H('a'), iso('10', 21))] }),
  ];
  const r = firstStampCohorts(prs, cutoff, now, ['T1', 'T2']);
  assert.equal(r.after.n, 4); assert.equal(r.after.queued, 2); assert.equal(r.after.unstampedShare, 0.5);
  assert.deepEqual([r.after.stamped.n, r.after.stamped.median], [2, 4]);
  assert.deepEqual([r.after.lowerBound.n, r.after.lowerBound.median], [4, 8]);
  assert.ok(r.after.lowerBound.median >= r.after.stamped.median);
  assert.deepEqual([r.before.n, r.before.queued, r.before.stamped.median], [1, 0, 1]);
  assert.deepEqual(r.after.byClass, { T1: 4 });
  const all = firstStampCohorts(prs, cutoff, now, null);
  assert.equal(all.after.queued, 2, 'T0 and Dependabot are never counted as queued, even in the every-class view');
  assert.deepEqual(firstStampCohorts([], cutoff, now, null).after, { stamped: { n: 0, median: null, p90: null }, lowerBound: { n: 0, median: null, p90: null }, n: 0, queued: 0, unstampedShare: null, byClass: {} });
});

test('t/2072: the cohort of a PR is when it started waiting, not when it was stamped (a PR made ready before the cutoff and stamped after it is BEFORE)', () => {
  const cutoff = Date.parse(iso('11', 18));
  const p = pr({ number: 1, body: 'Tier: T1', author: 'a', createdAt: iso('11', 10), commits: [{ oid: H('a'), committedDate: iso('11', 10) }], headRefOid: H('a'), reviews: [rev(H('a'), iso('11', 20))] });
  const r = firstStampCohorts([p], cutoff, Date.parse(iso('12', 0)), ['T1']);
  assert.equal(r.before.n, 1); assert.equal(r.after.n, 0); assert.equal(r.before.stamped.median, 10);
});

test('t/2072 main: a whole run over canned GraphQL answers prints the report and writes the JSON (the entry point is exercised, not only the pure parts)', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-'));
  const node = (n, over = {}) => ({ number: n, title: 'T' + n, body: 'Tier: T1', author: { login: 'a' }, state: 'OPEN', isDraft: false, createdAt: iso('11', 20), mergedAt: null, headRefOid: H('a'),
    reviews: { nodes: [] }, commits: { nodes: [{ commit: { oid: H('a'), committedDate: iso('11', 20), parents: { totalCount: 1 } } }] }, timelineItems: { nodes: [] }, ...over });
  const stamped = node(1, { reviews: { nodes: [{ state: 'APPROVED', submittedAt: iso('11', 22), body: 'Approved (Quality): ok', commit: { oid: H('a') } }, { state: 'APPROVED', submittedAt: iso('11', 22), body: 'Approved (Security): ok', commit: { oid: H('a') } }] } });
  const ghText = () => JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [stamped, node(2)] } } });
  const out = []; const err = [];
  try {
    await main(['--out', dir, '--cutoff', '2026-12-11T18:00:00Z'], { ghText, nowMs: Date.parse(iso('12', 6)), log: (m) => out.push(m), errLog: (m) => err.push(m) });
    const md = out.join(String.fromCharCode(10));
    assert.match(md, /2 PRs read, 1 Quality stamps counted/); assert.match(md, /EXCLUDED 1 review\(s\): 1 approvals by another role/);
    assert.match(md, /\| AFTER, T1\+T2 only \| 2 \(1 queued, 50%\) \| 2\.0 \/ 2\.0 \| 6\.0 \/ 10\.0 \|/); assert.match(md, /## Queue: .*\(1, oldest first\)/);
    const file = path.join(dir, '2026-12-12.json'); assert.ok(fs.existsSync(file)); const j = JSON.parse(fs.readFileSync(file, 'utf8')); assert.equal(j.stamps.length, 1); assert.equal(j.cohorts.t1.after.queued, 1);
    out.length = 0; await main(['--no-write'], { ghText, nowMs: Date.parse(iso('12', 6)), log: (m) => out.push(m), errLog: (m) => err.push(m) });
    assert.equal(fs.readdirSync(dir).length, 1, '--no-write writes nothing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('t/2072 CodeQL js/insecure-temporary-file: the default report folder is under %LOCALAPPDATA%\\aitriad\\quality-wait only; no temp-directory fallback: unset or relative LOCALAPPDATA throws Goal/Problem/Location/Next Steps', async () => {
  const { reportDir } = await import('./quality-wait-report.mjs'); const path = (await import('node:path')).default;
  const base = path.resolve('/localapp');
  assert.equal(reportDir({ LOCALAPPDATA: base }), path.join(base, 'aitriad', 'quality-wait'));
  for (const env of [{}, { LOCALAPPDATA: '' }, { LOCALAPPDATA: 'relative/dir' }, { TMP: '/tmp', TEMP: '/tmp' }]) {
    assert.throws(() => reportDir(env), (e) => /^Goal:/.test(e.message) && /\nProblem: LOCALAPPDATA is not set/.test(e.message) && /\nLocation: reportDir/.test(e.message) && /\nNext Steps: .*--out.*--no-write/.test(e.message), JSON.stringify(env));
  }
  assert.ok(!reportDir({ LOCALAPPDATA: base, TMP: '/tmp' }).startsWith(path.resolve('/tmp')));
});

test('t/2072: main without --out and without LOCALAPPDATA refuses to write (exit-1 error from the CLI wrapper), but --no-write and --out still work', async () => {
  const ghText = () => JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [] } } });
  const saved = process.env.LOCALAPPDATA; delete process.env.LOCALAPPDATA;
  try {
    const out = []; const err = [];
    await assert.rejects(() => main(['--cutoff', '2026-12-11T18:00:00Z'], { ghText, nowMs: Date.parse(iso('12', 6)), log: (m) => out.push(m), errLog: (m) => err.push(m) }), /LOCALAPPDATA is not set/);
    await main(['--no-write'], { ghText, nowMs: Date.parse(iso('12', 6)), log: (m) => out.push(m), errLog: (m) => err.push(m) });
    const fsm = await import('node:fs'); const osm = await import('node:os'); const pm = (await import('node:path')).default;
    const dir = fsm.mkdtempSync(pm.join(osm.tmpdir(), 'qw-out-'));
    try { await main(['--out', dir], { ghText, nowMs: Date.parse(iso('12', 6)), log: (m) => out.push(m), errLog: (m) => err.push(m) }); assert.equal(fsm.readdirSync(dir).length, 1, '--out given: the default folder is never computed, so no LOCALAPPDATA is needed'); } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
  } finally { if (saved !== undefined) process.env.LOCALAPPDATA = saved; }
});
