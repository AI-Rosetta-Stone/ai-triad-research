// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2999 (D-251), part C: the daily stalled list. Pure functions, then the real sweep run() with only facts, the ledger file and chat stubbed.
// Run: node --test operations/devops/pr-doctor-stalled.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  digestDue, digestParts, digestProblem, easternDayHour, lastActivity, nextDigestState, reviewState, stalledEntries, waitsOn,
} from './pr-doctor-stalled.mjs';
import { fetchPrFacts, listOpenPrs } from './pr-facts.mjs';
import { ledgerProblem, COLLABORATORS } from './pr-doctor-decide.mjs';
import { parseArgs, run } from './pr-doctor-sweep.mjs';

const APP = 'ai-triad-reviewer-jpsnover[bot]';
const HEAD = 'a'.repeat(40);
const NOW = Date.parse('2026-12-23T13:30:00Z');   // 08:30 EST
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();

const review = (body, over = {}) => ({ body, login: APP, commitId: HEAD, submittedAt: hoursAgo(30), state: 'APPROVED', authorAssociation: 'NONE', ...over });
function facts({ body = 'Tier: T2', reviews = [], comments = [], draft = false, labels = [], pushedHours = 48, committedHours = 48, mergeApproval, conflicting = false } = {}) {
  return {
    isDraft: draft, labels, body, isConflicting: conflicting, runs: [],
    headFirstSeenAt: pushedHours == null ? null : hoursAgo(pushedHours),
    mergeApproval: mergeApproval ?? { readable: true, success: false, state: 'failure', failedRules: ['B t1-approval'] },
    roleReview: { reviewerAppLogin: APP, headSha: HEAD, lastPushAt: hoursAgo(committedHours), reviews, comments },
  };
}
const item = (number, over = {}, extra = {}) => ({ ok: true, number, draft: !!over.draft, facts: facts(over), blocker: null, meta: { headSha: HEAD, headRef: `feat/x-${number}`, title: 'SECRET TITLE', authorLogin: 'x' }, ...extra });

test('due from 08:00 US Eastern, once a day, across the DST change', () => {
  assert.equal(digestDue(undefined, Date.parse('2026-12-23T12:59:00Z')), false);   // 07:59 EST
  assert.equal(digestDue(undefined, Date.parse('2026-12-23T13:00:00Z')), true);    // 08:00 EST
  assert.equal(digestDue(undefined, Date.parse('2026-07-01T12:00:00Z')), true);    // 08:00 EDT
  assert.equal(digestDue({ day: '2026-12-23', sent: [], complete: true }, NOW), false);
  assert.equal(digestDue({ day: '2026-12-22', sent: [], complete: true }, NOW), true);
  assert.equal(digestDue({ day: '2026-12-23', sent: [1], complete: false }, NOW), true);
  assert.equal(easternDayHour(Date.parse('2026-12-24T02:00:00Z')).day, '2026-12-23');
});

test('an old commit pushed recently is not stalled; an unknown push time is said', () => {
  const recent = facts({ pushedHours: 2, committedHours: 200 });
  assert.equal(stalledEntries([{ ok: true, number: 1, facts: recent }], NOW).length, 0);
  const unknown = stalledEntries([{ ok: true, number: 2, facts: facts({ pushedHours: null }) }], NOW);
  assert.match(unknown[0].text, /push time unknown/);
});

test('a review in the last 24 h is activity, whatever the head age', () => {
  const f = facts({ reviews: [review('Approved (Quality): ok', { submittedAt: hoursAgo(3) })] });
  assert.equal(NOW - lastActivity(f).atMs, 3 * 3600000);
  assert.equal(stalledEntries([{ ok: true, number: 1, facts: f }], NOW).length, 0);
});

test('a full page of reviews is reported as possibly incomplete', () => {
  const reviews = Array.from({ length: 100 }, () => review('Approved (Quality): ok'));
  assert.match(stalledEntries([{ ok: true, number: 1, facts: facts({ reviews }) }], NOW)[0].text, /history may be incomplete/);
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
  assert.deepEqual(stalledEntries([{ ok: false, number: 9, draft: true, reason: 'SECRET' }], NOW), [{ pr: 9, text: '#9 draft: could not be read' }]);
});

