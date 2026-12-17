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
import { applyMutant, EXHAUSTIVE_MAX, firstFailingTest, generateMutants, MAX_MUTANTS, outputTail, runMutation, sampleSeed, scoreMutants, stratifiedSample } from './mutation.mjs';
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
// t/2362: runMutation now guards its target itself. These scratch repos are MAIN working trees, so the linked-worktree check (worktree-guard.mjs, tested on its own) is stood in for; every other
// refusal (out-of-tree, PSModulePath, node_modules, hard link, restore path) stays real. The refusal tests at the end of this file use the REAL guard.
export const TEST_TREE = { assertWorktree: (d) => d };
const go = (r, packet, o = {}) => runMutation(packet, { repoRoot: r, run: runShell, timeoutMs: 60000, measureOpts: MO, safeWrite: TEST_TREE, ...o });

test('generateMutants: every operator that has a site in the function is generated, in line order, inside the function only', needEslint, async () => {
  const ast = await parseTs(REAL_ROOT, 'src/a.mjs', SOURCE, MO);
  const g = generateMutants(ast, SOURCE, PACKET, MAX_MUTANTS, 0);   // t/2078: ask for the sample (the fixture is under EXHAUSTIVE_MAX sites)
  assert.ok(g.mutants.length > 0 && g.mutants.length <= MAX_MUTANTS, 'capped');
  const everySite = generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', SOURCE, MO), SOURCE, PACKET, 1000);
  assert.deepEqual([...new Set(everySite.mutants.map((m) => m.op))].sort(), ['B1', 'C1', 'C2', 'E1', 'O1', 'R1', 'S1', 'S2', 'T1'], 'this fixture has a site for every operator');
  assert.deepEqual(everySite.skipped, []);
  assert.equal(everySite.mutants.length, everySite.totalSites);
  assert.deepEqual([...g.mutants].map((m) => m.line), [...g.mutants].map((m) => m.line).sort((a, b) => a - b), 'deterministic order by line');
  assert.ok(g.mutants.every((m) => m.line >= 1 && m.line <= 13), 'never the function after it');
  assert.ok(!g.mutants.some((m) => /untouched literal/.test(applyMutant(SOURCE, m).split('\n')[14] ?? '') && /zzz/.test(applyMutant(SOURCE, m).split('\n')[14] ?? '')), 'other() is not mutated');
  const again = generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', SOURCE, MO), SOURCE, PACKET, MAX_MUTANTS, 0);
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
      // t/2078: the fixture is a scratch repo, not a .worktrees/ worktree; the guard itself is tested in worktree-guard.test.mjs.
      const code = await main([path.join(f.r, 'p.json'), '--repo', f.r, '--mutation'], { log: (l) => out.push(l), env: { ...process.env, REFACTOR_TOOLS_ROOT: TOOLS_ROOT }, assertTree: () => {} });
      return { code, out };
    };
    const strong = await run('node strong.mjs');
    assert.equal(strong.code, 0, strong.out.join('\n')); assert.match(strong.out[0], /^PASS mutation=/);
    const weak = await run('node weak.mjs');
    assert.equal(weak.code, 1); assert.match(weak.out[0], /^FAIL mutation=/);
  } finally { f.done(); }
});

// ---- t/1144: the cap samples the whole function (stratified over line bands), not its first 20 sites ----
const LONG_SRC = [
  'export function f(x, flag) {',
  '  let r = 0;',
  '  let s = 0;',
  ...Array.from({ length: 20 }, (_, i) => `  if (x === ${i + 1}) { r += ${i + 1}; }`),   // front half: tested
  ...Array.from({ length: 20 }, (_, i) => `  if (flag === ${i + 1}) { s += ${i + 1}; }`), // back half: nothing observes s
  '  return r;',
  '}',
  '',
].join('\n');
const LONG_END = LONG_SRC.split('\n').length - 1;
const LONG_PACKET = { ...PACKET, id: 'long1long1lo', function: 'f', startLine: 1, endLine: LONG_END, testCommand: 'node longtest.mjs' };
const LONG_TEST = `import { f } from './src/a.mjs';
import assert from 'node:assert/strict';
for (let k = 1; k <= 20; k++) assert.equal(f(k, 0), k);
assert.equal(f(0, 0), 0);
`;

