// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1497: pr-facts.mjs produces the facts classifyBlocker needs, from a stub `gh` (no network), for the cases the TL named.
// Fixtures: operations/devops/fixtures/pr-facts/*.json (recorded from live data, stripped, cut at an asOf; see each meta.derived).
// Run: node --test operations/devops/pr-facts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyBlocker } from './stuck-pr-classifier.mjs';
import { soRepliedAtHead } from './fleet-delivery-metrics.mjs';
import { classifyPr, fetchPrFacts, listOpenPrs, sweepFacts, whyOf } from './pr-facts.mjs';
import { load, stubGh, REPO } from './pr-facts-fixture-gh.mjs';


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

// ---- Quality's missing arms (p/119#229, Lead p/233#684) ----

const fx6205 = () => load('pr-6205-waiting-on-review');
const facts6205 = async (mutate, opts = {}) => (await fetchPrFacts(REPO, 6205, { gh: stubGh([fx6205()], { mutate: mutate ? (m) => mutate(m.get(6205)) : null }).gh, sleep: opts.sleep ?? (async () => {}) }));

test('the changed-files read failing is facts-failed, and NO class is produced for that PR (fail closed, not "stays approved-not-armed")', async () => {
  const fx = load('pr-6196-approved-green-dropped-from-queue');
  const r = await classifyPr(REPO, 6196, { gh: stubGh([fx], { fail: '/files' }).gh, now: () => Date.parse(fx.meta.asOf), sleep: async () => {} });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'facts-failed');
  assert.match(r.reason, /changed files/);
  assert.equal(r.blocker, undefined, 'never classified from partial facts');
  assert.equal(r.facts, undefined);
});

