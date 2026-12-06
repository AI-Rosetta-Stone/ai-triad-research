// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1068: packets.mjs and measure.mjs, over fixture repos built in a temp folder (never the real tree). The TS measure needs
// taxonomy-editor's node_modules (ESLint + typescript-eslint) and the PS measure needs pwsh; each test that needs one skips
// loudly without it. Run: node --test operations/devops/refactorer/packets.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_TEST_COMMAND_CHARS, assertUniqueIds, capTestFiles, fileFromTitle, importsFile, main, namesPsFunction, packetId, packetsFor, parseArgs, testPlan } from './packets.mjs';
import { measureFile, measurePs, measureTs, parseComplexityMessage } from './measure.mjs';
import { findFunction } from './verify.mjs';

const REAL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// ESLint comes from this tree's taxonomy-editor/node_modules, or from REFACTOR_TOOLS_ROOT when set (a worktree without them).
const TOOLS_ROOT = process.env.REFACTOR_TOOLS_ROOT ? path.resolve(process.env.REFACTOR_TOOLS_ROOT) : REAL_ROOT;
let HAS_ESLINT = true;
try { createRequire(path.join(TOOLS_ROOT, 'taxonomy-editor', 'package.json')).resolve('typescript-eslint'); } catch { HAS_ESLINT = false; }
const HAS_PWSH = spawnSync(process.env.AITRIAD_PWSH || 'pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
const needEslint = { skip: !HAS_ESLINT && 'taxonomy-editor/node_modules is not installed (pnpm install --filter taxonomy-editor)' };
const needPwsh = { skip: !HAS_PWSH && 'pwsh is not on PATH' };
const TOOLS = { toolsRoot: TOOLS_ROOT };

/** A function with exactly `cc` cyclomatic complexity: 1 + (cc - 1) ifs. */
const tsFn = (name, cc) => `export function ${name}(x: number): number {\n  let r = 0;\n${Array.from({ length: cc - 1 }, (_, i) => `  if (x === ${i}) { r += ${i}; }`).join('\n')}\n  return r;\n}\n`;
const psFn = (name, cc) => `function ${name} {\n    param([int]$X)\n    $r = 0\n${Array.from({ length: cc - 1 }, (_, i) => `    if ($X -eq ${i}) { $r += ${i} }`).join('\n')}\n    return $r\n}\n`;

function scratchRepo({ ignoreQueue = true } = {}) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't1068-'));
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
  execFileSync('git', ['-C', r, 'init', '-q'], { env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
  // As the real repo: the queue folder's ignore entry is COMMITTED, not written by packets.mjs (t/1074 S2).
  if (ignoreQueue) put('.gitignore', '.refactor-queue/\n');
  return { r, put, done: () => fs.rmSync(r, { recursive: true, force: true }) };
}

const privateFile = (name) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't1068-')), name); // private 0700 dir: no predictable temp path (CodeQL js/insecure-temporary-file)
const ISSUES = (map) => { const f = privateFile('issues.json'); fs.writeFileSync(f, JSON.stringify(map)); return f; };
const MAP = (m) => { const f = privateFile('map.json'); fs.writeFileSync(f, JSON.stringify(m)); return f; };

async function runMain(argv, env) {
  const out = [], errs = [];
  const code = await main(argv, { log: (m) => out.push(m), err: (m) => errs.push(m), env: { ...process.env, REFACTOR_TOOLS_ROOT: TOOLS_ROOT, ...env } });
  return { code, out: out.join('\n'), err: errs.join('\n') };
}

test('pure helpers: the issue title names the file; the id is stable and per (file, function)', () => {
  assert.equal(fileFromTitle('Complexity: refactor taxonomy-editor/src/a.ts'), 'taxonomy-editor/src/a.ts');
  assert.equal(fileFromTitle('Complexity: refactor scripts/x/Release.Verdict.ps1'), 'scripts/x/Release.Verdict.ps1');
  assert.equal(fileFromTitle('Something else'), null);
  assert.equal(packetId('a.ts', 'f', 3), packetId('a.ts', 'f', 3));
  assert.notEqual(packetId('a.ts', 'f', 3), packetId('a.ts', 'g', 3));
  assert.notEqual(packetId('a.ts', 'f', 3), packetId('a.ts', 'f', 40), 'same name, different start line (t/1074 S3)');
  assert.notEqual(packetId('a.ts', 'f', 3), packetId('b.ts', 'f', 3));
  assert.match(packetId('a.ts', 'f', 3), /^[0-9a-f]{12}$/);
  assert.deepEqual(parseComplexityMessage("Function 'foo' has a complexity of 17. Maximum allowed is 0."), { name: 'foo', kind: 'Function', cc: 17 });
  assert.equal(parseComplexityMessage("Arrow function has a complexity of 4. Maximum allowed is 0.").name, null);
  assert.equal(parseComplexityMessage('something else'), null);
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
  assert.throws(() => parseArgs(['--limit', '0']), /not a positive number/);
});

