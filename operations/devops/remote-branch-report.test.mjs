// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/718 step 1: the report-only remote-branch pass. Real git in a temp origin + clone, so the three merge states are the ones git
// computes (a fast-forward, a cherry-pick/squash equivalent, a branch with work main lacks). Nothing is ever deleted.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildReport, deletionCandidates, DELETE_EXCLUDED_PREFIXES, mergeStateOf, parseRemoteBranches, protectedReason, remoteBranchPass, repoSlugOf, ticketOf,
} from './remote-branch-report.mjs';

const SLUG = 'o/r';

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}
function mkGit(cwd) {
  const env = cleanEnv();
  return (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** An origin (bare) and a clone whose remote-tracking refs mirror it. Returns { g, origin, clone, cleanup }. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'rbr-'));
  const origin = join(root, 'origin.git');
  const clone = join(root, 'clone');
  const go = mkGit(root);
  go(['init', '-q', '--bare', '-b', 'main', origin]);
  go(['clone', '-q', origin, clone]);
  const g = mkGit(clone);
  g(['checkout', '-q', '-b', 'main']);
  writeFileSync(join(clone, 'a.txt'), 'base\n');
  g(['add', 'a.txt']); g(['commit', '-q', '-m', 'base']);
  g(['push', '-q', 'origin', 'main']);
  const commitOn = (branch, file, text, from = 'main') => {
    g(['checkout', '-q', '-B', branch, from]);
    writeFileSync(join(clone, file), text);
    g(['add', file]); g(['commit', '-q', '-m', `${branch}: ${file}`]);
    g(['push', '-q', 'origin', `${branch}:${branch}`]);
    return g(['rev-parse', 'HEAD']).trim();
  };
  return { g, origin, clone, commitOn, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const ghOk = (prs) => () => prs.map((p) => JSON.stringify(p)).join('\n');

test('t/718 pure: protected names and prefixes are never considered; an open PR protects its branch', async () => {
  const open = new Set(['feat/t1-x']);
  assert.equal(protectedReason('main', open), 'main');
  for (const n of ['backup/old', 'tags/incident/t579', 'incident/t5-x', 'gh-readonly-queue/main/pr-5-abc']) assert.ok(protectedReason(n, open), n);
  assert.equal(protectedReason('feat/t1-x', open), 'open PR');
  assert.equal(protectedReason('feat/t2-y', open), null);
  assert.equal(protectedReason('backups/x', open), null, 'a lookalike prefix is not protected');
});

test('t/718 pure: branch-line parsing, ticket ids, repo slug and merge states', async () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(parseRemoteBranches(`refs/remotes/origin/HEAD\t${sha}\t2026-11-26T00:00:00+00:00\nrefs/remotes/origin/feat/t731-x\t${sha}\t2026-11-26T00:00:00+00:00\n`), [{ name: 'feat/t731-x', sha, date: '2026-11-26T00:00:00+00:00' }]);
  assert.throws(() => parseRemoteBranches('garbage line'), /unreadable branch line/);
  assert.throws(() => parseRemoteBranches('refs/remotes/origin/x\tnot-a-sha\td'), /unreadable/);
  assert.equal(ticketOf('feat/t731-x'), 't/731');
  assert.equal(ticketOf('t631-packed-parser-resolve'), 't/631');
  assert.equal(ticketOf('wip/t/660-job'), 't/660');
  assert.equal(ticketOf('train/devops-20261128'), null);
  assert.equal(ticketOf('docs/weekly-2026-49'), null);
  assert.equal(repoSlugOf('https://github.com/AI-Rosetta-Stone/ai-triad-research.git'), 'AI-Rosetta-Stone/ai-triad-research');
  assert.equal(repoSlugOf('git@github.com:o/r.git'), 'o/r');
  assert.equal(repoSlugOf('https://example.com/o/r'), null);
  assert.deepEqual(mergeStateOf({ isAncestor: true, cherryLines: [] }), { state: 'ancestor', unmerged: 0 });
  assert.deepEqual(mergeStateOf({ isAncestor: false, cherryLines: ['- abc', '- def'] }), { state: 'patch-equivalent', unmerged: 0 });
  assert.deepEqual(mergeStateOf({ isAncestor: false, cherryLines: ['- abc', '+ def', '+ ghi'] }), { state: 'unmerged', unmerged: 2 });
});

