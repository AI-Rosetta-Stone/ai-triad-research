// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1069: verify.mjs over fixture files in a temp folder. The test and lint commands are small stub scripts (node), so nothing here runs
// Vitest, ESLint-as-linter or Pester. The TS measure needs taxonomy-editor's node_modules (set REFACTOR_TOOLS_ROOT to a tree that has
// them); those tests skip loudly without it.
// Run: node --test operations/devops/refactorer/verify.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { diffStringLiterals, measureTs } from './measure.mjs';
import { defaultMaxCommandChars, eslintConfigDrift, findFunction, nearestEslintPackage, existsAtHead, parseHunks, lintCommandFor, main, newOverLimit, parseArgs, parseTestCounts, readPacket, runShell, verifyPacket } from './verify.mjs';

const HERE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOOLS_ROOT = process.env.REFACTOR_TOOLS_ROOT ? path.resolve(process.env.REFACTOR_TOOLS_ROOT) : HERE_ROOT;
let HAS_ESLINT = true;
try { createRequire(path.join(TOOLS_ROOT, 'taxonomy-editor', 'package.json')).resolve('typescript-eslint'); } catch { HAS_ESLINT = false; }
const needEslint = { skip: !HAS_ESLINT && 'taxonomy-editor/node_modules is not installed (set REFACTOR_TOOLS_ROOT or pnpm install --filter taxonomy-editor)' };

const tsFn = (name, cc) => `export function ${name}(x: number): number {\n  let r = 0;\n${Array.from({ length: cc - 1 }, (_, i) => `  if (x === ${i}) { r += ${i}; }`).join('\n')}\n  return r;\n}\n`;

function scratch() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't1069-'));
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
  // Stub "test runner": prints what its first argument names, exits as told.
  put('stub.mjs', `const [mode] = process.argv.slice(2);
const out = {
  pass: ['RUN  v3', ' Test Files  1 passed (1)', '      Tests  7 passed (7)'],
  fail: ['FAIL  x.test.ts > a', 'AssertionError: expected 1 to be 2', ' Test Files  1 failed (1)', '      Tests  2 failed | 5 passed (7)'],
  zero: ['No test files found, exiting with code 0'],
  nofiles: ['No test files found, exiting with code 1'],
  pester: ['Tests Passed: 4, Failed: 0, Skipped: 0'],
  pesterfail: ['[-] it does a thing', 'Tests Passed: 3, Failed: 2, Skipped: 0'],
  crash: ['TypeError: cannot read properties of undefined'],
  lines: Array.from({ length: 60 }, (_, i) => 'noise line ' + i).concat(['      Tests  1 failed | 0 passed (1)']),
}[mode] ?? [];
console.log(out.join('\\n'));
process.exit({ pass: 0, zero: 0, pester: 0, fail: 1, nofiles: 1, pesterfail: 1, crash: 1, lines: 1 }[mode] ?? 0);
`);
  put('hang.mjs', 'setTimeout(() => {}, 60000);\n');
  return { r, put, done: () => fs.rmSync(r, { recursive: true, force: true }) };
}

const packet = (over = {}) => ({
  id: 'abc123abc123', file: 'taxonomy-editor/src/a.ts', function: 'big', startLine: 1, endLine: 30, cc: 20, targetCc: 10,
  testCommand: 'node stub.mjs pass', characterizationTest: null, ticket: 't/1032', issue: 1,
  fileBaseline: [{ function: 'big', startLine: 1, cc: 20 }], ...over,
});
const LINT_OK = 'node -e "process.exit(0)"';
const LINT_BAD = 'node -e "console.log(\'  1:1  error  no-undef  x is not defined\'); process.exit(1)"';
// checkStrings: false here: these scratch folders are not git repos (the string-literal check has its own tests, in a git fixture).
const V = (r, p, o = {}) => verifyPacket(p, { repoRoot: r, lint: LINT_OK, measureOpts: { toolsRoot: TOOLS_ROOT }, checkStrings: false, checkScope: false, ...o });

test('parseTestCounts: Vitest and Pester summaries; nothing recognisable is null', () => {
  assert.deepEqual(parseTestCounts('      Tests  7 passed (7)'), { passed: 7, failed: 0 });
  assert.deepEqual(parseTestCounts('\x1b[2m      Tests \x1b[22m \x1b[31m2 failed\x1b[39m | 5 passed (7)'), { passed: 5, failed: 2 });
  assert.deepEqual(parseTestCounts('Tests Passed: 3, Failed: 2, Skipped: 0'), { passed: 3, failed: 2 });
  assert.equal(parseTestCounts('No test files found'), null);
  assert.equal(parseTestCounts(''), null);
});

// ---- t/1153: the function is found by QUALIFIED name; an ambiguous name is an error, never a pick ----
const ifsN = (n) => Array.from({ length: n }, (_, i) => `    if (x === ${i}) { r += ${i}; }`).join('\n');
const TWO_GETS = `export class Big {\n  get(x: number): number {\n    let r = 0;\n${ifsN(8)}\n    return r;\n  }\n}\nexport class Tiny {\n  get(): number {\n    return 1;\n  }\n}\n`;

test('t/1153: a packet test command that fails once and passes on the single retry is ok with a WARN; one that fails twice stays failed; lint is run once', needEslint, async () => {
  const { r, put, done } = scratch();
  const warns = [];
  const origWarn = console.warn; console.warn = (...a) => warns.push(a.join(' '));
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 7));
    const failOut = { status: 1, out: '      Tests  1 failed | 6 passed (7)', timedOut: false, spawnError: null };
    const passOut = { status: 0, out: '      Tests  7 passed (7)', timedOut: false, spawnError: null };
    let testRuns = 0;
    const clean = await V(r, packet(), { run: () => passOut });
    assert.equal(clean.line, 'PASS cc=7/10 tests=ok lint=ok', 'pass first time: plain ok');
    assert.deepEqual(clean.detail, []);
    assert.equal(warns.length, 0);
    const flaky = await V(r, packet(), { run: (cmd) => (cmd === LINT_OK ? passOut : (++testRuns === 1 ? { ...failOut, out: ['noise 1', 'noise 2', 'noise 3', 'FAIL x.test.ts > a', 'AssertionError: expected 1 to be 2', '      Tests  1 failed | 6 passed (7)'].join(String.fromCharCode(10)) } : passOut)) });
    assert.equal(flaky.line, 'PASS cc=7/10 tests=ok-after-retry lint=ok', 'the marker is in the first line');
    assert.equal(flaky.pass, true);
    assert.ok(flaky.detail.some((l) => /failed \(exit 1\) on the first run and passed on the single retry/.test(l)), flaky.detail.join('|'));
    assert.ok(flaky.detail.some((l) => /AssertionError: expected 1 to be 2/.test(l)), 'the first failures last lines are kept');
    assert.ok(flaky.detail.length <= 6, 'at most 5 lines of the first failure');
    assert.equal(testRuns, 2, 'one retry');
    assert.ok(warns.some((w) => /failed \(exit 1\) once and passed on the single retry/.test(w)), warns.join('|'));
    warns.length = 0; testRuns = 0;
    const broken = await V(r, packet(), { run: (cmd) => (cmd === LINT_OK ? passOut : (testRuns++, failOut)) });
    assert.equal(broken.pass, false); assert.match(broken.line, /tests=1 failed/);
    assert.equal(testRuns, 2, 'never more than one retry');
    assert.ok(warns.some((w) => /single retry did not pass either/.test(w)));
    testRuns = 0;
    const none = await V(r, packet(), { run: (cmd) => (cmd === LINT_OK ? passOut : (testRuns++, { status: 1, out: 'No test files found', timedOut: false, spawnError: null })) });
    assert.match(none.line, /tests=none/); assert.equal(testRuns, 1, 'a missing test file is not retried');
  } finally { console.warn = origWarn; done(); }
});