test('importsFile: only a relative import that RESOLVES to the file counts, not any import with the same base name', () => {
  const target = path.resolve('/r/taxonomy-editor/src/server/routes/inquiry.ts');
  const test1 = path.resolve('/r/taxonomy-editor/src/server/__tests__/x.test.ts');
  assert.equal(importsFile(test1, "import { a } from '../routes/inquiry';", target), true);
  assert.equal(importsFile(test1, "import { a } from '../routes/inquiry.js';", target), true);
  assert.equal(importsFile(test1, "vi.mock('../routes/inquiry', () => ({}));", target), true);
  assert.equal(importsFile(test1, "import { a } from '../../renderer/components/inquiry';", target), false, 'same base name, different folder');
  assert.equal(importsFile(test1, "import { a } from 'inquiry';", target), false, 'a bare specifier is not this file');
});

test('measureTs: every function with its complexity and real end line', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/src/a.ts', `${tsFn('three', 3)}${tsFn('fifteen', 15)}${tsFn('sixteen', 16)}`);
    const m = await measureTs(r, 'taxonomy-editor/src/a.ts', TOOLS);
    const by = Object.fromEntries(m.map((f) => [f.function, f]));
    assert.deepEqual([by.three.cc, by.fifteen.cc, by.sixteen.cc], [3, 15, 16]);
    assert.equal(by.three.startLine, 1);
    assert.equal(by.three.endLine, 1 + 1 + 2 + 1 + 1, 'the end line is the closing brace, not the head line');
    assert.ok(by.sixteen.endLine > by.sixteen.startLine);
  } finally { done(); }
});

test('t/1174: an outer arrow and the inner async callback that start on the same line and end on the same line are two functions with their own identities (the ai.ts shape: cc 1 outer, cc N inner)', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    const inner = Array.from({ length: 10 }, (_, i) => `    if (x === ${i}) { y += ${i}; }`).join('\n');
    put('taxonomy-editor/src/a.ts', `declare function post(p: string, h: (req: number, res: number) => unknown): void;\ndeclare function wrap(res: number, f: () => Promise<void>): unknown;\n// the route\npost('/x', (req, res) => wrap(res, async () => {\n    let y = 0;\n    const x = req;\n${inner}\n    void y;\n}));\nexport function other() { return 1; }\n`);
    const m = await measureTs(r, 'taxonomy-editor/src/a.ts', TOOLS);
    const arrows = m.filter((f) => f.function.startsWith('<anonymous@4'));
    assert.equal(arrows.length, 2, JSON.stringify(m));
    // Same line span (both start on line 4 and end on the closing line), but two DIFFERENT names: the start column is the identity.
    assert.equal(arrows[0].startLine, arrows[1].startLine);
    assert.equal(arrows[0].endLine, arrows[1].endLine);
    assert.notEqual(arrows[0].function, arrows[1].function);
    assert.match(arrows[0].function, /^<anonymous@4:\d+>$/);
    assert.match(arrows[1].function, /^<anonymous@4:\d+>$/);
    const [outer, innerFn] = arrows.sort((a, b) => Number(a.function.split(':')[1].slice(0, -1)) - Number(b.function.split(':')[1].slice(0, -1)));
    assert.equal(outer.cc, 1, 'the outer arrow is the cc-1 one');
    assert.ok(innerFn.cc >= 10, `the inner async callback keeps its own cc: ${innerFn.cc}`);
    // A function whose name and line are unique keeps its old name (no other packet id moves).
    assert.ok(m.some((f) => f.function === 'other'));
    // The packet for the inner callback finds exactly that function, with no ambiguity error.
    const pk = packetsFor({ repoRoot: r, file: 'taxonomy-editor/src/a.ts', measured: m, ticket: 't/1', issue: 1, limit: 5 });
    assert.equal(pk.length, 1);
    assert.equal(pk[0].function, innerFn.function);
    assert.equal(findFunction(m, pk[0]).cc, innerFn.cc);
  } finally { done(); }
});