test('t/718 pure: the report counts and the summary line; protected branches are counted, never listed', async () => {
  const b = (name) => ({ name, sha: 'b'.repeat(40), date: '2026-11-26T01:02:03+00:00' });
  const r = buildReport({
    branches: [b('main'), b('backup/x'), b('feat/t1-a'), b('feat/t2-b'), b('feat/t3-c'), b('feat/t4-open')],
    open: new Set(['feat/t4-open']),
    merge: (br) => ({ 'feat/t1-a': { state: 'ancestor' }, 'feat/t2-b': { state: 'patch-equivalent' }, 'feat/t3-c': { state: 'unmerged', unmerged: 1 } })[br.name],
  });
  assert.equal(r.summary, 'remote branches: 3 without a PR; 1 ancestor, 1 patch-equivalent, 1 unmerged; 3 protected (report only, nothing deleted)');
  assert.equal(r.lines.length, 3);
  assert.match(r.lines[0], /^remote-branch: ancestor feat\/t1-a tip=bbbbbbbbb pushed=2026-11-26 ticket=t\/1$/);
  assert.match(r.lines[2], /^remote-branch: unmerged: 1 commit feat\/t3-c /);
  assert.ok(!r.lines.some((l) => /backup\/x|feat\/t4-open|main/.test(l)), 'protected and open-PR branches are not listed');
  assert.ok(!r.lines.concat(r.summary).some((l) => /^WARN/.test(l)), 'no WARN line: the wrapper must not ping daily');
});

test('t/718 real git: one branch of each kind, the protected prefixes, and a branch with an open PR', async () => {
  const fx = fixture();
  try {
    // ancestor: merged by fast-forward
    fx.commitOn('feat/t10-ancestor', 'f10.txt', 'ten\n');
    fx.g(['checkout', '-q', 'main']); fx.g(['merge', '-q', '--ff-only', 'feat/t10-ancestor']); fx.g(['push', '-q', 'origin', 'main']);
    // patch-equivalent: the same change landed on main as a different commit (a squash or cherry-pick)
    const sha11 = fx.commitOn('feat/t11-equiv', 'f11.txt', 'eleven\n');
    fx.g(['checkout', '-q', 'main']); fx.g(['cherry-pick', '-x', sha11]); fx.g(['push', '-q', 'origin', 'main']);
    // unmerged: two commits main lacks
    fx.commitOn('feat/t12-unmerged', 'f12.txt', 'twelve\n');
    writeFileSync(join(fx.clone, 'f12b.txt'), 'twelve b\n'); fx.g(['add', 'f12b.txt']); fx.g(['commit', '-q', '-m', 'second']); fx.g(['push', '-q', 'origin', 'feat/t12-unmerged']);
    // protected prefixes and an open-PR branch, all unmerged
    for (const n of ['backup/t13', 'tags/incident/t14', 'incident/t15-x', 'gh-readonly-queue/main/pr-9-abc', 'feat/t16-open']) fx.commitOn(n, `${n.replace(/\//g, '_')}.txt`, `${n}\n`);
    fx.g(['checkout', '-q', 'main']);
    const r = await remoteBranchPass({ gitFn: fx.g, ghFn: ghOk([{ ref: 'x' }].map(() => ['feat/t16-open', SLUG])), repoSlug: SLUG });
    assert.equal(r.evaluated, true, r.summary);
    assert.equal(r.summary, 'remote branches: 3 without a PR; 1 ancestor, 1 patch-equivalent, 1 unmerged; 6 protected; 0 delete candidates (report only, nothing deleted)');
    const text = r.lines.join('\n');
    assert.match(text, /ancestor feat\/t10-ancestor /);
    assert.match(text, /patch-equivalent feat\/t11-equiv /);
    assert.match(text, /unmerged: 2 commits feat\/t12-unmerged /);
    assert.doesNotMatch(text, /backup|tags|incident|gh-readonly|t16-open/, 'protected branches and the open-PR branch are never listed');
    // nothing was deleted on origin
    const heads = fx.g(['ls-remote', '--heads', 'origin']).split('\n').filter(Boolean).length;
    assert.equal(heads, 9, 'main plus the eight pushed branches are all still on origin');
  } finally { fx.cleanup(); }
});