test('t/1144 stratified cap: the sample covers every line band, in line order, and is reproducible (same input, same mutants)', needEslint, async () => {
  const ast = () => parseTs(REAL_ROOT, 'src/a.mjs', LONG_SRC, MO);
  const g = generateMutants(await ast(), LONG_SRC, LONG_PACKET, MAX_MUTANTS, 0);   // t/2078: the sample, asked for explicitly
  assert.ok(g.totalSites > MAX_MUTANTS, `fixture must exceed the cap: ${g.totalSites}`);
  assert.equal(g.mutants.length, MAX_MUTANTS);
  assert.deepEqual(g.bands, { covered: 4, of: 4 });
  const span = LONG_END;
  const band = (m) => Math.min(3, Math.floor(((m.line - 1) * 4) / span));
  for (let b = 0; b < 4; b++) assert.ok(g.mutants.filter((m) => band(m) === b).length >= 4, `band ${b} is represented`);
  assert.deepEqual(g.mutants.map((m) => m.line), g.mutants.map((m) => m.line).sort((a, b) => a - b), 'output stays in line order');
  assert.deepEqual(g.mutants.map((m) => m.id), g.mutants.map((_, i) => i + 1));
  const again = generateMutants(await ast(), LONG_SRC, LONG_PACKET, MAX_MUTANTS, 0);
  assert.deepEqual(again.mutants.map((m) => [m.op, m.start, m.replacement]), g.mutants.map((m) => [m.op, m.start, m.replacement]), 'reproducible');
  assert.ok(g.mutants.some((m) => m.line > 3 + 20), 'the back half is sampled (the old first-20 cut was all front half)');
});

test('t/1144 a short function still gets ALL its sites (no sampling at or under the cap), and every site of a long one is reachable with a bigger cap', needEslint, async () => {
  const ast = await parseTs(REAL_ROOT, 'src/a.mjs', SOURCE, MO);
  const all = generateMutants(ast, SOURCE, PACKET, 1000);
  if (all.totalSites <= MAX_MUTANTS) assert.equal(generateMutants(ast, SOURCE, PACKET).mutants.length, all.totalSites);
  const tiny = 'export function t(a) {\n  if (a) { return 1; }\n  return 2;\n}\n';
  const g = generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', tiny, MO), tiny, { startLine: 1, endLine: 4 });
  assert.equal(g.mutants.length, g.totalSites, 'every site kept');
  assert.ok(g.mutants.length > 0 && g.mutants.length < MAX_MUTANTS);
  assert.equal(generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', LONG_SRC, MO), LONG_SRC, LONG_PACKET, 1000).mutants.length, generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', LONG_SRC, MO), LONG_SRC, LONG_PACKET, 1000).totalSites);
});