test('t/1153 findFunction: qname picks the target among same-named functions; legacy (no qname) ambiguity is an ActionableError, not a guess', () => {
  const m = [
    { function: 'get', qname: 'Big.get', startLine: 2, endLine: 14, cc: 9 },
    { function: 'get', qname: 'Tiny.get', startLine: 16, endLine: 18, cc: 1 },
  ];
  assert.equal(findFunction(m, { function: 'get', qname: 'Big.get', startLine: 40 }).cc, 9, 'qname beats nearest line');
  assert.equal(findFunction(m, { function: 'get', qname: 'Tiny.get', startLine: 2 }).cc, 1);
  assert.equal(findFunction(m, { function: 'get', startLine: 16 }).cc, 1, 'no qname: an exact start-line match still identifies it');
  assert.throws(() => findFunction(m, { function: 'get', startLine: 40 }), /Goal: Find get[\s\S]*2 functions fit the name 'get'[\s\S]*does not pick one[\s\S]*Next Steps/);
  // Two anonymous functions starting on the SAME line (a callback and the one it wraps): the packet's end line picks the target; without one it is ambiguous.
  const same = [{ function: '<anonymous@7>', startLine: 7, endLine: 9, cc: 1 }, { function: '<anonymous@7>', startLine: 7, endLine: 40, cc: 8 }];
  assert.equal(findFunction(same, { function: '<anonymous@7>', startLine: 7, endLine: 40 }).cc, 8);
  assert.equal(findFunction(same, { function: '<anonymous@7>', startLine: 7, endLine: 9 }).cc, 1);
  assert.throws(() => findFunction(same, { function: '<anonymous@7>', startLine: 7 }), /2 functions fit/);
  assert.throws(() => findFunction(same, { function: '<anonymous@7>', startLine: 7, endLine: 20 }), /2 functions fit/);
  const dup = [{ function: 'h', qname: 'h', startLine: 1, cc: 5 }, { function: 'h', qname: 'h', startLine: 9, cc: 1 }];
  assert.throws(() => findFunction(dup, { function: 'h', qname: 'h', startLine: 50 }), /2 functions fit/, 'identical qnames are ambiguous too');
  assert.equal(findFunction(m, { function: 'gone', startLine: 1 }), null);
});

test('t/1153: two classes with a method of the same short name in one file: verify reports the TARGET\'s CC (red arm: the old nearest-line pick read the other one)', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', TWO_GETS);
    const m = await measureTs(r, 'taxonomy-editor/src/a.ts', { toolsRoot: TOOLS_ROOT });
    const big = m.find((f) => f.qname === 'Big.get');
    const tiny = m.find((f) => f.qname === 'Tiny.get');
    assert.ok(big && tiny, JSON.stringify(m));
    assert.equal(tiny.cc, 1);
    assert.ok(big.cc >= 9, `Big.get cc ${big.cc}`);
    // The packet points at Big.get, but its recorded line is stale (as after a refactor): the OLD code took the nearest line, i.e. Tiny.get (cc 1).
    const pkt = packet({ function: 'get', qname: 'Big.get', startLine: tiny.startLine, endLine: tiny.endLine, cc: big.cc, targetCc: 20, fileBaseline: [] });
    const res = await V(r, pkt);
    assert.match(res.line, new RegExp(`^PASS cc=${big.cc}/20`), `the target's cc, not 1: ${res.line}`);
    // A packet without a qname and a stale line is ambiguous: an error, not a cc=1 pass.
    const legacy = { ...pkt }; delete legacy.qname; legacy.startLine = 1;
    await assert.rejects(V(r, legacy), /2 functions fit the name 'get'/);
  } finally { done(); }
});


test('lintCommandFor: ESLint from taxonomy-editor for TS (path relative to it), the syntax check for PowerShell', () => {
  assert.equal(lintCommandFor('taxonomy-editor/src/server/a.ts', null), 'cd taxonomy-editor && pnpm exec eslint --no-warn-ignored src/server/a.ts');
  assert.match(lintCommandFor('scripts/x/A.ps1', '/tmp/l.txt'), /Test-PowerShellSyntax\.ps1 -PathsFile "\/tmp\/l\.txt"/);
  assert.equal(lintCommandFor('README.md', null), null);
});

// ---- t/1656: a TS file is linted from its NEAREST package with an eslint.config.* (the complexity baseline path is relative to the package's cwd) ----
const REAL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
test('t/1656: lib, poviewer, summary-viewer, workflow-app and taxonomy-editor files each route to their own package, path relative to it (read from the real repo)', () => {
  const none = () => { throw new Error('no WARN expected'); };
  for (const [file, pkg, rel] of [
    ['summary-viewer/src/renderer/store/useStore.ts', 'summary-viewer', 'src/renderer/store/useStore.ts'],
    ['lib/debate/x.ts', 'lib', 'debate/x.ts'],
    ['poviewer/src/a.ts', 'poviewer', 'src/a.ts'],
    ['workflow-app/src/b.ts', 'workflow-app', 'src/b.ts'],
    ['taxonomy-editor/src/server/a.ts', 'taxonomy-editor', 'src/server/a.ts'],
  ]) assert.equal(lintCommandFor(file, null, REAL_ROOT, none), `cd ${pkg} && pnpm exec eslint --no-warn-ignored ${rel}`, file);
});

test('t/1656: nearest ancestor wins (nested config), the repo root itself is never a package, none = the taxonomy-editor route with a WARN naming the file; no repoRoot = the old route, silent', () => {
  const { r, put, done } = scratch();
  try {
    const onTree = (root, rel) => fs.existsSync(path.join(root, rel));
    put('a/eslint.config.mjs', ''); put('a/b/eslint.config.js', ''); put('a/b/c/d.ts', ''); put('a/x/y.ts', ''); put('eslint.config.mjs', ''); put('top/z.ts', '');
    assert.equal(nearestEslintPackage(r, 'a/b/c/d.ts', onTree), 'a/b', 'the nearest, not the farthest');
    assert.equal(nearestEslintPackage(r, 'a/x/y.ts', onTree), 'a');
    assert.equal(nearestEslintPackage(r, 'top/z.ts', onTree), null, 'a config at the repo root does not count');
    assert.equal(nearestEslintPackage(r, 'z.ts', onTree), null);
    for (const n of ['eslint.config.mjs', 'eslint.config.js', 'eslint.config.cjs', 'eslint.config.ts']) { put(`q-${n}/${n}`, ''); assert.equal(nearestEslintPackage(r, `q-${n}/k/m.ts`, onTree), `q-${n}`, n); }
    assert.equal(lintCommandFor('a/b/c/d.ts', null, r, () => { throw new Error('no WARN'); }, onTree), 'cd a/b && pnpm exec eslint --no-warn-ignored c/d.ts');
    const warns = [];
    assert.equal(lintCommandFor('top/z.ts', null, r, (m) => warns.push(m), onTree), 'cd taxonomy-editor && pnpm exec eslint --no-warn-ignored ../top/z.ts');
    assert.equal(warns.length, 1); assert.match(warns[0], /^WARN: .*top\/z\.ts.*no folder with an eslint\.config/);
    const quiet = [];
    assert.equal(lintCommandFor('top/z.ts', null, null, (m) => quiet.push(m)), 'cd taxonomy-editor && pnpm exec eslint --no-warn-ignored ../top/z.ts');
    assert.deepEqual(quiet, []);
  } finally { done(); }
});