test('every stalled PR is sent, in parts; a continuation leaves out what was confirmed', () => {
  const entries = Array.from({ length: 33 }, (_, i) => ({ pr: i + 1, text: `#${i + 1} 30 h: x` }));
  const parts = digestParts(entries, undefined, NOW);
  assert.deepEqual(parts.map((p) => p.prs.length), [15, 15, 3]);
  const state = nextDigestState(undefined, entries, parts[0].prs, NOW);
  assert.equal(state.complete, false);
  const rest = digestParts(entries, state, NOW);
  assert.deepEqual(rest.flatMap((p) => p.prs), entries.slice(15).map((e) => e.pr));
  assert.match(rest[0].body, /continued/);
  assert.equal(nextDigestState(state, entries, rest.flatMap((p) => p.prs), NOW).complete, true);
});

test('nothing stalled completes the day with no message', () => {
  assert.deepEqual(digestParts([], undefined, NOW), []);
  assert.equal(nextDigestState(undefined, [], [], NOW).complete, true);
});

test('the ledger digest field is checked', () => {
  assert.equal(digestProblem(undefined), null);
  assert.equal(digestProblem({ day: '2026-12-23', sent: [1], complete: false }), null);
  assert.ok(digestProblem({ day: 'x', sent: [], complete: true }));
  assert.ok(ledgerProblem({ version: 1, keys: {}, digest: { day: '2026-12-23', sent: ['1'], complete: true } }));
});

test('drafts are listed only when asked for', () => {
  const gh = () => JSON.stringify([[{ number: 1, draft: false, head: {} }, { number: 2, draft: true, head: {} }]]);
  assert.deepEqual(listOpenPrs('o/r', { gh }).prs.map((p) => p.number), [1]);
  assert.deepEqual(listOpenPrs('o/r', { gh, includeDrafts: true }).prs.map((p) => [p.number, p.draft]), [[1, false], [2, true]]);
});

// ---- the real run(): facts and chat are stubbed, the ledger is a real file ----
async function sweep({ items, args = ['--send-pings', '--chase-stalled'], ledger = { version: 1, keys: {}, episodes: {}, days: {} }, send = () => {}, facts: factsFn, now = NOW }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stalled-'));
  const file = path.join(dir, 'ledger.json');
  fs.writeFileSync(file, JSON.stringify(ledger));
  const { o, bad } = parseArgs([...args, `--ledger=${file}`, `--log=${path.join(dir, 'log.txt')}`]);
  assert.deepEqual(bad, []);
  const sent = [];
  const logs = [];
  const code = await run(o, {
    now: () => now, out: (l) => logs.push(l), ghApp: Object.assign(() => '[]', { usesApp: true }), ghUser: () => '[]', writer: { write: () => assert.fail('the stalled list must not write to GitHub') },
    facts: factsFn ?? (async () => ({ results: items, calls: { total: 0 } })), ownerOf: async () => ({ to: COLLABORATORS['DevOps Lead'] }), monitors: [],
    appRun: async (app, cmd, a) => { assert.equal(`${app} ${cmd}`, 'chat send'); send(a); sent.push(a); return {}; },
  });
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  return { code, sent, logs, ledger: after };
}
const lists = (sent) => sent.filter((s) => s.body.includes('stalled list'));

test('without --chase-stalled nothing new is sent or recorded', async () => {
  const r = await sweep({ items: [item(5)], args: ['--send-pings'] });
  assert.equal(lists(r.sent).length, 0);
  assert.equal(r.ledger.digest, undefined);
});

