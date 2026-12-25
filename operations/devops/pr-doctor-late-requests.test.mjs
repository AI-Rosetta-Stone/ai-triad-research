// t/3285 (TL t/3285#7): #8647's real reviews and times must ping. Only GitHub is replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, parseArgs } from './pr-doctor-sweep.mjs';
import { findLateRequests, planLateRequestPings } from './pr-doctor-late-requests.mjs';
import { keyOf, TEMPLATES } from './pr-doctor-decide.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const HEAD = 'ee738495c93557cb99165509003182b6d15a7455';
const MERGE = 'abd4c3fed045850bb4676eecc2068fe8353ff12b';
const review = (id, state, at) => ({ id, state, submitted_at: at, commit_id: HEAD, user: { login: REVIEWER_APP_REST_LOGIN }, author_association: 'NONE', body: `${state === 'APPROVED' ? 'Approved' : 'Changes requested'} (Quality): x` });
const R8647 = [review(6500974166, 'APPROVED', '2026-12-24T20:50:09Z'), review(6501283352, 'CHANGES_REQUESTED', '2026-12-24T21:36:34Z')];
const NOW = Date.parse('2026-12-24T22:10:00Z');

function github({ merged = [], open = [], reviews = R8647, comments = [], mergedAt = '2026-12-24T21:42:00Z', fail = '' } = {}) {
  // As GraphQL answers: its own field names, and an App's login without `[bot]`.
  const asNode = (r) => ({ state: r.state, body: r.body, submittedAt: r.submitted_at, authorAssociation: r.author_association, commit: { oid: r.commit_id },
    author: { __typename: 'Bot', login: r.user.login.replace('[bot]', '') } });
  const node = (n) => ({ number: n.number, isInMergeQueue: n.queued ?? false, autoMergeRequest: null, mergedAt, headRefOid: HEAD,
    reviews: { pageInfo: { hasPreviousPage: n.more ?? false }, nodes: reviews.map(asNode) } });
  return (args) => {
    const line = args.join(' ');
    if (fail && line.includes(fail)) throw new Error('HTTP 502');
    if (args[1] === 'graphql') return JSON.stringify([{ data: { search: { nodes: (line.includes('is:merged') ? merged : open).map(node) } } }]);
    if (line.includes('/reviews')) return JSON.stringify([reviews]);
    if (line.includes('/comments')) return JSON.stringify([comments]);
    return JSON.stringify({ number: 8647, merged_at: mergedAt, merge_commit_sha: MERGE, head: { sha: HEAD, ref: 'train/powershell-20261224n' }, user: { login: 'x' }, title: 't', body: 'b', labels: [] });
  };
}
const find = (opts, nowMs = NOW) => findLateRequests({ repo: 'o/r', ghRead: github(opts), nowMs });
const plan = (found, ledger = { keys: {} }, owner = 'OWNER') => planLateRequestPings(found, { repo: 'o/r', ledger, ownerOfPr: () => owner, techLead: 'TL', sender: 'ME', keyOf });