const git = (r, ...a) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { stdio: 'pipe' });
/** A scratch repo with the files committed at HEAD (the router discovers configs there, not on the worktree). */
function gitScratch(files) {
  const sc = scratch();
  for (const [rel, text] of Object.entries(files)) sc.put(rel, text);
  git(sc.r, 'init', '-q'); git(sc.r, 'add', '-A'); git(sc.r, 'commit', '-q', '-m', 'x');
  return sc;
}
const RUN_OK = (cmds) => async (cmd, o) => { cmds.push(cmd); return runShell(cmd.startsWith('cd ') ? 'node -e "process.exit(0)"' : cmd, o); };

test('t/1656: verifyPacket hands its repoRoot to the router: a summary-viewer packet is linted from summary-viewer', needEslint, async () => {
  const { r, done } = gitScratch({ 'summary-viewer/eslint.config.mjs': 'export default [];\n', 'summary-viewer/src/a.ts': tsFn('big', 7), 'stub.mjs': 'console.log("      Tests  7 passed (7)");' });
  try {
    const cmds = [];
    const res = await V(r, packet({ file: 'summary-viewer/src/a.ts', testCommand: 'node stub.mjs' }), { lint: null, run: RUN_OK(cmds) });
    assert.ok(cmds.includes('cd summary-viewer && pnpm exec eslint --no-warn-ignored src/a.ts'), cmds.join(' | '));
    assert.equal(res.line, 'PASS cc=7/10 tests=ok lint=ok');
  } finally { done(); }
});

test('t/1656 (Security p/275#21): the config is discovered at HEAD: a permissive config ADDED on the worktree in a nearer folder neither routes the lint nor passes it; a changed config at HEAD fails the lint line', needEslint, async () => {
  const { r, put, done } = gitScratch({ 'pkg/eslint.config.mjs': 'export default [];\n', 'pkg/sub/a.ts': tsFn('big', 7), 'stub.mjs': 'console.log("      Tests  7 passed (7)");' });
  try {
    assert.equal(existsAtHead(r, 'pkg/eslint.config.mjs'), true);
    assert.equal(existsAtHead(r, 'pkg/sub/eslint.config.mjs'), false);
    put('pkg/sub/eslint.config.mjs', 'export default [{ rules: {} }];\n');   // the model adds a nearer config
    assert.equal(nearestEslintPackage(r, 'pkg/sub/a.ts'), 'pkg', 'discovered at HEAD, so the new nearer config is ignored');
    const cmds = [];
    const added = await V(r, packet({ file: 'pkg/sub/a.ts', testCommand: 'node stub.mjs' }), { lint: null, run: RUN_OK(cmds) });
    assert.ok(cmds.includes('cd pkg && pnpm exec eslint --no-warn-ignored sub/a.ts'), cmds.join(' | '));
    assert.equal(added.line, 'PASS cc=7/10 tests=ok lint=ok', 'an untracked new config does not change what runs; the committed one does');
    put('pkg/eslint.config.mjs', 'export default [{ rules: { x: 0 } }];\n');   // the model edits the committed config
    assert.deepEqual(eslintConfigDrift(r, 'pkg'), ['pkg/eslint.config.mjs']);
    const cmds2 = [];
    const changed = await V(r, packet({ file: 'pkg/sub/a.ts', testCommand: 'node stub.mjs' }), { lint: null, run: RUN_OK(cmds2) });
    assert.match(changed.line, /lint=failed/);
    assert.deepEqual(cmds2.filter((c) => /eslint/.test(c)), [], 'the lint is not even run under a changed config');
    assert.match(changed.detail.join('\n'), /differs from HEAD \(pkg\/eslint\.config\.mjs\)/);
    put('pkg/eslint.config.mjs', 'export default [];\r\n');   // CRLF on the worktree is not a change
    assert.deepEqual(eslintConfigDrift(r, 'pkg'), []);
    fs.rmSync(path.join(r, 'pkg/eslint.config.mjs'));   // a deleted config is a change too
    assert.deepEqual(eslintConfigDrift(r, 'pkg'), ['pkg/eslint.config.mjs']);
    put('pkg/eslint.config.mjs', 'export default [];\n');   // restored
    assert.deepEqual(eslintConfigDrift(r, 'pkg'), []);
    put('pkg/eslint.config.cjs', 'module.exports = [];\n');   // a second config name added next to the committed one is a change too
    assert.deepEqual(eslintConfigDrift(r, 'pkg'), ['pkg/eslint.config.cjs']);
  } finally { done(); }
});

test('t/1656 (Security p/275#21): a packet file path with a shell metacharacter is refused before any command is built', () => {
  for (const bad of ['taxonomy-editor/src/a b.ts', 'taxonomy-editor/src/a;rm.ts', 'taxonomy-editor/src/$(x).ts', 'taxonomy-editor/src/a&b.ts', 'taxonomy-editor/src/a`b.ts']) {
    assert.throws(() => lintCommandFor(bad, null, null, () => {}), /outside A-Za-z0-9\._\/-/, bad);
  }
  assert.match(lintCommandFor('taxonomy-editor/src/a-b_c.d/e.ts', null, null, () => {}), /^cd taxonomy-editor && /);
});

test('PASS: cc at the target, tests ran and passed, lint clean -> one PASS line and no detail', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', `${tsFn('big', 7)}${tsFn('other', 3)}`);
    const res = await V(r, packet());
    assert.equal(res.line, 'PASS cc=7/10 tests=ok lint=ok');
    assert.equal(res.pass, true);
    assert.deepEqual(res.detail, []);
    const exactly = await V(r, packet({ targetCc: 7 }));
    assert.equal(exactly.pass, true, 'cc exactly at the target passes');
  } finally { done(); }
});

test('FAIL: cc still over the target is reported with the numbers, even when tests and lint pass', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 13));
    const res = await V(r, packet());
    assert.equal(res.line, 'FAIL cc=13/10 tests=ok lint=ok');
    assert.equal(res.pass, false);
    assert.match(res.detail[0], /big is at cc 13, the target is 10 or less/);
  } finally { done(); }
});

test('FAIL: failing tests are counted and their output is shown; lint failures are shown too', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 7));
    const t = await V(r, packet({ testCommand: 'node stub.mjs fail' }));
    assert.equal(t.line, 'FAIL cc=7/10 tests=2 failed lint=ok');
    assert.ok(t.detail.some((l) => /AssertionError/.test(l)));
    const l = await V(r, packet(), { lint: LINT_BAD });
    assert.equal(l.line, 'FAIL cc=7/10 tests=ok lint=failed');
    assert.ok(l.detail.some((x) => /no-undef/.test(x)));
    const pester = await V(r, packet({ testCommand: 'node stub.mjs pesterfail' }));
    assert.equal(pester.line, 'FAIL cc=7/10 tests=2 failed lint=ok');
    const pesterOk = await V(r, packet({ testCommand: 'node stub.mjs pester' }));
    assert.equal(pesterOk.pass, true);
    const crash = await V(r, packet({ testCommand: 'node stub.mjs crash' }));
    assert.match(crash.line, /^FAIL cc=7\/10 tests=error \(exit 1\) lint=ok$/);
  } finally { done(); }
});