test('t/1144 a function whose BACK half is untested FAILS, though the first 20 sites in source order are all killed (red arm: the old cut passed it)', needEslint, async () => {
  const f = fixture({ 'longtest.mjs': LONG_TEST });
  try {
    fs.writeFileSync(f.abs, LONG_SRC); f.git('add', '-A'); f.git('commit', '-q', '-m', 'long');
    const res = await go(f.r, LONG_PACKET);
    assert.equal(res.pass, false, `${res.line}\n${res.detail.join('\n')}`);
    assert.equal(res.unknown, false);
    assert.match(res.line, /^FAIL mutation=\d+\/\d+ \(\d+%\) .* bands=4\/4/);
    const pct = Number(/\((\d+)%\)/.exec(res.line)[1]);
    assert.ok(pct < 80, res.line);
    assert.ok(res.detail.some((l) => /^SURVIVED #\d+ .* line (2[4-9]|3\d|4\d)\b/.test(l)), 'a back-half survivor is named');
    // The old behaviour: the first MAX_MUTANTS sites in source order were all front half and would all die.
    const ast = await parseTs(f.r, 'src/a.mjs', LONG_SRC, MO);
    const everySite = generateMutants(ast, LONG_SRC, LONG_PACKET, 1000).mutants.slice(0, MAX_MUTANTS);
    assert.ok(everySite.every((m) => m.line <= 23), 'the first 20 sites in source order are all in the tested front half');
  } finally { f.done(); }
});

test('t/1144 the gate line reports the bands covered; a defended long function still PASSES at the 80% bar when every band is defended', needEslint, async () => {
  const full = LONG_SRC.replace('return r;', 'return r + s;');
  const test2 = `import { f } from './src/a.mjs';
import assert from 'node:assert/strict';
for (let k = 1; k <= 20; k++) { assert.equal(f(k, 0), k); assert.equal(f(0, k), k); assert.equal(f(k, k), 2 * k); }
assert.equal(f(0, 0), 0);
assert.equal(f(99, 99), 0);
`;
  const f = fixture({ 'longtest.mjs': test2 });
  try {
    fs.writeFileSync(f.abs, full); f.git('add', '-A'); f.git('commit', '-q', '-m', 'long2');
    const res = await go(f.r, { ...LONG_PACKET, endLine: full.split('\n').length - 1 });
    assert.match(res.line, /^PASS mutation=\d+\/\d+ .* bands=4\/4/, `${res.line}\n${res.detail.join('\n')}`);
  } finally { f.done(); }
});

test('t/2078 exhaustive: a range with EXHAUSTIVE_MAX sites or fewer runs EVERY site (no sample); above it the sample of MAX_MUTANTS stays', needEslint, async () => {
  const ast = () => parseTs(REAL_ROOT, 'src/a.mjs', LONG_SRC, MO);
  const all = generateMutants(await ast(), LONG_SRC, LONG_PACKET);
  assert.ok(all.totalSites > MAX_MUTANTS && all.totalSites <= EXHAUSTIVE_MAX, `fixture between the cap and the exhaustive bound: ${all.totalSites}`);
  assert.equal(all.exhaustive, true);
  assert.equal(all.mutants.length, all.totalSites, 'every site runs');
  const sampled = generateMutants(await ast(), LONG_SRC, LONG_PACKET, MAX_MUTANTS, all.totalSites - 1);   // a bound just under the site count
  assert.equal(sampled.exhaustive, false);
  assert.equal(sampled.mutants.length, MAX_MUTANTS, 'over the bound: the sample');
});

test('t/2078 exhaustive: packet field mutation: "all" forces every site above the bound; absent means the default rule', needEslint, async () => {
  const ast = () => parseTs(REAL_ROOT, 'src/a.mjs', LONG_SRC, MO);
  const forced = generateMutants(await ast(), LONG_SRC, { ...LONG_PACKET, mutation: 'all' }, MAX_MUTANTS, 0);
  assert.equal(forced.exhaustive, true);
  assert.equal(forced.mutants.length, forced.totalSites);
  const dflt = generateMutants(await ast(), LONG_SRC, LONG_PACKET, MAX_MUTANTS, 0);
  assert.equal(dflt.exhaustive, false, 'mutation: "all" is off by default');
});

test('t/2078 exhaustive: runMutation refuses a "mutation" field other than "all"', async () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't2078-mf-'));
  await assert.rejects(() => runMutation({ id: 'x', file: 'a.mjs', startLine: 1, endLine: 2, testCommand: 'node -e "0"', mutation: 'some' }, { repoRoot: r, run: async () => ({ status: 0, out: '' }), timeoutMs: 1000, measureOpts: MO }),
    (e) => e.actionable === true && /the only value is "all"/.test(e.message));
});


// t/2078 (DevOps Lead p/387#35): the drawn set is the same for comment-only and whitespace-only edits, and different for a real code edit.
const NL = String.fromCharCode(10);
const sig = (g) => g.mutants.map((m) => `${m.op}|${m.before}|${m.after}`);
const sampleOf = async (src, packet) => generateMutants(await parseTs(REAL_ROOT, 'src/a.mjs', src, MO), src, packet, MAX_MUTANTS, 0);   // force the sample