test('armed-but-blocked: when armed, blocked and every required context green, the PR is re-read ONCE after 5 s and the second state is carried as mergeableStateRecheck', async () => {
  const waits = [];
  let reads = 0;
  const fx = fx6205();
  const base = stubGh([fx], { mutate: (m) => { const a = m.get(6205); a.pull.auto_merge = { enabled: true }; a.pull.mergeable_state = 'blocked'; } });
  const gh = (args) => { if (args.join(' ').endsWith('pulls/6205')) { reads += 1; if (reads === 2) return JSON.stringify({ ...JSON.parse(base.gh(args)), mergeable_state: 'clean' }); } return base.gh(args); };
  const r = await fetchPrFacts(REPO, 6205, { gh, sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [5000]);
  assert.equal(reads, 2);
  assert.equal(r.facts.autoMergeEnabled, true);
  assert.equal(r.facts.mergeableState, 'blocked');
  assert.equal(r.facts.mergeableStateRecheck, 'clean');
  assert.match(r.facts.mergeRefusalText, /mergeable_state=blocked/);
  // not armed: no re-read, no wait
  const w2 = [];
  const quiet = await fetchPrFacts(REPO, 6205, { gh: stubGh([fx], { mutate: (m) => { m.get(6205).pull.mergeable_state = 'blocked'; } }).gh, sleep: async (ms) => { w2.push(ms); } });
  assert.deepEqual(w2, []);
  assert.equal(quiet.facts.mergeableStateRecheck, undefined);
});

test('bot reviews and comments are excluded from lastActivityAt, a later human one counts, and the head commit counts as activity', async () => {
  const fx = fx6205();
  const head = Date.parse(fx.api.commit.committer.date);
  const later = (min) => new Date(head + min * 60000).toISOString();
  const botReview = { body: 'x', user: { login: 'ai-triad-reviewer-jpsnover[bot]', type: 'Bot' }, commit_id: fx.api.pull.head.sha, submitted_at: later(500), state: 'COMMENTED' };
  const r1 = await facts6205((a) => { a.reviews.push(botReview); a.comments = []; });
  assert.equal(r1.facts.lastActivityAt, fx.api.commit.committer.date, 'a bot review, however late, is not activity');
  const r2 = await facts6205((a) => { a.reviews.push({ ...botReview, user: { login: 'someone', type: 'User' } }); a.comments = []; });
  assert.equal(r2.facts.lastActivityAt, later(500), 'a human review is');
  const r3 = await facts6205((a) => { a.comments = [{ body: 'bot says', user: { login: 'github-actions[bot]', type: 'Bot' }, created_at: later(900), updated_at: later(900) }]; a.reviews = []; });
  assert.equal(r3.facts.lastActivityAt, fx.api.commit.committer.date);
});

test('head-commit date: roleReview.lastPushAt is the committer date, the author date when there is none, and created_at is only the last resort for activity', async () => {
  const fx = fx6205();
  const r = await facts6205();
  assert.equal(r.facts.roleReview.lastPushAt, fx.api.commit.committer.date);
  const r2 = await facts6205((a) => { a.commit = { committer: {}, author: { date: '2026-12-07T10:00:00Z' } }; a.comments = []; a.reviews = []; });
  assert.equal(r2.facts.roleReview.lastPushAt, '2026-12-07T10:00:00Z');
  const r3 = await facts6205((a) => { a.commit = { committer: {}, author: {} }; a.comments = []; a.reviews = []; });
  assert.equal(r3.facts.roleReview.lastPushAt, null);
  assert.equal(r3.facts.lastActivityAt, fx.api.pull.created_at);
});

test('SO clearance: "SO cleared / did not review / clearing" sets soClearanceDetected, an unrelated comment does not, and a verdict reply counts only at the CURRENT head', async () => {
  const none = await facts6205((a) => { a.comments = [{ body: 'looks fine to me', user: { login: 'u', type: 'User' }, created_at: '2026-12-07T11:30:00Z' }]; });
  assert.equal(none.facts.soClearanceDetected, false);
  for (const body of ['SO cleared this', 'SO did not review', 'SO clearing now']) {
    const r = await facts6205((a) => { a.comments = [{ body, user: { login: 'u', type: 'User' }, created_at: '2026-12-07T11:30:00Z' }]; });
    assert.equal(r.facts.soClearanceDetected, true, body);
  }
  const sha = fx6205().api.pull.head.sha;
  const verdict = (at) => `Second Opinion verdict: proceed with conditions at ${at}`;
  const atHead = await facts6205((a) => { a.comments = [{ body: verdict(sha), user: { login: 'u', type: 'Bot' }, created_at: '2026-12-07T11:30:00Z' }]; });
  const older = await facts6205((a) => { a.comments = [{ body: verdict('c'.repeat(40)), user: { login: 'u', type: 'Bot' }, created_at: '2026-12-07T11:30:00Z' }]; });
  assert.equal(older.facts.soClearanceDetected, false, 'a reply for a superseded head does not count');
  assert.equal(atHead.facts.soClearanceDetected, soRepliedAtHead([{ body: verdict(sha), user: { type: 'Bot' }, created_at: '2026-12-07T11:30:00Z' }], sha), 'the same helper the workflow uses decides');
});

test('dependabot: an author login containing dependabot sets isDependabotAuthor, and a failed heal run then classifies heal-failed', async () => {
  const fx = fx6205();
  const plain = await facts6205();
  assert.equal(plain.facts.isDependabotAuthor, false);
  const mutate = (a) => {
    a.pull.user = { login: 'dependabot[bot]', type: 'Bot' };
    a.runs.push({ id: 91001, path: '.github/workflows/dependabot-lockfile-heal.yml', event: 'pull_request', status: 'completed', conclusion: 'failure', created_at: '2026-12-07T11:40:00Z', run_started_at: '2026-12-07T11:40:00Z', run_attempt: 1, pull_requests: [{ number: 6205 }] });
  };
  const r = await classifyPr(REPO, 6205, { gh: stubGh([fx], { mutate: (m) => mutate(m.get(6205)) }).gh, now: () => Date.parse('2026-12-07T12:17:50Z'), sleep: async () => {} });
  assert.equal(r.facts.isDependabotAuthor, true);
  assert.equal(r.healFinding?.class, 'heal-failed');
});

test('queue and auto-merge timestamps come from the GraphQL read: enqueuedAt, autoMergeRequest.enabledAt, and the not-queued defaults', async () => {
  const q = await facts6205((a) => { a.graphql = { isInMergeQueue: true, mergeQueueEntry: { state: 'QUEUED', position: 1, enqueuedAt: '2026-12-07T12:24:00Z' }, autoMergeRequest: { enabledAt: '2026-12-07T12:23:00Z' } }; });
  assert.equal(q.facts.inMergeQueue, true);
  assert.equal(q.facts.mergeQueueEnqueuedAt, '2026-12-07T12:24:00Z');
  assert.equal(q.facts.autoMergeEnabledAt, '2026-12-07T12:23:00Z');
  const none = await facts6205();
  assert.equal(none.facts.inMergeQueue, false);
  assert.equal(none.facts.mergeQueueEnqueuedAt, null);
  assert.equal(none.facts.autoMergeEnabledAt, null);
  const armed = await facts6205((a) => { a.graphql = { isInMergeQueue: false, mergeQueueEntry: null, autoMergeRequest: { enabledAt: '2026-12-07T12:00:00Z' } }; a.pull.auto_merge = { enabled: true }; });
  assert.equal(armed.facts.autoMergeEnabled, true);
  assert.equal(armed.facts.autoMergeEnabledAt, '2026-12-07T12:00:00Z');
  assert.equal(armed.facts.inMergeQueue, false);
});

// ---- t/1495: a facts-failed reason says WHY (stderr, status, rate limit, kill), never a token ----
import { execFileSync } from 'node:child_process';
const realFail = (script, opts = {}) => { try { execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }); } catch (e) { return e; } throw new Error('the child did not fail'); };