test('measureFile: an unparsable file and a missing file each fail with an actionable message', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/src/bad.ts', 'export function ( {{{\n');
    await assert.rejects(measureFile(r, 'taxonomy-editor/src/bad.ts', TOOLS), /Goal: Measure[\s\S]*Problem: the file does not parse[\s\S]*Next Steps/);
    await assert.rejects(measureFile(r, 'taxonomy-editor/src/none.ts', TOOLS), /Problem: the file does not exist/);
    await assert.rejects(measureFile(r, 'README.md', TOOLS), /not supported/);
  } finally { done(); }
});

test('t/1078 items 1, 2: methods, accessors and static blocks get their real end line; a const-bound arrow is named after its binding', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    const body = (pad) => `${pad}if (x) { return 1; }\n${pad}if (x > 1) { return 2; }\n${pad}return 3;\n`;
    put('taxonomy-editor/src/m.ts', [
      'const cx = (x: number) => {', body('  ').trimEnd(), '};',                                // lines 1-5: arrow bound to a const
      'export class K {',                                                                       // 6
      '  public static async run(', '    x: number,', '  ): Promise<number> {', body('    ').trimEnd(), '  }',   // 7-13: modifiers + multi-line head
      '  get g(): number {', body('    ').trimEnd(), '  }',                                    // 14-18: accessor
      '  static {', '    if (cx(1)) { cx(2); }', '    if (cx(3)) { cx(4); }', '  }',          // 19-22: static block
      '}',
    ].join('\n').replace(/\n+/g, '\n') + '\n');
    const m = await measureTs(r, 'taxonomy-editor/src/m.ts', TOOLS);
    const by = Object.fromEntries(m.map((f) => [f.function, f]));
    assert.equal(by.cx.startLine, 1, 'item 2: named cx, not <anonymous@1>');
    assert.equal(by.cx.endLine, 5);
    assert.equal(by.run.startLine, 7);
    assert.equal(by.run.endLine, 13, 'item 1: a method spans modifiers, head and body');
    assert.equal(by.g.endLine, 18, 'item 1: an accessor too');
    const sb = m.find((f) => f.startLine === 19);
    assert.equal(sb.endLine, 22, 'item 1: a static block too');
    assert.match(sb.function, /^<anonymous@19>$/, 'a static block keeps its line-based name');
  } finally { done(); }
});

test('t/1078 item 5: a file ESLint ignores (under node_modules) is an actionable error, not a TypeError', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/node_modules/pkg/ignored.ts', tsFn('f', 3));
    await assert.rejects(measureTs(r, 'taxonomy-editor/node_modules/pkg/ignored.ts', TOOLS),
      (e) => !(e instanceof TypeError) && /Goal: Measure[\s\S]*Problem: ESLint returned no result[\s\S]*ignore pattern[\s\S]*Next Steps/.test(e.message));
  } finally { done(); }
});

test('measurePs: the repo measure (Measure-CodeComplexity) gives the complexity and the end line', needPwsh, () => {
  const { r, put, done } = scratchRepo();
  try {
    put('scripts/x/Fixture.ps1', `${psFn('Get-Small', 3)}\n${psFn('Get-Big', 16)}`);
    const m = measurePs(r, 'scripts/x/Fixture.ps1', TOOLS);
    const by = Object.fromEntries(m.map((f) => [f.function, f]));
    assert.equal(by['Get-Small'].cc, 3);
    assert.equal(by['Get-Big'].cc, 16);
    assert.ok(by['Get-Big'].endLine > by['Get-Big'].startLine + 16);
  } finally { done(); }
});

