// t/3285: the real handler, with only GitHub replaced (a fake `gh` that answers like the REST and GraphQL APIs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, targets } from './dequeue-on-changes-request.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const HEAD = 'a'.repeat(40);
const REPO = 'o/r';
const review = (state, role, at, id) => ({ id, state, submitted_at: at, commit_id: HEAD, user: { login: REVIEWER_APP_REST_LOGIN }, author_association: 'NONE', body: `${state === 'APPROVED' ? 'Approved' : 'Changes requested'} (${role}): x` });
const APPROVE = review('APPROVED', 'Quality', '2026-12-24T20:50:00Z', 1);
const REFUSE = review('CHANGES_REQUESTED', 'Quality', '2026-12-24T21:36:00Z', 2);

/** One PR. `queued`/`armed` change as the real mutations run, so disarm-pr's read-back is real too. */
function github({ reviews = [APPROVE, REFUSE], queued = true, armed = true, mergedAt = null, stuck = false, readFails = false } = {}) {
  const s = { queued, armed, calls: [], comments: [] };
  const rest = { number: 7, state: mergedAt ? 'closed' : 'open', merged_at: mergedAt, merge_commit_sha: 'b'.repeat(40), head: { sha: HEAD }, base: { ref: 'main' } };
  const gh = (args) => {
    const line = args.join(' ');
    s.calls.push(line);
    if (line.includes(`commits/${HEAD}/pulls`)) return JSON.stringify([[rest]]);
    if (line.includes('pulls/7/reviews')) { if (readFails) throw new Error('HTTP 502'); return JSON.stringify([reviews]); }
    if (line.includes('issues/7/comments')) {
      if (args.includes('-f')) { s.comments.push(args.at(-1)); return '{}'; }
      return JSON.stringify([[]]);
    }
    if (line.endsWith('pulls/7')) return JSON.stringify(rest);
    if (line.includes('pullRequests(states:OPEN')) return JSON.stringify([{ data: { repository: { pullRequests: { nodes: [{ number: 7, isInMergeQueue: s.queued, autoMergeRequest: s.armed ? {} : null }] } } } }]);
    if (line.includes('dequeuePullRequest(')) { if (stuck) throw new Error('not permitted'); s.queued = false; return '{}'; }
    if (line.includes('disablePullRequestAutoMerge(')) { if (stuck) throw new Error('not permitted'); s.armed = false; return '{}'; }
    if (line.includes('isInMergeQueue mergeQueueEntry')) return JSON.stringify({ data: { repository: { pullRequest: { id: 'PR_1', state: 'OPEN', isInMergeQueue: s.queued, mergeQueueEntry: s.queued ? { position: 1 } : null, autoMergeRequest: s.armed ? {} : null } } } });
    throw new Error(`unexpected gh call: ${line}`);
  };
  return { s, gh, go: (opts = { head: HEAD }) => run(REPO, opts, { gh, log: () => {} }) };
}

test('queued with an outstanding request: dequeued, disarmed, and the PR is told', () => {
  const g = github();
  const r = g.go();
  assert.equal(r.results[0].outcome, 'removed');
  assert.equal(r.ok, true);
  assert.deepEqual([g.s.queued, g.s.armed], [false, false]);
  assert.match(g.s.comments[0], /taken out of the merge queue.*Quality/);
});

test('armed but not queued: auto-merge is disabled', () => {
  const g = github({ queued: false });
  assert.equal(g.go().results[0].outcome, 'removed');
  assert.equal(g.s.armed, false);
});

test('already merged: nothing is dequeued, the job fails and the alert names the merge commit', () => {
  const g = github({ mergedAt: '2026-12-24T21:42:00Z', queued: false, armed: false });
  const r = g.go();
  assert.equal(r.results[0].outcome, 'too-late');
  assert.equal(r.ok, false);
  assert.match(g.s.comments[0], new RegExp('b'.repeat(40)));
  assert.ok(!g.s.calls.some((c) => c.includes('dequeuePullRequest(')));
});

