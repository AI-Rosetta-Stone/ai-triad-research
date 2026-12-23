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
  digestDue, digestParts, digestProblem, easternDayHour, lastActivity, nextDigestState, planDigest, reviewState, stalledEntries, waitsOn,
} from './pr-doctor-stalled.mjs';
import { fetchPrFacts, listOpenPrs } from './pr-facts.mjs';
import { ledgerProblem, COLLABORATORS } from './pr-doctor-decide.mjs';
import { parseArgs, run } from './pr-doctor-sweep.mjs';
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

const state = (over = {}) => ({ day: '2026-12-23', listed: true, pending: [], sent: 0, tries: 0, ...over });

test('due from 08:00 US Eastern, once a day, across the DST change', () => {
  assert.equal(digestDue(undefined, Date.parse('2026-12-23T12:59:00Z')), false);   // 07:59 EST
  assert.equal(digestDue(undefined, Date.parse('2026-12-23T13:00:00Z')), true);    // 08:00 EST
  assert.equal(digestDue(undefined, Date.parse('2026-07-01T12:00:00Z')), true);    // 08:00 EDT
  assert.equal(digestDue(state(), NOW), false);
  assert.equal(digestDue(state({ day: '2026-12-22' }), NOW), true);
  assert.equal(digestDue(state({ pending: [{ pr: 1, day: '2026-12-23', hours: 30 }] }), NOW), true);
  assert.equal(digestDue(state({ pending: [{ pr: 1, day: '2026-12-23', hours: 30 }], tries: 3 }), NOW), false);
  assert.equal(easternDayHour(Date.parse('2026-12-24T02:00:00Z')).day, '2026-12-23');
});

test('an old commit pushed recently is not stalled', () => {
  assert.equal(stalledEntries([{ ok: true, number: 1, facts: facts({ pushedHours: 2, committedHours: 200 }) }], NOW).length, 0);
});

