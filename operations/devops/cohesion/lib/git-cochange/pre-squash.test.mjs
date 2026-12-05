// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1145: pre-squash history source over a scripted temp repo: a squash commit on main plus a refs/pr/N ref holding the PR's own commits.
// Run: node --test operations/devops/cohesion/lib/git-cochange/pre-squash.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { analyze, filterCommits, loadCommits } from './index.mjs';
import { backfillPreSquash, fetchPrRefs, selectByHeadRef, squashCandidates } from './pre-squash.mjs';

const RULES = { ticketRegex: /(?<![\w/])t\/(\d+)\b/gi, maxFiles: 20, isDocsFile: (p) => /\.(?:md|txt)$/i.test(p) || /^docs\//i.test(p), isRefactorerCommit: (c) => /Refactorer/.test(c.body) };
const iso = (day, h = 12) => `2026-03-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00Z`;

function repoFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1145-'));
  const run = (env, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', ...env } });
  const g = (...args) => run({}, ...args);
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'Dev'); g('config', 'user.email', 'dev@example.com'); g('config', 'commit.gpgsign', 'false');
  // commit on the CURRENT branch; author date `a`, committer date `c` (default a)
  const commit = (msg, files, a, c = a) => {
    for (const [p, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), t); }
    run({ GIT_AUTHOR_DATE: a, GIT_COMMITTER_DATE: c }, 'add', '-A');
    run({ GIT_AUTHOR_DATE: a, GIT_COMMITTER_DATE: c }, 'commit', '-q', '--allow-empty', '-m', msg);
    return g('rev-parse', 'HEAD').trim();
  };
  return { dir, g, commit, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** main: base; a branch of 3 own commits (t/10, t/10, t/11); a squash of it on main subject '... (#7)'. refs/pr/7 = the branch head. */
function squashScenario(f, { n = 7, branchCommits, day0 = 2, commitDates } = {}) {
  const base = f.g('rev-parse', 'HEAD').trim();
  f.g('checkout', '-q', '-b', `pr${n}`);
  const shas = branchCommits.map(([msg, files], i) => f.commit(msg, files, iso(day0 + i), commitDates?.[i] ?? iso(day0 + i)));
  const head = f.g('rev-parse', 'HEAD').trim();
  f.g('checkout', '-q', 'main');
  const all = Object.assign({}, ...branchCommits.map(([, files]) => files));
  const squash = f.commit(`train: area work (#${n})`, all, iso(day0 + 5));
  if (n !== null) f.g('update-ref', `refs/pr/${n}`, head);
  return { base, shas, head, squash };
}

const BRANCH = [
  ['t/10: first part', { 'src/a.ts': 'a1', 'src/b.ts': 'b1' }],
  ['t/10: second part', { 'src/a.ts': 'a2' }],
  ['t/11: other ticket', { 'src/c.ts': 'c1', 'src/d.ts': 'd1' }],
];

test('squashCandidates and selectByHeadRef: the regex and the head rule are config', () => {
  const cs = [{ sha: 'a', ms: 1, subject: 'x (#12)' }, { sha: 'b', ms: 2, subject: 'no pr' }, { sha: 'c', ms: 3, subject: 'y (#9)' }, { sha: 'd', ms: 4, subject: 'z (#9)' }];
  const c = squashCandidates(cs, /\(#(\d+)\)\s*$/);
  assert.deepEqual(c, [{ prNumber: 9, squashSha: 'd' }, { prNumber: 12, squashSha: 'a' }]);
  assert.deepEqual(selectByHeadRef(c, new Map([[9, 'train/x'], [12, 'feature/y']]), /^train\//), [{ prNumber: 9, squashSha: 'd' }]);
  assert.deepEqual(selectByHeadRef(c, { 12: 'ci/z' }, '^ci/'), [{ prNumber: 12, squashSha: 'a' }]);
});

test('squash replaced by its 3 commits: the two tickets are separate, with the original author dates', () => {
  const f = repoFixture();
  try {
    f.commit('t/1: root', { 'README.txt': 'r' }, iso(1));
    const s = squashScenario(f, { branchCommits: BRANCH });
    const before = loadCommits(f.dir);
    assert.equal(filterCommits(before, RULES).excluded.filter((e) => e.sha === s.squash)[0].reason, 'no_ticket'); // the squash subject names none; own commits do
    const w = [];
    const r = backfillPreSquash(f.dir, before, [{ prNumber: 7, squashSha: s.squash }], { warn: (m) => w.push(m) });
    assert.equal(r.summary.replaced, 1); assert.equal(r.summary.recovered, 3); assert.equal(r.summary.warnings, 0);
    assert.equal(r.commits.some((c) => c.sha === s.squash), false);
    assert.deepEqual(r.commits.filter((c) => c.viaPr === 7).map((c) => c.sha), s.shas);
    const { kept, excluded } = filterCommits(r.commits, RULES);
    assert.deepEqual(kept.filter((c) => c.viaPr).map((c) => c.tickets[0]).sort(), ['t/10', 't/10', 't/11']);
    assert.equal(excluded.filter((e) => e.reason === 'multi_ticket').length, 0);
    assert.deepEqual(r.commits.find((c) => c.sha === s.shas[2]).files, ['src/c.ts', 'src/d.ts']);
  } finally { f.done(); }
});

test('a multi-ticket squash becomes per-ticket commits (the exclusion no longer drops the PR)', async () => {
  const f = repoFixture();
  try {
    f.commit('t/1: root', { 'README.txt': 'r' }, iso(1));
    const s = squashScenario(f, { branchCommits: BRANCH });
    f.g('commit', '-q', '--amend', '--allow-empty', '-m', 'train: t/10 and t/11 (#7)');
    const squash = f.g('rev-parse', 'HEAD').trim();
    assert.notEqual(squash, s.squash);
    const plain = await analyze(f.dir, { ...RULES, windowDays: 180, trainDays: 120, until: iso(20) });
    const bf = await analyze(f.dir, { ...RULES, windowDays: 180, trainDays: 120, until: iso(20), history: { prs: [{ prNumber: 7, squashSha: squash }], namespace: 'refs/pr' }, warn: () => {} });
    const all = (side) => [...side.train.tickets, ...side.heldOut.tickets].map((t) => t.ticket);
    assert.equal((plain.train.excluded.multi_ticket ?? 0) + (plain.heldOut.excluded.multi_ticket ?? 0), 1);
    assert.deepEqual(all(bf).filter((t) => t !== 't/1').sort(), ['t/10', 't/11']);
    assert.equal(bf.history.recovered, 3);
  } finally { f.done(); }
});

test('a PR whose refs/pr head is missing keeps its squash commit and logs a WARN naming the PR', () => {
  const f = repoFixture();
  try {
    f.commit('t/1: root', { 'README.txt': 'r' }, iso(1));
    const s = squashScenario(f, { branchCommits: BRANCH });
    f.g('update-ref', '-d', 'refs/pr/7');
    const w = [];
    const r = backfillPreSquash(f.dir, loadCommits(f.dir), [{ prNumber: 7, squashSha: s.squash }], { warn: (m) => w.push(m) });
    assert.equal(r.commits.some((c) => c.sha === s.squash), true);
    assert.deepEqual([r.summary.replaced, r.summary.recovered, r.summary.missingRef, r.summary.warnings, r.summary.missingPrs], [0, 0, 1, 1, [7]]);
    assert.equal(w.length, 1); assert.match(w[0], /PR #7/); assert.match(w[0], /refs\/pr\/7/);
  } finally { f.done(); }
});

test('dedupe: a commit already on main, a patch-identical cherry-pick and a patch-identical commit in another PR count once', () => {
  const f = repoFixture();
  try {
    f.commit('t/1: root', { 'README.txt': 'r' }, iso(1));
    // PR 7: 3 commits, squashed. PR 8: its first commit is a cherry-pick of PR 7's first (same patch, new sha), plus one new commit.
    const s7 = squashScenario(f, { n: 7, branchCommits: BRANCH, day0: 2 });
    const base8 = f.g('rev-parse', 'HEAD').trim();
    f.g('checkout', '-q', '-b', 'pr8', 'HEAD~1'); // from the root commit, so the pick applies cleanly
    f.g('cherry-pick', '--allow-empty', s7.shas[0]); // new sha, same patch-id; committer date differs
    const dup = f.g('rev-parse', 'HEAD').trim();
    const own8 = f.commit('t/12: new work', { 'src/e.ts': 'e1' }, iso(12));
    f.g('update-ref', 'refs/pr/8', own8);
    f.g('checkout', '-q', 'main');
    assert.equal(f.g('rev-parse', 'HEAD').trim(), base8);
    // A commit directly on main that is ALSO the tip of a pr ref (merge-commit style): same sha as a main commit.
    const direct = f.commit('t/13: direct on main', { 'src/f.ts': 'f1' }, iso(14));
    const squash8 = f.commit('train: more (#8)', { 'src/e.ts': 'e1' }, iso(15));
    f.g('update-ref', 'refs/pr/9', direct);
    const squash9 = f.commit('train: merge style (#9)', {}, iso(16));
    const r = backfillPreSquash(f.dir, loadCommits(f.dir), [{ prNumber: 7, squashSha: s7.squash }, { prNumber: 8, squashSha: squash8 }, { prNumber: 9, squashSha: squash9 }], { warn: () => {} });
    const shas = r.commits.map((c) => c.sha);
    assert.equal(shas.includes(dup), false, 'the cherry-pick is patch-identical to PR 7 commit 1');
    assert.equal(shas.includes(own8), true);
    assert.equal(shas.filter((s) => s === direct).length, 1, 'the main commit appears once');
    assert.equal(r.summary.recovered, 4); // 3 from PR 7 + own8
    assert.ok(r.summary.duplicates >= 1);
    assert.equal(new Set(shas).size, shas.length);
  } finally { f.done(); }
});

test('the AUTHOR date is used, not the committer date (a rebase rewrites the committer date)', () => {
  const f = repoFixture();
  try {
    f.commit('t/1: root', { 'README.txt': 'r' }, iso(1));
    const s = squashScenario(f, { branchCommits: BRANCH, commitDates: [iso(25), iso(25), iso(25)] });
    const r = backfillPreSquash(f.dir, loadCommits(f.dir), [{ prNumber: 7, squashSha: s.squash }], { warn: () => {} });
    assert.deepEqual(r.commits.filter((c) => c.viaPr).map((c) => c.date.slice(0, 10)), ['2026-03-02', '2026-03-03', '2026-03-04']);
    // and the window trims by author date: until Mar 3 12:00 keeps the first two only
    const r2 = backfillPreSquash(f.dir, loadCommits(f.dir), [{ prNumber: 7, squashSha: s.squash }], { warn: () => {}, until: iso(3) });
    assert.equal(r2.summary.recovered, 2);
  } finally { f.done(); }
});

test('the exclusions apply per pre-squash commit: multi-ticket, >20 files, docs-only, Refactorer trailer', () => {
  const f = repoFixture();
  try {
    f.commit('t/1: root', { 'README.txt': 'r' }, iso(1));
    const big = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`big/f${i}.ts`, `x${i}`]));
    const s = squashScenario(f, {
      branchCommits: [
        ['t/20: ok', { 'src/ok.ts': 'ok' }],
        ['t/21 and t/22: both', { 'src/m.ts': 'm' }],
        ['t/23: wide', big],
        ['t/24: docs', { 'docs/x.md': 'd' }],
        ['t/25: bot\n\nCo-authored-by: Refactorer (Orca)', { 'src/r.ts': 'r' }],
      ],
    });
    const r = backfillPreSquash(f.dir, loadCommits(f.dir), [{ prNumber: 7, squashSha: s.squash }], { warn: () => {} });
    const { kept, excluded } = filterCommits(r.commits.filter((c) => c.viaPr), RULES);
    assert.deepEqual(kept.map((c) => c.tickets[0]), ['t/20']);
    assert.deepEqual(excluded.map((e) => e.reason).sort(), ['docs_only', 'multi_ticket', 'refactorer', 'too_many_files']);
  } finally { f.done(); }
});

test('fetchPrRefs: a failing fetch is an ActionableError; no refspec is too', () => {
  const f = repoFixture();
  try {
    assert.throws(() => fetchPrRefs(f.dir, { remote: 'nowhere', refspec: '+refs/pull/*/head:refs/pr/*' }), (e) => e.name === 'ActionableError');
    assert.throws(() => fetchPrRefs(f.dir, {}), (e) => e.name === 'ActionableError' && /refspec/.test(e.message));
  } finally { f.done(); }
});
