// t/3285: the real handler, with only GitHub replaced (a fake `gh` that answers like the REST and GraphQL APIs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { run, targets, printableRoles, main, tokenRefused } from './dequeue-on-changes-request.mjs';
import { sweep as dependabotSweep } from './dependabot-enqueue-sweep.mjs';
import { enqueueOne } from './t0-enqueue-sweep.mjs';
import { enqueuePR } from './enqueue-pr.mjs';
import { main as rearmSweep } from './infra-rearm-sweep.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const HEAD = 'a'.repeat(40);
const REPO = 'o/r';
const review = (state, role, at, id) => ({ id, state, submitted_at: at, commit_id: HEAD, user: { login: REVIEWER_APP_REST_LOGIN }, author_association: 'NONE', body: `${state === 'APPROVED' ? 'Approved' : 'Changes requested'} (${role}): x` });
const APPROVE = review('APPROVED', 'Quality', '2026-12-24T20:50:00Z', 1);
const REFUSE = review('CHANGES_REQUESTED', 'Quality', '2026-12-24T21:36:00Z', 2);

/** One PR. `queued`/`armed` change as the real mutations run, so disarm-pr's read-back is real too. */
function github({ reviews = [APPROVE, REFUSE], queued = true, armed = true, mergedAt = null, stuck = false, readFails = false,
  mergeAt = null, headNow = HEAD, lookup = 'ok', posted = [] } = {}) {
  const s = { queued, armed, calls: [], comments: [] };
  const rest = { number: 7, state: mergedAt ? 'closed' : 'open', merged_at: mergedAt, merge_commit_sha: 'b'.repeat(40), head: { sha: headNow }, base: { ref: 'main' } };
  // mergeAt: the queue merges it under our feet, at the disarm's first state read or during the dequeue itself.
  const merge = () => { Object.assign(rest, { state: 'closed', merged_at: '2026-12-24T21:42:00Z' }); s.queued = false; s.armed = false; };
  const gh = (args) => {
    const line = args.join(' ');
    s.calls.push(line);
    if (line.includes(`commits/${HEAD}/pulls`)) {
      if (lookup === 'fails') throw new Error('HTTP 502');
      return JSON.stringify([lookup === 'empty' ? [] : [rest]]);
    }
    if (line.includes('pulls/7/reviews')) { if (readFails) throw new Error('HTTP 502'); return JSON.stringify([reviews]); }
    if (line.includes('issues/7/comments')) {
      if (args.includes('-f')) { s.comments.push(args.at(-1)); return '{}'; }
      return JSON.stringify([[...posted, ...s.comments.map((c) => ({ body: c.replace(/^body=/, ''), user: { type: 'Bot' } }))]]);
    }
    if (line.endsWith('pulls/7')) return JSON.stringify(rest);
    if (line.includes('pullRequests(states:OPEN')) return JSON.stringify([{ data: { repository: { pullRequests: { nodes: [{ number: 7, isInMergeQueue: s.queued, autoMergeRequest: s.armed ? {} : null }] } } } }]);
    if (line.includes('dequeuePullRequest(')) { if (stuck) throw new Error('not permitted'); if (mergeAt === 'dequeue') { merge(); throw new Error('already merged'); } s.queued = false; return '{}'; }
    if (line.includes('disablePullRequestAutoMerge(')) { if (stuck) throw new Error('not permitted'); s.armed = false; return '{}'; }
    if (line.includes('isInMergeQueue mergeQueueEntry') && mergeAt === 'state-read') merge();
    if (line.includes('isInMergeQueue mergeQueueEntry')) return JSON.stringify({ data: { repository: { pullRequest: { id: 'PR_1', state: rest.merged_at ? 'MERGED' : 'OPEN', isInMergeQueue: s.queued, mergeQueueEntry: s.queued ? { position: 1 } : null, autoMergeRequest: s.armed ? {} : null } } } });
    throw new Error(`unexpected gh call: ${line}`);
  };
  const lines = [];
  return { s, gh, lines, go: (opts = { head: HEAD }) => run(REPO, opts, { gh, log: (l) => lines.push(l) }) };
}

// TL on #8689: a merged PR counts only what was asked before it merged, and is told once.
test('a request submitted after the merge is not an alert', () => {
  const g = github({ reviews: [APPROVE, REFUSE], mergedAt: '2026-12-24T21:30:00Z', queued: false, armed: false });
  assert.equal(g.go().results[0].outcome, 'clear');
  assert.equal(g.s.comments.length, 0);
});

