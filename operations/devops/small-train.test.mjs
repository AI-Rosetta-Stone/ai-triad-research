// t/3162: the small-change wait, both ways. Run: node --test operations/devops/small-train.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGateFile } from './gate-file-change.mjs';
import { SMALL_LINES, SMALL_WAIT_MS, readFileCounts, readWasQueued, smallTrainWait, ticketsOf, urgencyReason } from './small-train.mjs';

const NOW = Date.parse('2026-12-28T15:00:00Z');
const table = (...t) => ['| Ticket | Owner |', '|---|---|', ...t.map((x) => `| ${x} | A |`)].join('\n');
const young = new Date(NOW - 30 * 60_000).toISOString();
const pr = (over = {}) => ({ headRefName: 'train/devops-20261228', title: 'x', body: table('t/1'), author: 'jpsnover', createdAt: young, ...over });
const files = (lines, extra = []) => () => ({ files: [{ path: 'a.mjs', additions: lines, deletions: 0 }, ...extra], changedFiles: 1 + extra.length });
const run = (over = {}) => smallTrainWait({ pr: pr(), nowMs: NOW, readFiles: files(10), wasQueued: () => false, ...over });

test('t/3319: without a table, a top-level bullet that starts with a ticket counts', () => {
  const count = (body, over = {}) => ticketsOf({ title: 'x', headRefName: 'train/debate-20261224x', body, ...over });
  assert.deepEqual(count('Tier: T1\n\n- **t/3314:** point ids'), ['t/3314']);
  assert.deepEqual(count('- **t/3314:** a\r\n- **t/3315 (b)**: b\r\n* t/3316: c\r\n+ __t/3317__ d'), ['t/3314', 't/3315', 't/3316', 't/3317']);
  assert.deepEqual(count('- **t/3196 + t/3303:** one bullet, two tickets'), ['t/3196', 't/3303']);
  assert.deepEqual(count('- **t/3314:** a', { title: 'train/debate: t/3315 and the rest' }), ['t/3314', 't/3315']);
  assert.deepEqual(count('- **t/3314:** a', { title: 't/3314: a' }), ['t/3314']);
});

test('t/3319: references that are not the start of a top-level bullet do not count', () => {
  const body = ['Related to t/1 and t/2.', '- Evidence for t/3', '- **Related:** t/4', '  - t/5 nested', '1. t/6 numbered', '- [ ] t/7 task',
    '<!--', '- t/8 commented', '-->', '```', '- t/9 in code', '```', '- **t/10:** real, see t/11', '- see t/12', '| Source |', '|---|', '| t/13 |'].join('\n');
  assert.deepEqual(ticketsOf({ title: 'x', headRefName: 'b', body }), ['t/10']);
  assert.deepEqual(ticketsOf({ title: 'x', headRefName: 'b', body: '```\n- t/9 in an unclosed block' }), []);
});

test('t/3319: Markdown edges: indented bullets, fence length and marker, non-reference suffixes, comments', () => {
  const count = (...lines) => ticketsOf({ title: 'x', headRefName: 'b', body: lines.join('\n') });
  for (const pad of [' ', '  ', '   ']) assert.deepEqual(count(`${pad}- **t/1:** a`), ['t/1'], `indent ${pad.length}`);
  assert.deepEqual(count('    - t/1 is an indented code block'), []);
  assert.deepEqual(count(' - t/1: a', ' - t/2: b', '   - t/3 nested', '1. step', '   - t/4 nested under a number'), ['t/1', 't/2']);
  assert.deepEqual(count('- t/1: a', '', '  more about it', '', '  - t/2 still nested', '', 'A paragraph.', '', '  - t/3: a new list'), ['t/1', 't/3']);
  for (const [open, inner] of [['````', '```'], ['~~~~', '~~~'], ['```', '~~~'], ['~~~', '```']]) {
    assert.deepEqual(count('- t/1: real', open, inner, '- t/999: example', open, '- t/2: after'), ['t/1', 't/2'], `${open} holding ${inner}`);
  }
  assert.deepEqual(count('```', '````', '- t/1: a longer run closes it'), ['t/1']);
  assert.deepEqual(count('- ```', '  - t/999', '  ```', '- t/1: after'), ['t/1']);
  assert.deepEqual(count('- t/3314suffix', '- t/3315-x', '- t/3316.5', '- t/3317_b'), []);
  assert.deepEqual(count('- t/1.', '- t/2#3 said so', '- t/3, then more', '- [t/4](url)'), ['t/1', 't/2', 't/3', 't/4']);
  assert.deepEqual(count('Use `<!--` to hide text.', '- t/1: a', '```', '<!--', '```', '- t/2: b', '<!-- x --> <!--', '- t/3', '-->', '- t/4: d'), ['t/1', 't/2', 't/4']);
});