test('t/1495: whyOf on a REAL failed process: the first stderr line, the status line and the exit code reach the reason (the old reason kept only "Command failed: ...")', () => {
  const e = realFail("console.error('gh: API rate limit exceeded for user (HTTP 403)'); console.error('x-ratelimit-remaining: 0'); process.exit(1)");
  assert.match(String(e.message).split('\n')[0], /^Command failed:/);
  const w = whyOf(e);
  assert.match(w, /stderr: gh: API rate limit exceeded for user \(HTTP 403\)/);
  assert.match(w, /also: x-ratelimit-remaining: 0/);
  assert.match(w, /exit 1/);
});

test('t/1495: whyOf on a REAL timeout kill names the kill (ETIMEDOUT, signal), not just the command', () => {
  const e = realFail('setTimeout(() => {}, 60000)', { timeout: 300 });
  const w = whyOf(e);
  assert.match(w, /code ETIMEDOUT/);
  assert.match(w, /signal SIGTERM/);
});

test('t/1495: whyOf says so when the error carries no stderr, no code and no signal (the case the 12-09 16:42Z run could not tell us)', () => {
  assert.match(whyOf(new Error('Command failed: gh api repos/o/r/pulls/1')), /no stderr, no exit code or signal in the error/);
});

test('t/1495: whyOf never lets a token or an Authorization value through (stderr, message and the first line)', () => {
  const secrets = ['ghs_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4', 'github_pat_' + '11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz', 'ghp_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6'];
  const e = Object.assign(new Error('Command failed: gh api x -H Authorization: Bearer ' + secrets[0] + '\nHTTP 401 with ' + secrets[1]), { stderr: 'gh: bad credentials token=' + secrets[2] + '\nAuthorization: token ' + secrets[0] + '\nHTTP 401', status: 1 });
  const w = whyOf(e);
  for (const t of secrets) assert.ok(!w.includes(t), 'a token leaked: ' + t.slice(0, 6));
  assert.doesNotMatch(w, /Bearer\s+\S{6,}/);
  assert.match(w, /\[redacted\]/);
  assert.match(w, /HTTP 401/);
});

test('t/1495: whyOf is one line and bounded', () => {
  const e = Object.assign(new Error('Command failed: gh api ' + 'x'.repeat(2000)), { stderr: ('first\there\rline one ' + 'y'.repeat(3000) + '\nHTTP 429 ' + 'z'.repeat(3000) + '\n').repeat(50), status: 1 });
  const w = whyOf(e);
  assert.ok(w.length <= 400);
  assert.ok(!/[\n\r\t]/.test(w), 'one line: no newline, return or tab');
});

test('t/1495: fetchPrFacts puts the cause of a failed gh call in the facts-failed reason, for each step', async () => {
  const fx = load('pr-6196-approved-green-dropped-from-queue');
  for (const [fail, label] of [['pulls/6196', 'pulls/6196'], ['graphql', 'merge queue'], ['/comments', 'comments and reviews']]) {
    const real = stubGh([fx], { fail: null }).gh;
    const gh = (args) => { if (args.join(' ').includes(fail)) throw Object.assign(new Error('Command failed: gh api ' + fail), { stderr: 'gh: HTTP 502: Bad Gateway (https://api.github.com/x)\n', status: 1 }); return real(args); };
    const r = await fetchPrFacts(REPO, 6196, { gh, sleep: async () => {} });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'facts-failed');
    assert.ok(r.reason.startsWith(label), r.reason);
    assert.match(r.reason, /stderr: gh: HTTP 502: Bad Gateway/);
    assert.match(r.reason, /exit 1/);
  }
});