test('FAIL function not found: never a pass; it says what the file has now', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', `${tsFn('renamedBig', 5)}${tsFn('helper', 2)}`);
    const res = await V(r, packet());
    assert.equal(res.line, 'FAIL function not found: big in taxonomy-editor/src/a.ts');
    assert.equal(res.pass, false);
    assert.ok(res.detail.some((l) => /renamedBig \(cc 5/.test(l)) && res.detail.some((l) => /helper \(cc 2/.test(l)));
  } finally { done(); }
});

test('no covering test: exit 0 with zero tests run is tests=none and FAIL; so is a characterization test that was never written', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 7));
    const zero = await V(r, packet({ testCommand: 'node stub.mjs zero' }));
    assert.equal(zero.line, 'FAIL cc=7/10 tests=none lint=ok');
    const nofiles = await V(r, packet({ testCommand: 'node stub.mjs nofiles' }));
    assert.equal(nofiles.line, 'FAIL cc=7/10 tests=none lint=ok');
    const ct = { path: 'taxonomy-editor/src/a.characterization.test.ts', note: 'write first' };
    const missing = await V(r, packet({ characterizationTest: ct }));
    assert.equal(missing.line, 'FAIL cc=7/10 tests=none lint=ok');
    assert.ok(missing.detail.some((l) => /characterization test .* was not written/.test(l)));
    // t/1078 item 3: a file that exists but imports nothing of the packet's file characterizes nothing.
    put(ct.path, 'it("x", () => {});\n');
    const importsNothing = await V(r, packet({ characterizationTest: ct }));
    assert.equal(importsNothing.line, 'FAIL cc=7/10 tests=none lint=ok');
    assert.ok(importsNothing.detail.some((l) => /does not import taxonomy-editor\/src\/a\.ts/.test(l)));
    put(ct.path, 'import { big } from "./a";\nit("x", () => { big(1); });\n');
    const written = await V(r, packet({ characterizationTest: ct }));
    assert.equal(written.pass, true, 'the test file exists and ran: ok');
    const writtenButZero = await V(r, packet({ characterizationTest: ct, testCommand: 'node stub.mjs zero' }));
    assert.equal(writtenButZero.pass, false, 'a characterization file that ran nothing is still none');
  } finally { done(); }
});

test('t/1081 --baseline: judges ONLY tests and lint on untouched code (cc and fileBaseline are not looked at); a not-yet-written characterization test is exempt from the tests part', async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', 'export const x = 1;\n'); // no function at all: a cc check would say "function not found"
    const B = (p, o = {}) => verifyPacket(p, { repoRoot: r, lint: LINT_OK, baseline: true, ...o });
    const ok = await B(packet({ fileBaseline: undefined }));
    assert.equal(ok.line, 'PASS baseline tests=ok lint=ok', 'no measure, no cc, no fileBaseline needed');
    assert.equal(ok.pass, true);
    const failing = await B(packet({ testCommand: 'node stub.mjs fail' }));
    assert.equal(failing.pass, false);
    assert.match(failing.line, /^FAIL baseline tests=2 failed lint=ok$/);
    const lintBad = await B(packet(), { lint: LINT_BAD });
    assert.match(lintBad.line, /^FAIL baseline tests=ok lint=failed$/);
    const ct = { path: 'taxonomy-editor/src/a.characterization.test.ts', note: 'write first' };
    const exempt = await B(packet({ characterizationTest: ct, testCommand: 'node stub.mjs fail' }));
    assert.equal(exempt.line, 'PASS baseline tests=skipped lint=ok', 'the missing characterization test is the model\'s first job');
    const exemptLint = await B(packet({ characterizationTest: ct }), { lint: LINT_BAD });
    assert.match(exemptLint.line, /^FAIL baseline tests=skipped lint=failed$/, 'but the lint baseline still applies');
    // The CLI flag reaches it, and the normal mode is unchanged.
    assert.equal(parseArgs(['p.json', '--baseline']).baseline, true);
    assert.equal(parseArgs(['p.json']).baseline, false);
    if (!HAS_ESLINT) return;
    const normal = await V(r, packet({ fileBaseline: [] }));
    assert.match(normal.line, /^FAIL function not found/, 'without --baseline the cc path still runs');
  } finally { done(); }
});

test('t/1111: comments=ok|missing: every comment line of the original function must survive (git fixture)', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    const git = (...a) => execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
    const ifs = Array.from({ length: 6 }, (_, i) => '  if (x === ' + i + ') { r += ' + i + '; }').join('\n');
    const C1 = '  // keep the zero case first: callers rely on it\n';
    const C2 = '  /* the loop bound is\n   * inclusive on purpose */\n';
    const head = 'export function big(x: number): number {\n' + C1 + '  let r = 0;\n' + ifs + '\n' + C2 + '  return r;\n}\n';
    git('init', '-q'); put('taxonomy-editor/src/a.ts', head); git('add', '-A'); git('commit', '-q', '-m', 'base');
    const check = async (text) => { put('taxonomy-editor/src/a.ts', text); return V(r, packet({ testCommand: 'node stub.mjs pass' }), { checkStrings: true }); };
    const same = await check(head);
    assert.match(same.line, /^PASS .* comments=ok/, 'unchanged comments pass');
    const dropped = await check(head.replace(C1, ''));
    assert.equal(dropped.pass, false);
    assert.match(dropped.line, /comments=missing/, 'a refactor that drops a comment fails');
    assert.ok(dropped.detail.some((l) => /keep the zero case first/.test(l)), 'the detail names the comment');
    const droppedBlock = await check(head.replace(C2, ''));
    assert.match(droppedBlock.line, /comments=missing/, 'a dropped block comment fails');
    assert.ok(droppedBlock.detail.some((l) => /inclusive on purpose/.test(l)));
    const reworded = await check(head.replace('callers rely on it', 'callers use it'));
    assert.match(reworded.line, /comments=missing/, 'a reworded comment fails');
    // Moving a comment (inside the function, or above it) passes; adding one passes; the baseline does not check.
    const movedIn = await check(head.replace(C1, '').replace('  return r;', C1 + '  return r;'));
    assert.match(movedIn.line, /comments=ok/, 'moving a comment inside the function passes');
    const movedOut = await check(head.replace(C1, '').replace('export function big', C1.trim() + '\nexport function big'));
    assert.match(movedOut.line, /comments=ok/, 'a comment moved above the function is still in the file');
    const added = await check(head.replace('  return r;', '  // a new note\n  return r;'));
    assert.match(added.line, /comments=ok/);
    const base = await V(r, packet({ fileBaseline: undefined }), { baseline: true, checkStrings: true });
    assert.doesNotMatch(base.line, /comments=/);
  } finally { done(); }
});

