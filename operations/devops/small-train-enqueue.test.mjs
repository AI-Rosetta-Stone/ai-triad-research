// t/3162: the small-change wait through the real enqueuePR and the sweep path. Only GitHub, the clock, the currency check and the landing
// vehicle are faked. Run: node --test operations/devops/small-train-enqueue.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { enqueuePR } from './enqueue-pr.mjs';
import { enqueueOne } from './t0-enqueue-sweep.mjs';
import { classifyEnqueueFailure } from './dependabot-enqueue-sweep.mjs';

const NOW = Date.parse('2026-12-28T15:00:00Z');
const HEAD = 'a'.repeat(40);
const table = (...t) => ['| Ticket | Owner |', '|---|---|', ...t.map((x) => `| ${x} | A |`)].join('\n');
const pr = (over = {}) => ({ headRefName: 'train/devops-20261228', headRefOid: HEAD, title: 'x', body: table('t/1'), author: 'jpsnover', createdAt: new Date(NOW - 30 * 60_000).toISOString(), ...over });
const ARM = `pr merge 7 -R o/r --auto --squash --match-head-commit ${HEAD}`;

/** A whole GitHub for one clean T0 enqueue: not queued before the arm, queued after it. Any call it does not know throws. */
function world({ lines = 5, changedFiles = 1, wasQueued = 0, prOver = {} } = {}) {
  const calls = [];
  let armed = false;
  const gh = (args) => {
    const joined = args.join(' ');
    calls.push(joined);
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('mergeable')) return JSON.stringify({ mergeable: 'MERGEABLE' });
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ headRefOid: HEAD, body: 'Tier: T0', isDraft: false, labels: [], baseRefName: 'main' });
    if (joined.includes('{changed_files}')) return JSON.stringify({ changed_files: 1 });
    if (joined.includes('.changed_files')) return `${changedFiles}\n`;
    if (joined.includes('/files?per_page=100')) return joined.includes('.additions') ? `["a.mjs",${lines},0]\n` : '["a.mjs",""]';
    if (joined.includes('check-runs') && joined.includes('tier-check')) return JSON.stringify({ check_runs: [] });
    if (joined.includes('ADDED_TO_MERGE_QUEUE_EVENT')) return JSON.stringify({ data: { repository: { pullRequest: { timelineItems: { totalCount: 24 + wasQueued, nodes: wasQueued ? [{ __typename: 'AddedToMergeQueueEvent' }] : [] } } } } });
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
    vehicle: async () => ({ allow: true, reason: 'train', vehicle: { kind: 'train' }, pr: pr(prOver) }),
  };
  /** Every arm, mutation, comment, label or REST write. */
  const writes = () => calls.filter((c) => /^pr (merge|comment|edit)|^api graphql .*mutation|-X (POST|PATCH|DELETE|PUT)/.test(c));
  return { calls, opts, writes };
}
/** Runs the real enqueuePR to the end and returns what it warned. */
async function enqueue(w) {
  const warn = mock.method(console, 'warn', () => {});
  try {
    const result = await enqueuePR('o/r', 7, w.opts);
    return { result, warned: warn.mock.calls.map((c) => String(c.arguments[0])).join('\n') };
  } finally { warn.mock.restore(); }
}

// The world's queue history always reports a positive totalCount, as GitHub does for a PR that was never queued: only the nodes may decide.
test('a waiting train is refused with small_single_ticket_train and nothing is written', async () => {
  const w = world();
  await assert.rejects(() => enqueue(w), (e) => {
    assert.equal(classifyEnqueueFailure(e).reason, 'small_single_ticket_train');
    assert.match(e.message, /may enqueue at 12\/28, 11:30 EST/);
    assert.match(e.message, /Urgency: <why>/);
    return true;
  });
  assert.deepEqual(w.writes(), []);
});