test('the merged-too-late alert is posted once, however many reviews follow', () => {
  const g = github({ mergedAt: '2026-12-24T21:42:00Z', queued: false, armed: false });
  assert.equal(g.go().results[0].outcome, 'too-late');
  assert.equal(g.go().results[0].outcome, 'not-queued');
  assert.equal(g.s.comments.length, 1);
});

test('a person quoting the alert does not stop it being posted', () => {
  const posted = [{ body: '**t/3285 ALERT (owner and Tech Lead):** this PR merged as x', user: { type: 'User' } }];
  const g = github({ mergedAt: '2026-12-24T21:42:00Z', queued: false, armed: false, posted });
  assert.equal(g.go().results[0].outcome, 'too-late');
  assert.equal(g.s.comments.length, 1);
});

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
  assert.match(g.s.comments[0], /could NOT be confirmed out.*disarm-pr\.mjs o\/r 7/);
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

for (const mergeAt of ['state-read', 'dequeue']) {
  test(`it merges during the removal (at the ${mergeAt}): reported as too late with the merge commit, never as removed`, () => {
    const g = github({ mergeAt });
    const r = g.go();
    assert.equal(r.results[0].outcome, 'too-late');
    assert.equal(r.ok, false);
    assert.equal(g.s.comments.length, 1);
    assert.match(g.s.comments[0], new RegExp(`merged as .${'b'.repeat(40)}`));
  });
}

test('the head moved after the review: the queued PR is still judged', () => {
  const g = github({ headNow: 'c'.repeat(40) });
  assert.equal(g.go().results[0].outcome, 'removed');
});

test('the SHA lookup misses the PR: every armed or queued PR is read anyway, with a WARN', () => {
  const g = github({ lookup: 'empty' });
  assert.equal(g.go().results[0].outcome, 'removed');
  assert.ok(g.lines.some((l) => l.startsWith('WARN:') && l.includes(HEAD)));
});

test('the SHA lookup fails: the queued PR still comes out, and the job fails', () => {
  const g = github({ lookup: 'fails' });
  const r = g.go();
  assert.equal(r.results[0].outcome, 'removed');
  assert.equal(r.ok, false);
});

// Security t/3285#10: which roles block is unchanged; only a role on the closed list is ever printed.
const HOSTILE = [
  ['a hostile role', 'Changes requested (@evil ::error::\n::add-mask:: x): y'],
  ['an unknown role', 'Changes requested (Mallory @org/team): y'],
  ['no role', 'Changes requested'],
];
for (const [name, body] of HOSTILE) {
  test(`${name}: still blocks, and nothing from the body is printed`, () => {
    const g = github({ reviews: [{ ...REFUSE, body, user: { login: 'mallory' }, author_association: 'MEMBER' }] });
    assert.equal(g.go().results[0].outcome, 'removed');
    const printed = [...g.s.comments, ...g.lines.filter((l) => l.includes('#7: '))].join('\n');
    assert.match(printed, /from a reviewer/);
    assert.doesNotMatch(printed, /evil|Mallory|mallory|add-mask|::error::(?!dequeue)|@/);
  });
}

test('printableRoles: known roles and aliases by their listed name, everything else fixed text', () => {
  assert.equal(printableRoles(['quality-techlead', 'SECURITY', 'Tech Lead']), 'Quality, Security, Tech Lead');
  assert.equal(printableRoles(['@u', '(unparseable)', undefined]), 'a reviewer');
});

