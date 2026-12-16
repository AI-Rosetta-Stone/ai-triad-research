// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2362: the PR-diff entry point for review mutants. git and runMutation are injected, so these tests need no eslint, pwsh or network; the unsafe-file refusals use the REAL target guard on scratch dirs
// made inside this worktree (and removed), with only the linked-worktree check stood in for.
// Run: node --test operations/devops/refactorer/pr-diff-mutation.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedRangesOf, packetsFor, mutatePrDiff, parseArgs, main } from './pr-diff-mutation.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
afterEach(() => { while (made.length) fs.rmSync(made.pop(), { recursive: true, force: true }); });
function scratch() {
  const tmp = fs.mkdtempSync(path.join(here, '.t2362pr-tmp-')); made.push(tmp);
  const root = path.join(tmp, 'root'); const outside = path.join(tmp, 'outside');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  return { tmp, root, outside };
}
const TREE = { assertWorktree: (d) => d, env: { PSModulePath: '' } };

test('changedRangesOf: the NEW-side ranges of a -U0 diff, merged when adjacent or overlapping; a pure deletion gives none', () => {
  const diff = ['@@ -1,0 +5,3 @@', '+a', '@@ -10 +8 @@', '+b', '@@ -12,2 +9,2 @@', '+c', '@@ -20,2 +0,0 @@', '-d', '@@ -30 +40,2 @@', '+e'].join('\n');
  assert.deepEqual(changedRangesOf(diff), [{ startLine: 5, endLine: 10 }, { startLine: 40, endLine: 41 }]);
  assert.deepEqual(changedRangesOf(''), []);
  assert.deepEqual(changedRangesOf('@@ -3,4 +2,0 @@\n-x'), []);
  assert.deepEqual(packetsFor('src/a.mjs', [{ startLine: 5, endLine: 10 }], 'node --test'), [{ id: 'pr-diff:src/a.mjs:5-10', file: 'src/a.mjs', startLine: 5, endLine: 10, testCommand: 'node --test' }]);
});

function harness({ files, diffs, results }) {
  const gitCalls = []; const packets = [];
  const git = (root, args) => {
    gitCalls.push(args.join(' '));
    if (args[0] === 'diff' && args.includes('--name-only')) return `${files.join('\n')}\n`;
    if (args[0] === 'diff') return diffs[args.at(-1)] ?? '';
    throw new Error(`unexpected git ${args}`);
  };
  const mutate = async (packet) => { packets.push(packet); return results.shift() ?? { pass: true, unknown: false, line: 'PASS mutation=5/5', detail: [] }; };
  return { git, mutate, gitCalls, packets };
}

test('mutatePrDiff: one packet per changed range of each TS/JS or PowerShell file; other files are listed as not mutated; the code is 0 when every range passes', async () => {
  const s = scratch();
  const h = harness({ files: ['a.mjs', 'docs.md', 'b.ps1', 'c.mjs'], diffs: { 'a.mjs': '@@ -1 +3,2 @@\n', 'b.ps1': '@@ -1 +1 @@\n@@ -9 +20,4 @@\n', 'c.mjs': '' }, results: [] });
  const out = [];
  const r = await mutatePrDiff({ repoRoot: s.root, base: 'origin/main', testCommand: 'node --test', git: h.git, mutate: h.mutate, safeWrite: TREE, log: (l) => out.push(l) });
  assert.equal(r.code, 0);
  assert.deepEqual(h.packets.map((p) => p.id), ['pr-diff:a.mjs:3-4', 'pr-diff:b.ps1:1-1', 'pr-diff:b.ps1:20-23']);
  assert.match(r.lines.join('\n'), /SKIP docs\.md: not TS\/JS or PowerShell/); assert.match(r.lines.join('\n'), /SKIP c\.mjs: no added or changed lines/);
  assert.ok(h.gitCalls.some((c) => c === 'diff --name-only --diff-filter=AM origin/main...HEAD'), 'the changed files come from base...HEAD, added and modified only');
  assert.ok(out.length >= 3, 'every line is logged');
});