test('t/3319: code marks around a ref, and tables that are only examples', () => {
  const count = (...lines) => ticketsOf({ title: 'x', headRefName: 'b', body: lines.join('\n') });
  assert.deepEqual(count('- `t/1`: real'), ['t/1']);
  assert.deepEqual(count('- **`t/1` + `t/2`:** both'), ['t/1', 't/2']);
  const sample = table('t/998', 't/999');
  for (const [name, wrapped] of [['fence', ['```', sample, '```']], ['comment', ['<!--', sample, '-->']], ['indented code (6 past the list text)', ['', ...sample.split('\n').map((l) => `        ${l}`)]]]) {
    assert.deepEqual(count('- t/1: real', '', ...wrapped), ['t/1'], name);
  }
  assert.deepEqual(count('```', sample, '```', '', table('t/5'), '- t/1: real'), ['t/5']);
});

test('t/3319: comments and code spans on one line: whichever starts first wins', () => {
  const count = (...lines) => ticketsOf({ title: 'x', headRefName: 'b', body: lines.join('\n') });
  assert.deepEqual(count('<!-- ` --> `', '- t/1: real'), ['t/1'], 'a backtick inside a comment does not hide its end');
  assert.deepEqual(count('`<!--` and <!-- `x` --> done', '- t/1: real'), ['t/1']);
  assert.deepEqual(count('`a` <!-- ` -->` <!--', '- t/9: hidden', '-->', '- t/1: real'), ['t/1']);
  assert.deepEqual(count('<!-- ` --> ` <!--` -->', '- t/1: real'), ['t/1']);
  assert.deepEqual(count('- t/1: a <!-- ` -->', '- t/2: b'), ['t/1', 't/2']);
});

test('t/3319: indentation that is not a fence or a code block hides nothing', () => {
  const count = (...lines) => ticketsOf({ title: 'x', headRefName: 'b', body: lines.join('\n') });
  assert.deepEqual(count('text', '', '    ```', '', '- t/1: real'), ['t/1'], 'an indented ``` is literal code, not an opening fence');
  const wrapped = table('t/5').split('\n').map((l) => `      ${l}`);
  assert.deepEqual(count('- see below', ...wrapped), ['t/5'], 'no blank line before it, so it continues the item');
});

test('t/3319: a ticket table wins over bullets', () => {
  assert.deepEqual(ticketsOf({ title: 't/3', headRefName: 'b', body: `${table('t/1')}\n\n- **t/2:** a follow-up` }), ['t/1']);
});

test('one ticket, small, 30 minutes old: held until 2 hours after the PR was opened, with the Eastern time', () => {
  const r = run();
  assert.equal(r.hold, true);
  assert.equal(r.until, Date.parse(young) + SMALL_WAIT_MS);
  assert.match(r.untilText, /12\/28, 11:30 EST/);
  assert.deepEqual([r.ticket, r.lines], ['t/1', 10]);
});

test('allowed: at 2 hours, two tickets, 400 lines, ejected from the queue before', () => {
  assert.equal(run({ pr: pr({ createdAt: new Date(NOW - SMALL_WAIT_MS).toISOString() }) }).hold, false);
  assert.equal(run({ pr: pr({ createdAt: new Date(NOW - SMALL_WAIT_MS + 1000).toISOString() }) }).hold, true);
  assert.equal(run({ pr: pr({ body: table('t/1', 't/2') }) }).hold, false);
  assert.equal(run({ readFiles: files(SMALL_LINES) }).hold, false);
  assert.equal(run({ readFiles: files(SMALL_LINES - 1) }).hold, true);
  assert.equal(run({ wasQueued: () => true }).hold, false);
});