// TL t/3285#15: what enqueue-sweep's enqueue steps read is `swept=true`.
function sweepAll(gh) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dequeue-'));
  const out = path.join(dir, 'output');
  fs.writeFileSync(out, '');
  const lines = [];
  try {
    const code = main([REPO, '--all'], { gh, env: { GITHUB_OUTPUT: out }, log: (l) => lines.push(l), error: (l) => lines.push(l) });
    const written = fs.readFileSync(out, 'utf8');
    return { code, swept: written.includes('swept=true'), skip: written.match(/^skip=(.*)$/m)?.[1] ?? null, lines };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('one PR that cannot be read is skipped and named: the other is still handled, the job is red, the enqueues run', () => {
  const g = github();
  const gh = (args) => {
    const line = args.join(' ');
    if (line.includes('pullRequests(states:OPEN')) return JSON.stringify([{ data: { repository: { pullRequests: { nodes: [{ number: 9, isInMergeQueue: true }, { number: 7, isInMergeQueue: true }] } } } }]);
    if (line.includes('pulls/9')) throw new Error('HTTP 502');
    return g.gh(args);
  };
  const r = sweepAll(gh);
  assert.deepEqual([r.code, r.swept, g.s.queued], [1, true, false]);
  assert.ok(r.lines.some((l) => l.startsWith('::error::') && l.includes('#9: failed')));
  assert.equal(r.skip, '9,7');   // #9 unreadable, #7 removed for its request
});

for (const [name, when] of [['an unreadable PR list', 'pullRequests(states:OPEN'], ['a token refused at the removal', 'dequeuePullRequest('], ['a token refused at a read', 'pulls/7/reviews']]) {
  test(`${name} stops the enqueues`, () => {
    const g = github();
    const gh = (args) => {
      if (args.join(' ').includes(when)) throw Object.assign(new Error('Command failed'), { stderr: 'gh: Resource not accessible by integration (HTTP 403)' });
      return g.gh(args);
    };
    const r = sweepAll(gh);
    assert.deepEqual([r.code, r.swept], [1, false]);
  });
}

// #8689 (Second Opinion): a PR just taken out is on the list too, so no enqueue step of the same run can put it back.
test('a removed PR is skipped by the enqueue steps; a clean sweep skips nothing', () => {
  const removed = sweepAll(github().gh);
  assert.deepEqual([removed.code, removed.swept, removed.skip], [0, true, '7']);
  const g = github();
  const clean = sweepAll((args) => (args.join(' ').includes('pulls/7/reviews') ? JSON.stringify([[]]) : g.gh(args)));
  assert.deepEqual([clean.code, clean.swept, clean.skip], [0, true, '']);
});

// Lead t/3285#19, Security #20: any 401 or 403 that is not a rate limit is a refusal.
test('which gh failures are a refused token', () => {
  for (const s of ['gh: Bad credentials (HTTP 401)', 'gh: Resource not accessible by personal access token (HTTP 403)', 'gh: Forbidden (HTTP 403)',
    'gh: You do not have permission to dequeue', 'GraphQL: Resource not accessible by integration (dequeuePullRequest)', 'gh: Must have admin rights (HTTP 403)']) {
    assert.equal(tokenRefused(s), true, s);
  }
  for (const s of ['gh: API rate limit exceeded for installation (HTTP 403)', 'gh: You have exceeded a secondary rate limit (HTTP 403)', 'gh: HTTP 502', 'gh: Not Found (HTTP 404)']) {
    assert.equal(tokenRefused(s), false, s);
  }
});

// The failed PR, looking green and armed, through each path that enqueues or re-arms. Nothing may touch it.
async function skipping(number, fn) {
  const before = process.env.DEQUEUE_SKIP_PRS;
  process.env.DEQUEUE_SKIP_PRS = `3,${number}`;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env.DEQUEUE_SKIP_PRS; else process.env.DEQUEUE_SKIP_PRS = before;
  }
}
const never = (what) => () => assert.fail(`${what} was called for a skipped PR`);

test('Dependabot path: a skipped PR is not disarmed or enqueued', () => skipping(9, async () => {
  const pr = { number: 9, headRefOid: HEAD, headRefName: 'dependabot/npm/x', author: { login: 'app/dependabot' }, isDraft: false, autoMergeRequest: {}, labels: [],
    contexts: ['ci-gate', 'CodeQL Analysis'].map((name) => ({ name, conclusion: 'SUCCESS', status: 'COMPLETED' })) };
  const r = await dependabotSweep(REPO, { deps: { list: () => [pr], gh: never('gh'), enqueue: never('enqueue'), readLive: never('readLive') } });
  assert.equal(r.enqueued, 0);
}));

test('T0 path (and T1, see t1-enqueue-sweep.test.mjs): enqueueOne leaves a skipped PR alone', () => skipping(9, async () => {
  const pr = { number: 9, headRefOid: HEAD, headRefName: 'train/devops-20261225a', armed: true };
  assert.equal(await enqueueOne(REPO, pr, { deps: { ghFn: never('gh'), enqueue: never('enqueue'), readLive: never('readLive') } }), 'skipped');
}));