test('mutatePrDiff: files given by the caller are used instead of asking git; an UNDEFENDED range gives 1, a timed-out one 2 (1 wins), and nothing to mutate gives 2', async () => {
  const s = scratch();
  const run = async (files, results) => { const h = harness({ files: ['ignored.mjs'], diffs: { 'a.mjs': '@@ -1 +1 @@\n', 'b.mjs': '@@ -1 +1 @@\n' }, results }); const r = await mutatePrDiff({ repoRoot: s.root, base: 'main', testCommand: 't', files, git: h.git, mutate: h.mutate, safeWrite: TREE }); return { r, h }; };
  const a = await run(['a.mjs', 'b.mjs'], [{ pass: true, unknown: false, line: 'PASS', detail: [] }, { pass: false, unknown: false, line: 'FAIL mutation=1/5', detail: ['SURVIVED #3'] }]);
  assert.equal(a.r.code, 1); assert.ok(!a.h.gitCalls.some((c) => c.includes('--name-only')), 'no git file listing when files are given'); assert.match(a.r.lines.join('\n'), /SURVIVED #3/);
  assert.equal((await run(['a.mjs'], [{ pass: false, unknown: true, line: 'UNKNOWN mutation=timeout', detail: [] }])).r.code, 2);
  assert.equal((await run(['a.mjs', 'b.mjs'], [{ pass: false, unknown: true, line: 'UNKNOWN', detail: [] }, { pass: false, unknown: false, line: 'FAIL', detail: [] }])).r.code, 1);
  assert.equal((await run(['notes.md'], [])).r.code, 2);
});

test('mutatePrDiff REFUSES THE WHOLE RUN before any test runs when ANY file is outside the worktree, under a PSModulePath entry, or in node_modules; later files are not reached', async () => {
  const s = scratch();
  fs.writeFileSync(path.join(s.root, 'good.mjs'), 'x\n'); fs.writeFileSync(path.join(s.outside, 'out.mjs'), 'outside\n');
  const mods = path.join(s.root, 'Modules', 'Pester'); fs.mkdirSync(mods, { recursive: true }); fs.writeFileSync(path.join(mods, 'Pester.ps1'), 'module\n');
  fs.mkdirSync(path.join(s.root, 'node_modules', 'p'), { recursive: true }); fs.writeFileSync(path.join(s.root, 'node_modules', 'p', 'i.mjs'), 'dep\n');
  const cases = [
    [[ 'good.mjs', '../outside/out.mjs' ], TREE, /outside the worktree/],
    [[ 'good.mjs', path.join(s.root, 'Modules', 'Pester', 'Pester.ps1') ], { ...TREE, env: { PSModulePath: path.join(s.root, 'Modules') } }, /PowerShell module path entry/],
    [[ 'node_modules/p/i.mjs', 'good.mjs' ], TREE, /node_modules/],
  ];
  for (const [files, safeWrite, re] of cases) {
    const h = harness({ files: [], diffs: { 'good.mjs': '@@ -1 +1 @@\n' }, results: [] });
    await assert.rejects(mutatePrDiff({ repoRoot: s.root, base: 'main', testCommand: 't', files, git: h.git, mutate: h.mutate, safeWrite }), (e) => e.actionable === true && /Nothing was written/.test(e.message) && re.test(e.message));
    assert.equal(h.packets.length, 0, 'no mutation ran'); assert.deepEqual(h.gitCalls, [], 'not even the diffs were read');
  }
  assert.equal(fs.readFileSync(path.join(s.outside, 'out.mjs'), 'utf8'), 'outside\n'); assert.equal(fs.readFileSync(path.join(mods, 'Pester.ps1'), 'utf8'), 'module\n');
});

test('mutatePrDiff refuses a bad --base (an option, a space, an empty value) and a missing --test, and the linked-worktree guard\'s refusal propagates', async () => {
  const s = scratch();
  const h = harness({ files: [], diffs: {}, results: [] });
  for (const base of ['--upload-pack=evil', '-x', 'a b', '', null, 'a;rm -rf']) {
    await assert.rejects(mutatePrDiff({ repoRoot: s.root, base, testCommand: 't', git: h.git, mutate: h.mutate, safeWrite: TREE }), /is not a ref name/, String(base));
  }
  await assert.rejects(mutatePrDiff({ repoRoot: s.root, base: 'main', testCommand: '', git: h.git, mutate: h.mutate, safeWrite: TREE }), /--test .* is required/);
  const refusing = { assertWorktree: () => { throw Object.assign(new Error('Goal: x\nProblem: MAIN working tree'), { actionable: true }); } };
  await assert.rejects(mutatePrDiff({ repoRoot: s.root, base: 'main', testCommand: 't', git: h.git, mutate: h.mutate, safeWrite: refusing }), /MAIN working tree/);
  assert.deepEqual(h.gitCalls, []);
  await assert.rejects(mutatePrDiff({ repoRoot: s.root, base: 'nope', testCommand: 't', safeWrite: TREE, mutate: h.mutate, git: () => { throw Object.assign(new Error('Goal: Read the PR diff\nProblem: git diff failed'), { actionable: true }); } }), /git diff failed/);
});

test('parseArgs and main: bad arguments exit 3; a refusal is printed as REFUSED and exits 3; a clean run returns the aggregate code', async () => {
  assert.deepEqual(parseArgs(['--base', 'origin/main', '--test', 'node --test', '--files', 'a.mjs, b.ps1', '--timeout-min', '5']).o, { base: 'origin/main', test: 'node --test', repo: null, files: ['a.mjs', 'b.ps1'], timeoutMin: 5, mutationCapMin: null });
  assert.match(parseArgs(['--nope']).bad.join(), /unknown argument/); assert.match(parseArgs(['--timeout-min', '0']).bad.join(), /positive/);
  assert.equal(await main(['--nope']), 3);
  const s = scratch();
  const h = harness({ files: [], diffs: { 'a.mjs': '@@ -1 +1 @@\n' }, results: [] });
  assert.equal(await main(['--base', 'main', '--test', 't', '--repo', s.root, '--files', 'a.mjs'], { git: h.git, mutate: h.mutate, safeWrite: TREE, log: () => {} }), 0);
  assert.equal(await main(['--base', '--bad', '--test', 't', '--repo', s.root], { git: h.git, mutate: h.mutate, safeWrite: TREE, log: () => {} }), 3);
});

test('t/2374: the git-listed files leave out the PR\'s own test files (and say so); a test file named in --files is still mutated', async () => {
  const s = scratch();
  const diffs = { 'a.mjs': '@@ -1 +1 @@\n', 'a.test.mjs': '@@ -1 +1 @@\n', 'b.Tests.ps1': '@@ -1 +1 @@\n', 'c.spec.ts': '@@ -1 +1 @@\n' };
  const h = harness({ files: ['a.mjs', 'a.test.mjs', 'b.Tests.ps1', 'c.spec.ts'], diffs, results: [] });
  const r = await mutatePrDiff({ repoRoot: s.root, base: 'main', testCommand: 't', git: h.git, mutate: h.mutate, safeWrite: { assertWorktree: () => s.root } });
  assert.deepEqual([...new Set(h.packets.map((p) => p.file))], ['a.mjs'], 'only the source file is mutated');
  const text = r.lines.join('\n');
  for (const t of ['a.test.mjs', 'b.Tests.ps1', 'c.spec.ts']) assert.match(text, new RegExp(`SKIP ${t.replace(/\./g, '\\.')}: a test file is not mutated by default`));
  const named = harness({ files: ['ignored.mjs'], diffs, results: [] });
  await mutatePrDiff({ repoRoot: s.root, base: 'main', testCommand: 't', files: ['a.test.mjs'], git: named.git, mutate: named.mutate, safeWrite: { assertWorktree: () => s.root } });
  assert.deepEqual(named.packets.map((p) => p.file), ['a.test.mjs'], 'a test file named in --files is mutated');
});
