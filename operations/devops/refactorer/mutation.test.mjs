// t/1095 part 3: verify.mjs --mutation (mutation.mjs). A fixture git repo holds one function with sites for every operator, a STRONG test
// that defends it and a WEAK test that only asserts it does not throw (the pilot's case: 6 of 8 and 5 of 5 faults survived). Needs
// taxonomy-editor's node_modules for the parser (REFACTOR_TOOLS_ROOT like the other refactorer tests); skips loudly without it.
// Run: node --test operations/devops/refactorer/mutation.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyMutant, firstFailingTest, generateMutants, MAX_MUTANTS, runMutation, scoreMutants } from './mutation.mjs';
import { main, runShell } from './verify.mjs';
import { parseTs } from './measure.mjs';

const REAL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOOLS_ROOT = process.env.REFACTOR_TOOLS_ROOT ? path.resolve(process.env.REFACTOR_TOOLS_ROOT) : REAL_ROOT;
let HAS_ESLINT = true;
try { createRequire(path.join(TOOLS_ROOT, 'taxonomy-editor', 'package.json')).resolve('typescript-eslint'); } catch { HAS_ESLINT = false; }
const needEslint = { skip: !HAS_ESLINT && 'taxonomy-editor/node_modules is not installed (set REFACTOR_TOOLS_ROOT)' };
const MO = { toolsRoot: TOOLS_ROOT };

const SOURCE = [
  'export function pick(items, level, log) {',               // 1
  '  if (!items) { throw new Error("items are required here"); }', // 2
  '  let out = [];',
  '  try {',
  '    out = items.map((x) => (x > 2 ? x * 2 : x));',         // 5
  '    log.push("processed " + items.length + " items");',    // 6
  '  } catch (err) {',
  '    log.push("failed to process");',                       // 8
  '    throw err;',
  '  }',
  '  if (level === "warn") { return out.length > 1 ? out : []; }', // 11
  '  return out;',
  '}',                                                         // 13
  '',
  'export function other() { return "untouched literal here"; }',
  '',
].join('\n');
const PACKET = { id: 'mut123mut123', file: 'src/a.mjs', function: 'pick', startLine: 1, endLine: 13, cc: 8, targetCc: 4, testCommand: 'node strong.mjs', characterizationTest: null, ticket: 't/1', issue: 1, fileBaseline: [] };

// The STRONG test: every observable of pick() is asserted, including the exact messages, the rethrow and the level branch.
const STRONG = `import { pick } from './src/a.mjs';
import assert from 'node:assert/strict';
const log = [];
assert.deepEqual(pick([1, 3], 'x', log), [1, 6]);
assert.deepEqual(log, ['processed 2 items']);
assert.deepEqual(pick([1, 3], 'warn', []), [1, 6]);
assert.deepEqual(pick([5], 'warn', []), [], 'warn with one item is empty');
assert.deepEqual(pick([], 'x', []), []);
assert.throws(() => pick(null, 'x', []), /items are required here/);
const bad = { get length() { return 0; }, map() { throw new RangeError('boom'); } };
const log2 = [];
assert.throws(() => pick(bad, 'x', log2), RangeError);
assert.deepEqual(log2, ['failed to process']);
assert.deepEqual(pick([2, 3, 4], 'x', []), [2, 6, 8], 'boundary: 2 is not > 2');
`;
// The WEAK test: it only checks that the function does not throw (nothing about results, messages or the failure path).
const WEAK = `import { pick } from './src/a.mjs';
pick([1, 2, 3], 'x', []);
pick([1, 2, 3], 'warn', []);
`;

function fixture(extra = {}) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't1095-mut-'));
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
  const git = (...a) => execFileSync('git', ['-C', r, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))) });
  put('src/a.mjs', SOURCE); put('strong.mjs', STRONG); put('weak.mjs', WEAK);
  for (const [k, v] of Object.entries(extra)) put(k, v);
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'base');
  return { r, put, git, abs: path.join(r, 'src/a.mjs'), done: () => fs.rmSync(r, { recursive: true, force: true }) };
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const go = (r, packet, o = {}) => runMutation(packet, { repoRoot: r, run: runShell, timeoutMs: 60000, measureOpts: MO, ...o });