test('t/2078 seed: a comment-only edit (same lines) and a whitespace-only edit draw the SAME sites', needEslint, async () => {
  const base = await sampleOf(LONG_SRC, LONG_PACKET);
  assert.ok(base.totalSites > MAX_MUTANTS, 'the fixture is sampled');
  const commented = LONG_SRC.split(NL).map((l, i) => (i > 0 && i < LONG_END - 1 && i % 3 === 0 && l.trim() !== '' ? `${l} // note ${i}` : l)).join(NL);
  assert.notEqual(commented, LONG_SRC);
  assert.deepEqual(sig(await sampleOf(commented, LONG_PACKET)), sig(base), 'trailing comments change nothing');
  const respaced = LONG_SRC.split(NL).map((l, i) => (i > 0 && i < LONG_END - 1 ? `  ${l}` : l)).join(NL);
  assert.notEqual(respaced, LONG_SRC);
  assert.deepEqual(sig(await sampleOf(respaced, LONG_PACKET)), sig(base), 'indentation changes nothing');
});

test('t/2078 seed: comment LINES inserted inside the range (the packet range widened to match) draw the SAME sites', needEslint, async () => {
  const base = await sampleOf(LONG_SRC, LONG_PACKET);
  const at = [3, Math.floor(LONG_END / 2), LONG_END - 3];
  const out = [];
  LONG_SRC.split(NL).forEach((l, i) => { if (at.includes(i)) out.push('  // an inserted comment line', ''); out.push(l); });
  const shifted = { ...LONG_PACKET, endLine: LONG_PACKET.endLine + 2 * at.length };
  assert.deepEqual(sig(await sampleOf(out.join(NL), shifted)), sig(base));
});

test('t/2078 seed: a real code edit draws a DIFFERENT set', needEslint, async () => {
  const base = await sampleOf(LONG_SRC, LONG_PACKET);
  const lines = LONG_SRC.split(NL);
  const i = lines.findIndex((l, k) => k > 0 && /return/.test(l));
  assert.ok(i > 0, 'the fixture has a return to edit');
  lines.splice(i, 0, '  if (a === 99) return 99;');
  const edited = await sampleOf(lines.join(NL), { ...LONG_PACKET, endLine: LONG_PACKET.endLine + 1 });
  assert.notDeepEqual(sig(edited), sig(base));
});

// Quality p/375#104 (3): exactly EXHAUSTIVE_MAX sites is exhaustive ("150 sites or fewer"); one more is sampled.
test('t/2078 exhaustive: exactly exhaustiveMax sites runs every site; exhaustiveMax one below the count samples', needEslint, async () => {
  const ast = () => parseTs(REAL_ROOT, 'src/a.mjs', LONG_SRC, MO);
  const n = generateMutants(await ast(), LONG_SRC, LONG_PACKET).totalSites;
  const at = generateMutants(await ast(), LONG_SRC, LONG_PACKET, MAX_MUTANTS, n);
  assert.equal(at.exhaustive, true);
  assert.equal(at.mutants.length, n);
  const below = generateMutants(await ast(), LONG_SRC, LONG_PACKET, MAX_MUTANTS, n - 1);
  assert.equal(below.exhaustive, false);
  assert.equal(EXHAUSTIVE_MAX, 150, 'the bound the TL set (p/374#156)');
});

// Quality p/375#104 (4): each part of the seed matters, and whitespace inside a site's code does not.
test('t/2078 sampleSeed: changes with the operator, the original code or the replacement; not with whitespace inside the code', () => {
  const src = 'a  >\n   b; c + d;';
  const site = (op, start, end, replacement) => ({ op, start, end, replacement, line: 1 });
  const base = [site('O1', 0, 9, 'a >= b'), site('O1', 11, 16, 'c - d')];
  const seed = sampleSeed(base, src);
  assert.notEqual(sampleSeed([site('C1', 0, 9, 'a >= b'), base[1]], src), seed, 'the operator');
  assert.notEqual(sampleSeed([site('O1', 0, 9, 'a <= b'), base[1]], src), seed, 'the replacement');
  assert.notEqual(sampleSeed([base[0], site('O1', 11, 16, 'c - d')], 'a  >\n   b; c * d;'), seed, 'the original code');
  const respaced = 'a >\tb   ; c + d;';
  const at = (s, x) => [s.indexOf(x), s.indexOf(x) + x.length];
  assert.equal(sampleSeed([site('O1', ...at(respaced, 'a >\tb'), 'a >=   b'), site('O1', ...at(respaced, 'c + d'), 'c - d')], respaced), seed, 'whitespace inside the code and the replacement is collapsed');
  assert.equal(sampleSeed([], src), '');
});