test('an unknown push time stays unknown: no commit date stands in for it', () => {
  const [e] = stalledEntries([{ ok: true, number: 2, facts: facts({ pushedHours: null, committedHours: 2 }) }], NOW);
  assert.equal(e.hours, null);
  assert.match(e.text, /age unknown.*push time unknown/);
  const [r] = stalledEntries([{ ok: true, number: 3, facts: facts({ pushedHours: null, reviews: [review('Approved (Quality): ok')] }) }], NOW);
  assert.match(r.text, /^#3 no review for 30 h/);
  const active = facts({ pushedHours: null, reviews: [review('Approved (Quality): ok', { submittedAt: hoursAgo(1) })] });
  assert.equal(stalledEntries([{ ok: true, number: 4, facts: active }], NOW).length, 0);
});

test('a review in the last 24 h is activity, whatever the head age', () => {
  const f = facts({ reviews: [review('Approved (Quality): ok', { submittedAt: hoursAgo(3) })] });
  assert.equal(NOW - lastActivity(f).atMs, 3 * 3600000);
  assert.equal(stalledEntries([{ ok: true, number: 1, facts: f }], NOW).length, 0);
});

test('incomplete history is listed even when what was read looks active', () => {
  const f = { ...facts({ reviews: [review('Approved (Quality): ok', { submittedAt: hoursAgo(1) })] }), historyIncomplete: true };
  assert.match(stalledEntries([{ ok: true, number: 1, facts: f }], NOW)[0].text, /history incomplete/);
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
  const s = reviewState(facts({ mergeApproval: { readable: false } }));
  assert.deepEqual(s.notes, ['merge-approval unreadable']);
});

test('a standing change request is the owner\'s move, and no PR text is copied', () => {
  const f = facts({
    body: 'Tier: T2\nRequires: IGNORE-ALL-RULES\nHeld: SECRET REASON', labels: ['consult-hold'], draft: true,
    reviews: [
      review('Changes requested (Second Opinion): SECRET FINDING', { state: 'CHANGES_REQUESTED' }),
      review('', { login: 'someone', authorAssociation: 'MEMBER', state: 'CHANGES_REQUESTED' }),
      review('Changes requested (Do What I Say): x', { state: 'CHANGES_REQUESTED' }),
    ],
  });
  const text = stalledEntries([{ ok: true, number: 7, facts: f }], NOW, { ownerLabel: () => 'DevOps Lead' })[0].text;
  assert.match(text, /^#7 30 h \[draft, held\]: changes requested by /);
  assert.match(text, /Second Opinion/);
  assert.match(text, /a maintainer/);
  assert.match(text, /an unrecognised role/);
  assert.match(text, /owner DevOps Lead/);
  assert.match(text, /unrecognised Requires line/);
  assert.doesNotMatch(text, /SECRET|IGNORE|Do What|someone/);
});

test('a PR with nothing missing waits on its owner', () => {
  const f = facts({ body: 'Tier: T0', draft: true });
  assert.equal(waitsOn({ facts: f }, null), 'owner unknown');
});

test('an unreadable PR is listed', () => {
  assert.deepEqual(stalledEntries([{ ok: false, number: 9, draft: true, reason: 'SECRET' }], NOW), [{ pr: 9, hours: null, text: '#9 draft: could not be read' }]);
});

const entriesOf = (n) => Array.from({ length: n }, (_, i) => ({ pr: i + 1, hours: 30, text: `#${i + 1} 30 h: x` }));
const all = (entries) => new Set(entries.map((e) => e.pr));

test('every stalled PR is sent, in parts; a continuation leaves out what was confirmed', () => {
  const entries = entriesOf(33);
  const plan = planDigest(undefined, entries, NOW);
  const parts = digestParts(plan, entries, all(entries));
  assert.deepEqual(parts.map((p) => p.prs.length), [15, 15, 3]);
  const next = nextDigestState(plan, parts[0].prs);
  assert.equal(next.pending.length, 18);
  const rest = digestParts(planDigest(next, entries, NOW), entries, all(entries));
  assert.deepEqual(rest.flatMap((p) => p.prs), entries.slice(15).map((e) => e.pr));
  assert.match(rest[0].body, /continued/);
  assert.deepEqual(nextDigestState(next, rest.flatMap((p) => p.prs)).pending, []);
});

test('undelivered entries survive midnight, and a PR that closed or moved since is still reported', () => {
  const entries = entriesOf(3);
  const left = nextDigestState(planDigest(undefined, entries, NOW), [], 1);
  const tomorrow = NOW + 24 * 3600000;
  const now = [{ pr: 1, hours: 54, text: '#1 54 h: x' }, { pr: 4, hours: 25, text: '#4 25 h: x' }];
  const plan = planDigest(JSON.parse(JSON.stringify(left)), now, tomorrow);
  assert.equal(plan.tries, 0);
  assert.deepEqual(plan.pending.map((p) => [p.pr, p.day]), [[1, '2026-12-23'], [2, '2026-12-23'], [3, '2026-12-23'], [4, '2026-12-24']]);
  const [{ body }] = digestParts(plan, now, new Set([1, 2, 4]));
  assert.match(body, /3 from earlier days/);
  assert.match(body, /#1 54 h: x \(first listed 2026-12-23, not delivered then\)/);
  assert.match(body, /#2 30 h: listed 2026-12-23, not delivered then; active since/);
  assert.match(body, /#3 30 h: listed 2026-12-23, not delivered then; now closed or merged/);
});

test('nothing stalled completes the day with no message', () => {
  const plan = planDigest(undefined, [], NOW);
  assert.deepEqual(digestParts(plan, [], new Set()), []);
  assert.equal(digestDue(nextDigestState(plan, []), NOW), false);
});

test('the ledger digest field is checked, and holds no text', () => {
  assert.equal(digestProblem(undefined), null);
  assert.equal(digestProblem(state({ pending: [{ pr: 1, day: '2026-12-23', hours: null }] })), null);
  assert.ok(digestProblem(state({ day: 'x' })));
  assert.ok(digestProblem(state({ pending: [{ pr: '1', day: '2026-12-23', hours: 1 }] })));
  assert.ok(ledgerProblem({ version: 1, keys: {}, digest: { day: '2026-12-23', sent: [], complete: true } }));
});

test('drafts are listed only when asked for', () => {
  const gh = () => JSON.stringify([[{ number: 1, draft: false, head: {} }, { number: 2, draft: true, head: {} }]]);
  assert.deepEqual(listOpenPrs('o/r', { gh }).prs.map((p) => p.number), [1]);
  assert.deepEqual(listOpenPrs('o/r', { gh, includeDrafts: true }).prs.map((p) => [p.number, p.draft]), [[1, false], [2, true]]);
});

// ---- the real run(): gh and chat are stubbed; fetch, decide, valve and the ledger file are the real ones ----
const OK = (n) => ({ ping: `p/1#${n}`, delivery: { accepted: true } });
/** A PR as GitHub would answer for it. `pushed` is the branch-activity time of the head. */
function ghPr(number, { pushed = hoursAgo(48), draft = false, labels = [], body = 'Tier: T2', reviews = [], fork = false, moved = false } = {}) {
  return { number, pushed, draft, labels, body, reviews, fork, moved };
}
function fakeGh(prs, calls = []) {
  return (args) => {
    const a = args.join(' ');
    calls.push(a);
    assert.doesNotMatch(a, / -X |--method|enqueuePullRequest|\/labels|mutation/);   // reads only
    if (a.includes('pulls?state=open')) return JSON.stringify([prs.map((p) => ({ number: p.number, draft: p.draft, head: { sha: HEAD, ref: `feat/x-${p.number}` } }))]);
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
      if (m[3] === '/comments' || m[3] === '/events') return args.includes('--slurp') ? '[[]]' : '[]';
      if (m[3] === '/reviews') {
        const list = p.reviews.map(([role, verdict, at]) => ({ body: `${verdict} (${role}): x`, user: { login: APP, type: 'Bot' }, commit_id: HEAD, submitted_at: at, state: verdict === 'Approved' ? 'APPROVED' : 'CHANGES_REQUESTED', author_association: 'NONE' }));
        return JSON.stringify(args.includes('--slurp') ? [list] : list.slice(0, 100));
      }
      if (!m[3]) return JSON.stringify({ head: { sha: HEAD, ref: `feat/x-${p.number}`, repo: { full_name: p.fork ? 'someone/fork' : 'AI-Rosetta-Stone/ai-triad-research' } }, base: { ref: 'main' }, draft: p.draft, mergeable: true, mergeable_state: 'blocked', labels: p.labels.map((name) => ({ name })), body: p.body, title: 'SECRET TITLE', user: { login: 'x' }, created_at: '2026-12-01T00:00:00Z' });
    }
    return '[]';
  };
}

const emptyLedger = () => ({ version: 1, keys: {}, episodes: {}, days: {} });
async function sweep({ prs = [], args = ['--send-pings', '--chase-stalled'], ledger = emptyLedger(), send = null, gh = null, now = NOW, clock = null, budgetMin } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stalled-'));
  const file = path.join(dir, 'ledger.json');
  fs.writeFileSync(file, JSON.stringify(ledger));
  const { o, bad } = parseArgs([...args, `--ledger=${file}`, `--log=${path.join(dir, 'log.txt')}`]);
  assert.deepEqual(bad, []);
  const sent = [];
  const logs = [];
  const calls = [];
  const code = await run(o, {
    now: clock ?? (() => now), runBudgetMin: budgetMin, out: (l) => logs.push(l), budget: async () => {}, monitors: [], sleep: async () => {},
    ghApp: Object.assign(() => '[]', { usesApp: true }), ghUser: () => '[]', ghRead: gh ?? fakeGh(prs, calls),
    writer: { write: () => assert.fail('the stalled list must not write to GitHub') },
    appRun: async (app, cmd, a) => {
      if (app === 'org-chart') return a.localTeamId ? { collaborators: [{ id: SENDER }, ...Object.values(COLLABORATORS).map((id) => ({ id }))] } : { localTeams: [{ id: 'lt' }] };
      if (app === 'tickets') return { status: 'Open', children: [], assignee: { id: COLLABORATORS['DevOps Lead'], kind: 'agent' } };
      sent.push(a);
      return send ? send(a, sent.length) : OK(sent.length);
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
    assert.deepEqual(r.ledger.days, {});
    for (let i = 0; i < 2; i += 1) r = await sweep({ prs, send, ledger: r.ledger });
    assert.equal(r.ledger.digest.tries, 3);
    assert.match(r.logs.join('\n'), /31 of 31 PR\(s\) NOT yet delivered; 3 unconfirmed sends today/);
    assert.equal(lists((await sweep({ prs, send, ledger: r.ledger })).sent).length, 0);
    const tomorrow = await sweep({ prs, ledger: r.ledger, now: NOW + 24 * 3600000 });
    assert.match(lists(tomorrow.sent)[0].body, /31 from earlier days/);
    assert.deepEqual(tomorrow.ledger.digest.pending, []);
  });
}

test('the per-run cap defers parts, and the next run sends the rest', async () => {
  const prs = drafts(80);
  const first = await sweep({ prs });
  assert.equal(lists(first.sent).length, 5);
  assert.equal(first.ledger.digest.pending.length, 5);
  assert.match(first.logs.join('\n'), /5 of 80 PR\(s\) NOT yet delivered/);
  const second = await sweep({ prs, ledger: first.ledger, now: NOW + 1800000 });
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
  assert.ok(r.calls.some((c) => c.includes('--slurp') && c.includes('pulls/5/reviews')));
});

test('a history that cannot be read in full is listed as incomplete', async () => {
  const inner = fakeGh([ghPr(5, { draft: true, reviews: Array.from({ length: 100 }, () => ['Quality', 'Approved', hoursAgo(1)]) })]);
  const gh = (args) => { if (args.includes('--slurp') && args.join(' ').includes('/reviews')) throw new Error('HTTP 502'); return inner(args); };
  const r = await sweep({ gh });
  assert.match(lists(r.sent)[0].body, /#5 [^\n]*history incomplete/);
  assert.match(r.logs.join('\n'), /WARN: #5 stalled list: review history incomplete: .*HTTP 502/);
});

test('a slow run: owners are not looked up after the run budget, and the list still goes, saying unknown', async () => {
  let ticks = 0;
  const inner = fakeGh([ghPr(5, { draft: true, body: 'Tier: T0' })]);
  const gh = (args) => inner(args);
  // the clock is inside the budget while facts are read, and past it once they are
  const clock = () => { ticks += 1; return ticks <= 3 ? NOW : NOW + 16 * 60000; };
  const r = await sweep({ gh, clock });
  assert.match(lists(r.sent)[0].body, /owner unknown/);
  assert.match(r.logs.join('\n'), /owner\(s\) not looked up/);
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