test('#8647: merged with Quality outstanding pings the owner and the Tech Lead, naming the merge commit', () => {
  const r = find({ merged: [{ number: 8647 }] });
  assert.deepEqual([r.failed, r.found.map((f) => f.roles)], [[], [['Quality']]]);
  const pings = plan(r.found);
  assert.deepEqual(pings.map((p) => p.to), ['TL', 'OWNER']);
  assert.match(TEMPLATES[pings[0].template](pings[0]), /#8647 .*MERGED as abd4c3fed .*Quality/);
});

// TL on #8689: 289 of 329 merged PRs were read in full, because nearly every approval says "Gate-change" or "no change".
test('many merged PRs with ordinary approvals cost the two searches and no call per PR', () => {
  const approve = { ...R8647[0], body: 'Approved (Quality): no change requested; the gate-change review is included' };
  const gh = github({ reviews: [approve], merged: Array.from({ length: 300 }, (_, i) => ({ number: i + 1 })) });
  const calls = [];
  const r = findLateRequests({ repo: 'o/r', ghRead: (args) => { calls.push(args); return gh(args); }, nowMs: NOW });
  assert.deepEqual([r.found, r.failed, calls.length], [[], [], 2]);
});

test('a merged PR with more reviews than the search returns is read in full', () => {
  const approve = [R8647[0]];
  const gh = github({ reviews: approve, merged: [{ number: 8647, more: true }] });
  const calls = [];
  findLateRequests({ repo: 'o/r', ghRead: (args) => { calls.push(args.join(' ')); return gh(args); }, nowMs: NOW });
  assert.ok(calls.some((c) => c.includes('pulls/8647/reviews')), calls.join('\n'));
});

test('once per PR: a recorded ping is not sent again', () => {
  const first = plan(find({ merged: [{ number: 8647 }] }).found);
  const ledger = { keys: Object.fromEntries(first.map((p) => [p.key, { at: 'x' }])) };
  assert.equal(plan(find({ merged: [{ number: 8647 }] }).found, ledger).length, 0);
});

test('a request made after the merge is not one', () => {
  assert.equal(find({ merged: [{ number: 8647 }], mergedAt: '2026-12-24T21:30:00Z' }).found.length, 0);
});

test('still queued: only after 10 minutes, and only if armed or queued', () => {
  const open = [{ number: 8647, queued: true }];
  assert.equal(find({ open }).found[0].kind, 'queued');
  assert.equal(find({ open }, Date.parse('2026-12-24T21:40:00Z')).found.length, 0);
  assert.equal(find({ open: [{ number: 8647, queued: false }] }).found.length, 0);
});

test('a failed read is reported as not done, never as clean', () => {
  for (const fail of ['is:merged', '/reviews']) {
    const r = find({ merged: [{ number: 8647 }], fail });
    assert.ok(r.failed.length, fail);
  }
});

// A request made only as a reviewer comment, on the queue and after the merge.
const COMMENT = () => ({ body: 'Changes requested (Quality): x', created_at: '2026-12-24T21:36:34Z', updated_at: '2026-12-24T21:36:34Z', user: { login: REVIEWER_APP_REST_LOGIN } });

test('a request made only as a comment: found while queued, out of scope once merged', () => {
  const opts = { reviews: [], comments: [COMMENT()] };
  assert.equal(find({ ...opts, open: [{ number: 8647, queued: true }] }).found[0].kind, 'queued');
  assert.equal(find({ ...opts, merged: [{ number: 8647 }] }).found.length, 0);
});

test('a request dismissed before the merge is not outstanding', () => {
  assert.equal(find({ reviews: [R8647[0], { ...R8647[1], state: 'DISMISSED' }], merged: [{ number: 8647 }] }).found.length, 0);
});

test('the queued ping does not suppress the merged one for the same head', () => {
  const queued = plan(find({ open: [{ number: 8647, queued: true }] }).found);
  const ledger = { keys: Object.fromEntries(queued.map((p) => [p.key, { at: 'x' }])) };
  assert.equal(plan(find({ merged: [{ number: 8647 }] }).found, ledger).length, 2);
});

test('an owner the doctor sends as is never recorded as told: the Tech Lead is asked to forward', () => {
  const pings = plan(find({ merged: [{ number: 8647 }] }).found, undefined, 'ME');
  assert.deepEqual(pings.map((p) => p.to), ['TL']);
  assert.match(pings[0].need, /please forward/);
});

test('the doctor run: an alert held by the send cap is an error and is sent on a later day', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'late-'));
  try {
    const gh = github({ merged: [{ number: 8647 }] });
    const capped = await sweep(dir, gh, undefined, ['--max-actions-per-day=1']);
    assert.equal(capped.code, 1);
    assert.ok(capped.logs.some((l) => l.includes('NOT sent because of the send cap')), capped.logs.join('\n'));
    assert.ok(capped.logs.some((l) => l.includes('pending=late-requests(1 unsent)')));
    assert.equal((await sweep(dir, gh)).sent.filter((a) => a.body.includes('MERGED')).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The doctor's own run, with the real check: the pings go out, a failed send is retried next run, a failed read is an error.
async function sweep(dir, gh, send, extra = [], mode = ['--send-pings']) {
  const { o } = parseArgs([...mode, ...extra, `--ledger=${path.join(dir, 'ledger.json')}`, `--log=${path.join(dir, 'log.txt')}`, '--init-ledger']);
  const sent = [];
  const logs = [];
  const code = await run(o, {
    now: () => NOW, out: (l) => logs.push(l), budget: async () => {}, monitors: [], ghApp: Object.assign(() => '[]', { usesApp: true }), ghUser: () => '[]', ghRead: gh,
    writer: { write: () => assert.fail('the check must not write to GitHub') }, ownerOf: async () => ({ to: 'OWNER', why: 't' }), infraOf: () => false,
    facts: async () => ({ results: [], calls: { total: 0, list: 0, perPr: {} } }),
    appRun: async (app, cmd, a) => {
      if (app !== 'chat') return {};
      if (send === 'fails') throw new Error('daemon down');
      sent.push(a);
      if (send === 'no-ref') return { delivery: { accepted: true } };
      return { ping: 'p/1#1', delivery: { accepted: send !== 'rejected' } };
    },
  });
  return { code, sent, logs };
}

test('the doctor run: a failed send is retried on the next run, then not repeated; an unreadable check is an error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'late-'));
  try {
    const gh = github({ merged: [{ number: 8647 }] });
    for (const bad of ['fails', 'rejected', 'no-ref']) assert.equal((await sweep(dir, gh, bad)).code, 1, bad);
    const second = await sweep(dir, gh);
    assert.equal(second.sent.length, 2);
    assert.match(second.sent[0].body, /#8647 .*MERGED as abd4c3fed/);
    assert.equal((await sweep(dir, gh)).sent.length, 0);
    const unread = await sweep(dir, github({ fail: 'graphql' }));
    assert.equal(unread.code, 1);
    assert.ok(unread.logs.some((l) => l.includes('was NOT done in full')));
    assert.ok(unread.logs.some((l) => l.includes('check incomplete')));
    assert.ok(second.logs.some((l) => l === 'late requests found (t/3285): 1'));
    assert.ok(!second.logs.some((l) => l.includes('pending=')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the queued ping carries the whole disarm command', () => {
  assert.match(plan(find({ open: [{ number: 8647, queued: true }] }).found)[0].need, /node operations\/devops\/disarm-pr\.mjs o\/r 8647`/);
});

for (const [name, mode] of [['a dry run', ['--dry-run']], ['a run without --send-pings', []]]) {
  test(`${name} with an alert due says pending and is not clean`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'late-'));
    try {
      const r = await sweep(dir, github({ merged: [{ number: 8647 }] }), undefined, [], mode);
      assert.equal(r.code, 1);
      assert.equal(r.sent.length, 0);
      assert.ok(r.logs.some((l) => l.includes('pending=late-requests(2 unsent)')), r.logs.join('\n'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