test('a function exactly at the limit is NOT emitted; one over is; the packet has exactly the agreed fields', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/src/a.ts', `${tsFn('atLimit', 10)}${tsFn('overLimit', 11)}`);
    const measured = await measureFile(r, 'taxonomy-editor/src/a.ts', TOOLS);
    const packets = packetsFor({ repoRoot: r, file: 'taxonomy-editor/src/a.ts', measured, ticket: 't/1032', issue: 5065 });
    assert.deepEqual(packets.map((p) => p.function), ['overLimit']);
    assert.deepEqual(Object.keys(packets[0]), ['id', 'file', 'function', 'qname', 'startLine', 'endLine', 'cc', 'targetCc', 'testCommand', 'characterizationTest', 'ticket', 'issue', 'fileBaseline']);   // t/1153: qname is part of the packet
    // t/1074 S1: the baseline is EVERY function in the file over the target when the packet was made (here just overLimit; atLimit is not over).
    assert.deepEqual(packets[0].fileBaseline.map((b) => [b.function, b.cc]), [['overLimit', 11]]);
    assert.equal(packets[0].cc, 11);
    // The baseline is about the TARGET (10), not the emission limit: with --limit 11 only the 12 gets a packet, but the 11 is in the baseline too.
    put('taxonomy-editor/src/b.ts', tsFn('twelve', 12) + tsFn('eleven', 11));
    const m2 = await measureFile(r, 'taxonomy-editor/src/b.ts', TOOLS);
    const p2 = packetsFor({ repoRoot: r, file: 'taxonomy-editor/src/b.ts', measured: m2, ticket: 't/1', issue: 1, limit: 11 });
    assert.deepEqual(p2.map((p) => p.function), ['twelve']);
    assert.deepEqual(p2[0].fileBaseline.map((b) => b.function).sort(), ['eleven', 'twelve']);
    assert.equal(packets[0].targetCc, 10);
    assert.equal(packetsFor({ repoRoot: r, file: 'taxonomy-editor/src/a.ts', measured, ticket: 't/1', issue: 1, limit: 9 }).length, 2, '--limit 9 emits the one at 10 too');
  } finally { done(); }
});

test('testPlan: a test beside the file or importing it covers it; with none, characterizationTest is set; a same-name import elsewhere does not count', () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/src/server/routes/inquiry.ts', 'export const a = 1;\n');
    put('taxonomy-editor/src/renderer/components/inquiry/index.ts', 'export const b = 1;\n');
    put('taxonomy-editor/src/renderer/components/inquiry/Widget.test.ts', "import { b } from './index';\nimport { c } from '../inquiry';\n");
    const none = testPlan(r, 'taxonomy-editor/src/server/routes/inquiry.ts', 'handler');
    assert.ok(none.characterizationTest, 'no covering test -> characterizationTest');
    assert.equal(none.characterizationTest.path, 'taxonomy-editor/src/server/routes/inquiry.characterization.test.ts');
    assert.match(none.characterizationTest.note, /Write this test FIRST/);
    put('taxonomy-editor/src/server/__tests__/inquiryRoutes.test.ts', "import { a } from '../routes/inquiry';\n");
    const imports = testPlan(r, 'taxonomy-editor/src/server/routes/inquiry.ts', 'handler');
    assert.equal(imports.characterizationTest, null);
    assert.equal(imports.testCommand, 'cd taxonomy-editor && pnpm exec vitest run src/server/__tests__/inquiryRoutes.test.ts');
    put('taxonomy-editor/src/server/routes/inquiry.test.ts', 'it("x", () => {});\n');
    assert.match(testPlan(r, 'taxonomy-editor/src/server/routes/inquiry.ts', 'handler').testCommand, /vitest run src\/server\/__tests__\/inquiryRoutes\.test\.ts src\/server\/routes\/inquiry\.test\.ts$/);
  } finally { done(); }
});

test('testPlan (PowerShell): Pester files that name the function cover it; with none, a characterization test is set', () => {
  const { r, put, done } = scratchRepo();
  try {
    put('scripts/x/Get-Big.ps1', 'function Get-Big { }\n');
    const none = testPlan(r, 'scripts/x/Get-Big.ps1', 'Get-Big');
    assert.equal(none.characterizationTest.path, 'tests/Get-Big.Characterization.Tests.ps1');
    put('tests/Get-Big.Tests.ps1', "Describe 'Get-Big' { }\n");
    const has = testPlan(r, 'scripts/x/Get-Big.ps1', 'Get-Big');
    assert.equal(has.characterizationTest, null);
    assert.match(has.testCommand, /Invoke-Pester -Path tests\/Get-Big\.Tests\.ps1/);
    // t/1357: a bare Invoke-Pester resolves to the newest Pester on the machine (6.x here), where files that pass under CI's pin fail; the command pins CI's version.
    const ci = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8');
    const pin = /PESTER_VERSION: '([\d.]+)'/.exec(ci)?.[1];
    assert.ok(pin, "ci.yml has a PESTER_VERSION pin");
    const pinRe = pin.replace(/[\\.]/g, '\\$&');
    assert.match(has.testCommand, new RegExp(`Import-Module Pester -RequiredVersion ${pinRe}; Invoke-Pester `), `the command pins Pester ${pin}: ${has.testCommand}`);
    assert.match(none.testCommand, new RegExp(`Import-Module Pester -RequiredVersion ${pinRe}; Invoke-Pester `), 'so does the characterization-test command');
  } finally { done(); }
});