test('t/718 real git: a fork PR of the same branch name does not hide this repository\'s branch', async () => {
  const fx = fixture();
  try {
    fx.commitOn('feat/t20-x', 'f20.txt', 'x\n');
    fx.g(['checkout', '-q', 'main']);
    const r = await remoteBranchPass({ gitFn: fx.g, ghFn: ghOk([['feat/t20-x', 'someone/r']]), repoSlug: SLUG });
    assert.equal(r.evaluated, true);
    assert.match(r.lines.join('\n'), /unmerged: 1 commit feat\/t20-x /);
  } finally { fx.cleanup(); }
});

test('t/718 fail closed: an unreadable PR list lists NOTHING as merged and says could not evaluate', async () => {
  const fx = fixture();
  try {
    fx.commitOn('feat/t30-x', 'f30.txt', 'x\n');
    fx.g(['checkout', '-q', 'main']); fx.g(['merge', '-q', '--ff-only', 'feat/t30-x']); fx.g(['push', '-q', 'origin', 'main']);
    const r = await remoteBranchPass({ gitFn: fx.g, ghFn: () => { throw new Error('HTTP 403: API rate limit exceeded'); }, repoSlug: SLUG });
    assert.equal(r.evaluated, false);
    assert.deepEqual(r.lines, []);
    assert.match(r.summary, /could not evaluate \(open PR list: .*rate limit/);
    assert.doesNotMatch(r.summary, /ancestor|patch-equivalent/);
    // a PR line that does not parse is also unreadable
    const bad = await remoteBranchPass({ gitFn: fx.g, ghFn: () => 'not json', repoSlug: SLUG });
    assert.equal(bad.evaluated, false);
    const noRef = await remoteBranchPass({ gitFn: fx.g, ghFn: () => JSON.stringify(['', SLUG]), repoSlug: SLUG });
    assert.equal(noRef.evaluated, false);
  } finally { fx.cleanup(); }
});

test('t/718 fail closed: a failed fetch, no origin/main, an unknown repository, or a failed merge-state read each report could not evaluate', async () => {
  const fx = fixture();
  try {
    fx.commitOn('feat/t40-x', 'f40.txt', 'x\n');
    const failing = (match) => (args) => { if (match(args)) throw new Error(`git ${args[0]} failed`); return fx.g(args); };
    const f1 = await remoteBranchPass({ gitFn: failing((a) => a[0] === 'fetch'), ghFn: ghOk([]), repoSlug: SLUG });
    assert.equal(f1.evaluated, false); assert.match(f1.summary, /could not evaluate \(git: git fetch failed\)/);
    const f2 = await remoteBranchPass({ gitFn: failing((a) => a[0] === 'rev-parse'), ghFn: ghOk([]), repoSlug: SLUG, fetch: false });
    assert.equal(f2.evaluated, false);
    const f3 = await remoteBranchPass({ gitFn: (a) => (a[0] === 'remote' ? 'https://example.com/x/y' : fx.g(a)), ghFn: ghOk([]) });
    assert.equal(f3.evaluated, false); assert.match(f3.summary, /not a GitHub repository/);
    const f4 = await remoteBranchPass({ gitFn: failing((a) => a[0] === 'cherry'), ghFn: ghOk([]), repoSlug: SLUG, fetch: false });
    assert.equal(f4.evaluated, false); assert.match(f4.summary, /merge state/);
    assert.deepEqual(f4.lines, []);
    const f5 = await remoteBranchPass({ gitFn: failing((a) => a[0] === 'for-each-ref'), ghFn: ghOk([]), repoSlug: SLUG, fetch: false });
    assert.equal(f5.evaluated, false);
  } finally { fx.cleanup(); }
});

test('t/718: the pass never issues a destructive git or gh call (report only)', async () => {
  const fx = fixture();
  try {
    fx.commitOn('feat/t50-x', 'f50.txt', 'x\n');
    fx.g(['checkout', '-q', 'main']);
    const seen = [];
    const spyGit = (a) => { seen.push(['git', ...a].join(' ')); return fx.g(a); };
    const spyGh = (a) => { seen.push(['gh', ...a].join(' ')); return ''; };
    await remoteBranchPass({ gitFn: spyGit, ghFn: spyGh, repoSlug: SLUG });
    assert.ok(seen.length > 3);
    for (const call of seen) {
      assert.doesNotMatch(call, /\b(push|branch -[dD]|--delete|update-ref -d|reset|checkout|clean|rm|DELETE|-X|--method)\b/, call);
    }
    assert.ok(seen.some((c) => c.startsWith('git fetch --prune')), 'it prunes remote-tracking refs (local only)');
  } finally { fx.cleanup(); }
});

// ── t/718 step 2: delete candidates and the guarded deletion (TL t/718#9) ──

const FUTURE = new Date(Date.now() + 30 * 24 * 3600 * 1000);   // 30 days on: every fixture branch is older than 7 days
const sha = (c) => c.repeat(40);

test('t/718 pure: a candidate is merged, older than 7 days, and not train/incident/release/gh-readonly-queue/dependabot', async () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const b = (name, state, date, s = sha('a')) => ({ name, sha: s, date, state });
  const old = '2026-12-01T00:00:00Z';
  const got = deletionCandidates([
    b('feat/t1-old-ancestor', 'ancestor', old), b('feat/t2-old-equiv', 'patch-equivalent', old),
    b('feat/t3-unmerged', 'unmerged', old), b('feat/t4-young', 'ancestor', '2026-12-05T00:00:00Z'),
    b('feat/t5-exactly-7d', 'ancestor', '2026-12-03T00:00:00Z'), b('feat/t6-6d23h', 'ancestor', '2026-12-03T00:00:01Z'),
    b('train/devops-20261201', 'ancestor', old), b('incident/t9-x', 'ancestor', old), b('release/1.0', 'ancestor', old),
    b('gh-readonly-queue/main/pr-1', 'ancestor', old), b('dependabot/npm/x', 'ancestor', old),
    b('feat/t7-baddate', 'ancestor', 'not a date'), b('feat/t8-badsha', 'ancestor', old, 'xyz'),
    b('trains/not-excluded-lookalike', 'ancestor', old),
  ], { now });
  assert.deepEqual(got.map((x) => x.name), ['feat/t1-old-ancestor', 'feat/t2-old-equiv', 'feat/t5-exactly-7d', 'trains/not-excluded-lookalike']);
  assert.deepEqual([...DELETE_EXCLUDED_PREFIXES], ['train/', 'incident/', 'release/', 'gh-readonly-queue/', 'dependabot/']);
});