test('the removal fails: the job fails and the PR carries the manual command', () => {
  const g = github({ stuck: true });
  const r = g.go();
  assert.equal(r.results[0].outcome, 'failed');
  assert.equal(r.ok, false);
  assert.match(g.s.comments[0], /could NOT be taken out.*disarm-pr\.mjs o\/r 7/);
});

test('a read that fails is a failure, never "no request"', () => {
  const r = github({ readFails: true }).go();
  assert.equal(r.results[0].outcome, 'failed');
  assert.equal(r.ok, false);
});

test('a stale event: the same role approved later, so nothing is touched', () => {
  const g = github({ reviews: [APPROVE, REFUSE, review('APPROVED', 'Quality', '2026-12-24T22:00:00Z', 3)] });
  assert.equal(g.go().results[0].outcome, 'clear');
  assert.equal(g.s.queued, true);
});

test('another role approving does not release it', () => {
  const g = github({ reviews: [REFUSE, review('APPROVED', 'Security', '2026-12-24T22:00:00Z', 3)] });
  assert.equal(g.go().results[0].outcome, 'removed');
});

test('a duplicate event is harmless: the second run finds it out already', () => {
  const g = github();
  g.go();
  assert.equal(g.go().results[0].outcome, 'not-queued');
  assert.equal(g.s.comments.length, 1);
});

test('the backstop finds it without an event', () => {
  const g = github();
  assert.equal(g.go({ all: true }).results[0].outcome, 'removed');
});

test('a head that is not a full SHA is refused', () => {
  assert.throws(() => targets(REPO, { head: 'main' }, () => ''), /40-hex/);
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const yml = (name) => fs.readFileSync(path.join(HERE, '..', '..', '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');

// Security t/3285#5: the job's permissions, the two token inputs, the trigger test and where the token goes.
test('the dequeue workflow holds exactly the approved permissions', () => {
  const code = yml('dequeue-on-changes-request.yml').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.match(code, /^permissions: \{\}$/m);
  assert.deepEqual(code.match(/^ {4}permissions:\n(?: {6}.*\n)+/m)[0].trim().split('\n').slice(1).map((l) => l.replace(/\s*#.*/, '').trim()), ['contents: read']);
  assert.deepEqual([...code.matchAll(/permission-([a-z-]+): (\w+)/g)].map((m) => `${m[1]}:${m[2]}`), ['pull-requests:write', 'contents:write']);
  assert.doesNotMatch(code, /^\s+(owner|repositories):/m, 'no owner or repositories input: this repo only');
  assert.match(code, /name: ops-apps\n\s+deployment: false/);
  assert.match(code, /workflows: \[merge-approval-review-relay\]/);
  assert.match(code, /workflow_run\.event == 'pull_request_review'[\s\S]*head_repository\.full_name == github\.repository/);
  assert.match(code, /persist-credentials: false/);
  assert.equal([...code.matchAll(/steps\.app\.outputs\.token/g)].length, 1, 'the token is in one step only');
  assert.doesNotMatch(code, /npm|pnpm/, 'no install step');
});

test('the sparse checkout holds every module the script imports', () => {
  const listed = new Set([...yml('dequeue-on-changes-request.yml').matchAll(/^\s+operations\/devops\/(\S+\.mjs)$/gm)].map((m) => m[1]));
  const need = ['dequeue-on-changes-request.mjs'];
  for (const f of need) {
    assert.ok(listed.has(f), `${f} is imported but not checked out`);
    for (const m of fs.readFileSync(path.join(HERE, f), 'utf8').matchAll(/from '\.\/([^']+)'/g)) if (!need.includes(m[1])) need.push(m[1]);
  }
});

test('the scheduled sweep runs the backstop before it enqueues anything', () => {
  const code = yml('enqueue-sweep.yml');
  const at = code.indexOf('dequeue-on-changes-request.mjs "${{ github.repository }}" --all');
  assert.ok(at > 0 && at < code.indexOf('node operations/devops/dependabot-enqueue-sweep.mjs'));
});