test('t/1495 (Security p/275#56): the value after a scheme word is redacted too: Bearer JWT, token <hex>, Basic base64, in stderr and in the message', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiIxMjM0NSJ9.c2lnbmF0dXJlYWJj';
  const hex = '0123456789abcdef0123456789abcdef01234567';
  const basic = 'dXNlcjpwYXNzd29yZDEyMw==';
  for (const [text, value] of [['Authorization: Bearer ' + jwt, jwt], ['authorization: token ' + hex, hex], ['Authorization: Basic ' + basic, basic], ['bearer ' + jwt, jwt], ['token ' + hex, hex], ['AUTHORIZATION=Basic ' + basic, basic]]) {
    for (const where of ['stderr', 'message', 'head']) {
      const e = where === 'stderr' ? Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: HTTP 401\n' + text + '\n', status: 1 })
        : where === 'message' ? new Error('Command failed: gh api x\n' + text)
          : new Error('Command failed: gh api x ' + text);
      const w = whyOf(e);
      assert.ok(!w.includes(value), where + ': the value leaked for: ' + text.slice(0, 24));
      if (where !== 'stderr') assert.match(w, /\[redacted\]/, where + ': the credential line is shown, so it shows the redaction');   // in the stderr variant the credential is on line 2, which the reason does not print
    }
  }
});

test('t/1495 (Security p/275#56): a credential on the FIRST stderr line is shown redacted (the line that IS printed)', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiIxMjM0NSJ9.c2lnbmF0dXJlYWJj';
  const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'Authorization: Bearer ' + jwt + '\nHTTP 401\n', status: 1 }));
  assert.ok(!w.includes(jwt));
  assert.match(w, /stderr: \[redacted\]/);
});

test('t/1495 (Security p/275#56): a very long stderr line does not stall whyOf (each line is cut at 2000 characters before the regexes run)', () => {
  const e = Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: first line\n' + '404 '.repeat(200000) + '\n', status: 1 });   // the long line is the SECOND one: SIGNAL_RE runs only on lines after the first
  const t0 = Date.now();
  const w = whyOf(e);
  assert.ok(Date.now() - t0 < 1000, 'took ' + (Date.now() - t0) + ' ms');
  assert.ok(w.length <= 400);
});

// ---- Quality p/262#78: realistic token lengths standing ALONE, and the three small pins ----
const alnum = (n) => 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0'.repeat(10).slice(0, n);

test('t/1495 (Quality p/262#78): a REAL-length token standing alone (no "token" or Authorization word before it) is redacted: ghp_/gho_/ghu_/ghs_/ghr_ + 36, github_pat_ + 82, and the pattern minimums 20 and 22', () => {
  const tokens = [];
  for (const p of ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']) tokens.push(p + alnum(36), p + alnum(20));
  tokens.push('github_pat_' + alnum(82), 'github_pat_' + alnum(22));
  for (const tok of tokens) {
    const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: bad credential ' + tok + ' (HTTP 401)\n', status: 1 }));
    assert.ok(!w.includes(tok), 'leaked: ' + tok.slice(0, 8) + ' length ' + tok.length);
    assert.match(w, /stderr: gh: bad credential \[redacted\] \(HTTP 401\)/);
  }
});

test('t/1495 (Quality p/262#78): a kill with no signal, no code and no status still says "killed" (and not "no stderr, no exit code")', () => {
  const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { killed: true }));
  assert.match(w, /killed/);
  assert.doesNotMatch(w, /no stderr, no exit code/);
});

test('t/1495 (Quality p/262#78): an exit status of 0 on a failed call is printed ("exit 0"): any integer status is information, a failure that exited 0 is odd and worth seeing', () => {
  const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { status: 0, stderr: 'gh: odd\n' }));
  assert.match(w, /exit 0/);
});

test('t/1495 (Quality p/262#78): a fine-grained token has the REAL shape github_pat_<22>_<59> and none of its second part is left behind', () => {
  const second = 'Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0FeDcBaAbCdEfGhIjKlMnOpQrStUvWx'.slice(0, 59);
  const tok = 'github_pat_' + alnum(22) + '_' + second;
  const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: bad credential ' + tok + ' (HTTP 401)\n', status: 1 }));
  assert.ok(!w.includes(tok));
  assert.ok(!w.includes(second.slice(0, 12)), 'the second part of the token leaked');
  assert.match(w, /stderr: gh: bad credential \[redacted\] \(HTTP 401\)/);
});

// ---- t/1831 (Lead p/233#955): the open-PR LIST call names its stage and its cause ----

const listFail = (props, message = 'Command failed: gh api --paginate --slurp repos/o/r/pulls?state=open&per_page=100') => () => { throw Object.assign(new Error(message), props); };

