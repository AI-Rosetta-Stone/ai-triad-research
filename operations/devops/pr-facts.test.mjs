// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1497: pr-facts.mjs produces the facts classifyBlocker needs, from a stub `gh` (no network), for the cases the TL named.
// Fixtures: operations/devops/fixtures/pr-facts/*.json (recorded from live data, stripped, cut at an asOf; see each meta.derived).
// Run: node --test operations/devops/pr-facts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyBlocker } from './stuck-pr-classifier.mjs';
import { classifyPr, fetchPrFacts, listOpenPrs, sweepFacts } from './pr-facts.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(here, 'fixtures', 'pr-facts');
const load = (name) => JSON.parse(fs.readFileSync(path.join(FX, `${name}.json`), 'utf8'));
const REPO = 'o/r';

/** A stub gh over one or more fixtures: routes by the API path, records every call. `fail` is a substring of an arg that makes the call throw. */
function stubGh(fixtures, { fail = null, mutate = null } = {}) {
  const calls = [];
  const byNumber = new Map(fixtures.map((f) => [f.meta.pr, structuredClone(f.api)]));
  mutate?.(byNumber);
  const gh = (args) => {
    calls.push(args.join(' '));
    const line = args.join(' ');
    if (fail && line.includes(fail)) throw new Error(`stub: ${fail} failed (HTTP 502)`);
    if (args[1] === 'graphql') {
      const n = Number(args.find((a) => /^number=/.test(a)).split('=')[1]);
      return JSON.stringify({ data: { repository: { pullRequest: byNumber.get(n).graphql } } });
    }
    const p = args.find((a) => a.startsWith('repos/')).replace(`repos/${REPO}/`, '');
    let m;
    if (p.startsWith('pulls?state=open')) return JSON.stringify([[...byNumber.values()].map((a) => ({ number: a.pull.number, draft: a.pull.draft, head: a.pull.head }))]);
    if ((m = /^pulls\/(\d+)$/.exec(p))) return JSON.stringify(byNumber.get(Number(m[1])).pull);
    if ((m = /^actions\/runs\?head_sha=([0-9a-f]+)/.exec(p))) { for (const a of byNumber.values()) if (a.pull.head.sha === m[1]) return JSON.stringify({ workflow_runs: a.runs }); throw new Error('no runs fixture'); }
    if ((m = /^issues\/(\d+)\/comments/.exec(p))) return JSON.stringify(byNumber.get(Number(m[1])).comments);
    if ((m = /^pulls\/(\d+)\/reviews/.exec(p))) return JSON.stringify(byNumber.get(Number(m[1])).reviews);
    if ((m = /^git\/commits\/([0-9a-f]+)/.exec(p))) { for (const a of byNumber.values()) if (a.pull.head.sha === m[1]) return JSON.stringify(a.commit); throw new Error('no commit fixture'); }
    if ((m = /^issues\/(\d+)\/events/.exec(p))) return JSON.stringify([byNumber.get(Number(m[1])).events]);
    if ((m = /^pulls\/(\d+)\/files/.exec(p))) return JSON.stringify([byNumber.get(Number(m[1])).files]);
    throw new Error(`stub gh: unrouted ${line}`);
  };
  return { gh, calls };
}

const CASES = [
  'pr-6196-approved-green-dropped-from-queue',
  'pr-6189-required-context-queued-90min',
  'pr-6185-approvals-stale-after-push',
  'pr-6205-waiting-on-review',
  'pr-consult-hold-aged',
];

for (const name of CASES) {
  test(`${name}: the facts classifyBlocker needs are produced, and it names the expected class`, async () => {
    const fx = load(name);
    const { gh } = stubGh([fx]);
    const asOfMs = Date.parse(fx.meta.asOf);
    const r = await classifyPr(REPO, fx.meta.pr, { gh, now: () => asOfMs, sleep: async () => {} });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.blocker?.class, fx.meta.expectedClass, `${fx.meta.why}\n${JSON.stringify(r.blocker)}`);
    // The facts object carries every field the classifier and the sweep read.
    for (const k of ['isDraft', 'mergeableState', 'isConflicting', 'autoMergeEnabled', 'inMergeQueue', 'labels', 'runs', 'lastActivityAt', 'consultHoldAppliedAt', 'soClearanceDetected', 'hasApproval', 'roleReview', 'body', 'isDependabotAuthor']) {
      assert.ok(k in r.facts, `facts.${k} present`);
    }
    assert.equal(r.facts.roleReview.headSha, fx.api.pull.head.sha);
    assert.equal(r.facts.roleReview.reviewerAppLogin, 'ai-triad-reviewer-jpsnover[bot]');
    // Same facts, classified directly, give the same class (the module adds nothing the classifier does not see).
    assert.equal(classifyBlocker(r.facts, asOfMs)?.class, r.blocker?.class);
    assert.ok(r.meta.calls >= 6 && r.meta.calls <= 10, `calls recorded per PR: ${r.meta.calls}`);
  });
}