function twoBranchFixture() {
  const fx = fixture();
  fx.commitOn('feat/t20-landed', 'f20.txt', 'twenty\n');
  fx.g(['checkout', '-q', 'main']); fx.g(['merge', '-q', '--ff-only', 'feat/t20-landed']); fx.g(['push', '-q', 'origin', 'main']);
  const eq = fx.commitOn('feat/t21-equiv', 'f21.txt', 'twentyone\n');
  fx.g(['checkout', '-q', 'main']); fx.g(['cherry-pick', '-x', eq]); fx.g(['push', '-q', 'origin', 'main']);
  fx.commitOn('feat/t22-unmerged', 'f22.txt', 'twentytwo\n');
  fx.commitOn('train/devops-20261201', 'f23.txt', 'train\n');           // unmerged AND excluded
  fx.g(['checkout', '-q', 'main']);
  fx.g(['merge', '-q', '--ff-only', 'feat/t20-landed']);
  fx.commitOn('train/merged-train', 'f24.txt', 'mt\n');
  fx.g(['checkout', '-q', 'main']); fx.g(['merge', '-q', '--ff-only', 'train/merged-train']); fx.g(['push', '-q', 'origin', 'main']);   // merged but excluded by name
  fx.commitOn('feat/t25-open', 'f25.txt', 'open\n');
  fx.g(['checkout', '-q', 'main']); fx.g(['merge', '-q', '--ff-only', 'feat/t25-open']); fx.g(['push', '-q', 'origin', 'main']);        // merged but has an open PR
  fx.g(['checkout', '-q', 'main']);
  return fx;
}
const heads = (fx) => fx.g(['ls-remote', '--heads', 'origin']).split('\n').filter(Boolean).map((l) => l.split('\t')[1].replace('refs/heads/', '')).sort();