test('t/1113: comments=ok|missing also covers the doc comment directly above the function, and the FAIL text says re-wrapped (git fixture)', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    const git = (...a) => execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
    const ifs = Array.from({ length: 6 }, (_, i) => '  if (x === ' + i + ') { r += ' + i + '; }').join('\n');
    const DOC = '/**\n * Sums the thing.\n * Callers rely on the order.\n */\n';
    const body = 'export function big(x: number): number {\n  let r = 0;\n' + ifs + '\n  return r;\n}\n';
    // Two lines above the doc comment, so the function starts at line 6 (HEAD's startLine), after a trailing-comment line that is NOT a doc comment.
    const head = 'const a = 1; // trailing note, not a doc comment\n' + DOC + body;
    const pkt = packet({ startLine: 6, endLine: 13, testCommand: 'node stub.mjs pass' });
    git('init', '-q'); put('taxonomy-editor/src/a.ts', head); git('add', '-A'); git('commit', '-q', '-m', 'base');
    const check = async (text) => { put('taxonomy-editor/src/a.ts', text); return V(r, pkt, { checkStrings: true }); };
    assert.match((await check(head)).line, /comments=ok/, 'unchanged passes');
    const noDoc = await check(head.replace(DOC, ''));
    assert.match(noDoc.line, /comments=missing/, 'a dropped doc comment above the function fails');
    assert.ok(noDoc.detail.some((l) => /Callers rely on the order/.test(l) && /re-wrapped/.test(l)), 'named, and the wording says re-wrapped');
    const rewrapped = await check(head.replace(' * Sums the thing.\n * Callers rely on the order.', ' * Sums the thing. Callers rely\n * on the order.'));
    assert.match(rewrapped.line, /comments=missing/, 'a re-wrapped comment fails');
    const trailing = await check(head.replace('// trailing note, not a doc comment', '// reworded note'));
    assert.match(trailing.line, /comments=ok/, 'a comment trailing code on the line above is not part of the function');
    const movedDoc = await check(head.replace(DOC, '') + DOC);
    assert.match(movedDoc.line, /comments=ok/, 'a doc comment moved elsewhere in the file passes');
  } finally { done(); }
});

const HAS_PWSH = spawnSync(process.env.AITRIAD_PWSH || 'pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0;
test('t/1113: comments=ok|missing for PowerShell packets (# and <# #>, doc comment above) (git fixture)', { skip: !HAS_PWSH && 'pwsh is not on PATH' }, async () => {
  const { r, put, done } = scratch();
  try {
    const git = (...a) => execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
    const C1 = '    # keep the zero case: callers rely on it\n';
    const C2 = '    <# block comment\n       second line #>\n';
    const DOC = '# Doc line above the function\n';
    const head = '$x = "has # in a string"\n' + DOC + 'function Big {\n' + C1 + C2 + '    return 1\n}\n';
    const pkt = { ...packet({ file: 'scripts/x/A.ps1', function: 'Big', startLine: 3, endLine: 7, testCommand: 'node stub.mjs pass' }) };
    const measure = async () => [{ function: 'Big', startLine: 3, endLine: 7, cc: 1 }];
    git('init', '-q'); put('scripts/x/A.ps1', head); git('add', '-A'); git('commit', '-q', '-m', 'base');
    const check = async (text) => { put('scripts/x/A.ps1', text); return V(r, { ...pkt, targetCc: 10, cc: 20, fileBaseline: [{ function: 'Big', startLine: 3, cc: 20 }] }, { checkStrings: true, measure }); };
    assert.match((await check(head)).line, /comments=ok/, 'unchanged passes; a # inside a string is not a comment');
    const dropped = await check(head.replace(C1, ''));
    assert.match(dropped.line, /comments=missing/, 'a dropped # comment fails');
    assert.ok(dropped.detail.some((l) => /keep the zero case/.test(l)));
    const droppedBlock = await check(head.replace(C2, ''));
    assert.match(droppedBlock.line, /comments=missing/, 'a dropped <# #> block fails');
    assert.ok(droppedBlock.detail.some((l) => /second line/.test(l)));
    const noDoc = await check(head.replace(DOC, ''));
    assert.match(noDoc.line, /comments=missing/, 'a dropped doc comment above the function fails');
    const moved = await check(head.replace(C1, '').replace('    return 1', C1 + '    return 1'));
    assert.match(moved.line, /comments=ok/, 'a moved comment passes');
    const base = await V(r, { ...pkt, fileBaseline: undefined }, { baseline: true, checkStrings: true, measure });
    assert.doesNotMatch(base.line, /comments=/);
  } finally { done(); }
});

test('t/1081 change 7: strings=ok|changed compares the multiset of string literals against HEAD (git fixture)', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    const git = (...a) => execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
    const ifs = Array.from({ length: 6 }, (_, i) => '  if (x === ' + i + ') { r += ' + i + '; }').join('\n');
    const src = (body) => 'export function big(x: number): number {\n  let r = 0;\n' + ifs + '\n' + body + '  return r;\n}\n';
    const head = src("  log('processing started');\n  const t = `row ${'x'} done`;\n  void t;\n");
    git('init', '-q'); put('taxonomy-editor/src/a.ts', head); git('add', '-A'); git('commit', '-q', '-m', 'base');
    const check = async (text) => { put('taxonomy-editor/src/a.ts', text); return V(r, packet({ testCommand: 'node stub.mjs pass' }), { checkStrings: true }); };
    const same = await check(head);
    assert.equal(same.line, 'PASS cc=7/10 tests=ok lint=ok strings=ok comments=ok', 'unchanged literals pass');
    const edited = await check(head.replace('processing started', 'processing begun'));
    assert.equal(edited.pass, false);
    assert.match(edited.line, /strings=changed/);
    assert.ok(edited.detail.some((l) => /"processing (begun|started)"/.test(l)), 'the detail names the literal');
    const LOGLINE = "  log('processing started');\n";
    const added = await check(head.replace('  return r;', "  log('a brand new message');\n  return r;"));
    assert.match(added.line, /strings=changed/, 'an added log message fails');
    const dropped = await check(head.replace(LOGLINE, ''));
    assert.match(dropped.line, /strings=changed/, 'a removed literal fails');
    const moved = await check(head.replace(LOGLINE, '  log(MSG);\n').replace('export function big', "const MSG = 'processing started';\nexport function big"));
    const tpl = await check(head.replace('row ${', 'rows ${'));
    assert.match(tpl.line, /strings=changed/, "a template literal's static text counts");
    const split = await check(head.replace("'processing started'", "'processing ' + 'started'"));
    assert.match(split.line, /strings=changed/, 'splitting a literal is a (documented) false FAIL');
    // The baseline does not check it, and a PowerShell packet has no field.
    const base = await V(r, packet({ fileBaseline: undefined }), { baseline: true, checkStrings: true });
    assert.doesNotMatch(base.line, /strings=/);
  } finally { done(); }
});

test('diffStringLiterals (pure): counts differ -> listed, equal -> empty', () => {
  const m = (o) => new Map(Object.entries(o));
  assert.deepEqual(diffStringLiterals(m({ a: 1, b: 2 }), m({ a: 1, b: 2 })), []);
  assert.deepEqual(diffStringLiterals(m({ a: 1 }), m({ a: 2, c: 1 })), [{ text: 'a', before: 1, after: 2 }, { text: 'c', before: 0, after: 1 }]);
});