test('generated files and lockfiles do not count towards the size', () => {
  const gen = [{ path: 'x/y.generated.ts', additions: 900, deletions: 0 }, { path: 'pnpm-lock.yaml', additions: 900, deletions: 0 }];
  assert.equal(run({ readFiles: files(10, gen) }).hold, true);
});

test('allowed: an Urgency line, with its reason logged; the template placeholder is not a reason', () => {
  const r = run({ pr: pr({ body: `${table('t/1')}\nUrgency: the release waits on it` }) });
  assert.equal(r.hold, false);
  assert.match(r.logs.join(''), /the release waits on it/);
  assert.equal(urgencyReason('Urgency: <why>'), null);
  assert.equal(run({ pr: pr({ body: `${table('t/1')}\nUrgency: <why>` }) }).hold, true);
});

test('exempt branches: incident, feature, docs/weekly, Dependabot, the security train', () => {
  for (const headRefName of ['incident/t1-x', 'feat/t1-x', 'docs/weekly-2026-52', 'train/security-20261228', 'fix/x']) assert.equal(run({ pr: pr({ headRefName }) }).hold, false, headRefName);
  assert.equal(run({ pr: pr({ author: 'app/dependabot' }) }).hold, false);
});

test('anything unreadable allows, with a WARN', () => {
  const boom = () => { throw new Error('HTTP 502'); };
  for (const [name, over] of [
    ['branch', { pr: undefined }], ['age', { pr: pr({ createdAt: undefined }) }], ['ticket count', { pr: pr({ body: '', title: 'x' }) }],
    ['size', { readFiles: boom }], ['size', { readFiles: () => ({ files: [{ path: 'a', additions: null, deletions: 0 }], changedFiles: 1 }) }],
    ['merge-queue history', { wasQueued: boom }],
  ]) {
    const r = run(over);
    assert.equal(r.hold, false, name);
    assert.match(r.warns.join(''), /not applied/, name);
  }
});

test('the files and queue reads are not made when the PR is already allowed', () => {
  const never = () => { throw new Error('read'); };
  const r = run({ pr: pr({ body: table('t/1', 't/2') }), readFiles: never, wasQueued: never });
  assert.deepEqual([r.hold, r.warns.length], [false, 0]);
});

test('the readers: REST file counts and the queue history; an unusable answer throws', () => {
  const rest = (list, count) => (args) => (args.includes('.changed_files') ? count : list);
  assert.deepEqual(readFileCounts('o/r', 1, rest('["a.mjs",3,1]\n["b",0,2]\n', '7\n')), { files: [{ path: 'a.mjs', additions: 3, deletions: 1 }, { path: 'b', additions: 0, deletions: 2 }], changedFiles: 7 });
  assert.throws(() => readFileCounts('o/r', 1, rest('', '1')), /empty/);
  assert.throws(() => readFileCounts('o/r', 1, rest('["a",1,0]\n', '')), /count was not returned/);
  // The live shape of a never-queued PR: a positive totalCount (every timeline item) and no matching node.
  const answer = (nodes) => () => JSON.stringify({ data: { repository: { pullRequest: { timelineItems: { totalCount: 24, nodes } } } } });
  assert.equal(readWasQueued('o/r', 1, answer([{ __typename: 'AddedToMergeQueueEvent' }])), true);
  assert.equal(readWasQueued('o/r', 1, answer([])), false);
  assert.throws(() => readWasQueued('o/r', 1, answer([{ __typename: 'IssueComment' }])), /not returned/);
  assert.throws(() => readWasQueued('o/r', 1, () => '{}'), /not returned/);
});

test('the rule file is a gate file, so a change to it needs a gate review', () => {
  assert.equal(isGateFile('operations/devops/small-train.mjs'), true);
});