test('t/718 real git: without the flag the old branches are listed as candidates and NOTHING is deleted', async () => {
  const fx = twoBranchFixture();
  try {
    const before = heads(fx);
    const r = await remoteBranchPass({ gitFn: fx.g, ghFn: ghOk([['feat/t25-open', SLUG]]), repoSlug: SLUG, now: FUTURE });
    assert.equal(r.evaluated, true, r.summary);
    const cand = r.lines.filter((l) => l.startsWith('remote-branch-delete-candidate: ')).map((l) => l.split(' ')[1]);
    assert.deepEqual(cand, ['feat/t20-landed', 'feat/t21-equiv']);
    assert.match(r.summary, /; 2 delete candidates \(report only, nothing deleted\)$/);
    assert.deepEqual(heads(fx), before);
    assert.ok(r.lines.some((l) => /candidate: feat\/t20-landed sha=[0-9a-f]{40} pushed=/.test(l)), 'full sha logged');
  } finally { fx.cleanup(); }
});

test('t/718 real git: with deleteMerged only the candidates go, each logs name + full sha + the restore command, and the branch is restorable', async () => {
  const fx = twoBranchFixture();
  try {
    const tip = fx.g(['rev-parse', 'refs/remotes/origin/feat/t20-landed']).trim();
    const r = await remoteBranchPass({ gitFn: fx.g, ghFn: ghOk([['feat/t25-open', SLUG]]), repoSlug: SLUG, now: FUTURE, deleteMerged: true });
    assert.equal(r.evaluated, true, r.summary);
    assert.deepEqual(heads(fx), ['feat/t22-unmerged', 'feat/t25-open', 'main', 'train/devops-20261201', 'train/merged-train']);
    assert.ok(r.lines.includes(`remote-branch: DELETED feat/t20-landed sha=${tip} (restore: git push origin ${tip}:refs/heads/feat/t20-landed)`), r.lines.join('\n'));
    assert.match(r.summary, /; 2 delete candidates; 2 deleted$/);
    assert.equal(r.counts.deleted, 2);
    // the restore command works
    fx.g(['push', '-q', 'origin', `${tip}:refs/heads/feat/t20-landed`]);
    assert.ok(heads(fx).includes('feat/t20-landed'));
  } finally { fx.cleanup(); }
});

test('t/718 real git: the push is pinned to the judged SHA (a moved remote tip is not deleted) and the delete call has exactly the lease shape', async () => {
  const fx = twoBranchFixture();
  try {
    const seen = [];
    const spy = (a) => {
      seen.push(a.join(' '));
      // between judging and deleting, someone pushes a new commit to t21
      if (a[0] === 'push' && a.join(' ').includes('feat/t20-landed')) {
        fx.g(['checkout', '-q', '-B', 'feat/t21-equiv', 'refs/remotes/origin/feat/t21-equiv']);
        writeFileSync(join(fx.clone, 'late.txt'), 'late\n'); fx.g(['add', 'late.txt']); fx.g(['commit', '-q', '-m', 'late']);
        fx.g(['push', '-q', 'origin', 'feat/t21-equiv']); fx.g(['checkout', '-q', 'main']);
      }
      return fx.g(a);
    };
    const r = await remoteBranchPass({ gitFn: spy, ghFn: ghOk([['feat/t25-open', SLUG]]), repoSlug: SLUG, now: FUTURE, deleteMerged: true });
    const pushes = seen.filter((c) => c.startsWith('push '));
    assert.equal(pushes.length, 2);
    for (const p of pushes) assert.match(p, /^push --quiet --force-with-lease=refs\/heads\/[^:]+:[0-9a-f]{40} origin :refs\/heads\/\S+$/, p);
    assert.ok(heads(fx).includes('feat/t21-equiv'), 'the moved tip survived');
    assert.ok(!heads(fx).includes('feat/t20-landed'));
    assert.ok(r.lines.some((l) => l.startsWith('WARN remote-branch: could not delete feat/t21-equiv')), 'a failed delete is a WARN');
    assert.match(r.summary, /; 2 delete candidates; 1 deleted$/);
  } finally { fx.cleanup(); }
});