test('t/1078 item 7: a Pester file that only CONTAINS the name inside a longer one does not cover the function; an exact call or Describe does', () => {
  assert.equal(namesPsFunction("Describe 'Get-FooBar' { Get-FooBar }", 'Get-Foo'), false, 'Get-Foo is a prefix of Get-FooBar');
  assert.equal(namesPsFunction('My-Get-Foo', 'Get-Foo'), false, 'and a suffix of My-Get-Foo');
  assert.equal(namesPsFunction("Describe 'Get-Foo' { It 'x' { Get-Foo -A 1 } }", 'Get-Foo'), true);
  assert.equal(namesPsFunction('& Get-Foo', 'get-foo'), true, 'PowerShell names are case-insensitive');
  const { r, put, done } = scratchRepo();
  try {
    put('scripts/x/Get-Foo.ps1', 'function Get-Foo { }\n');
    put('tests/Other.Tests.ps1', "Describe 'Get-FooBar' { }\n");
    assert.ok(testPlan(r, 'scripts/x/Get-Foo.ps1', 'Get-Foo').characterizationTest, 'only Get-FooBar is tested: Get-Foo still needs its characterization test');
    put('tests/Get-Foo.Tests.ps1', "Describe 'Get-Foo' { }\n");
    const plan = testPlan(r, 'scripts/x/Get-Foo.ps1', 'Get-Foo');
    assert.equal(plan.characterizationTest, null);
    assert.ok(!/Other\.Tests/.test(plan.testCommand), 'the Get-FooBar file is not run for Get-Foo');
  } finally { done(); }
});

test('main: reads the map, writes one packet per over-limit function, --ticket overrides, rerun is idempotent, queue dir is git-ignored', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/src/a.ts', `${tsFn('atLimit', 10)}${tsFn('band', 12)}${tsFn('overLimit', 18)}`);
    const issues = ISSUES({ 100: { title: 'Complexity: refactor taxonomy-editor/src/a.ts', state: 'OPEN' } });
    const map = MAP({ 100: 't/1032' });
    const argv = ['--repo', r, '--map', map];
    const first = await runMain(argv, { REFACTOR_ISSUES_JSON: issues });
    assert.equal(first.code, 0, first.err);
    const dir = path.join(r, '.refactor-queue');
    const files = fs.readdirSync(dir);
    const all = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    assert.deepEqual(all.map((x) => x.function).sort(), ['band', 'overLimit'], 'a bare run emits the 11-15 band too (TL p/9#1143: the cut is 10); a function at exactly 10 is not emitted');
    const p = all.find((x) => x.function === 'overLimit');
    assert.equal(p.ticket, 't/1032');
    assert.equal(p.issue, 100);
    const before = fs.readFileSync(path.join(dir, files[0]), 'utf8');
    const second = await runMain(argv, { REFACTOR_ISSUES_JSON: issues });
    assert.equal(second.code, 0);
    assert.deepEqual(fs.readdirSync(dir), files, 'a rerun overwrites, never duplicates');
    assert.equal(fs.readFileSync(path.join(dir, files[0]), 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(r, '.gitignore'), 'utf8'), '.refactor-queue/\n', 'packets.mjs never writes the tracked .gitignore (t/1074 S2)');
    const over = await runMain([...argv, '--ticket', 't/9999'], { REFACTOR_ISSUES_JSON: issues });
    assert.equal(over.code, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8')).ticket, 't/9999', '--ticket overrides the map');
  } finally { done(); }
});

