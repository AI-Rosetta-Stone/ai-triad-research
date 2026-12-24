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

function github({ merged = [], open = [], reviews = R8647, mergedAt = '2026-12-24T21:42:00Z', fail = '' } = {}) {
  const node = (n) => ({ number: n.number, isInMergeQueue: n.queued ?? false, autoMergeRequest: null, reviews: { totalCount: 1 } });
  return (args) => {
    const line = args.join(' ');
    if (fail && line.includes(fail)) throw new Error('HTTP 502');
    if (args[1] === 'graphql') return JSON.stringify([{ data: { search: { nodes: (line.includes('is:merged') ? merged : open).map(node) } } }]);
    if (line.includes('/reviews')) return JSON.stringify([reviews]);
    if (line.includes('/comments')) return JSON.stringify([[]]);
    return JSON.stringify({ number: 8647, merged_at: mergedAt, merge_commit_sha: MERGE, head: { sha: HEAD, ref: 'train/powershell-20261224n' }, user: { login: 'x' }, title: 't', body: 'b', labels: [] });
  };
}
const find = (opts, nowMs = NOW) => findLateRequests({ repo: 'o/r', ghRead: github(opts), nowMs });
const plan = (found, ledger = { keys: {} }) => planLateRequestPings(found, { ledger, ownerOfPr: () => 'OWNER', techLead: 'TL', keyOf });

test('#8647: merged with Quality outstanding pings the owner and the Tech Lead, naming the merge commit', () => {
  const r = find({ merged: [{ number: 8647 }] });
  assert.deepEqual([r.failed, r.found.map((f) => f.roles)], [[], [['Quality']]]);
  const pings = plan(r.found);
  assert.deepEqual(pings.map((p) => p.to), ['TL', 'OWNER']);
  assert.match(TEMPLATES[pings[0].template](pings[0]), /#8647 .*MERGED as abd4c3fed .*Quality/);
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

// The doctor's own run, with the real check: the pings go out, a failed send is retried next run, a failed read is an error.
async function sweep(dir, gh, send) {
  const { o } = parseArgs(['--send-pings', `--ledger=${path.join(dir, 'ledger.json')}`, `--log=${path.join(dir, 'log.txt')}`, '--init-ledger']);
  const sent = [];
  const logs = [];
  const code = await run(o, {
    now: () => NOW, out: (l) => logs.push(l), budget: async () => {}, monitors: [], ghApp: Object.assign(() => '[]', { usesApp: true }), ghUser: () => '[]', ghRead: gh,
    writer: { write: () => assert.fail('the check must not write to GitHub') }, ownerOf: async () => ({ to: 'OWNER', why: 't' }), infraOf: () => false,
    facts: async () => ({ results: [], calls: { total: 0, list: 0, perPr: {} } }),
    appRun: async (app, cmd, a) => { if (app !== 'chat') return {}; if (send === 'fails') throw new Error('daemon down'); sent.push(a); return { ping: 'p/1#1' }; },
  });
  return { code, sent, logs };
}

test('the doctor run: a failed send is retried on the next run, then not repeated; an unreadable check is an error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'late-'));
  try {
    const gh = github({ merged: [{ number: 8647 }] });
    assert.equal((await sweep(dir, gh, 'fails')).code, 1);
    const second = await sweep(dir, gh);
    assert.equal(second.sent.length, 2);
    assert.match(second.sent[0].body, /#8647 .*MERGED as abd4c3fed/);
    assert.equal((await sweep(dir, gh)).sent.length, 0);
    const unread = await sweep(dir, github({ fail: 'graphql' }));
    assert.equal(unread.code, 1);
    assert.ok(unread.logs.some((l) => l.includes('was NOT done in full')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