test('t/718 fail closed: a failed fresh open-PR read deletes nothing; a PR opened since the first read keeps its branch', async () => {
  const fx = twoBranchFixture();
  try {
    const before = heads(fx);
    let calls = 0;
    const gh1 = () => { calls++; if (calls === 1) return JSON.stringify(['feat/t25-open', SLUG]); throw new Error('rate limit'); };
    const r = await remoteBranchPass({ gitFn: fx.g, ghFn: gh1, repoSlug: SLUG, now: FUTURE, deleteMerged: true });
    assert.deepEqual(heads(fx), before, 'nothing deleted');
    assert.ok(r.lines.some((l) => l.startsWith('WARN remote-branch: not deleting anything')));
    let n = 0;
    const gh2 = () => { n++; return n === 1 ? JSON.stringify(['feat/t25-open', SLUG]) : [JSON.stringify(['feat/t25-open', SLUG]), JSON.stringify(['feat/t21-equiv', SLUG])].join('\n'); };
    const r2 = await remoteBranchPass({ gitFn: fx.g, ghFn: gh2, repoSlug: SLUG, now: FUTURE, deleteMerged: true });
    assert.ok(r2.lines.includes('remote-branch: kept feat/t21-equiv: a PR was opened since the first read'));
    assert.ok(heads(fx).includes('feat/t21-equiv') && !heads(fx).includes('feat/t20-landed'));
  } finally { fx.cleanup(); }
});

test('t/718: nothing is deleted unless deleteMerged is passed, and an unevaluated pass deletes nothing', async () => {
  const fx = twoBranchFixture();
  try {
    const seen = [];
    const spy = (a) => { seen.push(a.join(' ')); return fx.g(a); };
    await remoteBranchPass({ gitFn: spy, ghFn: ghOk([]), repoSlug: SLUG, now: FUTURE });
    assert.ok(!seen.some((c) => /^push\b/.test(c)), 'no push without the flag');
    const seen2 = [];
    const r = await remoteBranchPass({ gitFn: (a) => { seen2.push(a.join(' ')); return fx.g(a); }, ghFn: () => { throw new Error('boom'); }, repoSlug: SLUG, now: FUTURE, deleteMerged: true });
    assert.equal(r.evaluated, false);
    assert.ok(!seen2.some((c) => /^push\b/.test(c)), 'an unreadable PR list deletes nothing even with the flag');
  } finally { fx.cleanup(); }
});

// ── t/2986: the pass is bounded and resumes ──
const SHAS = { e: 'e'.repeat(40), a: 'a'.repeat(40), b: 'b'.repeat(40), c: 'c'.repeat(40), d: 'd'.repeat(40) };
function stubGit(names, { seen = [], tick = () => {}, failOn = null } = {}) {
  return (args) => {
    if (args[0] === 'for-each-ref') return names.map((n) => `refs/remotes/origin/${n}\t${SHAS[n.at(-1)]}\t2026-12-01T00:00:00Z`).join('\n');
    if (args[0] === 'merge-base') { const e = new Error('no'); e.status = 1; throw e; }
    if (args[0] === 'cherry') {
      const n = names.find((x) => SHAS[x.at(-1)] === args[2]);
      if (n === failOn) throw new Error('bad object');
      tick();   // one slow git call per branch
      seen.push(n);
      return '+ 1';
    }
    return '';
  };
}
const slowPass = async (names, { deadline = 25, resumeAfter = null, ...over } = {}) => {
  let now = 0;
  const seen = [];
  const lines = [];
  const r = await remoteBranchPass({ gitFn: stubGit(names, { seen, tick: () => { now += 10; }, ...over }), ghFn: () => '', repoSlug: SLUG, fetch: false, clock: () => now, minCallMs: 0, deadline, resumeAfter, onLine: (l) => lines.push(l) });
  return { r, seen, lines };
};
const FOUR = ['feat/x-a', 'feat/x-b', 'feat/x-c', 'feat/x-d'];