test('S2 (t/1074): a queue folder that git does not ignore stops the run with an actionable error, writes NO packet and does NOT edit .gitignore', needEslint, async () => {
  const { r, put, done } = scratchRepo({ ignoreQueue: false });
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 18));
    put('.gitignore', 'node_modules/\n');
    const issues = ISSUES({ 100: { title: 'Complexity: refactor taxonomy-editor/src/a.ts', state: 'OPEN' } });
    await assert.rejects(runMain(['--repo', r, '--map', MAP({ 100: 't/1032' })], { REFACTOR_ISSUES_JSON: issues }),
      /Goal: Write packets under \.refactor-queue\/[\s\S]*git does not ignore \.refactor-queue\/[\s\S]*never edits a tracked file[\s\S]*Next Steps/);
    assert.equal(fs.existsSync(path.join(r, '.refactor-queue')), false, 'nothing was written');
    assert.equal(fs.readFileSync(path.join(r, '.gitignore'), 'utf8'), 'node_modules/\n', '.gitignore was not touched');
    // An --out folder OUTSIDE the repo needs no ignore entry.
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't1074-out-')), 'queue');
    const ok = await runMain(['--repo', r, '--map', MAP({ 100: 't/1032' }), '--out', out], { REFACTOR_ISSUES_JSON: issues });
    assert.equal(ok.code, 0, ok.err);
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  } finally { done(); }
});

test('S3 (t/1074): two same-named functions in one file get different packet ids, and a colliding set is refused', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    const body = (cc) => Array.from({ length: cc - 1 }, (_, i) => `    if (x === ${i}) { r += ${i}; }`).join('\n');
    put('taxonomy-editor/src/a.ts', `export class A {\n  run(x: number): number {\n    let r = 0;\n${body(12)}\n    return r;\n  }\n}\nexport class B {\n  run(x: number): number {\n    let r = 0;\n${body(13)}\n    return r;\n  }\n}\n`);
    const measured = await measureFile(r, 'taxonomy-editor/src/a.ts', TOOLS);
    const same = measured.filter((f) => f.function === 'run');
    assert.equal(same.length, 2, 'the fixture really has two functions called run');
    const packets = packetsFor({ repoRoot: r, file: 'taxonomy-editor/src/a.ts', measured, ticket: 't/1', issue: 1 });
    assert.equal(packets.length, 2);
    assert.notEqual(packets[0].id, packets[1].id, 'same file, same name, different lines: different ids');
    // Two packets for the same function at the same line (a fault) are refused rather than silently overwriting one another.
    const dup = measured.map((f) => ({ ...f, function: 'run', startLine: 5 }));
    assert.throws(() => packetsFor({ repoRoot: r, file: 'taxonomy-editor/src/a.ts', measured: dup, ticket: 't/1', issue: 1 }), /have the same id [0-9a-f]{12}, so the second would overwrite the first/);
    assert.throws(() => assertUniqueIds([{ id: 'abc', file: 'a', startLine: 1, function: 'f' }, { id: 'abc', file: 'b', startLine: 2, function: 'g' }]), /Goal: Write one packet per over-limit function/);
  } finally { done(); }
});

test('S3 (t/1074): the same file named by two issues in one run is refused for the second (same ids), the first stays written', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/src/a.ts', tsFn('big', 18));
    const issues = ISSUES({ 1: { title: 'Complexity: refactor taxonomy-editor/src/a.ts', state: 'OPEN' }, 2: { title: 'Complexity: refactor taxonomy-editor/src/a.ts', state: 'OPEN' } });
    const res = await runMain(['--repo', r, '--map', MAP({ 1: 't/1', 2: 't/2' })], { REFACTOR_ISSUES_JSON: issues });
    assert.equal(res.code, 1);
    assert.match(res.err, /ERROR issue #2: [\s\S]*have the same id [0-9a-f]{12}, so the second would overwrite the first/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(r, '.refactor-queue', fs.readdirSync(path.join(r, '.refactor-queue'))[0]), 'utf8')).ticket, 't/1', 'issue 1 kept its packet');
  } finally { done(); }
});