test('t/1831: a failed list call says "list open PRs:", the first stderr line, the exit code, and keeps the original error as .cause (the 13:40Z case had only "Command failed: gh api ...")', () => {
  const boom = Object.assign(new Error('Command failed: gh api --paginate --slurp repos/o/r/pulls?state=open&per_page=100'), { stderr: 'gh: HTTP 401: Bad credentials (https://api.github.com/repos/o/r/pulls)\n', status: 1 });
  let err;
  try { listOpenPrs('o/r', { gh: () => { throw boom; } }); } catch (e) { err = e; }
  assert.ok(err, 'it throws');
  assert.match(err.message, /^list open PRs: Command failed: gh api --paginate --slurp repos\/o\/r\/pulls\?state=open&per_page=100 \| stderr: gh: HTTP 401: Bad credentials/);
  assert.match(err.message, /exit 1$/);
  assert.equal(err.cause, boom);
  assert.ok(!err.message.includes('\n'), 'one line');
});

test('t/1831: a rate-limit failure carries its text and a kill carries its signal; a token in the stderr never reaches the message', () => {
  const rate = (() => { try { listOpenPrs('o/r', { gh: listFail({ stderr: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)\nx-ratelimit-remaining: 0\n', status: 1 }) }); } catch (e) { return e.message; } })();
  assert.match(rate, /^list open PRs: .*stderr: gh: API rate limit exceeded .*\(HTTP 403\)/);
  assert.match(rate, /also: x-ratelimit-remaining: 0/);
  const killed = (() => { try { listOpenPrs('o/r', { gh: listFail({ code: 'ETIMEDOUT', signal: 'SIGKILL' }) }); } catch (e) { return e.message; } })();
  assert.match(killed, /^list open PRs: .*code ETIMEDOUT, signal SIGKILL/);
  const secret = 'ghs_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4';
  const leaked = (() => { try { listOpenPrs('o/r', { gh: listFail({ stderr: 'gh: bad credentials: Authorization: Bearer ' + secret + '\nHTTP 401\n', status: 1 }) }); } catch (e) { return e.message; } })();
  assert.ok(!leaked.includes(secret), 'the token is redacted');
  assert.match(leaked, /\[redacted\]/);
});

test('t/1831: sweepFacts lets the named list failure through (no PR is read, the budget is never asked), and a good list is unchanged', async () => {
  let asked = 0;
  await assert.rejects(() => sweepFacts(REPO, { gh: listFail({ stderr: 'gh: HTTP 502\n', status: 1 }), budget: async () => { asked += 1; } }), /^Error: list open PRs: Command failed:.*stderr: gh: HTTP 502/);
  assert.equal(asked, 0);
  const fx = load('pr-6196-approved-green-dropped-from-queue');
  const ok = listOpenPrs(REPO, { gh: stubGh([fx]).gh });
  assert.deepEqual(ok.prs.map((p) => p.number), [fx.meta.pr]);
});

// ---- t/1836 (Security p/275#97): a JSON-style or quoted "token":"value" is redacted too ----

test('t/1836: JSON-style and quoted credentials are redacted whole, in stderr, in the message and as the first stderr line: the value never appears, the marker does', () => {
  const v = 'Zq9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0'; const spaced = 'two words ' + v;
  const forms = [
    ['"token":"' + v + '"', v], ["'token': '" + v + "'", v], ['"token" : "' + v + '"', v], ['{"token":"' + v + '","x":1}', v],
    ['"Authorization": "Bearer ' + v + '"', v], ["'authorization':'Bearer " + v + "'", v], ['"bearer": "' + v + '"', v],
    ['"token": "' + spaced + '"', v], ['token: "' + spaced + '" and more', v], ['"token":"' + v, v],
    ['token=' + v, v], ['token ' + v, v], ['Authorization: Bearer ' + v, v], ['TOKEN: ' + v, v],
  ];
  for (const [text, value] of forms) {
    for (const where of ['stderr-first', 'stderr-later', 'message']) {
      const e = where === 'stderr-first' ? Object.assign(new Error('Command failed: gh api x'), { stderr: text + '\nHTTP 401\n', status: 1 })
        : where === 'stderr-later' ? Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: HTTP 401\n' + text + '\n', status: 1 })
          : new Error('Command failed: gh api x\n' + text);
      const w = whyOf(e);
      assert.ok(!w.includes(value), where + ': the value leaked for ' + text.slice(0, 30) + ' -> ' + w);
      if (where === 'stderr-first') assert.match(w, /stderr: .*\[redacted\]/, 'the marker shows where the line is printed: ' + text.slice(0, 30));
    }
  }
});

test('t/1836: the tail of a quoted value with spaces is redacted too (the words after the first space), and text OUTSIDE the quotes stays', () => {
  const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'bad request "token": "alpha beta gamma" see docs\n', status: 1 }));
  assert.ok(!/alpha|beta|gamma/.test(w), w);
  assert.match(w, /see docs/);
  assert.match(w, /bad request "?\[redacted\] see docs/);
});

test('t/1836: the unquoted forms behave as before (one value word, a scheme word skipped), and ordinary text without a credential word is untouched', () => {
  assert.equal(whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: Authorization: Bearer abc123def\n', status: 1 })).includes('abc123def'), false);
  assert.match(whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: HTTP 502: Bad Gateway\n', status: 1 })), /stderr: gh: HTTP 502: Bad Gateway/);
  assert.match(whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: could not resolve host api.github.com\n', status: 1 })), /could not resolve host api\.github\.com/);
});

test('t/1836: no ReDoS: a very long line of quotes, spaces and credential words is cut and redacted in well under a second', () => {
  for (const unit of ['token "', "token '", 'token: ', 'bearer ', '"token":"a b ', 'token"      ']) {
    const t0 = Date.now();
    const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: 'gh: first\n' + unit.repeat(120000) + '\n', status: 1 }));
    assert.ok(Date.now() - t0 < 1500, 'took ' + (Date.now() - t0) + ' ms for ' + JSON.stringify(unit));
    assert.ok(w.length <= 400);
  }
});

test('t/1836: an UNTERMINATED quoted value with spaces is redacted to the end of the line', () => {
  const v = 'Zq9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0';
  const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: '"token": "two words ' + v + '\nHTTP 401\n', status: 1 }));
  assert.ok(!w.includes(v) && !w.includes('words'), w);
});

test('t/1836: an escaped quote inside a quoted value does not end it (Lead p/233#978)', () => {
  for (const text of ['"token": "ab\\"cdSECRETTAIL"', "'token': 'ab\\'cdSECRETTAIL'"]) {
    const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: text + '\nHTTP 401\n', status: 1 }));
    assert.ok(!w.includes('SECRETTAIL') && !w.includes('cd'), w);
  }
});