test('generateMutants: every operator that has a site in the function is generated, in line order, inside the function only', needEslint, async () => {
  const ast = await parseTs(REAL_ROOT, 'src/a.mjs', SOURCE, MO);
  const g = generateMutants(ast, SOURCE, PACKET);
  assert.ok(g.mutants.length > 0 && g.mutants.length <= MAX_MUTANTS, 'capped');
  const everySite = generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', SOURCE, MO), SOURCE, PACKET, 1000);
  assert.deepEqual([...new Set(everySite.mutants.map((m) => m.op))].sort(), ['B1', 'C1', 'C2', 'E1', 'O1', 'R1', 'S1', 'S2', 'T1'], 'this fixture has a site for every operator');
  assert.deepEqual(everySite.skipped, []);
  assert.equal(everySite.mutants.length, everySite.totalSites);
  assert.deepEqual([...g.mutants].map((m) => m.line), [...g.mutants].map((m) => m.line).sort((a, b) => a - b), 'deterministic order by line');
  assert.ok(g.mutants.every((m) => m.line >= 1 && m.line <= 13), 'never the function after it');
  assert.ok(!g.mutants.some((m) => /untouched literal/.test(applyMutant(SOURCE, m).split('\n')[14] ?? '') && /zzz/.test(applyMutant(SOURCE, m).split('\n')[14] ?? '')), 'other() is not mutated');
  const again = generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', SOURCE, MO), SOURCE, PACKET);
  assert.deepEqual(again.mutants.map((m) => [m.op, m.start, m.replacement]), g.mutants.map((m) => [m.op, m.start, m.replacement]), 'same input, same mutants');
  // Every mutant parses (none of the generated ones is INVALID for this fixture).
  for (const m of g.mutants) await parseTs(REAL_ROOT, 'src/a.mjs', applyMutant(SOURCE, m), MO);
});