test('t/2078 seed: a multi-line site re-indented draws the SAME set (the site text itself changes whitespace)', needEslint, async () => {
  const NLs = String.fromCharCode(10);
  const lines = LONG_SRC.split(NLs);
  // join each 'if (' line with the next so a site spans two lines, then re-indent only the continuation
  const joined = lines.map((l, i) => (i > 0 && i < LONG_END - 2 && /\bif \(/.test(l) ? l.replace(/\) /, ')' + NLs + '    ') : l)).join(NLs);
  const extra = joined.split(NLs).length - lines.length;
  if (extra === 0) return;   // the fixture has no if-line to split; the pure sampleSeed test above covers the rule
  const reind = joined.replace(new RegExp(NLs + '    ', 'g'), NLs + '        ');
  const packet = { ...LONG_PACKET, endLine: LONG_PACKET.endLine + extra };
  assert.deepEqual(sig(await sampleOf(reind, packet)), sig(await sampleOf(joined, packet)));
});

// Quality p/375#104 (5): runMutation passes the packet's mutation field to the generator (TS here; PS in mutation-ps.test.mjs).
test('t/2078 runMutation (TS): mutation: "all" on a range over the bound runs every site and says so', needEslint, async () => {
  const f = fixture();
  try {
    const all = await go(f.r, { ...PACKET, testCommand: 'node strong.mjs', mutation: 'all' }, { exhaustiveMax: 0 });
    const tail = all.detail[all.detail.length - 1];
    assert.match(tail, /exhaustive: mutation: all/);
    const [, run, sites] = /mutants: (\d+) run of (\d+) sites/.exec(tail);
    assert.equal(run, sites, 'every site ran');
    const sampled = await go(f.r, { ...PACKET, testCommand: 'node strong.mjs' }, { exhaustiveMax: 0 });
    assert.match(sampled.detail[sampled.detail.length - 1], /sample, cap 20/);
  } finally { f.done(); }
});

// Quality p/375#104 (6): only the string "all" is accepted.
test('t/2078 runMutation refuses mutation: true (and other non-"all" values)', async () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't2078-mt-'));
  for (const v of [true, 1, 'ALL', null]) {
    await assert.rejects(() => runMutation({ id: 'x', file: 'a.mjs', startLine: 1, endLine: 2, testCommand: 'node -e "0"', mutation: v }, { repoRoot: r, run: async () => ({ status: 0, out: '' }), timeoutMs: 1000, measureOpts: MO }),
      (e) => e.actionable === true && /the only value is "all"/.test(e.message), String(v));
  }
});

// Quality p/375#104 (7): two sites on one line count as ONE line for the bands.
test('t/2078 bands: sites on the same line count as one site line', () => {
  const mk = (line, k) => ({ op: 'S1', start: line * 100 + k, end: line * 100 + k + 1, replacement: 'z', line });
  const sites = [mk(1, 0), mk(1, 1), mk(1, 2), mk(1, 3), mk(1, 4), mk(1, 5), mk(2, 0), mk(3, 0), mk(4, 0)];
  const { picked, bands } = stratifiedSample(sites, { cap: 4, seedText: 's' });
  assert.deepEqual(bands, { covered: 4, of: 4 }, 'four distinct site lines make four bands');
  assert.deepEqual([...new Set(picked.map((m) => m.line))].sort(), [1, 2, 3, 4]);
});

// ---- t/2282: the baseline failure carries the tail of the failing run (CI showed only 'exit 1'; RefactorerComplex #7493, run 49682102040) ----
test('t/2282 outputTail: the LAST lines (default 40), capped by characters with the END kept; CRLF tidied; nothing -> empty', () => {
  const many = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\r\n') + '\r\n\r\n';
  const t = outputTail(many);
  assert.equal(t.split('\n').length, 40);
  assert.ok(t.startsWith('line 61') && t.endsWith('line 100'), t);
  assert.ok(!t.includes('\r'));
  assert.equal(outputTail(many, 3), 'line 98\nline 99\nline 100');
  const capped = outputTail('x'.repeat(10000) + '\nEND-MARKER', 40, 100);
  assert.ok(capped.length <= 103 && capped.endsWith('END-MARKER') && capped.startsWith('...'), capped.slice(0, 20));
  for (const none of ['', '   \n', null, undefined]) assert.equal(outputTail(none), '', String(none));
});