test('main: a missing file is an actionable error and exit 1, and the other issues are still done; an unmapped issue is refused', needEslint, async () => {
  const { r, put, done } = scratchRepo();
  try {
    put('taxonomy-editor/src/good.ts', tsFn('big', 20));
    const issues = ISSUES({
      1: { title: 'Complexity: refactor taxonomy-editor/src/missing.ts', state: 'OPEN' },
      2: { title: 'Complexity: refactor taxonomy-editor/src/good.ts', state: 'OPEN' },
      3: { title: 'Not a complexity issue', state: 'OPEN' },
    });
    const map = MAP({ 1: 't/1032', 2: 't/1032', 3: 't/1032' });
    const res = await runMain(['--repo', r, '--map', map], { REFACTOR_ISSUES_JSON: issues });
    assert.equal(res.code, 1);
    assert.match(res.err, /ERROR issue #1: Goal: Measure[\s\S]*Problem: the file does not exist[\s\S]*Next Steps/);
    assert.match(res.err, /ERROR issue #3: Goal: Emit packets for issue #3[\s\S]*does not name a file/);
    assert.equal(fs.readdirSync(path.join(r, '.refactor-queue')).length, 1, 'issue 2 was still processed');
    const unmapped = await runMain(['--repo', r, '--map', MAP({}), '--issue', '2'], { REFACTOR_ISSUES_JSON: issues });
    assert.equal(unmapped.code, 1);
    assert.match(unmapped.err, /not in the issue-ticket map and no --ticket/);
    const ok = await runMain(['--repo', r, '--map', MAP({}), '--issue', '2', '--ticket', 't/1'], { REFACTOR_ISSUES_JSON: issues });
    assert.equal(ok.code, 0, ok.err);
  } finally { done(); }
});

test('the checked-in map holds exactly the TL\'s 11 issues (p/9#1140)', () => {
  const map = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-ticket-map.json'), 'utf8'));
  assert.deepEqual(Object.entries(map).sort(), Object.entries({
    5065: 't/1032', 4949: 't/1032', 4908: 't/1032', 4907: 't/1032', 3130: 't/1032', 3267: 't/1033', 4964: 't/1034',
    4275: 't/1035', 4088: 't/1035', 3254: 't/1035', 3255: 't/1035',
  }).sort());
});

test('capTestFiles (t/1292): under the cap the list is unchanged; over it, tests naming the function stay first and the command fits', () => {
  const prefix = 'cd taxonomy-editor && pnpm exec vitest run ';
  const few = ['src/a.test.ts', 'src/b.test.ts'];
  assert.deepEqual(capTestFiles(few, { prefix }), { kept: few, dropped: 0 });
  const many = Array.from({ length: 150 }, (_, i) => `src/server/storage/__tests__/some-long-directory-name/test-file-${String(i).padStart(3, '0')}.test.ts`);
  assert.ok(prefix.length + many.join(' ').length > 7000, 'the fixture is longer than the 150-file case that cmd.exe refused');
  const named = new Set([many[140], many[149]]);
  const { kept, dropped } = capTestFiles(many, { prefix, named });
  assert.ok((prefix + kept.join(' ')).length <= MAX_TEST_COMMAND_CHARS);
  assert.equal(kept.length + dropped, 150);
  assert.ok(dropped > 0);
  assert.deepEqual(kept.slice(0, 2), [many[140], many[149]], 'the files naming the function come first');
});

test('testPlan (t/1292): a file with 150 importing tests gets a command under the cmd.exe limit and a WARN, the named test kept', () => {
  const { r, put, done } = scratchRepo();
  const warns = []; const realWrite = process.stderr.write;
  try {
    put('taxonomy-editor/src/server/storage/fileIO.ts', 'export const a = 1;\n');
    for (let i = 0; i < 150; i += 1) {
      const n = String(i).padStart(3, '0');
      put(`taxonomy-editor/src/server/storage/__tests__/a-rather-long-directory-name-for-the-test-${n}/importer-${n}.test.ts`, `import { a } from '../../fileIO';\n${i === 120 ? '// readJsonFile\n' : ''}`);
    }
    process.stderr.write = (m) => { warns.push(String(m)); return true; };
    const plan = testPlan(r, 'taxonomy-editor/src/server/storage/fileIO.ts', 'readJsonFile');
    process.stderr.write = realWrite;
    assert.ok(plan.testCommand.length <= MAX_TEST_COMMAND_CHARS, `command is ${plan.testCommand.length} chars`);
    assert.match(plan.testCommand, /importer-120\.test\.ts/, 'the test naming the function is kept');
    assert.equal(plan.characterizationTest, null);
    assert.ok(warns.some((w) => /^WARN packets: .*do not fit one command line/.test(w)), 'the drop is a WARN');
  } finally { process.stderr.write = realWrite; done(); }
});