test('the list goes to the Tech Lead once a day, drafts included', async () => {
  const items = [item(5, { draft: true, labels: ['consult-hold'] }), item(6)];
  const first = await sweep({ items });
  assert.equal(lists(first.sent).length, 1);
  assert.equal(lists(first.sent)[0].to, COLLABORATORS['Tech Lead']);
  assert.match(lists(first.sent)[0].body, /#5 [\s\S]*#6 /);
  assert.deepEqual(first.ledger.digest, { day: '2026-12-23', sent: [5, 6], complete: true });
  const second = await sweep({ items, ledger: first.ledger, now: NOW + 1800000 });
  assert.equal(lists(second.sent).length, 0);
});

test('a failed send is not recorded as sent and is retried', async () => {
  const r = await sweep({ items: [item(5)], send: () => { throw new Error('daemon down'); } });
  assert.deepEqual(r.ledger.digest, { day: '2026-12-23', sent: [], complete: false });
});

test('the per-run cap defers parts, and the next run sends the rest', async () => {
  const items = Array.from({ length: 80 }, (_, i) => item(100 + i, { draft: true }));
  const first = await sweep({ items });
  assert.equal(lists(first.sent).length, 5);
  assert.equal(first.ledger.digest.complete, false);
  const second = await sweep({ items, ledger: first.ledger, now: NOW + 1800000 });
  assert.equal(lists(second.sent).length, 1);
  assert.equal(second.ledger.digest.complete, true);
});

test('the daily cap is not bypassed', async () => {
  const r = await sweep({ items: [item(5, { draft: true })], ledger: { version: 1, keys: {}, episodes: {}, days: { '2026-12-23': 40 } } });
  assert.equal(lists(r.sent).length, 0);
  assert.equal(r.ledger.digest.complete, false);
});

test('a failed PR list is told to the Tech Lead, once', async () => {
  const boom = async () => { throw new Error('gh broke'); };
  const first = await sweep({ facts: boom });
  assert.equal(first.code, 3);
  assert.equal(first.sent.length, 1);
  assert.match(first.sent[0].body, /could NOT be made/);
  const second = await sweep({ facts: boom, ledger: first.ledger });
  assert.equal(second.sent.length, 0);
  const off = await sweep({ facts: boom, args: ['--send-pings'] });
  assert.equal(off.sent.length, 0);
});

test('a spent run budget is told too', async () => {
  const r = await sweep({ facts: async () => ({ results: [], unread: [1, 2], calls: { total: 0 } }) });
  assert.equal(r.code, 4);
  assert.match(r.sent[0].body, /run budget ran out/);
});

// ---- replay: the four PRs of t/2999#1 as they stood at 05:40 EST on 12-23 (times and verdicts from the GitHub API) ----
test('replay: at 05:40 EST only #8196 had gone 24 h without a push or a review; the other three are A and B', () => {
  const at = Date.parse('2026-12-23T10:40:00Z');
  const pr = (number, { pushed, tier = 'Tier: T2', reviews = [], draft = false, labels = [] }) => ({
    ok: true, number, draft,
    facts: {
      isDraft: draft, labels, body: tier, isConflicting: false, runs: [], headFirstSeenAt: pushed,
      mergeApproval: { readable: true, state: 'failure', failedRules: ['B t1-approval'] },
      roleReview: { reviewerAppLogin: APP, headSha: HEAD, lastPushAt: pushed, comments: [], reviews: reviews.map(([role, verdict, submittedAt]) => review(`${verdict} (${role}): x`, { submittedAt, state: verdict === 'Approved' ? 'APPROVED' : 'CHANGES_REQUESTED' })) },
    },
  });
  const items = [
    pr(8196, { pushed: '2026-12-22T03:09:58Z', draft: true, labels: ['consult-hold', 'no-auto-enqueue'] }),
    pr(8239, { pushed: '2026-12-23T02:09:34Z', tier: 'Tier: T1\nRequires: Quality', reviews: [['Tech Lead', 'Changes requested', '2026-12-23T07:46:55Z'], ['Quality', 'Changes requested', '2026-12-23T08:41:19Z']] }),
    pr(8325, { pushed: '2026-12-23T01:53:54Z', draft: true, labels: ['consult-hold'] }),
    pr(8368, { pushed: '2026-12-23T10:16:22Z', draft: true, labels: ['consult-hold', 'no-auto-enqueue'] }),
  ];
  assert.deepEqual(stalledEntries(items, at), [{ pr: 8196, text: '#8196 31 h [draft, held]: review from Second Opinion, Tech Lead' }]);
});

test('the push time comes from the real fetch: the earliest workflow run for the head', async () => {
  const gh = (args) => {
    const a = args.join(' ');
    if (a.includes('graphql')) return JSON.stringify({ data: { repository: { pullRequest: { isInMergeQueue: false, mergeQueueEntry: null, autoMergeRequest: null } } } });
    if (a.includes('actions/runs?head_sha=')) return JSON.stringify({ workflow_runs: [{ id: 2, path: 'x.yml', created_at: '2026-12-23T09:00:00Z' }, { id: 1, path: 'y.yml', created_at: '2026-12-23T08:00:00Z' }] });
    if (a.includes('git/commits/')) return JSON.stringify({ committer: { date: '2026-12-01T00:00:00Z' } });
    if (a.includes('check-runs')) return JSON.stringify({ check_runs: [] });
    if (/pulls\/7$/.test(a)) return JSON.stringify({ head: { sha: HEAD, ref: 'feat/x' }, base: { ref: 'main' }, draft: true, mergeable: true, mergeable_state: 'blocked', labels: [], body: 'Tier: T2', user: { login: 'x' }, created_at: '2026-12-01T00:00:00Z' });
    return '[]';
  };
  const r = await fetchPrFacts('o/r', 7, { gh });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.facts.headFirstSeenAt, '2026-12-23T08:00:00Z');
  assert.equal(stalledEntries([r], NOW).length, 0);   // committed 22 days ago, pushed 5 h ago
});