test('t/2282: a failing baseline\'s error contains the tail of that run (the failing test is named), and says so when the run printed nothing', needEslint, async () => {
  const f = fixture();
  try {
    f.put('strong.mjs', "console.log('BASELINE-MARKER-9137');\nthrow new Error('red-9137');\n");
    await assert.rejects(go(f.r, PACKET), (e) => /do not pass on the unmutated original/.test(e.message) && /Last lines of that run:/.test(e.message) && /BASELINE-MARKER-9137/.test(e.message) && /red-9137/.test(e.message));
    const quiet = await runMutation(PACKET, { repoRoot: f.r, run: async () => ({ status: 1, out: '', timedOut: false, spawnError: null }), timeoutMs: 1000, measureOpts: MO, safeWrite: TEST_TREE }).catch((e) => e);
    assert.match(quiet.message, /\(that run printed no output\)/);
  } finally { f.done(); }
});

// t/2406: a killed earlier run left its mutant in the file (and a journal entry in the worktree's git dir). The NEXT run restores it BEFORE its dirty check (a leftover mutant would read as a dirty file and refuse the run).
test('t/2406: runMutation starts by restoring a killed run\'s mutant from the journal (one WARN), then proceeds; the file ends byte-identical to the commit', needEslint, async () => {
  const f = fixture();
  try {
    const { recordMutant } = await import('./mutant-journal.mjs');
    const jdir = path.join(f.r, '.git', 'aitriad-mutant-journal');
    const original = fs.readFileSync(f.abs); const mutant = Buffer.from(original.toString('utf8').replace('x > 2', 'x < 2'));
    recordMutant(jdir, { real: fs.realpathSync.native(f.abs), original, mutant, pid: 999999 });   // the kill sequence: journal, then write the mutant, then die
    fs.writeFileSync(f.abs, mutant);
    assert.notEqual(sha(f.abs), crypto.createHash('sha256').update(original).digest('hex'), 'the mutant is in the file');
    const warns = [];
    await go(f.r, PACKET, { safeWrite: { ...TEST_TREE, warn: (l) => warns.push(l) }, run: async () => ({ status: 0, out: '', timedOut: false, spawnError: null }) });
    assert.equal(sha(f.abs), crypto.createHash('sha256').update(original).digest('hex'), 'restored to the committed bytes');
    assert.equal(warns.filter((w) => /left its mutant in/.test(w)).length, 1, JSON.stringify(warns));
    assert.deepEqual(fs.readdirSync(jdir), [], 'the journal is empty again after the run');
  } finally { f.done(); }
});

test('t/2416: the cap counts the BASE run (a 5 s base run with a 4 s cap runs no mutant: UNKNOWN), and an uncapped run logs the start line and one line per mutant', needEslint, async () => {
  const f = fixture();
  try {
    let clock = 0;
    let calls = 0;
    const slowBase = async (cmd, o) => { const r = await runShell(cmd, o); if (++calls === 1) clock += 5000; return r; };
    const res = await go(f.r, PACKET, { run: slowBase, now: () => clock, capMs: 4000 });
    assert.equal(res.unknown, true, 'the base run alone used the cap');
    assert.match(res.line, /\(0 of \d+ mutants run inside the/);

    const lines = [];
    const ok = await go(f.r, PACKET, { log: (l) => lines.push(l) });
    assert.match(lines[0], /^mutation: \d+ mutants of \d+ sites, base run \d+ s, cap \d+ s from the start of the base run \(expected end at most \d{4}-/);
    const perMutant = lines.filter((l) => /^mutant \d+\/\d+ #\S+ \S+ line \d+: (KILLED|SURVIVED|INVALID) in \d+ s \(elapsed \d+ s of \d+ s cap\)$/.test(l));
    assert.equal(perMutant.length, lines.length - 1, 'every line after the start line is one mutant');
    assert.ok(perMutant.length >= 1);
    assert.equal(ok.unknown, false);
  } finally { f.done(); }
});