test('t/2986: past the deadline the report stops between branches, writes each line as it goes and says partial: N of M', async () => {
  const { r, seen, lines } = await slowPass(FOUR);
  assert.deepEqual(seen, ['feat/x-a', 'feat/x-b', 'feat/x-c']);
  assert.equal(r.evaluated, true);
  assert.equal(r.partial, true);
  assert.equal(r.cursor, 'feat/x-c');
  assert.match(r.summary, /^remote branches: partial: 3 of 4 judged this run, the next run starts after feat\/x-c; 3 without a PR/);
  assert.equal(lines.length, 3);
});

test('t/2986: the next report starts after the cursor and wraps, and a whole report has no cursor', async () => {
  const next = await slowPass(FOUR, { resumeAfter: 'feat/x-c' });
  assert.deepEqual(next.seen, ['feat/x-d', 'feat/x-a', 'feat/x-b']);
  assert.equal(next.r.cursor, 'feat/x-b');
  const whole = await slowPass(FOUR, { deadline: null, resumeAfter: 'feat/x-b' });
  assert.equal(whole.seen.length, 4);
  assert.equal(whole.r.cursor, null);
  assert.ok(!whole.r.summary.includes('partial'));
});

test('t/2986: a changed branch list still resumes in place (cursor branch deleted, new branches on both sides)', async () => {
  const changed = ['feat/x-a', 'feat/x-b', 'feat/x-d'];   // x-c, the cursor, is gone
  assert.deepEqual((await slowPass(changed, { resumeAfter: 'feat/x-c', deadline: null })).seen, ['feat/x-d', 'feat/x-a', 'feat/x-b']);
  assert.deepEqual((await slowPass(['feat/a-e', ...FOUR], { resumeAfter: 'feat/x-b', deadline: null })).seen, ['feat/x-c', 'feat/x-d', 'feat/a-e', 'feat/x-a', 'feat/x-b']);
  assert.deepEqual((await slowPass(FOUR, { resumeAfter: 'zzz', deadline: null })).seen, FOUR);
});

test('t/2986: with no time left nothing is judged and the cursor stays where it was', async () => {
  const { r, seen } = await slowPass(FOUR, { deadline: 0, resumeAfter: 'feat/x-b' });
  assert.deepEqual(seen, []);
  assert.equal(r.cursor, 'feat/x-b');
  assert.match(r.summary, /partial: no time left to start the report/);
  assert.equal(r.evaluated, false);   // so the runner leaves the cursor alone
});

test('t/2986: an unreadable branch still reports could not evaluate, with no line for it', async () => {
  const { r, lines } = await slowPass(FOUR, { deadline: null, failOn: 'feat/x-b' });
  assert.equal(r.evaluated, false);
  assert.match(r.summary, /could not evaluate \(merge state: bad object\)/);
  assert.equal(lines.length, 1);
});

test('t/2986: a partial report deletes nothing, even when asked to; a whole one deletes its candidates', async () => {
  const pushes = async (deadline) => {
    const calls = [];
    let now = 0;
    const base = stubGit(FOUR, { tick: () => { now += 10; } });
    const gitFn = (args) => {
      calls.push(args);
      if (args[0] === 'cherry') { base(args); return ''; }   // patch-equivalent, so old enough to be a candidate
      return base(args);
    };
    const r = await remoteBranchPass({ gitFn, ghFn: () => '', repoSlug: SLUG, fetch: false, clock: () => now, minCallMs: 0, deadline, deleteMerged: true, now: new Date('2027-01-01T00:00:00Z') });
    return { r, n: calls.filter((a) => a[0] === 'push').length };
  };
  const partial = (await pushes(25));
  assert.equal(partial.n, 0);
  assert.match(partial.r.summary, /incomplete report, nothing deleted/);
  assert.equal((await pushes(null)).n, 4);
});

