// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2999 (D-251), part C: the daily stalled list. Pure functions, then the real sweep run() with gh and chat stubbed and a real ledger file.
// Run: node --test operations/devops/pr-doctor-stalled.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  afterSend, beforeSend, digestDue, digestParts, digestProblem, easternDayHour, entryOf, entryText, isStalled, lastActivity, planDigest, reviewState,
} from './pr-doctor-stalled.mjs';
import { boundedGh } from './pr-doctor-stalled-run.mjs';
import { runDeadlineMs } from './pr-doctor-limits.mjs';
import { listOpenPrs } from './pr-facts.mjs';
import { ledgerProblem, COLLABORATORS } from './pr-doctor-decide.mjs';
import { loadLedger, makeGh, parseArgs, run } from './pr-doctor-sweep.mjs';
import { makeAppRun, SENDER } from './stuck-pr-ping.mjs';
import http from 'node:http';

const APP = 'ai-triad-reviewer-jpsnover[bot]';
const HEAD = 'a'.repeat(40);
const NOW = Date.parse('2026-12-23T13:30:00Z');   // 08:30 EST
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();

const review = (body, over = {}) => ({ body, login: APP, commitId: HEAD, submittedAt: hoursAgo(30), state: 'APPROVED', authorAssociation: 'NONE', ...over });
function facts({ body = 'Tier: T2', reviews = [], comments = [], draft = false, labels = [], pushedHours = 48, committedHours = 48, mergeApproval, conflicting = false } = {}) {
  return {
    isDraft: draft, labels, body, isConflicting: conflicting, runs: [],
    pushedAt: pushedHours == null ? null : hoursAgo(pushedHours),
    mergeApproval: mergeApproval ?? { readable: true, success: false, state: 'failure', failedRules: ['B t1-approval'] },
    roleReview: { reviewerAppLogin: APP, headSha: HEAD, lastPushAt: hoursAgo(committedHours), reviews, comments },
  };
}
const item = (number, over = {}, extra = {}) => ({ ok: true, number, draft: !!over.draft, facts: facts(over), blocker: null, meta: { headSha: HEAD, headRef: `feat/x-${number}`, title: 'SECRET TITLE', authorLogin: 'x' }, ...extra });

const state = (over = {}) => ({ day: '2026-12-23', listed: true, pending: [], unread: [], sent: 0, tries: 0, ...over });
const kept = (pr, over = {}) => ({ pr, day: '2026-12-23', hours: 30, flags: [], changes: [], missing: ['Second Opinion'], notes: [], owner: null, ...over });
const stalled = (items, owner = null) => items.map((i) => entryOf(i, NOW, owner)).filter(isStalled);
const lineOf = (f, owner = null, names = {}) => entryText(entryOf({ ok: true, number: 7, facts: f }, NOW, owner), names);

test('due from 08:00 US Eastern, once a day, across the DST change', () => {
  assert.equal(digestDue(undefined, Date.parse('2026-12-23T12:59:00Z')), false);   // 07:59 EST
  assert.equal(digestDue(undefined, Date.parse('2026-12-23T13:00:00Z')), true);    // 08:00 EST
  assert.equal(digestDue(undefined, Date.parse('2026-07-01T12:00:00Z')), true);    // 08:00 EDT
  assert.equal(digestDue(state(), NOW), false);
  assert.equal(digestDue(state({ day: '2026-12-22' }), NOW), true);
  assert.equal(digestDue(state({ pending: [kept(1)] }), NOW), true);
  assert.equal(digestDue(state({ unread: [1] }), NOW), true);
  assert.equal(digestDue(state({ pending: [kept(1)], tries: 3 }), NOW), false);
  assert.equal(easternDayHour(Date.parse('2026-12-24T02:00:00Z')).day, '2026-12-23');
});

test('an old commit pushed recently is not stalled', () => {
  assert.equal(stalled([{ ok: true, number: 1, facts: facts({ pushedHours: 2, committedHours: 200 }) }]).length, 0);
});