test('t/1084: a test command line over the shell limit is an actionable error (exit 2 / ERROR), never a FAIL that blames the model; a normal one is unchanged; the baseline uses the same check', async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', 'export const x = 1;\n');
    const long = 'node stub.mjs pass ' + 'x'.repeat(9000);
    const B = (p, o = {}) => verifyPacket(p, { repoRoot: r, lint: LINT_OK, baseline: true, ...o });
    // The limit is injectable so this runs on every platform; a normal command is untouched.
    assert.equal((await B(packet({ fileBaseline: undefined }), { maxCommandChars: 8000 })).line, 'PASS baseline tests=ok lint=ok');
    await assert.rejects(B(packet({ fileBaseline: undefined, testCommand: long }), { maxCommandChars: 8000 }),
      (e) => /Goal: Run the test command of packet abc123abc123/.test(e.message) && /9019 characters, over the 8000/.test(e.message) && /Next Steps/.test(e.message));
    // The cmd.exe bound is the DEFAULT on Windows (and only there, and not when REFACTOR_SH names a shell).
    assert.equal(defaultMaxCommandChars('win32', {}), 8000);
    assert.equal(defaultMaxCommandChars('linux', {}), Infinity);
    assert.equal(defaultMaxCommandChars('win32', { REFACTOR_SH: 'C:/Git/usr/bin/sh.exe' }), Infinity);
    if (process.platform === 'win32') {
      // The real thing on Windows: the default bound applies with no override, in normal and baseline mode.
      await assert.rejects(B(packet({ fileBaseline: undefined, testCommand: long })), /characters, over the 8000/);
    }
  } finally { done(); }
});

test('t/1095 part 2: scope=ok|outside: only the packet function (HEAD lines startLine..endLine) plus top-level insertions may change (git fixture)', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    const git = (...a) => execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
    // HEAD: line 1 import, 2 blank, 3-8 other(), 9 blank, 10 blank, 11-19 big() (the packet function), 20 blank, 21-23 tail().
    const head = [
      "import fs from 'node:fs';", '',
      'export function other(x: number): number {', '  if (x) { return 1; }', '  return 2;', '}', '', '',
      'export function big(x: number): number {', '  let r = 0;', '  if (x === 1) { r += 1; }', '  if (x === 2) { r += 2; }', '  if (x === 3) { r += 3; }', '  void fs;', '  return r;', '}', '',
      'export function tail(): number {', '  return 3;', '}', '',
    ].join('\n');
    const BIG = 9; const BIG_END = 16; // 1-based HEAD lines of big()
    git('init', '-q'); put('taxonomy-editor/src/a.ts', head); git('add', '-A'); git('commit', '-q', '-m', 'base');
    const check = async (text) => { put('taxonomy-editor/src/a.ts', text); return V(r, packet({ startLine: BIG, endLine: BIG_END, testCommand: 'node stub.mjs pass' }), { checkScope: true }); };
    const lines = head.split('\n');
    const withLines = (fn) => fn(lines.slice()).join('\n');
    assert.equal((await check(head)).line, 'PASS cc=4/10 tests=ok lint=ok scope=ok', 'untouched');
    const inside = await check(withLines((l) => { l[11] = '  if (x === 2) { r += 20; }'; return l; }));
    assert.match(inside.line, /scope=ok/, 'an edit inside the function passes');
    const insideAdd = await check(withLines((l) => { l.splice(11, 0, '  r += 0;'); return l; }));
    assert.match(insideAdd.line, /scope=ok/, 'a line ADDED inside the function passes');
    const helper = await check(withLines((l) => { l.splice(16, 0, 'function helperOne(): number {', '  return 1;', '}', ''); return l; }));
    assert.match(helper.line, /scope=ok/, 'a new top-level helper between declarations passes');
    const newImport = await check(withLines((l) => { l.splice(1, 0, "import path from 'node:path';"); return l; }));
    assert.match(newImport.line, /scope=ok/, 'an ADDED import is a pure insertion and passes');
    const blank = await check(withLines((l) => { l.splice(6, 2); return l; })); // the pilot's case: blank lines deleted outside the function
    assert.equal(blank.pass, false); assert.match(blank.line, /scope=outside/);
    assert.ok(blank.detail.some((x) => /changes outside the function: HEAD lines 7-8 edited or removed/.test(x)), blank.detail.join(' | '));
    const otherFn = await check(withLines((l) => { l[3] = '  if (x) { return 100; }'; return l; }));
    assert.match(otherFn.line, /scope=outside/, 'an edit to another function fails');
    const importChanged = await check(withLines((l) => { l[0] = "import fsx from 'node:fs';"; return l; }));
    assert.match(importChanged.line, /scope=outside/, 'changing an existing import line fails');
    const inOther = await check(withLines((l) => { l.splice(4, 0, '  const extra = 1; void extra;'); return l; }));
    assert.match(inOther.line, /scope=outside/, 'an insertion inside ANOTHER declaration fails');
    const mixed = await check(withLines((l) => { l[11] = '  if (x === 2) { r += 20; }'; l.splice(6, 1); return l; }));
    assert.match(mixed.line, /scope=outside/, 'one good hunk does not excuse a bad one');
    // The baseline does not check it, and the pure helpers.
    const base = await V(r, packet({ fileBaseline: undefined, startLine: BIG, endLine: BIG_END }), { baseline: true, checkScope: true });
    assert.doesNotMatch(base.line, /scope=/);
    assert.deepEqual(parseHunks('@@ -7,2 +6,0 @@\n@@ -20 +19,2 @@\n@@ -3,0 +4 @@').map((h) => [h.oldStart, h.oldCount, h.newCount]), [[7, 2, 0], [20, 1, 2], [3, 0, 1]]);
  } finally { done(); }
});

test('the detail is cut at 20 lines, with a note that says how many were cut', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 13));
    const many = { ...packet({ testCommand: 'node stub.mjs lines' }) };
    const res = await V(r, many, { lint: LINT_BAD });
    assert.ok(res.detail.length <= 20, `got ${res.detail.length} lines`);
    const heavy = await V(r, packet({ testCommand: 'node stub.mjs lines' }), { run: (cmd, o) => ({ status: 1, out: Array.from({ length: 100 }, (_, i) => `x${i}`).join('\n') + '\n      Tests  3 failed | 0 passed (3)', timedOut: false, spawnError: null }) });
    assert.equal(heavy.detail.length, 20);
    assert.match(heavy.detail[19], /^\.\.\. \d+ more line\(s\) cut$/);
  } finally { done(); }
});

test('a hanging test command is killed and reported as tests=timeout', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 7));
    const res = await V(r, packet({ testCommand: 'node hang.mjs' }), { timeoutMs: 1500 });
    assert.equal(res.line, 'FAIL cc=7/10 tests=timeout lint=ok');
    assert.ok(res.detail.some((l) => /ran over 2s and was stopped|ran over 1s|was stopped/.test(l)));
  } finally { done(); }
});

test('t/1078 item 6 (POSIX): a timed-out command takes its whole process group, including an orphaned descendant', { skip: process.platform === 'win32' && 'POSIX process groups only (Windows uses taskkill /T)' }, async () => {
  const { r, done } = scratch();
  try {
    const pidFile = path.join(r, 'orphan.pid');
    const t0 = Date.now();
    const res = await runShell(`(sleep 120 & echo $! > '${pidFile}'); sleep 120`, { cwd: r, timeoutMs: 1500 });
    assert.equal(res.timedOut, true);
    assert.ok(Date.now() - t0 < 15000, 'returned promptly: without the group kill the orphan holds the output pipe open for its full 120 s');
    const orphan = Number(fs.readFileSync(pidFile, 'utf8').trim());
    await new Promise((resolve) => setTimeout(resolve, 300));
    let alive = true;
    try { process.kill(orphan, 0); } catch { alive = false; }
    assert.equal(alive, false, 'the orphaned sleep was killed with the group');
  } finally { done(); }
});