test('field semantics: the 6196 facts (required runs, approval, no queue, activity from the newest non-bot comment, review or the head commit)', async () => {
  const fx = load('pr-6196-approved-green-dropped-from-queue');
  const r = await fetchPrFacts(REPO, 6196, { gh: stubGh([fx]).gh, sleep: async () => {} });
  const f = r.facts;
  assert.equal(f.hasApproval, true);
  assert.equal(f.inMergeQueue, false);
  assert.equal(f.autoMergeEnabled, false);
  assert.equal(f.isConflicting, false);
  assert.equal(f.mergeableState, 'clean');
  assert.deepEqual(f.runs.map((x) => x.path.split('/').pop()).sort(), ['ci.yml', 'codeql.yml', 'consult-hold-guard.yml', 'dependabot-lockfile-heal.yml', 'joint-gv-guard.yml']);   // the heal workflow is watched too (t/4137)
  assert.ok(f.runs.filter((x) => !x.path.includes('heal')).every((x) => x.status === 'completed' && x.conclusion === 'success'));   // the (non-required) heal run is watched too and may be skipped
  // bot comments/reviews are excluded from activity: the newest NON-bot item is the human comment at 06:14:xx.
  assert.match(f.lastActivityAt, /^2026-12-07T06:14/);
  assert.equal(r.meta.headSha, fx.api.pull.head.sha);
  assert.equal(r.meta.ticketHint, null);
});