test('t/2986: one branch timing out stops every deletion, though all others were judged and are candidates', async () => {
  const calls = [];
  const gitFn = (args) => {
    calls.push(args);
    if (args[0] === 'for-each-ref') return ['feat/x-a', 'feat/x-b'].map((n) => `refs/remotes/origin/${n}\t${n.at(-1).repeat(40)}\t2026-12-01T00:00:00Z`).join('\n');
    if (args[0] === 'cherry' && args[2] === 'a'.repeat(40)) throw Object.assign(new Error('timed out after 60 s and was killed: git cherry'), { timedOut: true });
    if (args[0] === 'merge-base' && args[2] === 'a'.repeat(40)) throw Object.assign(new Error('no'), { status: 1 });
    return '';   // x-b is an ancestor of main: a deletion candidate
  };
  const r = await remoteBranchPass({ gitFn, ghFn: () => '', repoSlug: SLUG, fetch: false, deleteMerged: true, now: new Date('2027-01-01T00:00:00Z') });
  assert.deepEqual(calls.filter((a) => a[0] === 'push'), []);
  assert.equal(r.counts.notJudged, 1);
  assert.equal(r.counts.candidates, 1);
  assert.equal(r.counts.deleted, 0);
  assert.match(r.summary, /incomplete: 1 not judged.*incomplete report, nothing deleted/);
});

for (const [name, fault] of [['unconfirmed', { timedOut: true, unconfirmed: true }], ['killed', { timedOut: true }]]) {
  test(`t/2986: a delete push that times out (${name}) is reported as OUTCOME UNKNOWN and no second push starts`, async () => {
    const calls = [];
    const seen = [];
    const gitFn = (args) => {
      calls.push(args);
      if (args[0] === 'for-each-ref') return ['feat/x-a', 'feat/x-b'].map((n) => `refs/remotes/origin/${n}\t${n.at(-1).repeat(40)}\t2026-12-01T00:00:00Z`).join('\n');
      if (args[0] === 'push') throw Object.assign(new Error('timed out after 60 s: git push'), fault);
      return '';
    };
    const r = await remoteBranchPass({ gitFn, ghFn: () => '', repoSlug: SLUG, fetch: false, deleteMerged: true, now: new Date('2027-01-01T00:00:00Z'), onLine: (l) => seen.push(l) });
    assert.equal(calls.filter((a) => a[0] === 'push').length, 1);
    assert.equal(seen.filter((l) => /^WARN remote-branch: OUTCOME UNKNOWN for the delete of feat\/x-a .*1 candidate\(s\) not attempted/.test(l)).length, 1);
    assert.ok(!r.lines.some((l) => /could not delete/.test(l)));
    assert.match(r.summary, /0 deleted, 1 outcome UNKNOWN, 1 not attempted/);
    assert.equal(r.counts.unknown, 1);
  });
}

test('t/2986: a delete push that is refused is reported as failed and the next candidate is tried', async () => {
  let pushes = 0;
  const gitFn = (args) => {
    if (args[0] === 'for-each-ref') return ['feat/x-a', 'feat/x-b'].map((n) => `refs/remotes/origin/${n}\t${n.at(-1).repeat(40)}\t2026-12-01T00:00:00Z`).join('\n');
    if (args[0] === 'push' && ++pushes === 1) throw new Error('stale info');
    return '';
  };
  const r = await remoteBranchPass({ gitFn, ghFn: () => '', repoSlug: SLUG, fetch: false, deleteMerged: true, now: new Date('2027-01-01T00:00:00Z') });
  assert.equal(pushes, 2);
  assert.match(r.lines.join('\n'), /could not delete feat\/x-a[\s\S]*DELETED feat\/x-b/);
  assert.match(r.summary, /1 deleted$/);
});