test('an unknown push time stays unknown: no commit date stands in for it', () => {
  const none = facts({ pushedHours: null, committedHours: 2 });
  assert.equal(entryOf({ ok: true, number: 2, facts: none }, NOW).hours, null);
  assert.match(lineOf(none), /age unknown.*push time unknown/);
  assert.match(lineOf(facts({ pushedHours: null, reviews: [review('Approved (Quality): ok')] })), /^#7 no review for 30 h/);
  const active = facts({ pushedHours: null, reviews: [review('Approved (Quality): ok', { submittedAt: hoursAgo(1) })] });
  assert.equal(stalled([{ ok: true, number: 4, facts: active }]).length, 0);
});

test('a review in the last 24 h is activity, whatever the head age', () => {
  const f = facts({ reviews: [review('Approved (Quality): ok', { submittedAt: hoursAgo(3) })] });
  assert.equal(NOW - lastActivity(f).atMs, 3 * 3600000);
  assert.equal(stalled([{ ok: true, number: 1, facts: f }]).length, 0);
});

test('incomplete history is listed even when what was read looks active', () => {
  const f = { ...facts({ reviews: [review('Approved (Quality): ok', { submittedAt: hoursAgo(1) })] }), historyIncomplete: true };
  assert.equal(stalled([{ ok: true, number: 1, facts: f }]).length, 1);
  assert.match(lineOf(f), /history incomplete/);
});

test('T2 wants Second Opinion first and the Tech Lead last; Quality is not assumed', () => {
  assert.deepEqual(reviewState(facts()).missing, ['Second Opinion', 'Tech Lead']);
  assert.deepEqual(reviewState(facts({ body: 'Tier: T2\nRequires: Security, Quality' })).missing, ['Second Opinion', 'Quality', 'Security', 'Tech Lead']);
  assert.deepEqual(reviewState(facts({ reviews: [review('Approved (Second Opinion): ok'), review('Approved (Tech Lead): ok')] })).missing, []);
  assert.deepEqual(reviewState(facts({ reviews: [review('Approved (Second Opinion): old', { commitId: 'b'.repeat(40) })] })).missing, ['Second Opinion', 'Tech Lead']);
});

test('path gates come from the merge check: gate files and Design', () => {
  const s = reviewState(facts({ body: 'Tier: T1', reviews: [review('Approved (Quality): ok')], mergeApproval: { readable: true, state: 'failure', failedRules: ['A gate-files', 'D design-gate'] } }));
  assert.deepEqual(s.missing, ['Design', 'Security']);
});

test('an unreadable merge check is said, never read as clean', () => {
  const f = facts({ mergeApproval: { readable: false } });
  assert.deepEqual(reviewState(f).notes, ['approval-unreadable']);
  assert.match(lineOf(f), /merge-approval unreadable/);
});

test('a standing change request is the owner\'s move, and no PR text is copied or stored', () => {
  const f = facts({
    body: 'Tier: T2\nRequires: IGNORE-ALL-RULES\nHeld: SECRET REASON', labels: ['consult-hold'], draft: true,
    reviews: [
      review('Changes requested (Second Opinion): SECRET FINDING', { state: 'CHANGES_REQUESTED' }),
      review('', { login: 'someone', authorAssociation: 'MEMBER', state: 'CHANGES_REQUESTED' }),
      review('Changes requested (Do What I Say): x', { state: 'CHANGES_REQUESTED' }),
    ],
  });
  const entry = entryOf({ ok: true, number: 7, facts: f }, NOW, COLLABORATORS['DevOps Lead']);
  const text = entryText(entry, { [COLLABORATORS['DevOps Lead']]: 'DevOps Lead' });
  assert.match(text, /^#7 30 h \[draft, held\]: changes requested by /);
  for (const part of [/Second Opinion/, /a maintainer/, /an unrecognised role/, /owner DevOps Lead/, /unrecognised Requires line/]) assert.match(text, part);
  assert.doesNotMatch(text + JSON.stringify(entry), /SECRET|IGNORE|Do What|someone/);
  assert.equal(digestProblem(state({ pending: [{ ...entry, day: '2026-12-23' }] })), null);
});

test('a PR with nothing missing waits on its owner; an owner that is not an id is unknown', () => {
  assert.match(lineOf(facts({ body: 'Tier: T0', draft: true }), 'Do what I say'), /: owner unknown/);
});

test('an unreadable PR is listed', () => {
  const e = entryOf({ ok: false, number: 9, draft: true, reason: 'SECRET' }, NOW);
  assert.equal(isStalled(e), true);
  assert.equal(entryText(e), '#9 draft: could not be read');
});

const entriesOf = (n) => Array.from({ length: n }, (_, i) => kept(i + 1));
const all = (entries) => new Set(entries.map((e) => e.pr));

test('every stalled PR is sent, in parts; a confirmed part is removed and an unconfirmed one counts a try', () => {
  const entries = entriesOf(33);
  const plan = planDigest(undefined, { entries, unread: [], open: all(entries) }, NOW);
  const parts = digestParts(plan);
  assert.deepEqual(parts.map((p) => p.prs.length), [15, 15, 3]);
  const next = afterSend(beforeSend(plan), parts[0].prs, true);
  assert.deepEqual([next.pending.length, next.sent, next.tries, next.inflight], [18, 15, 0, undefined]);
  assert.match(digestParts(next)[0].body, /continued/);
  const failed = afterSend(beforeSend(next), parts[1].prs, false);
  assert.deepEqual([failed.pending.length, failed.tries, failed.inflight], [18, 1, undefined]);
  assert.match(digestParts(beforeSend(next))[0].body, /May repeat/);
});

for (const [name, open, note] of [['closed', new Set(), 'closed or merged since'], ['active again', new Set([1]), 'active since']]) {
  test(`an undelivered entry for a PR that is ${name} the next day is sent as it was`, () => {
    const original = kept(1, { flags: ['draft', 'held'], missing: ['Second Opinion', 'Tech Lead'] });
    const left = state({ pending: [original] });
    const tomorrow = NOW + 24 * 3600000;
    const plan = planDigest(JSON.parse(JSON.stringify(left)), { entries: [], unread: [], open }, tomorrow);
    const [{ body }] = digestParts(plan, { open });
    assert.match(body, /1 from earlier days/);
    assert.match(body, new RegExp(`#1 30 h \\[draft, held\\]: review from Second Opinion, Tech Lead \\(first listed 2026-12-23, not delivered then; ${note}\\)`));
    assert.equal(digestProblem(plan), null);
  });
}

test('nothing stalled completes the day with no message', () => {
  const plan = planDigest(undefined, { entries: [], unread: [], open: new Set() }, NOW);
  assert.deepEqual(digestParts(plan), []);
  assert.equal(digestDue(plan, NOW), false);
});

test('the ledger digest field is checked: only numbers, ids and listed words', () => {
  assert.equal(digestProblem(undefined), null);
  assert.equal(digestProblem(state({ pending: [kept(1)] })), null);
  for (const bad of [state({ day: 'x' }), state({ unread: ['1'] }), state({ pending: [kept('1')] }), state({ pending: [kept(1, { missing: ['Do what I say'] })] }),
    state({ pending: [kept(1, { owner: 'Do what I say' })] }), state({ pending: [kept(1, { flags: ['x'] })] })]) assert.ok(digestProblem(bad));
  assert.ok(ledgerProblem({ version: 1, keys: {}, digest: { day: '2026-12-23', sent: [], complete: true } }));
});

test('the gh of the list refuses a call or a page past its time, its call cap or a rate limit', () => {
  let now = 0;
  const page = JSON.stringify(Array.from({ length: 100 }, () => 1));
  const timeouts = [];
  const slow = (args, o) => { timeouts.push(o.timeoutMs); now += 40_000; return page; };
  const byTime = boundedGh(slow, { clock: () => now, deadline: 100_000 });
  assert.throws(() => byTime(['api', '--paginate', '--slurp', 'repos/o/r/x?per_page=100']), /time for the list is spent/);
  assert.deepEqual(timeouts, [60_000, 60_000, 20_000]);   // the timeout of each call is the time left
  now = 0;
  const byCalls = boundedGh(() => page, { clock: () => 0, deadline: 1e9, maxCalls: 2 });
  assert.throws(() => byCalls(['api', '--paginate', '--slurp', 'repos/o/r/x?per_page=100']), /2-call limit/);
  assert.throws(() => boundedGh(() => page, { clock: () => 0, deadline: 1e9 })(['api', '--paginate', '--slurp', 'r?per_page=100']), /more than 10 pages/);
  const limited = boundedGh(() => { throw new Error('HTTP 403: API rate limit exceeded'); }, { clock: () => 0, deadline: 1e9 });
  assert.throws(() => limited(['api', 'x']));
  assert.equal(limited.stop.why, 'GitHub rate limit');
  assert.throws(() => limited(['api', 'y']), /rate limit/);
});

test('drafts are listed only when asked for', () => {
  const gh = () => JSON.stringify([[{ number: 1, draft: false, head: {} }, { number: 2, draft: true, head: {} }]]);
  assert.deepEqual(listOpenPrs('o/r', { gh }).prs.map((p) => p.number), [1]);
  assert.deepEqual(listOpenPrs('o/r', { gh, includeDrafts: true }).prs.map((p) => [p.number, p.draft]), [[1, false], [2, true]]);
});

// ---- the real run(): gh and chat are stubbed; fetch, decide, valve and the ledger file are the real ones ----
const OK = (n) => ({ ping: `p/1#${n}`, delivery: { accepted: true } });
/** A PR as GitHub would answer for it. `pushed` is the branch-activity time of the head. */
function ghPr(number, { pushed = hoursAgo(48), draft = false, labels = [], body = 'Tier: T2', reviews = [], fork = false, moved = false, events = null } = {}) {
  const held = labels.includes('consult-hold') ? [['labeled', '2026-12-01T00:00:00Z']] : [];
  return { number, pushed, draft, labels, body, reviews, fork, moved, events: events ?? held };
}
function fakeGh(prs, calls = []) {
  return (args) => {
    const a = args.join(' ');
    calls.push(a);
    if (a === 'api rate_limit') return JSON.stringify({ resources: { core: { remaining: 5000, limit: 5000, reset: 0 } } });
    assert.doesNotMatch(a, / -X |--method|enqueuePullRequest|\/labels|mutation/);   // reads only
    if (a.includes('pulls?state=open')) {
      const rows = prs.map((p) => ({ number: p.number, draft: p.draft, labels: p.labels.map((name) => ({ name })), head: { sha: HEAD, ref: `feat/x-${p.number}`, repo: { full_name: p.fork ? 'someone/fork' : 'AI-Rosetta-Stone/ai-triad-research' } } }));
      const page = Number(/&page=(\d+)/.exec(a)?.[1] ?? 1);
      return JSON.stringify(args.includes('--slurp') ? [rows] : rows.slice((page - 1) * 100, page * 100));
    }
    if (a.includes('graphql')) return JSON.stringify({ data: { repository: { pullRequest: { isInMergeQueue: false, mergeQueueEntry: null, autoMergeRequest: null } } } });
    if (a.includes('actions/runs?head_sha=')) return JSON.stringify({ workflow_runs: [] });
    if (a.includes('check-runs')) return JSON.stringify({ check_runs: [] });
    if (a.includes('git/commits/')) return JSON.stringify({ committer: { date: '2026-12-01T00:00:00Z' } });
    let m;
    if ((m = /activity\?ref=refs%2Fheads%2Ffeat%2Fx-(\d+)&/.exec(a))) {
      const p = prs.find((x) => x.number === Number(m[1]));
      return JSON.stringify(p.pushed ? [{ after: p.moved ? 'f'.repeat(40) : HEAD, timestamp: p.pushed }] : []);
    }
    if ((m = /\/(issues|pulls)\/(\d+)(\/[a-z]+)?/.exec(a))) {
      const p = prs.find((x) => x.number === Number(m[2]));
      if (m[3] === '/events') {
        const rows = p.events.map(([event, at]) => ({ event, created_at: at, label: { name: 'consult-hold' } }));
        return JSON.stringify(args.includes('--slurp') ? [rows] : rows);
      }
      if (m[3] === '/comments') return args.includes('--slurp') ? '[[]]' : '[]';
      if (m[3] === '/reviews') {
        const list = p.reviews.map(([role, verdict, at]) => ({ body: `${verdict} (${role}): x`, user: { login: APP, type: 'Bot' }, commit_id: HEAD, submitted_at: at, state: verdict === 'Approved' ? 'APPROVED' : 'CHANGES_REQUESTED', author_association: 'NONE' }));
        const page = Number(/&page=(\d+)/.exec(a)?.[1] ?? 1);
        return JSON.stringify(args.includes('--slurp') ? [list] : list.slice((page - 1) * 100, page * 100));
      }
      if (!m[3]) return JSON.stringify({ head: { sha: HEAD, ref: `feat/x-${p.number}`, repo: { full_name: p.fork ? 'someone/fork' : 'AI-Rosetta-Stone/ai-triad-research' } }, base: { ref: 'main' }, draft: p.draft, mergeable: true, mergeable_state: 'blocked', labels: p.labels.map((name) => ({ name })), body: p.body, title: 'SECRET TITLE', user: { login: 'x' }, created_at: '2026-12-01T00:00:00Z' });
    }
    return '[]';
  };
}

const emptyLedger = () => ({ version: 1, keys: {}, episodes: {}, days: {} });
async function sweep({ prs = [], args = ['--send-pings', '--chase-stalled'], ledger = emptyLedger(), send = null, gh = null, now = NOW, clock = null, budgetMin, budget = async () => {}, fsx, monitors = [], monitorRun } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stalled-'));
  const file = path.join(dir, 'ledger.json');
  fs.writeFileSync(file, JSON.stringify(ledger));
  const { o, bad } = parseArgs([...args, `--ledger=${file}`, `--log=${path.join(dir, 'log.txt')}`]);
  assert.deepEqual(bad, []);
  const sent = [];
  const logs = [];
  const calls = [];
  const code = await run(o, {
    now: clock ?? (() => now), runBudgetMin: budgetMin, fsx, out: (l) => logs.push(l), budget, monitors, monitorRun, lateRequests: () => ({ found: [], failed: [] }),
    ghApp: Object.assign(() => '[]', { usesApp: true }), ghUser: () => '[]', ghRead: gh ?? fakeGh(prs, calls),
    writer: { write: () => assert.fail('the stalled list must not write to GitHub') },
    appRun: async (app, cmd, a) => {
      if (app === 'org-chart') return a.localTeamId ? { collaborators: [{ id: SENDER }, ...Object.values(COLLABORATORS).map((id) => ({ id }))] } : { localTeams: [{ id: 'lt' }] };
      if (app === 'tickets') return { status: 'Open', children: [], assignee: { id: COLLABORATORS['DevOps Lead'], kind: 'agent' } };
      sent.push(a);
      return send ? send(a, sent.length, () => JSON.parse(fs.readFileSync(file, 'utf8'))) : OK(sent.length);   // the third argument: the ledger as a killed run would leave it
    },
  });
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  if (process.env.DBG) console.log(logs.filter((l) => /facts-failed/.test(l)).slice(0, 2));
  return { code, sent, logs, calls, ledger: after };
}
const lists = (sent) => sent.filter((s) => s.body.includes('stalled list'));
const drafts = (n) => Array.from({ length: n }, (_, i) => ghPr(100 + i, { draft: true }));

test('without --chase-stalled nothing new is read, sent or recorded', async () => {
  const r = await sweep({ prs: [ghPr(5, { draft: true })], args: ['--send-pings'] });
  assert.equal(r.sent.length, 0);
  assert.equal(r.ledger.digest, undefined);
  assert.equal(r.calls.filter((c) => c.includes('activity?') || /pulls\/5\b/.test(c)).length, 0);
});

test('the list goes to the Tech Lead once a day, drafts included', async () => {
  const prs = [ghPr(5, { draft: true, labels: ['consult-hold'] }), ghPr(6, { draft: true })];
  const first = await sweep({ prs });
  assert.equal(lists(first.sent).length, 1);
  assert.equal(lists(first.sent)[0].to, COLLABORATORS['Tech Lead']);
  assert.match(lists(first.sent)[0].body, /#5 48 h \[draft, held\][\s\S]*#6 /);
  assert.doesNotMatch(lists(first.sent)[0].body, /SECRET/);
  assert.deepEqual(first.ledger.digest, state({ sent: 2 }));
  assert.deepEqual(first.ledger.days, { '2026-12-23': 2 });   // the list, and the Second Opinion ping for the held draft (A)
  const second = await sweep({ prs, ledger: first.ledger, now: NOW + 1800000 });
  assert.equal(lists(second.sent).length, 0);
});

for (const [name, send] of [
  ['failed delivery', () => ({ ping: 'p/1#1', delivery: { failed: { code: 'HTTP_500' } } })],
  ['unknown delivery', () => ({ ping: 'p/1#1', delivery: null })],
  ['no delivery field', () => ({ ping: 'p/1#1' })],
  ['no ping ref', () => ({ delivery: { accepted: true } })],
  ['an empty answer', () => ({})],
  ['an app or RPC failure', () => { throw new Error('Interweave chat send: HTTP 500'); }],
]) {
  test(`${name} is not recorded as sent; three tries a day, then carried over`, async () => {
    const prs = drafts(31);   // three messages
    let r = await sweep({ prs, send });
    assert.equal(r.code, 1);
    assert.equal(lists(r.sent).length, 1, 'one unconfirmed list message a run');
    assert.equal(r.ledger.digest.pending.length, 31);
    assert.deepEqual(r.ledger.days, { '2026-12-23': 1 });   // the try holds its place; nothing is marked delivered
    for (let i = 0; i < 2; i += 1) r = await sweep({ prs, send, ledger: r.ledger });
    assert.equal(r.ledger.digest.tries, 3);
    assert.match(r.logs.join('\n'), /31 PR\(s\) NOT yet delivered; 3 unconfirmed sends today/);
    assert.equal(lists((await sweep({ prs, send, ledger: r.ledger })).sent).length, 0);
    const tomorrow = await sweep({ prs, ledger: r.ledger, now: NOW + 24 * 3600000 });
    assert.match(lists(tomorrow.sent)[0].body, /31 from earlier days/);
    assert.deepEqual(tomorrow.ledger.digest.pending, []);
  });
}

test('the per-run cap defers parts, and the next run sends the rest', async () => {
  const ledger = { ...emptyLedger(), digest: state({ pending: entriesOf(80) }) };
  const first = await sweep({ ledger });
  assert.equal(lists(first.sent).length, 5);
  assert.equal(first.ledger.digest.pending.length, 5);
  assert.match(first.logs.join('\n'), /5 PR\(s\) NOT yet delivered/);
  assert.equal(first.calls.filter((c) => c.includes('activity?')).length, 0);   // a retry of saved entries reads nothing
  const second = await sweep({ ledger: first.ledger, now: NOW + 1800000 });
  assert.equal(lists(second.sent).length, 1);
  assert.deepEqual(second.ledger.digest.pending, []);
});

test('the daily cap is not bypassed, and the entries wait', async () => {
  const r = await sweep({ prs: [ghPr(5, { draft: true })], ledger: { ...emptyLedger(), days: { '2026-12-23': 40 } } });
  assert.equal(lists(r.sent).length, 0);
  assert.equal(r.ledger.digest.pending.length, 1);
});

test('the push time comes from branch activity; a fork, a moved branch or no record is unknown', async () => {
  const prs = [ghPr(7, { draft: true, pushed: hoursAgo(2) }), ghPr(8, { draft: true, fork: true }), ghPr(9, { draft: true, moved: true }), ghPr(10, { draft: true, pushed: null })];
  const r = await sweep({ prs });
  const [{ body }] = lists(r.sent);
  const logged = r.logs.join('\n');
  assert.match(logged, /WARN: #8 stalled list: push time unknown: the head branch is not in this repository/);
  assert.match(logged, /WARN: #9 stalled list: push time unknown: the newest branch activity is not this head/);
  assert.doesNotMatch(body, /#7 /);   // committed 22 days ago, pushed 2 h ago
  for (const n of [8, 9, 10]) assert.match(body, new RegExp(`#${n} age unknown [^\\n]*push time unknown`));
});

test('more than one page of reviews is read in full', async () => {
  const old = Array.from({ length: 100 }, () => ['Quality', 'Approved', hoursAgo(40)]);
  const r = await sweep({ prs: [ghPr(5, { draft: true, reviews: [...old, ['Second Opinion', 'Approved', hoursAgo(1)]] })] });
  assert.equal(lists(r.sent).length, 0);   // the review on page 2 is activity
  assert.ok(r.calls.some((c) => c.includes('pulls/5/reviews?per_page=100&page=2')));
});

test('a history that cannot be read in full is listed as incomplete', async () => {
  const inner = fakeGh([ghPr(5, { draft: true, reviews: Array.from({ length: 100 }, () => ['Quality', 'Approved', hoursAgo(1)]) })]);
  const gh = (args) => { if (args.join(' ').includes('/reviews?per_page=100&page=2')) throw new Error('HTTP 502'); return inner(args); };
  const r = await sweep({ gh });
  assert.match(lists(r.sent)[0].body, /#5 [^\n]*history incomplete/);
  assert.match(r.logs.join('\n'), /WARN: #5 stalled list: review history incomplete: .*HTTP 502/);
});

for (const [name, killAt, left] of [['before the first send is confirmed', 1, 31], ['after the first part was confirmed', 2, 16]]) {
  test(`a run killed ${name} loses nothing`, async () => {
    let onDisk = null;
    await sweep({ prs: drafts(31), send: (a, n, ledgerNow) => { if (n === killAt) onDisk = ledgerNow(); return OK(n); } });
    assert.equal(onDisk.digest.pending.length, left);
    assert.equal(onDisk.digest.inflight, true);
    // the next run starts from what was on disk; the PRs have closed meanwhile and are still reported
    const next = await sweep({ prs: [], ledger: onDisk, now: NOW + 1800000 });
    const bodies = lists(next.sent).map((x) => x.body);
    assert.match(bodies[0], /May repeat/);
    assert.equal(bodies.join('\n').match(/review from Second Opinion, Tech Lead/g).length, left);
    assert.deepEqual(next.ledger.digest.pending, []);
  });
}

/** A gh whose every read of one PR takes `ms` on the returned clock. */
function slowGh(prs, ms) {
  let t = NOW;
  const inner = fakeGh(prs);
  return { clock: () => t, gh: (args, o) => { if (/pulls\/\d+$|actions\/runs/.test(args.join(' '))) t += ms; return inner(args, o); }, later: (by) => { t += by; } };
}

test('a PR whose reads are slow stops the list in time; the rest are named and read by the next run', async () => {
  const slow = slowGh(drafts(6), 100_000);
  const first = await sweep({ gh: slow.gh, clock: slow.clock });
  assert.ok(slow.clock() - NOW <= 8 * 60000, 'within the read time plus the calls in flight');
  const unread = first.ledger.digest.unread;
  assert.ok(unread.length >= 4 && unread.length < 6);
  assert.match(lists(first.sent)[0].body, new RegExp(`${unread.length} PR\\(s\\) NOT checked yet`));
  assert.match(first.logs.join('\n'), /NOT checked \(the time for the list is spent\)/);
  const second = await sweep({ prs: drafts(6), ledger: first.ledger, now: NOW + 1800000 });
  assert.deepEqual(second.ledger.digest.unread, []);
  for (const n of unread) assert.match(lists(second.sent)[0].body, new RegExp(`#${n} `));
});

test('the call limit and a rate limit leave PRs unread, never listed as unreadable', async () => {
  const many = await sweep({ prs: drafts(60) });
  assert.match(many.logs.join('\n'), /NOT checked \(the 300-call limit/);
  assert.ok(many.ledger.digest.unread.length > 0);
  assert.doesNotMatch(lists(many.sent).map((x) => x.body).join('\n'), /could not be read/);
  const inner = fakeGh(drafts(3));
  const limited = await sweep({ gh: (args) => { if (args.join(' ').includes('pulls/101')) throw new Error('HTTP 403: API rate limit exceeded'); return inner(args); } });
  assert.deepEqual(limited.ledger.digest.unread, [101, 102]);
});

const limit = (remaining) => JSON.stringify({ resources: { core: { remaining, limit: 5000, reset: 0 } } });

test('a refused API budget is said, and the list stays due', async () => {
  const inner = fakeGh(drafts(1));
  const r = await sweep({ gh: (args, o) => (args.join(' ') === 'api rate_limit' ? limit(10) : inner(args, o)) });
  assert.equal(r.code, 1);
  assert.match(r.sent[0].body, /could NOT be made/);
  assert.equal(r.ledger.digest.listed, false);
});

test('a stalled budget probe is cut off by the time left, and said', async () => {
  let t = NOW;
  const timeouts = [];
  const inner = fakeGh(drafts(1));
  const gh = (args, o) => {
    if (args.join(' ') !== 'api rate_limit') return inner(args, o);
    timeouts.push(o?.timeoutMs);
    t += o?.timeoutMs ?? 3600000;   // hangs until the timeout it was given
    throw Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' });
  };
  const r = await sweep({ gh, clock: () => t });
  assert.deepEqual(timeouts, [60000]);
  assert.match(r.sent[0].body, /could NOT be made/);
});

test('makeGh hands the time limit to the gh process', () => {
  const seen = [];
  const gh = makeGh(null, {}, (cmd, args, o) => { seen.push(o.timeout); return '[]'; });
  gh(['api', 'x'], { timeoutMs: 12345 });
  gh(['api', 'x']);
  assert.deepEqual(seen, [12345, 60000]);
});

test('no failure notice is sent after the run budget; it is owed and sent first by the next run', async () => {
  let t = NOW;
  const boom = () => { t += 16 * 60000; throw new Error('gh broke'); };   // the sweep itself fails, late
  const first = await sweep({ gh: boom, clock: () => t });
  assert.ok(t > runDeadlineMs(NOW));
  assert.equal(first.sent.length, 0);
  assert.deepEqual(first.ledger.digest.owed, { list: { first: '2026-12-23', last: '2026-12-23' } });
  assert.match(first.logs.join('\n'), /no time is left in this run; the notice is owed/);
  const tomorrow = await sweep({ prs: [], ledger: first.ledger, now: NOW + 24 * 3600000 });
  assert.match(tomorrow.sent[0].body, /could NOT be made[\s\S]*on 2026-12-23|on 2026-12-23/);
  assert.equal(tomorrow.ledger.digest.owed, undefined);
});

test('the stage failure path does not send after the run budget either', async () => {
  let t = NOW;
  const inner = fakeGh(drafts(1));
  const gh = (args, o) => { if (args.join(' ') === 'api rate_limit') { t += 16 * 60000; return limit(10); } return inner(args, o); };
  const r = await sweep({ gh, clock: () => t });
  assert.equal(r.sent.length, 0);
  assert.deepEqual(Object.keys(r.ledger.digest.owed), ['stage']);
});

test('more than 500 unread and pending PRs keep the ledger valid, and the doctor still runs with the flag off', async () => {
  const first = await sweep({ prs: drafts(900) });
  assert.ok(first.ledger.digest.unread.length > 500, String(first.ledger.digest.unread.length));
  assert.equal(digestProblem(first.ledger.digest), null);
  const many = { ...first.ledger, digest: { ...first.ledger.digest, pending: entriesOf(700) } };
  assert.equal(ledgerProblem(many), null);
  const off = await sweep({ prs: [ghPr(5, { reviews: [['Second Opinion', 'Changes requested', hoursAgo(30)]] })], args: ['--send-pings'], ledger: many });
  assert.equal(off.code, 0);
  assert.equal(off.sent.length, 1);   // the ordinary owner ping
  assert.equal(off.ledger.digest.unread.length, first.ledger.digest.unread.length);
  const next = await sweep({ prs: drafts(900), ledger: off.ledger, now: NOW + 1800000 });
  assert.ok(next.ledger.digest.unread.length < first.ledger.digest.unread.length);
});

const OWED = { day: '2026-12-22', listed: true, pending: [], unread: [], sent: 0, tries: 0, owed: { time: { first: '2026-12-22', last: '2026-12-22' } } };
const changed = (n) => Array.from({ length: n }, (_, i) => ghPr(200 + i, { reviews: [['Second Opinion', 'Changes requested', hoursAgo(30)]] }));
const isNotice = (x) => x.body.includes('could NOT be made');
const early = Date.parse('2026-12-23T12:00:00Z');   // 07:00 EST: no list yet, so only the owed notice and the ordinary pings

test('an owed notice waits behind five ordinary actions, then goes on a quiet run', async () => {
  const first = await sweep({ prs: changed(5), ledger: { ...emptyLedger(), digest: OWED }, now: early });
  assert.equal(first.sent.length, 5);
  assert.equal(first.sent.filter(isNotice).length, 0);
  assert.deepEqual(first.ledger.digest.owed, OWED.owed);
  assert.deepEqual(first.ledger.days, { '2026-12-23': 5 });
  const second = await sweep({ prs: [], ledger: first.ledger, now: early + 1800000 });
  assert.equal(second.sent.filter(isNotice).length, 1);
  assert.equal(second.ledger.digest.owed, undefined);
  assert.deepEqual(second.ledger.days, { '2026-12-23': 6 });
});

test('the last daily slot goes to the ordinary action, not the owed notice', async () => {
  const r = await sweep({ prs: changed(1), ledger: { ...emptyLedger(), days: { '2026-12-23': 39 }, digest: OWED }, now: early });
  assert.equal(r.sent.length, 1);
  assert.equal(isNotice(r.sent[0]), false);
  assert.deepEqual(r.ledger.digest.owed, OWED.owed);
  assert.deepEqual(r.ledger.days, { '2026-12-23': 40 });
});

test('with room, the owed notice is sent after the ordinary actions; unconfirmed, it stays owed and is retried', async () => {
  const send = (a, n) => (isNotice(a) ? {} : OK(n));
  const first = await sweep({ prs: changed(2), ledger: { ...emptyLedger(), digest: OWED }, now: early, send });
  assert.deepEqual(first.sent.map(isNotice), [false, false, true, false, false]);   // two owner pings, the notice, two Tech Lead escalations (B)
  assert.deepEqual([first.code, first.ledger.digest.tries, first.ledger.days['2026-12-23']], [1, 1, 5]);
  assert.deepEqual(first.ledger.digest.owed, OWED.owed);
  const second = await sweep({ prs: [], ledger: first.ledger, now: early + 1800000 });
  assert.equal(second.sent.filter(isNotice).length, 1);
  assert.equal(second.ledger.digest.owed, undefined);
});

test('the owed notice and the list together stay within the per-run cap', async () => {
  const r = await sweep({ ledger: { ...emptyLedger(), digest: { ...OWED, pending: entriesOf(80) } } });
  assert.equal(r.sent.length, 5);
  assert.equal(r.sent.filter(isNotice).length, 1);
  assert.equal(r.ledger.days['2026-12-23'], 5);
});

const noBudget = () => { const inner = fakeGh(drafts(1)); return (args, o) => (args.join(' ') === 'api rate_limit' ? limit(10) : inner(args, o)); };
const OLD = /run budget ran out before every PR was read, on 2026-12-22/;

test('on an early failure one notice reports the owed one and today\'s', async () => {
  const boom = () => { throw new Error('gh broke'); };
  const r = await sweep({ gh: boom, ledger: { ...emptyLedger(), digest: OWED } });
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0].body, OLD);
  assert.match(r.sent[0].body, /the open PRs could not be listed/);
  assert.equal(r.ledger.digest.owed, undefined);
  assert.equal(r.ledger.digest.failedDay, '2026-12-23');
  assert.deepEqual(r.ledger.digest.told, ['list']);
});

test('a new cause after a confirmed same-day owed notice is reported, not dropped', async () => {
  const owedToday = { ...OWED, day: '2026-12-23', listed: false, owed: { time: { first: '2026-12-23', last: '2026-12-23' } } };
  const r = await sweep({ gh: noBudget(), ledger: { ...emptyLedger(), digest: owedToday } });
  assert.equal(r.sent.length, 2);
  assert.match(r.sent[1].body, /within the limits of the list/);
  assert.deepEqual(r.ledger.digest.told, ['time', 'stage']);
  assert.equal((await sweep({ gh: noBudget(), ledger: r.ledger, now: NOW + 1800000 })).sent.length, 0);   // the same cause once a day
});

test('a new cause that cannot be sent after a confirmed one is kept and delivered after a restart', async () => {
  const owedToday = { ...OWED, day: '2026-12-23', listed: false, owed: { time: { first: '2026-12-23', last: '2026-12-23' } } };
  const first = await sweep({ gh: noBudget(), ledger: { ...emptyLedger(), days: { '2026-12-23': 39 }, digest: owedToday } });
  assert.equal(first.sent.length, 1);   // the last slot went to the owed notice
  assert.deepEqual(first.ledger.digest.told, ['time']);
  assert.deepEqual(Object.keys(first.ledger.digest.owed), ['stage']);
  const next = await sweep({ prs: [], ledger: first.ledger, now: NOW + 24 * 3600000 });
  assert.equal(next.sent.length, 1);
  assert.match(next.sent[0].body, /within the limits of the list, on 2026-12-23/);
  assert.equal(next.ledger.digest.owed, undefined);
});

test('an unconfirmed early notice keeps both, and a restart sends both', async () => {
  const boom = () => { throw new Error('gh broke'); };
  const first = await sweep({ gh: boom, ledger: { ...emptyLedger(), digest: OWED }, send: () => ({}) });
  assert.deepEqual(Object.keys(first.ledger.digest.owed), ['time', 'list']);
  const next = await sweep({ prs: [], ledger: first.ledger, now: NOW + 1800000 });
  assert.match(next.sent[0].body, OLD);
  assert.match(next.sent[0].body, /could not be listed/);
  assert.equal(next.ledger.digest.owed, undefined);
});

test('an unconfirmed old notice and a failing stage: both stay owed, one send this run, and a restart sends both', async () => {
  const first = await sweep({ gh: noBudget(), ledger: { ...emptyLedger(), digest: OWED }, send: () => ({}) });
  assert.equal(first.sent.length, 1);
  assert.deepEqual(Object.keys(first.ledger.digest.owed), ['time', 'stage']);
  const next = await sweep({ gh: noBudget(), ledger: first.ledger, now: NOW + 1800000 });
  assert.equal(next.sent.length, 1);
  assert.match(next.sent[0].body, OLD);
  assert.match(next.sent[0].body, /within the limits of the list/);
  assert.equal(next.ledger.digest.owed, undefined);
});

test('a failing stage with no time or no tries left still records its failure beside the old one', async () => {
  for (const ledger of [{ ...emptyLedger(), days: { '2026-12-23': 40 }, digest: OWED }, { ...emptyLedger(), digest: { ...OWED, day: '2026-12-23', listed: false, tries: 3 } }]) {
    const boom = () => { throw new Error('gh broke'); };
    const r = await sweep({ gh: boom, ledger });
    assert.equal(r.sent.length, 0);
    assert.deepEqual(Object.keys(r.ledger.digest.owed), ['time', 'list']);
  }
});

test('the same cause on a later day keeps its first day', async () => {
  const boom = () => { throw new Error('gh broke'); };
  const first = await sweep({ gh: boom, send: () => ({}) });
  const next = await sweep({ gh: boom, ledger: first.ledger, now: NOW + 24 * 3600000 });
  assert.match(next.sent[0].body, /could not be listed or the API budget was refused, from 2026-12-23 to 2026-12-24/);
});

test('a PR still stalled the next day keeps what was first listed, with the current facts beside it', async () => {
  const first = await sweep({ prs: [ghPr(5, { draft: true })], send: () => ({}) });
  const original = first.ledger.digest.pending[0];
  const later = [ghPr(5, { draft: true, reviews: [['Second Opinion', 'Changes requested', hoursAgo(30)]] })];
  const second = await sweep({ prs: later, ledger: JSON.parse(JSON.stringify(first.ledger)), now: NOW + 24 * 3600000 });
  const [{ body }] = lists(second.sent);
  assert.match(body, /#5 48 h \[draft\]: review from Second Opinion, Tech Lead; merge-approval has not run \(first listed 2026-12-23, not delivered then\) \| now: 54 h \[draft\]: changes requested by Second Opinion/);
  assert.deepEqual(original.missing, ['Second Opinion', 'Tech Lead']);
});

test('the other pings are sent and saved before the list reads anything', async () => {
  const order = [];
  const prs = [ghPr(5, { reviews: [['Second Opinion', 'Changes requested', hoursAgo(30)]] }), ghPr(6, { draft: true })];
  const inner = fakeGh(prs);
  const r = await sweep({ gh: (args) => { if (args.join(' ').includes('activity?')) order.push('list read'); return inner(args); }, send: (a, n) => { order.push(a.body.includes('stalled list') ? 'list ping' : 'other ping'); return OK(n); } });
  assert.equal(r.code, 0);
  assert.ok(order.indexOf('other ping') >= 0 && order.indexOf('other ping') < order.indexOf('list read'), order.join(','));
});

test('a run that already used its time sends what is pending and reads nothing new after the end', async () => {
  let t = NOW;
  const inner = fakeGh(drafts(2));
  const gh = (args) => { if (args.join(' ').includes('pulls?state=open')) t += 16 * 60000; return inner(args); };
  const r = await sweep({ gh, clock: () => t });
  assert.equal(lists(r.sent).filter((x) => x.body.includes('#10')).length, 0);
  assert.equal(r.ledger.digest.listed, false);
});

test('a failed PR list is told to the Tech Lead, once', async () => {
  const boom = () => { throw new Error('gh broke'); };
  const first = await sweep({ gh: boom });
  assert.equal(first.code, 3);
  assert.equal(first.sent.length, 1);
  assert.match(first.sent[0].body, /could NOT be made/);
  assert.equal((await sweep({ gh: boom, ledger: first.ledger })).sent.length, 0);
  assert.equal((await sweep({ gh: boom, args: ['--send-pings'] })).sent.length, 0);
  const undelivered = await sweep({ gh: boom, send: () => ({}) });
  assert.equal(undelivered.ledger.digest.failedDay, undefined);
  assert.equal(undelivered.ledger.digest.tries, 1);
});

test('a chat or ticket call made for the list is bounded', async () => {
  const server = http.createServer(() => {});   // never answers
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const call = makeAppRun(`http://127.0.0.1:${server.address().port}`, { timeoutMs: 200 });
  await assert.rejects(call('chat', 'send', {}), /abort|timeout/i);
  server.closeAllConnections();
  server.close();
});

// ---- replay: the four PRs of t/2999#1 as they stood at 05:40 EST on 12-23 (times and verdicts from the GitHub API) ----
test('replay: at 05:40 EST only #8196 had gone 24 h without a push or a review; the other three are A and B', async () => {
  const at = Date.parse('2026-12-23T10:40:00Z');
  const prs = [
    ghPr(8196, { pushed: '2026-12-22T03:09:58Z', draft: true, labels: ['consult-hold', 'no-auto-enqueue'] }),
    ghPr(8239, { pushed: '2026-12-23T02:09:34Z', body: 'Tier: T1\nRequires: Quality', reviews: [['Tech Lead', 'Changes requested', '2026-12-23T07:46:55Z'], ['Quality', 'Changes requested', '2026-12-23T08:41:19Z']] }),
    ghPr(8325, { pushed: '2026-12-23T01:53:54Z', draft: true, labels: ['consult-hold'] }),
    ghPr(8368, { pushed: '2026-12-23T10:16:22Z', draft: true, labels: ['consult-hold', 'no-auto-enqueue'] }),
  ];
  const r = await sweep({ prs, now: at, args: ['--send-pings', '--chase-stalled'], ledger: emptyLedger(), clock: () => at + 0 });
  assert.equal(lists(r.sent).length, 0, '05:40 EST is before the 08:00 list');
  const later = await sweep({ prs, now: Date.parse('2026-12-23T13:00:00Z') });
  const [{ body }] = lists(later.sent);
  assert.match(body, /: 1 PR\(s\) /);
  assert.match(body, /\n#8196 33 h \[draft, held\]: review from Second Opinion, Tech Lead; merge-approval has not run$/);
});

// ---- parts A and B: late reviews and unanswered change requests ----
const chaseOnly = { ...emptyLedger(), digest: state({ pending: [] }) };   // today's list already sent
const to = (role) => COLLABORATORS[role];
const short = (sent) => sent.map((x) => `${Object.keys(COLLABORATORS).find((r) => COLLABORATORS[r] === x.to) ?? x.to} #${/#(\d+)/.exec(x.body)[1]}`);
const heldDraft = (number, over = {}) => ghPr(number, { draft: true, labels: ['consult-hold'], pushed: hoursAgo(3), ...over });

test('A: Second Opinion is pinged first, the Tech Lead only when nobody else is missing', async () => {
  const first = await sweep({ prs: [heldDraft(5)], ledger: chaseOnly });
  assert.deepEqual(short(first.sent), ['Second Opinion #5']);
  assert.match(first.sent[0].body, /is waiting for your review \(held T2 PR, no Second Opinion approval at this head for 3 h\)/);
  const soDone = await sweep({ prs: [heldDraft(5, { reviews: [['Second Opinion', 'Approved', hoursAgo(1)]] })], ledger: chaseOnly });
  assert.deepEqual(short(soDone.sent), ['Tech Lead #5']);
  const both = await sweep({ prs: [heldDraft(5, { body: 'Tier: T2\nRequires: Security, Quality' })], ledger: chaseOnly });
  assert.deepEqual(short(both.sent), ['Second Opinion #5', 'Quality #5', 'Security #5']);
});

test('A: no ping under 2 h, without consult-hold, for T1, or before a draft is held', async () => {
  for (const pr of [heldDraft(5, { pushed: hoursAgo(1) }), ghPr(5, { draft: true, pushed: hoursAgo(9) }), heldDraft(5, { body: 'Tier: T1' })]) {
    assert.equal((await sweep({ prs: [pr], ledger: chaseOnly })).sent.length, 0);
  }
});

test('A: repeated every 8 h from the last confirmed ping; an unconfirmed one is not counted and is retried, three times then a pause', async () => {
  const prs = [heldDraft(5)];
  const first = await sweep({ prs, ledger: chaseOnly });
  assert.equal((await sweep({ prs, ledger: first.ledger, now: NOW + 7 * 3600000 })).sent.length, 0);
  assert.equal((await sweep({ prs, ledger: first.ledger, now: NOW + 8 * 3600000 })).sent.length, 1);
  let r = { ledger: chaseOnly };
  for (let i = 0; i < 3; i += 1) {
    r = await sweep({ prs, ledger: r.ledger, send: () => ({}), now: NOW + i * 1800000 });
    assert.deepEqual([r.sent.length, r.code, r.ledger.days['2026-12-23']], [1, 1, i + 1]);
  }
  assert.equal((await sweep({ prs, ledger: r.ledger, now: NOW + 3 * 1800000 })).sent.length, 0);
  assert.equal((await sweep({ prs, ledger: r.ledger, now: NOW + 10 * 3600000 })).sent.length, 1);
});

test('A: an unknown push time counts from when the doctor first saw the head waiting, never from the commit', async () => {
  const prs = [heldDraft(5, { fork: true })];
  const first = await sweep({ prs, ledger: chaseOnly });
  assert.equal(first.sent.length, 0);   // committed 22 days ago, but not known to be waiting yet
  assert.equal((await sweep({ prs, ledger: first.ledger, now: NOW + 3 * 3600000 })).sent.length, 1);
});

test('A: an incomplete history pings no reviewer and says so', async () => {
  const inner = fakeGh([heldDraft(5, { reviews: Array.from({ length: 100 }, () => ['Quality', 'Approved', hoursAgo(1)]) })]);
  const gh = (args) => { if (args.join(' ').includes('/reviews?per_page=100&page=2')) throw new Error('HTTP 502'); return inner(args); };
  const r = await sweep({ gh, ledger: chaseOnly });
  assert.equal(r.sent.length, 0);
  assert.match(r.logs.join('\n'), /WARN: #5 chase: review history incomplete/);
});

test('B: a held draft with changes requested pings the owner every 8 h, and the Tech Lead once after 24 h', async () => {
  const prs = [heldDraft(5, { pushed: hoursAgo(40), reviews: [['Second Opinion', 'Changes requested', hoursAgo(3)]] })];
  const first = await sweep({ prs, ledger: chaseOnly });
  assert.deepEqual(short(first.sent).filter((x) => x.startsWith('DevOps Lead')), ['DevOps Lead #5']);
  assert.match(first.sent.find((x) => x.to === to('DevOps Lead')).body, /changes were requested 3 h ago and nothing was pushed since/);
  const later = await sweep({ prs, ledger: first.ledger, now: NOW + 22 * 3600000 });
  assert.ok(short(later.sent).includes('DevOps Lead #5'));
  assert.ok(later.sent.some((x) => x.to === to('Tech Lead') && /changes requested for 25 h with no push/.test(x.body)));
  const after = await sweep({ prs, ledger: later.ledger, now: NOW + 31 * 3600000 });
  assert.equal(after.sent.filter((x) => /may need reassigning/.test(x.body)).length, 0);
});

test('B: a push after the request ends it', async () => {
  const pr = ghPr(5, { draft: true, labels: ['consult-hold'], body: 'Tier: T1', pushed: hoursAgo(1) });
  const inner = fakeGh([pr]);
  const gh = (args) => (/pulls\/5\/reviews/.test(args.join(' ')) && !args.includes('--slurp')
    ? JSON.stringify([{ body: 'Changes requested (Quality): x', user: { login: APP, type: 'Bot' }, commit_id: 'b'.repeat(40), submitted_at: hoursAgo(30), state: 'CHANGES_REQUESTED', author_association: 'NONE' }])
    : inner(args));
  assert.equal((await sweep({ gh, ledger: chaseOnly })).sent.length, 0);
});

test('the chase takes only the room the other actions left', async () => {
  const r = await sweep({ prs: [...changed(5), heldDraft(9)], ledger: chaseOnly });
  assert.equal(r.sent.length, 5);
  assert.ok(!short(r.sent).includes('Second Opinion #9'));
  assert.match(r.logs.join('\n'), /chase: the action cap is reached/);
  const next = await sweep({ prs: [...changed(5), heldDraft(9)], ledger: r.ledger, now: NOW + 1800000 });
  assert.equal(short(next.sent)[0], 'Second Opinion #9');
});

test('without --chase-stalled no reviewer or owner is chased', async () => {
  const r = await sweep({ prs: [heldDraft(5)], args: ['--send-pings'] });
  assert.equal(r.sent.length, 0);
});

test('replay of t/2999#1 at 05:40 EST: each of the four PRs gets the right ping', async () => {
  const at = Date.parse('2026-12-23T10:40:00Z');
  const prs = [
    ghPr(8196, { pushed: '2026-12-22T03:09:58Z', draft: true, labels: ['consult-hold', 'no-auto-enqueue'] }),
    ghPr(8239, { pushed: '2026-12-23T02:09:34Z', body: 'Tier: T1\nRequires: Quality', reviews: [['Tech Lead', 'Changes requested', '2026-12-23T07:46:55Z'], ['Quality', 'Changes requested', '2026-12-23T08:41:19Z']] }),
    ghPr(8325, { pushed: '2026-12-23T01:53:54Z', draft: true, labels: ['consult-hold'] }),
    ghPr(8368, { pushed: '2026-12-23T10:16:22Z', draft: true, labels: ['consult-hold', 'no-auto-enqueue'] }),
  ];
  const r = await sweep({ prs, now: at });
  assert.deepEqual(short(r.sent).sort(), ['DevOps Lead #8239', 'Second Opinion #8196', 'Second Opinion #8325']);
  assert.equal(r.code, 0, r.logs.join('\n'));
});

test('A: a hold removed and put back waits from the current hold, not the first one', async () => {
  const events = [['labeled', hoursAgo(40)], ['unlabeled', hoursAgo(20)], ['labeled', hoursAgo(1)]];
  const prs = [heldDraft(5, { pushed: hoursAgo(48), events })];
  assert.equal((await sweep({ prs, ledger: chaseOnly })).sent.length, 0);
  const later = await sweep({ prs, ledger: chaseOnly, now: NOW + 2 * 3600000 });
  assert.deepEqual(short(later.sent), ['Second Opinion #5']);
  assert.match(later.sent[0].body, /at this head for 3 h/);
});

for (const [name, events] of [['no event', []], ['an unlabeled event last', [['labeled', hoursAgo(40)], ['unlabeled', hoursAgo(20)]]]]) {
  test(`A: with ${name} the current hold has no known start: no reviewer ping, and it is said`, async () => {
    const r = await sweep({ prs: [heldDraft(5, { pushed: hoursAgo(48), events })], ledger: chaseOnly });
    assert.equal(r.sent.length, 0);
    assert.match(r.logs.join('\n'), /WARN: #5 chase: the start of the current consult-hold is unknown/);
  });
}

test('B: an incomplete history defers the owner and Tech Lead pings; a later complete read decides', async () => {
  const old = Array.from({ length: 100 }, () => ['Quality', 'Changes requested', hoursAgo(30)]);
  const prs = [heldDraft(5, { pushed: hoursAgo(48), reviews: [...old, ['Quality', 'Approved', hoursAgo(1)]] })];
  const inner = fakeGh(prs);
  const gh = (args) => { if (args.join(' ').includes('/reviews?per_page=100&page=2')) throw new Error('HTTP 502'); return inner(args); };
  const broken = await sweep({ gh, ledger: chaseOnly });
  assert.equal(broken.sent.length, 0);
  assert.match(broken.logs.join('\n'), /WARN: #5 chase: review history incomplete/);
  const retry = await sweep({ prs, ledger: broken.ledger, now: NOW + 1800000 });
  assert.ok(!retry.sent.some((x) => /changes|reassigning/.test(x.body)), 'the later approval answered the request');
});

test('a ledger that cannot be written after a delivered ping stops every further send, says so, and a restart stays capped', async () => {
  const prs = [heldDraft(5), heldDraft(6)];
  let failures = 0;
  const fsx = { ...fs, writeFileSync: (file, data, ...rest) => {
    if (!failures && String(data).includes('held-review:ping-ping-reviewer')) { failures += 1; throw new Error('EBUSY'); }
    return fs.writeFileSync(file, data, ...rest);
  } };
  const first = await sweep({ prs, fsx });   // the daily list is due too
  assert.equal(first.sent.length, 1);
  assert.equal(first.code, 1);
  assert.match(first.logs.join('\n'), /#5 held-review: the ping was delivered but NOT recorded/);
  assert.deepEqual(first.ledger.days, { '2026-12-23': 1 });
  const next = await sweep({ prs, ledger: first.ledger, now: NOW + 1800000 });
  assert.deepEqual(short(next.sent.slice(0, 2)), ['Second Opinion #5', 'Second Opinion #6']);
  assert.equal(next.ledger.days['2026-12-23'], first.sent.length + next.sent.length);   // every delivery of both runs is counted
});

/** A ledger file that fails the first write after a send: the delivery happened, its record did not. */
function failAfterSend() {
  const state = { armed: false };
  return {
    fsx: { ...fs, writeFileSync: (...args) => { if (state.armed) { state.armed = false; throw new Error('EBUSY'); } return fs.writeFileSync(...args); } },
    send: (a, n) => { state.armed = true; return OK(n); },
  };
}
const lastSlot = (over) => ({ ...emptyLedger(), days: { '2026-12-23': 39 }, ...over });
for (const [route, prs, ledger, gh] of [
  ['chase', () => [heldDraft(5), heldDraft(6)], () => lastSlot({ digest: state() }), null],
  ['digest', () => [ghPr(5, { draft: true })], () => lastSlot({}), null],
  ['owed notice', () => [], () => lastSlot({ digest: { ...OWED, day: '2026-12-23', listed: false } }), null],
]) {
  test(`one daily slot left, ${route}: delivered then not recorded, a restart sends nothing more that day and keeps the backlog`, async () => {
    const broken = failAfterSend();
    const first = await sweep({ prs: prs(), ledger: ledger(), fsx: broken.fsx, send: broken.send });
    assert.equal(first.sent.length, 1);
    assert.equal(first.ledger.days['2026-12-23'], 40);
    let next = first;
    for (const later of [1800000, 9 * 3600000]) {
      next = await sweep({ prs: prs(), ledger: next.ledger, now: NOW + later });
      assert.equal(next.sent.length, 0, 'no delivery past the cap');
      assert.equal(next.ledger.days['2026-12-23'], 40);
    }
    // nothing was marked delivered, so the next day sends it
    const tomorrow = await sweep({ prs: prs(), ledger: next.ledger, now: NOW + 24 * 3600000 });
    assert.ok(tomorrow.sent.length >= 1);
  });
}

/** A run that starts before 00:00 UTC (19:00 EST): the first read of a PR moves the clock to `sendAt`. */
function crossing(prs, sendAt, start = Date.parse('2026-12-23T23:58:00Z')) {
  let t = start;
  const inner = fakeGh(prs);
  return { now: start, clock: () => t, gh: (args, o) => { if (/pulls\/\d+$/.test(args.join(' '))) t = Date.parse(sendAt); return inner(args, o); } };
}
const oneLeftToday = { '2026-12-24': 39 };

for (const [route, over] of [['chase', { digest: state() }], ['digest', {}], ['owed notice', { digest: { ...OWED, day: '2026-12-23', listed: false } }]]) {
  const prs = () => (route === 'owed notice' ? [] : route === 'chase' ? [heldDraft(5), heldDraft(6)] : [ghPr(5, { draft: true })]);
  test(`${route}: a run crossing midnight UTC counts its send in the new day, and a restart finds the cap used`, async () => {
    const run1 = route === 'owed notice'
      ? { now: Date.parse('2026-12-23T23:58:00Z'), ...(() => { let t = Date.parse('2026-12-23T23:58:00Z'); const inner = fakeGh([]); return { clock: () => t, gh: (args, o) => { if (args.join(' ').includes('pulls?state=open')) t = Date.parse('2026-12-24T00:01:00Z'); if (args.join(' ') === 'api rate_limit') t = Date.parse('2026-12-24T00:01:00Z'); return inner(args, o); } }; })() }
      : crossing(prs(), '2026-12-24T00:01:00Z');
    const ledger = { ...emptyLedger(), days: oneLeftToday, ...over };
    const first = await sweep({ ...run1, ledger });
    assert.equal(first.sent.length, 1);
    assert.equal(first.ledger.days['2026-12-24'], 40);
    const next = await sweep({ prs: prs(), ledger: first.ledger, now: Date.parse('2026-12-24T00:30:00Z') });
    assert.equal(next.sent.length, 0);
  });
  test(`${route}: a send that may still be in flight at midnight takes a place in both days, and a full next day stops it`, async () => {
    const at = Date.parse('2026-12-23T23:59:45Z');
    const first = await sweep({ prs: prs(), now: at, ledger: { ...emptyLedger(), days: oneLeftToday, ...over } });
    assert.equal(first.sent.length, 1);
    assert.deepEqual([first.ledger.days['2026-12-23'], first.ledger.days['2026-12-24']], [1, 40]);
    assert.equal((await sweep({ prs: prs(), ledger: first.ledger, now: Date.parse('2026-12-24T00:30:00Z') })).sent.length, 0);
    const full = await sweep({ prs: prs(), now: at, ledger: { ...emptyLedger(), days: { '2026-12-24': 40 }, ...over } });
    assert.equal(full.sent.length, 0);
  });
}

const changedOne = () => ghPr(200, { reviews: [['Second Opinion', 'Changes requested', hoursAgo(30)]] });

test('an ordinary ping that goes after midnight UTC is counted in the new day, so the stage cannot take its slot', async () => {
  const run1 = crossing([changedOne(), heldDraft(5)], '2026-12-24T00:01:00Z');
  const first = await sweep({ ...run1, ledger: { ...emptyLedger(), days: oneLeftToday, digest: state() } });
  assert.equal(first.sent.length, 1, short(first.sent).join(','));
  assert.equal(first.sent[0].to, to('DevOps Lead'));
  assert.equal(first.ledger.days['2026-12-24'], 40);
  assert.equal(first.ledger.days['2026-12-23'], undefined);
});

/** A ledger file whose first save that books 23 December takes until `until`; then, if `dies`, every later save fails. */
function slowSave(start, until, { dies = false } = {}) {
  let t = Date.parse(start);
  let slowed = false;
  const fsx = { ...fs, writeFileSync: (file, data, ...rest) => {
    if (slowed && dies) throw new Error('EBUSY');
    const out = fs.writeFileSync(file, data, ...rest);
    if (!slowed && String(data).includes('"2026-12-23": 1')) { slowed = true; t = Date.parse(until); }
    return out;
  } };
  return { now: Date.parse(start), clock: () => t, fsx };
}

for (const [route, prs, over] of [
  ['chase', () => [heldDraft(5)], { digest: state() }],
  ['digest', () => [ghPr(5, { draft: true })], {}],
  ['owed notice', () => [], { digest: { ...OWED, day: '2026-12-23', listed: false } }],
]) {
  const slow = (opts) => slowSave('2026-12-23T23:58:00Z', '2026-12-24T00:00:30Z', opts);
  test(`${route}: a save that runs past midnight books the new day before sending`, async () => {
    const r = await sweep({ prs: prs(), ...slow(), ledger: { ...emptyLedger(), days: oneLeftToday, ...over } });
    assert.equal(r.sent.length, 1);
    assert.equal(r.ledger.days['2026-12-24'], 40);
  });
  test(`${route}: a save that runs past midnight into a full day sends nothing and keeps the backlog`, async () => {
    const r = await sweep({ prs: prs(), ...slow(), ledger: { ...emptyLedger(), days: { '2026-12-24': 40 }, ...over } });
    assert.equal(r.sent.length, 0);
    const later = await sweep({ prs: prs(), ledger: r.ledger, now: Date.parse('2026-12-25T13:30:00Z') });
    assert.ok(later.sent.length >= 1, 'sent once there is room again');
  });
  test(`${route}: interrupted after the slow save, nothing is sent and a restart stays within the cap`, async () => {
    const r = await sweep({ prs: prs(), ...slow({ dies: true }), ledger: { ...emptyLedger(), days: oneLeftToday, ...over } });
    assert.equal(r.sent.length, 0);
    const next = await sweep({ prs: prs(), ledger: r.ledger, now: Date.parse('2026-12-24T00:30:00Z') });
    assert.ok(next.sent.length <= 1);
    assert.ok(next.ledger.days['2026-12-24'] <= 40);
  });
}

const redMonitor = { ok: true, run: { id: 500, url: 'https://github.com/o/r/actions/runs/500', at: '2026-12-23T12:00:00Z' }, jobs: [{ name: 'shared-job', conclusion: 'failure', step: 'S' }] };
for (const [label, before] of [['the last slot', 39], ['the over-cap allowance of a red monitor', 40]]) {
  test(`a red-monitor ping that goes after midnight UTC uses ${label} of the new day, and the stage sends nothing more`, async () => {
    let t = Date.parse('2026-12-23T23:58:00Z');
    const first = await sweep({ prs: [heldDraft(5)], now: t, clock: () => t, monitors: ['health-monitor.yml'],
      monitorRun: async () => { t = Date.parse('2026-12-24T00:01:00Z'); return redMonitor; },
      ledger: { ...emptyLedger(), days: { '2026-12-24': before }, digest: state() } });
    assert.equal(first.sent.length, 1, JSON.stringify(first.sent));
    assert.match(JSON.stringify(first.sent[0]), /health-monitor/);
    assert.equal(first.ledger.days['2026-12-24'], before + 1);
    assert.equal(first.ledger.days['2026-12-23'], undefined);
  });
}

// The save that reserves the send takes longer than the run has left.
for (const [route, prs, over] of [
  ['chase', () => [heldDraft(5)], { digest: state() }],
  ['digest', () => [ghPr(5, { draft: true })], {}],
  ['owed notice', () => [], { digest: { ...OWED, day: '2026-12-23', listed: false } }],
]) {
  test(`${route}: a save that uses up the run's time sends nothing, keeps the backlog and the place, and a later run sends`, async () => {
    const slow = slowSave(new Date(NOW).toISOString(), new Date(NOW + 16 * 60000).toISOString());
    const r = await sweep({ prs: prs(), ...slow, ledger: { ...emptyLedger(), ...over } });
    assert.equal(r.sent.length, 0);
    assert.equal(r.ledger.days['2026-12-23'], 1);
    assert.match(r.logs.join('\n'), /saving took the rest of the time/);
    const later = await sweep({ prs: prs(), ledger: r.ledger, now: NOW + 30 * 60000 });
    assert.equal(later.sent.length, 1, JSON.stringify(later.sent));
  });
}

test('without --chase-stalled an existing ping that goes after midnight UTC is counted in the new day', async () => {
  const r = await sweep({ ...crossing([changedOne()], '2026-12-24T00:01:00Z'), args: ['--send-pings'] });
  assert.equal(r.sent.length, 1);
  assert.equal(r.ledger.days['2026-12-24'], 1);
  assert.equal(r.ledger.days['2026-12-23'], undefined);
});

// The last step before a send: the reserving save returns just short of the boundary and the clock moves on with every reading.
function ticking(start, afterSave) {
  let t = Date.parse(start);
  let saved = false;
  const fsx = { ...fs, writeFileSync: (file, data, ...rest) => {
    const out = fs.writeFileSync(file, data, ...rest);
    if (!saved && String(data).includes('"2026-12-23": 1')) { saved = true; t = Date.parse(afterSave); }
    return out;
  } };
  const at = [];
  return { now: Date.parse(start), clock: () => (saved ? t++ : t), fsx, send: (a, n) => { at.push(t); return OK(n); }, at };
}
for (const [route, prs, over] of [
  ['chase', () => [heldDraft(5)], { digest: state() }],
  ['digest', () => [ghPr(5, { draft: true })], {}],
  ['owed notice', () => [], { digest: { ...OWED, day: '2026-12-23', listed: false } }],
]) {
  for (const read of ['23:59:29.999', '23:59:00.000']) {
    test(`${route}: decided at ${read} with tomorrow full, nothing is sent that could reach tomorrow`, async () => {
      const run = ticking('2026-12-23T23:58:00Z', `2026-12-23T${read}Z`);
      const r = await sweep({ prs: prs(), ...run, ledger: { ...emptyLedger(), days: { '2026-12-24': 40 }, ...over } });
      assert.equal(r.sent.length, 0);
      assert.equal(r.ledger.days['2026-12-24'], 40);
    });
  }
  test(`${route}: decided early enough before midnight with tomorrow full, it is sent with the whole window in today`, async () => {
    const run = ticking('2026-12-23T23:58:00Z', '2026-12-23T23:58:59.000Z');
    const r = await sweep({ prs: prs(), ...run, ledger: { ...emptyLedger(), days: { '2026-12-24': 40 }, ...over } });
    assert.equal(r.sent.length, 1);
    assert.ok(run.at[0] + 60000 < Date.parse('2026-12-24T00:00:00Z'));
  });
  test(`${route}: decided with less than the window left in the run, nothing is sent`, async () => {
    // the run's budget is 15 min: a reading 14:00.5 in leaves less than 60 s, though 30 s would still fit
    const run = ticking(new Date(NOW).toISOString(), new Date(NOW + 14 * 60000 + 500).toISOString());
    const r = await sweep({ prs: prs(), ...run, ledger: { ...emptyLedger(), ...over } });
    assert.equal(r.sent.length, 0);
    assert.match(r.logs.join('\n'), /saving took the rest of the time/);
  });
}