test('a function with a DEFENDING test kills the faults: PASS at the 80% bar; the file is byte-identical afterwards', needEslint, async () => {
  const f = fixture();
  try {
    const before = sha(f.abs);
    const res = await go(f.r, PACKET);
    assert.match(res.line, /^PASS mutation=\d+\/\d+ \((\d+)%\) valid=\d+ invalid=\d+ bar=80% min=5/, `${res.line}\n${res.detail.join('\n')}`);
    const pct = Number(/\((\d+)%\)/.exec(res.line)[1]);
    assert.ok(pct >= 80, res.line);
    assert.equal(sha(f.abs), before, 'restored byte-for-byte');
    assert.equal(f.git('status', '--porcelain').trim(), '', 'the worktree is clean');
    assert.ok(res.detail.some((l) => /^  #1 /.test(l)), 'a line per mutant');
    assert.ok(res.detail.some((l) => /skipped operators/.test(l)));
  } finally { f.done(); }
});

test('the SAME function with a test that only asserts it does not throw leaves the faults surviving: UNDEFENDED, with the survivors named', needEslint, async () => {
  const f = fixture();
  try {
    const before = sha(f.abs);
    const res = await go(f.r, { ...PACKET, testCommand: 'node weak.mjs' });
    assert.equal(res.pass, false); assert.equal(res.unknown, false);
    assert.match(res.line, /^FAIL mutation=\d+\/\d+ \(\d+%\)/);
    const pct = Number(/\((\d+)%\)/.exec(res.line)[1]);
    assert.ok(pct < 80, `the weak test must not reach the bar: ${res.line}`);
    const survivors = res.detail.filter((l) => /^SURVIVED #\d+ [A-Z]\d line \d+: `.*` -> `.*`$/.test(l));
    assert.ok(survivors.length >= 4, survivors.join('\n'));
    assert.equal(sha(f.abs), before, 'restored byte-for-byte');
  } finally { f.done(); }
});

test('fewer than 5 valid mutants is not a pass (too small to judge), and the score arithmetic is over the valid mutants only', () => {
  const r = (status) => ({ status });
  assert.deepEqual(scoreMutants([r('KILLED'), r('KILLED'), r('KILLED'), r('KILLED')]), { killed: 4, survived: 0, invalid: 0, valid: 4, rate: 1, tooFew: true, pass: false });
  const five = scoreMutants([r('KILLED'), r('KILLED'), r('KILLED'), r('KILLED'), r('SURVIVED'), r('INVALID')]);
  assert.deepEqual([five.valid, five.invalid, five.rate, five.pass], [5, 1, 0.8, true], '4 of 5 valid is exactly the bar; INVALID is not counted');
  assert.equal(scoreMutants([r('KILLED'), r('KILLED'), r('KILLED'), r('SURVIVED'), r('SURVIVED')]).pass, false, '60% is under the bar');
  assert.equal(firstFailingTest(' FAIL  src/a.test.ts > pick > rethrows\nAssertionError'), 'src/a.test.ts > pick > rethrows');
});

test('a small function (under 5 valid mutants) reports too few valid mutants as FAIL', needEslint, async () => {
  const small = 'export function tiny(x) {\n  return x + 1;\n}\n';
  const f = fixture({ 'src/t.mjs': small, 'tiny.mjs': "import { tiny } from './src/t.mjs'; if (tiny(1) !== 2) throw new Error('x');\n" });
  try {
    const res = await go(f.r, { ...PACKET, file: 'src/t.mjs', function: 'tiny', startLine: 1, endLine: 3, testCommand: 'node tiny.mjs' });
    assert.equal(res.pass, false);
    assert.match(res.line, /too few valid mutants \(\d < 5\)/);
  } finally { f.done(); }
});

test('a packet whose characterization test does not exist yet is UNDEFENDED by definition (mutation=n/a); the model does not judge its own test', needEslint, async () => {
  const f = fixture();
  try {
    const res = await go(f.r, { ...PACKET, characterizationTest: { path: 'src/a.characterization.test.mjs', note: 'write first' } });
    assert.equal(res.pass, false);
    assert.match(res.line, /^FAIL mutation=n\/a .*does not exist yet/);
    assert.ok(res.detail.some((l) => /owner or the Tech Lead writes it and regenerates the packet/.test(l)));
  } finally { f.done(); }
});

test('it refuses to run on a file that differs from HEAD, or when the unmutated tests already fail (errors, not a score)', needEslint, async () => {
  const f = fixture();
  try {
    fs.appendFileSync(f.abs, '// changed\n');
    await assert.rejects(go(f.r, PACKET), /differs from HEAD/);
    f.git('checkout', '--', 'src/a.mjs');
    const pristine = sha(f.abs);
    f.put('strong.mjs', "throw new Error('red');\n");
    await assert.rejects(go(f.r, PACKET), /do not pass on the unmutated original/);
    assert.equal(sha(f.abs), pristine, 'nothing was mutated');
  } finally { f.done(); }
});

test('the same length check as the tests applies, and a run past the cap is UNKNOWN (never a guessed percentage)', needEslint, async () => {
  const f = fixture({ 'slow.mjs': "import { pick } from './src/a.mjs'; await new Promise((r) => setTimeout(r, 700)); pick([1], 'x', []);\n" });
  const pristine = sha(f.abs);
  try {
    await assert.rejects(go(f.r, { ...PACKET, testCommand: `node weak.mjs ${'x'.repeat(200)}` }, { assertFits: (c) => { if (c.length > 100) throw new Error('command line too long'); } }), /too long/);
    const res = await go(f.r, { ...PACKET, testCommand: 'node slow.mjs' }, { capMs: 1000 });
    assert.equal(res.unknown, true); assert.equal(res.pass, false);
    assert.match(res.line, /^UNKNOWN mutation=timeout \(\d+ of \d+ mutants run inside the \d+ minute cap; no percentage is guessed\)/);
    assert.equal(sha(f.abs), pristine, 'restored after the partial run');
  } finally { f.done(); }
});

test('verify.mjs --mutation: the CLI mode prints the line and the detail and exits 0 (PASS) or 1 (UNDEFENDED)', needEslint, async () => {
  const f = fixture();
  try {
    const run = async (testCommand) => {
      fs.writeFileSync(path.join(f.r, 'p.json'), JSON.stringify({ ...PACKET, testCommand }));
      const out = [];
      const code = await main([path.join(f.r, 'p.json'), '--repo', f.r, '--mutation'], { log: (l) => out.push(l), env: { ...process.env, REFACTOR_TOOLS_ROOT: TOOLS_ROOT } });
      return { code, out };
    };
    const strong = await run('node strong.mjs');
    assert.equal(strong.code, 0, strong.out.join('\n')); assert.match(strong.out[0], /^PASS mutation=/);
    const weak = await run('node weak.mjs');
    assert.equal(weak.code, 1); assert.match(weak.out[0], /^FAIL mutation=/);
  } finally { f.done(); }
});