/** Runs fn with PATH reduced to node's own folder (no sh, no Git usr/bin) and REFACTOR_SH unset, then restores both. */
async function withoutShOnPath(fn) {
  const saved = { PATH: process.env.PATH, Path: process.env.Path, SH: process.env.REFACTOR_SH };
  const only = path.dirname(process.execPath);
  process.env.PATH = only;
  if (process.platform === 'win32') process.env.Path = only;
  delete process.env.REFACTOR_SH;
  try { return await fn(); } finally {
    process.env.PATH = saved.PATH;
    if (saved.Path !== undefined) process.env.Path = saved.Path;
    if (saved.SH !== undefined) process.env.REFACTOR_SH = saved.SH;
  }
}

test('t/1081 change 5: verify does not need sh on PATH: the test command and the lint command still run and the verdict is PASS (the baseline uses the same runner)', async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', 'export const x = 1;\n');
    const res = await withoutShOnPath(() => verifyPacket(packet({ fileBaseline: undefined }), { repoRoot: r, lint: LINT_OK, baseline: true }));
    assert.equal(res.line, 'PASS baseline tests=ok lint=ok', `spawn must not need sh: ${res.detail.join(' | ')}`);
    // And a failing command is still a FAIL, not a spawn error.
    const bad = await withoutShOnPath(() => verifyPacket(packet({ fileBaseline: undefined, testCommand: 'node stub.mjs fail' }), { repoRoot: r, lint: LINT_BAD, baseline: true }));
    assert.match(bad.line, /^FAIL baseline tests=2 failed lint=failed$/);
  } finally { done(); }
});

test('t/1081 change 5: a command with `&&`, a quoted path and an inner directory runs the same through the default shell', async () => {
  const { r, put, done } = scratch();
  try {
    put('sub/in.mjs', 'console.log("ran in " + process.cwd().split(/[\\\\/]/).pop());\n');
    const out = await withoutShOnPath(() => runShell('cd sub && node "in.mjs"', { cwd: r, timeoutMs: 20000 }));
    assert.equal(out.status, 0, out.out);
    assert.match(out.out, /ran in sub/);
  } finally { done(); }
});

test('t/1081 change 5: a timeout still kills the command and its child (taskkill /T on Windows, the process group on POSIX)', async () => {
  const { r, put, done } = scratch();
  try {
    put('pidhang.mjs', `import fs from 'node:fs'; fs.writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 120000);\n`);
    const pidFile = path.join(r, 'child.pid');
    const t0 = Date.now();
    const res = await withoutShOnPath(() => runShell(`node pidhang.mjs "${pidFile}"`, { cwd: r, timeoutMs: 2500 }));
    assert.equal(res.timedOut, true);
    assert.ok(Date.now() - t0 < 20000, 'returned promptly');
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    await new Promise((resolve) => setTimeout(resolve, 500));
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    assert.equal(alive, false, 'the command\'s node process was killed with its shell');
  } finally { done(); }
});

test('every failure path is an actionable error: unreadable packet, missing field, missing file, unknown extension, bad arguments', async () => {
  const { r, put, done } = scratch();
  try {
    assert.throws(() => readPacket(path.join(r, 'nope.json')), /Goal: Read the work packet[\s\S]*the file does not exist[\s\S]*Next Steps/);
    put('bad.json', '{not json');
    assert.throws(() => readPacket(path.join(r, 'bad.json')), /not readable JSON/);
    put('thin.json', JSON.stringify({ id: 'x', file: 'a.ts' }));
    assert.throws(() => readPacket(path.join(r, 'thin.json')), /lacks function, startLine, cc, targetCc, testCommand, fileBaseline/);
    const gone = await verifyPacket(packet({ file: 'taxonomy-editor/src/none.ts' }), { repoRoot: r, lint: LINT_OK });
    assert.equal(gone.pass, false);
    assert.equal(gone.line, 'FAIL file not found: taxonomy-editor/src/none.ts', 'a deleted packet file is a FAIL verdict (t/1078 item 4), not a crash');
    put('notes.md', 'x');
    await assert.rejects(verifyPacket(packet({ file: 'notes.md' }), { repoRoot: r, lint: LINT_OK }), /the file type is not supported/);
    assert.throws(() => parseArgs([]), /no packet path/);
    assert.throws(() => parseArgs(['a.json', 'b.json']), /second packet path/);
    assert.throws(() => parseArgs(['a.json', '--wat']), /unknown argument/);
    assert.throws(() => parseArgs(['a.json', '--timeout-min', '0']), /not a positive number/);
  } finally { done(); }
});

test('main: prints the summary line then the detail, and exits 0 only on PASS', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 13));
    put('packet.json', JSON.stringify(packet()));
    for (const args of [['init', '-q'], ['add', 'taxonomy-editor/src/a.ts'], ['commit', '-q', '-m', 'base']]) execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...args], { env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) }); // the strings check reads HEAD
    const lines = [];
    // The real lint command (pnpm eslint in taxonomy-editor) is not available in a scratch repo; a lint that cannot start is reported, not passed.
    const code = await main([path.join(r, 'packet.json'), '--repo', r], { log: (l) => lines.push(l), env: { ...process.env, REFACTOR_TOOLS_ROOT: TOOLS_ROOT } });
    assert.equal(code, 1);
    assert.match(lines[0], /^FAIL cc=13\/10 tests=ok lint=(failed|error) strings=ok comments=ok scope=ok$/);
  } finally { done(); }
});

test('S1 (t/1074): complexity moved into a NEW helper fails even though the measured function got small; a baseline function still over is not "new"', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    // big went from 20 to 7, but a new helper took the branches and is itself at 12.
    put('taxonomy-editor/src/a.ts', `${tsFn('big', 7)}${tsFn('extractedHelper', 12)}`);
    const moved = await V(r, packet());
    assert.equal(moved.pass, false);
    assert.equal(moved.line, 'FAIL cc=7/10 tests=ok lint=ok new-over=1');
    assert.ok(moved.detail.some((l) => /extractedHelper is now at cc 12 .* over the target 10, and was not over it when the packet was made: complexity moved, not removed/.test(l)), moved.detail.join('\n'));
    // The helper was ALREADY over the target when the packet was made (it is in the baseline): the same file is a PASS.
    const known = await V(r, packet({ fileBaseline: [{ function: 'big', startLine: 1, cc: 20 }, { function: 'extractedHelper', startLine: 40, cc: 12 }] }));
    assert.equal(known.line, 'PASS cc=7/10 tests=ok lint=ok');
    // A helper UNDER the target is fine, and so is a second function that merely keeps its baseline place.
    put('taxonomy-editor/src/a.ts', `${tsFn('big', 7)}${tsFn('smallHelper', 9)}`);
    assert.equal((await V(r, packet())).pass, true);
  } finally { done(); }
});

test('S1: a packet with no fileBaseline cannot be verified (actionable error, never a pass)', needEslint, async () => {
  const { r, put, done } = scratch();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 7));
    const p = packet(); delete p.fileBaseline;
    await assert.rejects(V(r, p), /Goal: Verify big[\s\S]*no fileBaseline list[\s\S]*Regenerate the packet/);
  } finally { done(); }
});

