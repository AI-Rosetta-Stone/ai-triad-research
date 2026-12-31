// t/3946 (PI D-365): no wait for small changes. The real enqueuePR; only GitHub, the clock, the currency check and the landing
// vehicle are faked. Run: node --test operations/devops/small-train-enqueue.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enqueuePR } from './enqueue-pr.mjs';

const NOW = Date.parse('2026-12-28T15:00:00Z');
const HEAD = 'a'.repeat(40);
const table = ['| Ticket | Owner |', '|---|---|', '| t/1 | A |'].join('\n');
const pr = () => ({ headRefName: 'train/devops-20261228', headRefOid: HEAD, title: 'x', body: table, author: 'jpsnover', createdAt: new Date(NOW - 60_000).toISOString() });
const ARM = `pr merge 7 -R o/r --auto --squash --match-head-commit ${HEAD}`;

/** A whole GitHub for one clean T0 enqueue: not queued before the arm, queued after it. Any call it does not know throws. */
function world() {
  const calls = [];
  let armed = false;
  const gh = (args) => {
    const joined = args.join(' ');
    calls.push(joined);
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('mergeable')) return JSON.stringify({ mergeable: 'MERGEABLE' });
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ headRefOid: HEAD, body: 'Tier: T0', isDraft: false, labels: [], baseRefName: 'main' });
    if (joined.includes('{changed_files}')) return JSON.stringify({ changed_files: 1 });
    // A small change (5 lines, never queued), answered in full so that a size-based wait would have everything it needs to refuse.
    if (joined.includes('.changed_files')) return '1\n';
    if (joined.includes('/files?per_page=100')) return joined.includes('.additions') ? '["a.mjs",5,0]\n' : '["a.mjs",""]';
    if (joined.includes('ADDED_TO_MERGE_QUEUE_EVENT')) return JSON.stringify({ data: { repository: { pullRequest: { timelineItems: { totalCount: 24, nodes: [] } } } } });
    if (joined.includes('check-runs') && joined.includes('tier-check')) return JSON.stringify({ check_runs: [] });
    if (joined.startsWith('api graphql') && joined.includes('mergeQueueEntry')) {
      return JSON.stringify({ data: { repository: { pullRequest: {
        state: 'OPEN', mergedAt: null, mergeCommit: null, isInMergeQueue: armed, mergeQueueEntry: armed ? { position: 1, state: 'QUEUED' } : null,
        headRefOid: HEAD, mergeStateStatus: 'CLEAN', autoMergeRequest: null,
      } } } });
    }
    if (joined === ARM) { armed = true; return 'ok'; }
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const opts = {
    sleepMs: 0, now: () => NOW, currency: () => ({ ok: true, mainSha: HEAD, paths: [] }), gh,
    vehicle: async () => ({ allow: true, reason: 'train', vehicle: { kind: 'train' }, pr: pr() }),
  };
  /** Every arm, mutation, comment, label or REST write. */
  const writes = () => calls.filter((c) => /^pr (merge|comment|edit)|^api graphql .*mutation|-X (POST|PATCH|DELETE|PUT)/.test(c));
  return { calls, opts, writes };
}
test('t/3946: a one-ticket small train opened a minute ago is armed once, pinned, and lands in the queue', async () => {
  const w = world();
  const result = await enqueuePR('o/r', 7, w.opts);
  assert.equal(result.state, 'queued');
  assert.deepEqual(w.writes(), [ARM]);
});