test('enqueue-pr refuses a skipped PR before any read, which covers the re-arm sweep', () => skipping(9, async () => {
  await assert.rejects(enqueuePR(REPO, 9, { gh: never('gh'), currency: never('currency') }), /\(dequeue_skipped\)/);
  // The exact command infra-rearm runs, inheriting the step's environment.
  const cli = spawnSync(process.execPath, [path.join(HERE, 'enqueue-pr.mjs'), REPO, '9'], { encoding: 'utf8', env: process.env });
  assert.notEqual(cli.status, 0);
  assert.match(`${cli.stdout}${cli.stderr}`, /dequeue_skipped/);
  assert.match(fs.readFileSync(path.join(HERE, 'infra-rearm-sweep.mjs'), 'utf8'), /'enqueue-pr\.mjs'\), repo, String\(n\)\]/);
}));

// Lead t/3285#23: the re-arm sweep's own loop. #9 is skipped, #7 is a healthy peer in the same state.
for (const [name, extra] of [['re-armed', []], ['told it hit the re-arm cap', [1, 2].map((i) => ({ body: `<!-- infra-rearm head=${HEAD} n=${i} -->` }))]]) {
  test(`re-arm path: the healthy PR is ${name}, the skipped one is not touched at all`, () => skipping(9, async () => {
    const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
    const node = (number) => ({ number, isDraft: false, headRefOid: HEAD, isInMergeQueue: false, autoMergeRequest: null, comments: { nodes: extra },
      timelineItems: { nodes: [{ __typename: 'AddedToMergeQueueEvent', createdAt: ago(2) }, { __typename: 'RemovedFromMergeQueueEvent', createdAt: ago(1), reason: 'CHECKS_TIMED_OUT' }] } });
    const commented = [];
    const armed = [];
    const gh = (args) => {
      if (args[1] === 'graphql') return JSON.stringify({ data: { repository: { pullRequests: { nodes: [node(9), node(7)] } } } });
      if (args[0] === 'pr') { commented.push(Number(args[2])); return ''; }
      if (args[1].includes('actions/runs?event=merge_group')) return JSON.stringify({ workflow_runs: [] });
      return assert.fail(`unexpected gh call: ${args.join(' ')}`);
    };
    await rearmSweep([REPO], { gh, enqueue: (repo, n) => { armed.push(n); return 'ok'; } });
    assert.deepEqual(commented, [7]);
    assert.deepEqual(armed, extra.length ? [] : [7]);
  }));
}

test('every enqueue step is given the skipped PRs', () => {
  const steps = yml('enqueue-sweep.yml').split(/^ {6}- name: /m).filter((s) => s.includes('steps.dequeue.outputs.swept'));
  assert.equal(steps.length, 4);
  for (const s of steps) assert.match(s, /^ {10}DEQUEUE_SKIP_PRS: \$\{\{ steps\.dequeue\.outputs\.skip \}\}$/m, s.split('\n')[0]);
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

// The steps' own `if:` expressions, evaluated: a failed backstop must stop every enqueue step, whatever `always()` says.
function stepRuns(expr, { swept, dryRun }) {
  const js = expr.replace('always()', 'true').replaceAll('inputs.dry_run', String(dryRun)).replaceAll('steps.cfg.outputs.configured', "'true'")
    .replaceAll('steps.app.outcome', "'success'").replaceAll('steps.dequeue.outputs.swept', JSON.stringify(swept));
  assert.doesNotMatch(js, /steps\.|inputs\./, `unknown term in ${expr}`);
  return Function(`return (${js});`)();
}

test('every enqueue step needs the backstop to have swept (a dry run excepted)', () => {
  const job = yml('enqueue-sweep.yml').split(/^ {6}- name: /m);
  const from = job.findIndex((s) => s.startsWith('Dequeue PRs with an outstanding change request'));
  assert.ok(from > 0);
  assert.match(job[from], /^ {8}id: dequeue$/m);
  assert.doesNotMatch(job[from], /continue-on-error/);
  const end = job.findIndex((s, i) => i > from && s.startsWith('Rate-limit snapshot'));
  const enqueuers = job.slice(from + 1, end);
  assert.equal(enqueuers.length, 4, 'Dependabot, T1, T0 and the re-arm; a new step here needs the same condition');
  for (const step of enqueuers) {
    const expr = step.match(/^ {8}if: (.*)$/m)[1];
    assert.equal(stepRuns(expr, { swept: '', dryRun: false }), false, step.split('\n')[0]);
    assert.equal(stepRuns(expr, { swept: 'true', dryRun: false }), true, step.split('\n')[0]);
    assert.equal(stepRuns(expr, { swept: '', dryRun: true }), true, step.split('\n')[0]);
  }
  const before = job.slice(0, from).join('');
  assert.doesNotMatch(before, /-sweep\.mjs "\$\{\{/, 'nothing enqueues before the backstop');
});