test('t/1836: a quoted value after a scheme word, and an unterminated single quote, are redacted whole (Quality p/262#114)', () => {
  const q = String.fromCharCode(34);
  for (const text of ['Authorization: Bearer ' + q + 'abc 123SECRET' + q, "Authorization: Bearer 'abc 123SECRET'", "token: 'abc 123SECRET", 'token: ' + q + 'abc 123SECRET']) {
    const w = whyOf(Object.assign(new Error('Command failed: gh api x'), { stderr: text + '\nHTTP 401\n', status: 1 }));
    assert.ok(!w.includes('123SECRET') && !w.includes('abc'), text + ' -> ' + w);
  }
});

test('t/3646: a required context is judged by its own job, not by a run another job cancelled; without that job or that read the run stands', async () => {
  const fx = load('pr-6205-waiting-on-review');
  const read = async (jobs, fail = null) => {
    const mutate = (m) => {
      const a = m.get(6205);
      const ci = a.runs.find((x) => x.path.endsWith('/ci.yml'));
      ci.conclusion = 'cancelled';
      if (jobs) a.jobs = { [ci.id]: jobs };
    };
    const r = await fetchPrFacts(REPO, 6205, { gh: stubGh([fx], { mutate, fail }).gh, sleep: async () => {} });
    assert.equal(r.ok, true, JSON.stringify(r));
    return { conclusion: r.facts.runs.find((x) => x.path.endsWith('/ci.yml')).conclusion, cls: classifyBlocker(r.facts, Date.parse(fx.meta.asOf))?.class };
  };
  const passed = await read([{ name: 'advisory-checks', conclusion: 'cancelled' }, { name: 'ci-gate', conclusion: 'success' }]);
  assert.equal(passed.conclusion, 'success');
  assert.notEqual(passed.cls, 'required-check-failed');
  for (const r of [await read([{ name: 'ci-gate', conclusion: 'failure' }]), await read(null), await read([{ name: 'ci-gate', conclusion: 'success' }], '/jobs')]) {
    assert.equal(r.conclusion, 'cancelled');
    assert.equal(r.cls, 'required-check-failed');
  }
});