for (const [name, over, warns] of [
  ['two tickets', { prOver: { body: table('t/1', 't/2') } }],
  ['2 hours old', { prOver: { createdAt: new Date(NOW - 2 * 3600_000).toISOString() } }],
  ['an Urgency line', { prOver: { body: `${table('t/1')}\nUrgency: a release waits on it` } }],
  ['400 lines', { lines: 400 }],
  ['ejected from the queue before', { wasQueued: 1 }],
  ['a file list shorter than the PR says (size unknown)', { changedFiles: 5 }, /not applied: its size could not be read/],
]) {
  test(`an eligible train is armed once, pinned, and lands in the queue: ${name}`, async () => {
    const w = world(over);
    const { result, warned } = await enqueue(w);
    assert.equal(result.state, 'queued');
    assert.deepEqual(w.writes(), [ARM]);
    if (warns) assert.match(warned, warns);
    else assert.doesNotMatch(warned, /small-change wait/);
  });
}

test('the sweep path reports the real refusal as a skip, not a failure', async () => {
  const w = world();
  const outcome = await enqueueOne('o/r', { number: 7, headRefName: 'train/devops-20261228', headRefOid: HEAD, armed: false }, {
    deps: { enqueue: (repo, n, o) => enqueuePR(repo, n, { ...w.opts, ...o }), readLive: () => ({ state: 'OPEN', isInMergeQueue: false, isDraft: false, headRefOid: HEAD }), ghFn: w.opts.gh },
  });
  assert.equal(outcome, 'skipped');
  assert.deepEqual(w.writes(), []);
});

// t/3319: #8692 named its one ticket only in a body bullet; the title and branch named none, so it was armed with a warning.
const bulletTrain = (body) => ({ headRefName: 'train/debate-20261224x', title: 'train/debate-20261224x: point ids', body });

for (const [name, body] of [
  ['one bullet, as #8692', 'Tier: T1\n\n- **t/3314:** point ids'],
  ['one ticket bulleted, others only mentioned', '- **t/3314:** point ids, after t/3285\n- Evidence: t/3038\n\nRelated: t/567.'],
  ['an indented bullet', ' - **t/3314:** fix'],
  ['a comment holding a lone backtick before the bullet', '<!-- ` --> `\n- **t/3314:** fix'],
  ['a code-marked ref', '- `t/3314`: fix'],
  ['a sample ticket table in a fence', `- **t/3314:** a\n\n\`\`\`\n${table('t/998', 't/999')}\n\`\`\``],
  ['a sample ticket table in a comment', `- **t/3314:** a\n<!--\n${table('t/998', 't/999')}\n-->`],
  ['a longer backtick fence holding an example', '- **t/3314:** a\n\n````md\n```\n- t/999: example\n```\n````'],
  ['a longer tilde fence holding an example', '- **t/3314:** a\n\n~~~~\n~~~\n- t/999: example\n~~~\n~~~~'],
  ['a one-ticket table beside a bullet for another', `${table('t/3314')}\n\n- **t/3315:** follow-up`],
]) {
  test(`t/3319: a small train is held: ${name}`, async () => {
    const w = world({ prOver: bulletTrain(body) });
    await assert.rejects(() => enqueue(w), (e) => classifyEnqueueFailure(e).reason === 'small_single_ticket_train');
    assert.deepEqual(w.writes(), []);
  });
}

for (const [name, body, warns] of [
  ['two bullets', '- **t/3314:** a\n- **t/3315:** b'],
  ['two tickets in one bullet', '- **t/3196 + t/3303:** a'],
  ['no bullet or table names a ticket', 'Follows t/3314.\n- Evidence: t/3038', /not applied: its ticket count could not be read/],
]) {
  test(`t/3319: a train is armed: ${name}`, async () => {
    const w = world({ prOver: bulletTrain(body) });
    const { result, warned } = await enqueue(w);
    assert.equal(result.state, 'queued');
    assert.deepEqual(w.writes(), [ARM]);
    if (warns) assert.match(warned, warns);
    else assert.doesNotMatch(warned, /small-change wait/);
  });
}
