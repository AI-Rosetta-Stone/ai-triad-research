// t/3162: the small-change wait through enqueue-pr itself and the sweeps. Run: node --test operations/devops/small-train-enqueue.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueuePR } from './enqueue-pr.mjs';
import { enqueueOne } from './t0-enqueue-sweep.mjs';
import { classifyEnqueueFailure } from './dependabot-enqueue-sweep.mjs';

const NOW = Date.parse('2026-12-28T15:00:00Z');
const HEAD = 'a'.repeat(40);
const table = (...t) => ['| Ticket | Owner |', '|---|---|', ...t.map((x) => `| ${x} | A |`)].join('\n');
const pr = (over = {}) => ({ headRefName: 'train/devops-20261228', headRefOid: HEAD, title: 'x', body: table('t/1'), author: 'jpsnover', createdAt: new Date(NOW - 30 * 60_000).toISOString(), ...over });

const fakeGh = (calls) => (args) => {
  calls.push(args.join(' '));
  if (args[0] === 'pr' && args[1] === 'view' && args.includes('mergeable')) return JSON.stringify({ mergeable: 'MERGEABLE' });
  if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ headRefOid: HEAD, body: 'Tier: T0', isDraft: false, labels: [], baseRefName: 'main' });
  if (args[1] === '--paginate' && args.join(' ').includes('.additions')) return '["a.mjs",5,0]\n';
  if (args.some((a) => a.includes('ADDED_TO_MERGE_QUEUE_EVENT'))) return JSON.stringify({ data: { repository: { pullRequest: { timelineItems: { totalCount: 0 } } } } });
  throw new Error(`unexpected gh call: ${args.join(' ')}`);
};
const opts = (calls, over) => ({
  sleepMs: 0, now: () => NOW, currency: () => ({ ok: true, mainSha: HEAD, paths: [] }), gh: fakeGh(calls),
  vehicle: async () => ({ allow: true, reason: 'train', vehicle: { kind: 'train' }, pr: pr(over) }),
});
/** Anything beyond reading: an arm, a mutation, a comment or a label write. */
const writes = (calls) => calls.filter((c) => /^pr (merge|comment|edit)|^api graphql .*mutation|-X (POST|PATCH|DELETE|PUT)/.test(c));

test('enqueuePR refuses a waiting train with small_single_ticket_train and writes nothing', async () => {
  const calls = [];
  await assert.rejects(() => enqueuePR('o/r', 7, opts(calls)), (e) => {
    assert.equal(classifyEnqueueFailure(e).reason, 'small_single_ticket_train');
    assert.match(e.message, /may enqueue at 12\/28, 11:30 EST/);
    assert.match(e.message, /Urgency: <why>/);
    return true;
  });
  assert.deepEqual(writes(calls), []);
  assert.ok(calls.some((c) => c.includes('.additions')), 'the size was read');
});

test('enqueuePR goes on to its later checks for a train that does not wait, without the extra reads', async () => {
  const calls = [];
  await assert.rejects(() => enqueuePR('o/r', 7, opts(calls, { body: table('t/1', 't/2') })), (e) => !/small_single_ticket_train/.test(e.message));
  assert.deepEqual(calls.filter((c) => c.includes('.additions') || c.includes('ADDED_TO_MERGE_QUEUE_EVENT')), []);
});

test('the sweeps log the wait as a skip, not a failure', async () => {
  const refusal = new Error('enqueue-pr: refusing to arm/enqueue #7 on o/r (small_single_ticket_train).\n  ...');
  const outcome = await enqueueOne('o/r', { number: 7, headRefName: 'train/devops-20261228', headRefOid: HEAD, armed: false }, {
    deps: { enqueue: async () => { throw refusal; }, readLive: () => ({ state: 'OPEN', isInMergeQueue: false, isDraft: false, headRefOid: HEAD }), ghFn: () => '' },
  });
  assert.equal(outcome, 'skipped');
});