test('newOverLimit (pure): named by name and count, unnamed by count only', () => {
  const m = (function_, cc, startLine = 1) => ({ function: function_, cc, startLine, endLine: startLine + 5 });
  const packetWith = (fileBaseline) => ({ targetCc: 10, fileBaseline });
  assert.deepEqual(newOverLimit([m('a', 9), m('b', 10)], packetWith([])), [], 'at or under the target is never new');
  assert.deepEqual(newOverLimit([m('a', 11)], packetWith([{ function: 'a', startLine: 1, cc: 20 }])).length, 0, 'in the baseline');
  assert.deepEqual(newOverLimit([m('a', 11), m('b', 12)], packetWith([{ function: 'a', startLine: 1, cc: 20 }])).map((f) => f.function), ['b']);
  assert.deepEqual(newOverLimit([m('run', 11, 1), m('run', 12, 50)], packetWith([{ function: 'run', startLine: 1, cc: 11 }])).map((f) => f.startLine), [50], 'a second function with a baseline name is new');
  // Unnamed: the name carries the line, which moves, so only the COUNT is compared.
  assert.equal(newOverLimit([m('<anonymous@77>', 15, 77)], packetWith([{ function: '<anonymous@19>', startLine: 19, cc: 20 }])).length, 0, 'the same unnamed function, moved');
  assert.equal(newOverLimit([m('<anonymous@77>', 15, 77), m('<anonymous@99>', 13, 99)], packetWith([{ function: '<anonymous@19>', startLine: 19, cc: 20 }])).length, 1, 'one more unnamed function over the target than before');
});

test('t/1896 the verify CLI takes the heavy-run lock: a held lock makes it fail loudly (exit 3, owner named) instead of running; a free lock is taken and released around the run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-heavy-'));
  const lock = path.join(dir, 'locks', 'heavy-run');
  try {
    const env = { ...process.env, HEAVY_LOCK_DIR: lock, HEAVY_LOCK_WAIT_MS: '1200', HEAVY_LOCK_AGENT: 'verify-test' };
    delete env.HEAVY_LOCK_TOKEN;
    const verify = path.join(path.dirname(fileURLToPath(import.meta.url)), 'verify.mjs');
    const hl = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'heavy-lock.mjs');
    // 1. free lock: the run starts (and fails on the missing packet, exit 2) and the lock is gone afterwards
    const free = spawnSync(process.execPath, [verify, path.join(dir, 'no-such-packet.json')], { encoding: 'utf8', env, timeout: 60000 });
    assert.equal(free.status, 2, free.stderr);
    assert.doesNotMatch(free.stderr + free.stdout, /heavy-lock/, 'a FREE lock is silent: drivers (drive.ps1, RefactorDrive.Tests t/1081) read the first output line of verify');
    assert.equal(fs.existsSync(lock), false, 'the lock was released after the run');
    // 2. held lock (by this live test process): verify does not run, it waits out the bound and names the owner
    const held = spawnSync(process.execPath, [hl, 'acquire', '--agent', 'other-run', '--pid', String(process.pid), '--command', 'mutation'], { encoding: 'utf8', env, timeout: 60000 });
    assert.equal(held.status, 0, held.stderr);
    const busy = spawnSync(process.execPath, [verify, path.join(dir, 'no-such-packet.json')], { encoding: 'utf8', env, timeout: 60000 });
    assert.equal(busy.status, 3, busy.stderr);
    assert.match(busy.stderr, /held by other-run \(pid \d+/);
    assert.doesNotMatch(busy.stderr, /no-such-packet/, 'the run itself never started');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('t/1896 `main` itself does not take the lock (only the CLI branch does), so importers and these tests never wait', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'verify.mjs'), 'utf8');
  const mainBody = src.slice(src.indexOf('export async function main('), src.indexOf('if (process.argv[1]'));
  assert.doesNotMatch(mainBody, /withHeavyLock|heavy-lock/);
  assert.match(src.slice(src.indexOf('if (process.argv[1]')), /withHeavyLock\(\(\) => main\(argv\)/);
});

// ---- Quality p/262#163: the log filter says what it claims: a WAIT and a STALE CLEAR are still printed by the verify CLI (only a no-wait acquire is silent) ----
import { spawn } from 'node:child_process';

function lockFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-heavy-log-'));
  const lock = path.join(dir, 'locks', 'heavy-run');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const env = { ...process.env, HEAVY_LOCK_DIR: lock, HEAVY_LOCK_WAIT_MS: '30000', HEAVY_LOCK_AGENT: 'verify-test' }; delete env.HEAVY_LOCK_TOKEN;
  return { dir, lock, env, verify: path.join(here, 'verify.mjs'), hl: path.join(here, '..', 'heavy-lock.mjs'), packet: path.join(dir, 'no-such-packet.json') };
}
const runVerify = (f) => new Promise((resolve) => {
  const c = spawn(process.execPath, [f.verify, f.packet], { env: f.env });
  let err = ''; let out = ''; c.stderr.on('data', (d) => { err += d; }); c.stdout.on('data', (d) => { out += d; });
  c.on('close', (code) => resolve({ code, err, out }));
});

test('t/1896 the verify CLI SAYS it waited: a lock held by another LIVE owner, released after a moment, gives `heavy-lock: acquired ... after N s` on stderr, and the run then proceeds', async () => {
  const f = lockFixture();
  try {
    const held = spawnSync(process.execPath, [f.hl, 'acquire', '--agent', 'other-run', '--pid', String(process.pid), '--command', 'mutation'], { encoding: 'utf8', env: f.env, timeout: 60000 });
    assert.equal(held.status, 0, held.stderr);
    const token = JSON.parse(held.stdout).token;
    const pending = runVerify(f);
    await new Promise((r) => setTimeout(r, 1800));   // longer than the first 0.75-1.25 s poll, so there IS a wait
    const rel = spawnSync(process.execPath, [f.hl, 'release', '--token', token], { encoding: 'utf8', env: f.env, timeout: 60000 });
    assert.equal(rel.status, 0, rel.stderr);
    const r = await pending;
    assert.match(r.err, /heavy-lock: acquired by verify-test .* after \d+ s/, r.err);
    assert.equal(r.code, 2, 'the run itself started and failed on the missing packet: ' + r.err);
    assert.match(r.err, /no-such-packet/);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('t/1896 the verify CLI SAYS it cleared a stale lock: an owner whose pid is gone is cleared, `heavy-lock: cleared a stale lock (its owner pid N is gone)` is on stderr, and the run proceeds', async () => {
  const f = lockFixture();
  try {
    const dead = spawnSync(process.execPath, ['-e', '0']);   // a process that has exited: its pid is gone
    fs.mkdirSync(f.lock, { recursive: true });
    fs.writeFileSync(path.join(f.lock, 'owner.txt'), JSON.stringify({ token: 'e'.repeat(32), pid: dead.pid, startTime: '2000-01-01T00:00:00.000Z', agent: 'ghost', command: 'x', utc: '2026-12-11T00:00:00.000Z' }));
    const r = await runVerify(f);
    assert.match(r.err, new RegExp(`heavy-lock: cleared a stale lock \\(its owner pid ${dead.pid} is gone\\); was held by ghost`), r.err);
    assert.equal(r.code, 2, r.err); assert.match(r.err, /no-such-packet/);
    assert.equal(fs.existsSync(f.lock), false, 'the lock is released after the run');
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});
