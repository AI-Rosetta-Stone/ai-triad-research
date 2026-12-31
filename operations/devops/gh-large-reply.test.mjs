// t/3899: the three monitoring scripts must read a GitHub reply larger than Node's 1 MiB default.
// Each script runs for real; a preload swaps `gh` for a Node process that prints made-up replies,
// with the script's own execFileSync options, so the buffer limit is the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIG = 2 * 1024 * 1024;

// `replies` is [[substring of the API path, reply | null]]; null makes that call fail.
function run(script, replies) {
  const fake = `
    const path = process.argv[2];
    const hit = ${JSON.stringify(replies)}.find(([part]) => path.includes(part));
    if (!hit || hit[1] === null) { process.stderr.write('made-up failure'); process.exit(1); }
    const reply = JSON.stringify(hit[1]).replace('"<big>"', () => JSON.stringify('x'.repeat(${BIG})));
    process.stdout.write(reply);`;
  const preload = `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const real = cp.execFileSync;
    cp.execFileSync = (cmd, args, opts) => cmd === 'gh'
      ? real(process.execPath, ['-e', ${JSON.stringify(fake)}, '--', ...args], opts)
      : real(cmd, args, opts);
    syncBuiltinESMExports();`;
  const file = fileURLToPath(new URL(script, import.meta.url));
  const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, file, 'o/r'],
    { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return { out: JSON.parse(r.stdout), err: r.stderr, code: r.status };
}

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();

test('main-ci-monitor reads a commit reply over 1 MiB', () => {
  const r = run('./main-ci-monitor.mjs', [
    ['/commits/main', { sha: 'abc', commit: { committer: { date: ago(1) } }, files: [{ patch: '<big>' }] }],
    ['/actions/runs', { workflow_runs: [] }],
  ]);
  assert.equal(r.out.ok, true, r.out.error);
  assert.equal(r.out.sha, 'abc');
  assert.equal(r.code, 0);
});

const commits = [['/commits?sha=main', [{ sha: 'abc', commit: { committer: { date: ago(30) } } }]],
  ['/activity', []], ['/actions/workflows/', { total_count: 0 }]];

test('push-liveness-check reads a commit reply over 1 MiB and sees it is docs-only', () => {
  const big = run('./push-liveness-check.mjs', [...commits,
    ['/commits/abc', { files: [{ filename: 'docs/a.md', patch: '<big>' }] }]]);
  const small = run('./push-liveness-check.mjs', [...commits, ['/commits/abc', { files: [{ filename: 'docs/a.md' }] }]]);
  assert.equal(big.out.ok, true, big.out.error);
  assert.deepEqual(big.out.verdict, small.out.verdict);
  assert.equal(big.err, '');
});

test('push-liveness-check warns, naming the commit, when its file list cannot be read', () => {
  const r = run('./push-liveness-check.mjs', [...commits, ['/commits/abc', null]]);
  assert.equal(r.out.ok, true, r.out.error);
  assert.match(r.err, /WARN: .*commit abc/);
});

const merged = [['search/issues', { items: [{ number: 7 }] }]];
const detail = ['/pulls/7', { body: 'Tier: T2', base: { ref: 'main' } }];

test('t2-budget-metric reads a file list over 1 MiB', () => {
  const r = run('./t2-budget-metric.mjs', [...merged,
    ['/pulls/7/files', [{ filename: 'lib/big/a.ts', patch: '<big>' }]], detail]);
  assert.equal(r.out.ok, true, r.out.error);
  assert.match(JSON.stringify(r.out.topT2Paths), /lib/);
  assert.equal(r.err, '');
});

test('t2-budget-metric warns, naming the PR, when its files cannot be read', () => {
  const r = run('./t2-budget-metric.mjs', [...merged, ['/pulls/7/files', null], detail]);
  assert.equal(r.out.ok, true, r.out.error);
  assert.deepEqual(r.out.topT2Paths, []);
  assert.match(r.err, /WARN: .*PR #7/);
});

test('push-liveness-check warns when the activity list cannot be read', () => {
  const r = run('./push-liveness-check.mjs', [commits[0], ['/activity', null], commits[2], ['/commits/abc', { files: [] }]]);
  assert.equal(r.out.ok, true, r.out.error);
  assert.match(r.err, /WARN: .*activity list/);
});

test('push-liveness-check warns, naming the commit, when its run list cannot be read', () => {
  const r = run('./push-liveness-check.mjs', [commits[0], commits[1], ['/actions/workflows/', null], ['/commits/abc', { files: [] }]]);
  assert.equal(r.out.ok, true, r.out.error);
  assert.match(r.err, /WARN: .*run list of commit abc/);
});

test('t2-budget-metric warns, naming the PR, when the PR cannot be read', () => {
  const r = run('./t2-budget-metric.mjs', [...merged, ['/pulls/7', null]]);
  assert.equal(r.out.ok, true, r.out.error);
  assert.match(r.err, /WARN: .*PR #7 unreadable/);
});