test('field semantics: a pull_request-event run for THIS PR beats a newer run of another event on the same path (t/4322); any event is only the fallback', async () => {
  const fx = load('pr-6205-waiting-on-review');
  const sha = fx.api.pull.head.sha;
  const mutate = (m) => {
    const a = m.get(6205);
    const ci = a.runs.find((x) => x.path.endsWith('/ci.yml'));
    a.runs.push({ ...ci, id: 99001, event: 'workflow_dispatch', conclusion: 'failure', created_at: '2026-12-07T11:30:00Z', pull_requests: [] });
  };
  const r = await fetchPrFacts(REPO, 6205, { gh: stubGh([fx], { mutate }).gh, sleep: async () => {} });
  const ci = r.facts.runs.find((x) => x.path.endsWith('/ci.yml'));
  assert.equal(ci.conclusion, 'success');
  assert.notEqual(ci.id, 99001);
  // With NO pull_request-event run for the path, the newest of any event is used.
  const mutate2 = (m) => { const a = m.get(6205); a.runs = a.runs.filter((x) => !(x.path.endsWith('/ci.yml') && x.event === 'pull_request')); a.runs.push({ id: 99002, path: '.github/workflows/ci.yml', event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', created_at: '2026-12-07T11:30:00Z', pull_requests: [] }); };
  const r2 = await fetchPrFacts(REPO, 6205, { gh: stubGh([fx], { mutate: mutate2 }).gh, sleep: async () => {} });
  assert.equal(r2.facts.runs.find((x) => x.path.endsWith('/ci.yml')).id, 99002);
});

test('field semantics: unknown mergeability is re-read once after a wait; dirty means conflicting', async () => {
  const fx = load('pr-6205-waiting-on-review');
  let reads = 0;
  const mutate = (m) => { m.get(6205).pull.mergeable_state = 'unknown'; m.get(6205).pull.mergeable = null; };
  const { gh, calls } = stubGh([fx], { mutate });
  const waits = [];
  const wrapped = (args) => { if (args.join(' ').endsWith('pulls/6205')) { reads += 1; if (reads === 2) return JSON.stringify({ ...JSON.parse(gh(args)), mergeable_state: 'dirty', mergeable: false }); } return gh(args); };
  const r = await fetchPrFacts(REPO, 6205, { gh: wrapped, sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [3000]);
  assert.equal(r.facts.mergeableState, 'dirty');
  assert.equal(r.facts.isConflicting, true);
  assert.equal(calls.filter((c) => c.endsWith('pulls/6205')).length, 2);
});

test('field semantics: the consult-hold timeline is read only when the label is present, and the FIRST labeled event wins', async () => {
  const none = stubGh([load('pr-6205-waiting-on-review')]);
  await fetchPrFacts(REPO, 6205, { gh: none.gh, sleep: async () => {} });
  assert.ok(!none.calls.some((c) => c.includes('/events')), 'no events call without the label');
  const fx = load('pr-consult-hold-aged');
  const mutate = (m) => m.get(6205).events.push({ event: 'labeled', created_at: '2026-12-07T11:00:00Z', label: { name: 'consult-hold' } });
  const hold = stubGh([fx], { mutate });
  const r = await fetchPrFacts(REPO, 6205, { gh: hold.gh, sleep: async () => {} });
  assert.ok(hold.calls.some((c) => c.includes('/events')));
  assert.equal(r.facts.consultHoldAppliedAt, '2026-12-07T09:17:50Z', 'the first labeled event, not the later re-application');
});

test('the Design-gate files are read only for an approved-not-armed first result', async () => {
  const idle = stubGh([load('pr-6205-waiting-on-review')]);
  await classifyPr(REPO, 6205, { gh: idle.gh, now: () => Date.parse('2026-12-07T12:17:50Z'), sleep: async () => {} });
  assert.ok(!idle.calls.some((c) => c.includes('/files')));
  const anr = stubGh([load('pr-6196-approved-green-dropped-from-queue')]);
  const r = await classifyPr(REPO, 6196, { gh: anr.gh, now: () => Date.parse('2026-12-07T06:27:30Z'), sleep: async () => {} });
  assert.ok(anr.calls.some((c) => c.includes('/files')));
  assert.ok(Array.isArray(r.facts.files) && r.facts.files.length > 0);
});

test('FAIL CLOSED per PR: a failed read of each source is facts-failed with the reason, never a classification from partial facts', async () => {
  const fx = load('pr-6196-approved-green-dropped-from-queue');
  for (const [fail, label] of [['actions/runs', 'workflow runs'], ['git/commits', 'head commit'], ['graphql', 'merge queue'], ['/comments', 'comments'], ['/reviews', 'comments and reviews'], ['pulls/6196', 'pulls/6196']]) {
    const r = await classifyPr(REPO, 6196, { gh: stubGh([fx], { fail }).gh, now: () => Date.parse(fx.meta.asOf), sleep: async () => {} });
    assert.equal(r.ok, false, `${fail} must fail the PR`);
    assert.equal(r.status, 'facts-failed');
    assert.match(r.reason, new RegExp(label.split(' ')[0], 'i'), r.reason);
    assert.equal(r.blocker, undefined);
  }
  const ev = await fetchPrFacts(REPO, 6205, { gh: stubGh([load('pr-consult-hold-aged')], { fail: '/events' }).gh, sleep: async () => {} });
  assert.equal(ev.status, 'facts-failed');
  assert.match(ev.reason, /events/);
  const files = await classifyPr(REPO, 6196, { gh: stubGh([fx], { fail: '/files' }).gh, now: () => Date.parse(fx.meta.asOf), sleep: async () => {} });
  assert.equal(files.status, 'facts-failed');
  assert.match(files.reason, /changed files/);
});

test('one PR failing does not stop the sweep: the others are classified, the failed one is facts-failed, and calls are recorded per PR', async () => {
  const a = load('pr-6196-approved-green-dropped-from-queue');
  const b = load('pr-6205-waiting-on-review');
  // Both fixtures share nothing; fail only PR 6205's runs by making the stub throw for its head sha.
  const sha = b.api.pull.head.sha;
  const { gh } = stubGh([a, b], { fail: `head_sha=${sha}` });
  const budgets = [];
  const out = await sweepFacts(REPO, { gh, now: () => Date.parse('2026-12-07T12:17:50Z'), sleep: async () => {}, budget: async (n) => { budgets.push(n); } });
  const by = Object.fromEntries(out.results.map((r) => [r.number, r]));
  assert.equal(by[6196].ok, true);
  assert.equal(by[6205].ok, false);
  assert.equal(by[6205].status, 'facts-failed');
  assert.deepEqual(Object.keys(out.calls.perPr).sort(), ['6196', '6205']);
  assert.equal(out.calls.total, out.calls.list + out.calls.perPr[6196] + out.calls.perPr[6205]);
  assert.equal(budgets.length, 1, 'the budget check ran once, before the PR reads');
  assert.ok(budgets[0] >= 12);
});

test('a refused budget stops the sweep before any PR is read', async () => {
  const fx = load('pr-6205-waiting-on-review');
  const { gh, calls } = stubGh([fx]);
  await assert.rejects(() => sweepFacts(REPO, { gh, budget: async () => { throw new Error('gh-budget REFUSED'); } }), /REFUSED/);
  assert.ok(!calls.some((c) => c.includes('actions/runs')), 'no PR was read');
});

test('listOpenPrs skips drafts', () => {
  const a = load('pr-6205-waiting-on-review');
  const d = structuredClone(a); d.meta.pr = 7000; d.api.pull.number = 7000; d.api.pull.draft = true; d.api.pull.head = { sha: 'd'.repeat(40), ref: 'x' };
  const r = listOpenPrs(REPO, { gh: stubGh([a, d]).gh });
  assert.deepEqual(r.prs.map((p) => p.number), [6205]);
  assert.equal(r.calls, 1);
});
