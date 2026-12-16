// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2376: the PIN test for operations/devops/prepush-completeness-tests.json (every listed path exists, so a rename cannot silently drop a completeness test) and the unit tests of
// run-completeness-tests.mjs (matching, one vitest call, exit 1 on a failed assertion, exit 3 on a failure to RUN, the visible override). vitest is injected, so only the last test runs the real one
// and it is skipped when taxonomy-editor/node_modules is not installed.
// Run: node --test operations/devops/prepush-completeness-tests.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { globToRegExp, parseEntries, selectEntries, parseVitestJson, failureReport, main, DATA_FILE } from './run-completeness-tests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA_TEXT = fs.readFileSync(path.join(ROOT, DATA_FILE), 'utf8');
const ENTRIES = parseEntries(DATA_TEXT);

test('PIN: the data file parses and every listed test file EXISTS (a rename or delete fails here, not silently in a hook)', () => {
  assert.ok(ENTRIES.length >= 4);
  for (const e of ENTRIES) {
    assert.ok(fs.existsSync(path.join(ROOT, e.test)), `${e.id}: ${e.test} does not exist (renamed or deleted? update ${DATA_FILE})`);
    assert.match(e.test, /\.test\.(ts|tsx)$/, `${e.id}: a vitest test file`);
    assert.ok(e.owner.length > 1, `${e.id}: owner`);
    assert.ok(typeof e.why === 'string' && e.why.length > 10, `${e.id}: say why it is on the list`);
    if (e.ciOnly === true) assert.ok(String(e.ciOnlyReason ?? '').length > 5, `${e.id}: a ci-only entry needs a reason`);
  }
});

test('PIN: every whenChanged glob points at something that exists (its static prefix is a real file or folder), and ids are unique', () => {
  const ids = ENTRIES.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const e of ENTRIES) for (const g of e.whenChanged) {
    const prefix = g.split(/[*?]/)[0];
    const dirOrFile = prefix.endsWith('/') ? prefix : (prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/') + 1) : prefix);
    assert.ok(dirOrFile === '' ? false : fs.existsSync(path.join(ROOT, dirOrFile)), `${e.id}: the glob ${g} points at ${dirOrFile}, which does not exist`);
  }
});

test('PIN: the four tests the TL named are on the list (the 12-16 misses: promptCatalog, RuntimeConfigPanel; the registries: promptParity, behaviourRevision)', () => {
  const tests = ENTRIES.map((e) => e.test);
  for (const t of ['taxonomy-editor/src/renderer/data/promptCatalog.lint.test.ts', 'taxonomy-editor/src/renderer/components/settings/RuntimeConfigPanel.test.tsx', 'lib/debate/promptParity.test.ts', 'lib/debate/calibrationLogger/behaviourRevision.test.ts']) assert.ok(tests.includes(t), t);
});

test('globToRegExp: ** crosses folders, * does not, ? is one character, dots are literal', () => {
  const m = (g, f) => globToRegExp(g).test(f);
  assert.ok(m('lib/debate/**', 'lib/debate/a.ts')); assert.ok(m('lib/debate/**', 'lib/debate/prompts/x/y.ts')); assert.ok(!m('lib/debate/**', 'lib/debater/a.ts'));
  assert.ok(m('lib/debate/prompts/**', 'lib/debate/prompts/glossary.ts')); assert.ok(!m('lib/debate/prompts/**', 'lib/debate/promptsX/a.ts'));
  assert.ok(m('a/*.ts', 'a/b.ts')); assert.ok(!m('a/*.ts', 'a/b/c.ts')); assert.ok(!m('a/*.ts', 'a/bXts'));
  assert.ok(m('ai-usages.json', 'ai-usages.json')); assert.ok(!m('ai-usages.json', 'ai-usagesXjson'));
  assert.ok(m('taxonomy-editor/src/server/runtimeConfig*', 'taxonomy-editor/src/server/runtimeConfig.ts')); assert.ok(m('x/**/y.ts', 'x/y.ts')); assert.ok(m('x/**/y.ts', 'x/a/b/y.ts'));
  assert.ok(m('a/?.ts', 'a/b.ts')); assert.ok(!m('a/?.ts', 'a/bb.ts'));
});

test('selectEntries maps changed files to the tests that check them, on the REAL data file', () => {
  const ids = (files) => selectEntries(ENTRIES, files).run.map((e) => e.id).sort();
  assert.deepEqual(ids(['lib/debate/prompts/newPrompt.ts']), ['behaviour-revision', 'prompt-catalog', 'prompt-parity']);
  assert.deepEqual(ids(['taxonomy-editor/src/server/runtimeConfig.ts']), ['runtime-config-panel']);
  assert.deepEqual(ids(['ai-usages.json']), ['usage-real-gate', 'usage-registry']);
  assert.deepEqual(ids(['lib/debate/helpers.ts']), ['behaviour-revision']);
  assert.deepEqual(ids(['docs/README.md', 'operations/devops/x.mjs']), []);
  assert.deepEqual(ids(['lib\\debate\\prompts\\a.ts']), ['behaviour-revision', 'prompt-catalog', 'prompt-parity'], 'Windows separators');
  const slow = [{ id: 'slow', test: 't.test.ts', runner: 'vitest', owner: 'x', whenChanged: ['a/**'], ciOnly: true, ciOnlyReason: 'over 60 s' }, ...ENTRIES];
  const s = selectEntries(slow, ['a/b.ts']);
  assert.deepEqual(s.run, []); assert.deepEqual(s.ciOnly.map((e) => e.id), ['slow']);
});

test('parseEntries refuses a malformed data file (each is reported, so main() exits 3 and warns)', () => {
  const ok = { id: 'a', test: 'a.test.ts', runner: 'vitest', owner: 'o', whenChanged: ['a/**'] };
  const bad = (d, re) => assert.throws(() => parseEntries(typeof d === 'string' ? d : JSON.stringify(d)), re);
  bad('{not json', /not JSON/); bad({}, /no "tests" array/); bad({ tests: [{ ...ok, id: '' }] }, /no "id"/); bad({ tests: [{ ...ok, whenChanged: [] }] }, /non-empty list/);
  bad({ tests: [{ ...ok, runner: 'jest' }] }, /unknown runner/); bad({ tests: [ok, ok] }, /listed twice/);
  assert.equal(parseEntries(JSON.stringify({ tests: [ok] })).length, 1);
});

const vitestJson = (files) => JSON.stringify({ numTotalTests: 0, testResults: files });
const passFile = (name) => ({ name, status: 'passed', assertionResults: [{ status: 'passed', title: 'ok', ancestorTitles: ['d'] }, { status: 'passed', title: 'ok2', ancestorTitles: ['d'] }] });

test('parseVitestJson: counts passes, lists each failed assertion with its message, and refuses output it cannot trust (garbage, no tests, a file that did not load)', () => {
  const ok = parseVitestJson(`noise\n${vitestJson([passFile('/r/a.test.ts')])}\n`);
  assert.deepEqual([ok.ok, ok.total, ok.passed, ok.failed.length], [true, 2, 2, 0]);
  const f = parseVitestJson(vitestJson([{ name: '/r/ai-triad-research/lib/debate/promptParity.test.ts', status: 'failed', assertionResults: [{ status: 'passed', title: 'a' }, { status: 'failed', title: 'every exported prompt has a case', ancestorTitles: ['parity'], failureMessages: ['AssertionError: foo.bar: exported prompt function with no parity case\n    at x\n    at y'] }] }]));
  assert.equal(f.ok, true); assert.equal(f.failed.length, 1); assert.equal(f.failed[0].name, 'parity > every exported prompt has a case'); assert.match(f.failed[0].message, /no parity case/);
  assert.equal(parseVitestJson('not json at all').ok, false);
  assert.equal(parseVitestJson(vitestJson([])).ok, false, 'ran no tests is not a pass');
  const l = parseVitestJson(vitestJson([{ name: '/r/b.test.ts', status: 'failed', message: 'Failed to resolve import "./gone"', assertionResults: [] }]));
  assert.equal(l.ok, false); assert.match(l.why, /did not load/);
});

test('failureReport names the file, the area owner, the test and the message', () => {
  const r = failureReport([{ file: 'C:/x/ai-triad-research/lib/debate/promptParity.test.ts', name: 'parity > a case is missing', message: 'AssertionError: no parity case' }], ENTRIES);
  assert.match(r, /FAILED  lib\/debate\/promptParity\.test\.ts  \(area owner: Debate Engine\)/); assert.match(r, /test: parity > a case is missing/); assert.match(r, /AssertionError: no parity case/);
});

function harness({ changed, vitest, env = {}, base = 'origin/main' } = {}) {
  const out = []; const errs = []; const calls = [];
  const git = (root, args) => { calls.push(args.join(' ')); return `${(changed ?? []).join('\n')}\n`; };
  const vt = (root, files) => { calls.push(`vitest ${files.join(' ')}`); return vitest ? vitest(files) : { ok: true, status: 0, stdout: vitestJson(files.map((f) => passFile(`/r/${f}`))) }; };
  const run = (argv) => main(argv ?? ['--base', base, '--repo', ROOT], { log: (l) => out.push(l), err: (l) => errs.push(l), env, git, vitest: vt });
  return { run, out, errs, calls };
}

test('main: the override skips and SAYS so; nothing is read or run', () => {
  const h = harness({ env: { AITRIAD_COMPLETENESS: 'skip' } });
  assert.equal(h.run(), 0); assert.match(h.out.join('\n'), /SKIPPED by AITRIAD_COMPLETENESS=skip/); assert.deepEqual(h.calls, []);
});

test('main: no matching change runs nothing and passes; a match runs ALL matched files in ONE vitest call and passes', () => {
  const none = harness({ changed: ['docs/a.md'] });
  assert.equal(none.run(), 0); assert.match(none.out.join('\n'), /no completeness test matches/); assert.ok(!none.calls.some((c) => c.startsWith('vitest')));
  const some = harness({ changed: ['lib/debate/prompts/new.ts', 'ai-usages.json'] });
  assert.equal(some.run(), 0);
  const vts = some.calls.filter((c) => c.startsWith('vitest'));
  assert.equal(vts.length, 1, 'ONE vitest call');
  for (const t of ['promptCatalog.lint.test.ts', 'promptParity.test.ts', 'behaviourRevision.test.ts', 'usageRegistry.test.ts', 'usageConfig.realGate.test.ts']) assert.ok(vts[0].includes(t), t);
  assert.ok(!vts[0].includes('RuntimeConfigPanel'), 'only the matched files');
  assert.match(some.out.join('\n'), /assertion\(s\) in \d+ file\(s\) passed/);
  assert.ok(some.calls.includes('diff --name-only origin/main...HEAD'));
});

test('main: prints one line per file with its counts, and a file vitest did not run is exit 3, never a pass (t/2376, Lead p/233#1630)', () => {
  const h = harness({ changed: ['ai-usages.json'] });
  assert.equal(h.run(), 0);
  const o = h.out.join('\n');
  assert.match(o, /taxonomy-editor\/src\/renderer\/data\/promptCatalog\.lint\.test\.ts|lib\/ai-client\/usageRegistry\.test\.ts: \d+ passed, 0 failed/);
  const skipped = harness({ changed: ['ai-usages.json'], vitest: () => ({ ok: true, status: 0, stdout: vitestJson([passFile('/r/lib/ai-client/usageRegistry.test.ts')]) }) });
  assert.equal(skipped.run(), 3); assert.match(skipped.out.join('\n'), /usageConfig\.realGate\.test\.ts: DID NOT RUN/); assert.match(skipped.errs.join('\n'), /ran no assertion in/);
});

test('main: a FAILED assertion BLOCKS (exit 1) and prints the assertion and the owner', () => {
  const failing = JSON.stringify({ testResults: [passFile('/r/lib/debate/promptParity.test.ts'), passFile('/r/lib/debate/calibrationLogger/behaviourRevision.test.ts'), { name: 'C:/x/ai-triad-research/taxonomy-editor/src/renderer/data/promptCatalog.lint.test.ts', status: 'failed', assertionResults: [{ status: 'failed', title: 'forward (builders): every discovered *Prompt builder is catalogued', ancestorTitles: ['promptCatalog registry lint'], failureMessages: ['AssertionError: leadImageQueryPrompt is not in the catalog'] }] }] });
  const h = harness({ changed: ['lib/debate/prompts/leadImageQuery.ts'], vitest: () => ({ ok: true, status: 1, stdout: failing }) });
  assert.equal(h.run(), 1);
  const e = h.errs.join('\n');
  assert.match(e, /FAILED  taxonomy-editor\/src\/renderer\/data\/promptCatalog\.lint\.test\.ts  \(area owner: Rosetta Stone\)/);
  assert.match(e, /leadImageQueryPrompt is not in the catalog/); assert.match(e, /the push is blocked/); assert.match(e, /AITRIAD_COMPLETENESS=skip/);
});

test('main: a failure to RUN is exit 3 with a WARN and never reads as a pass or a block (no vitest, a timeout, garbage output, a bad base, a bad data file, a missing test file, git failing)', () => {
  const cases = [
    ['no vitest', harness({ changed: ['ai-usages.json'], vitest: () => ({ ok: false, why: 'vitest is not installed' }) }), /vitest is not installed/],
    ['timeout', harness({ changed: ['ai-usages.json'], vitest: () => ({ ok: false, why: 'vitest ran over 180 s and was stopped' }) }), /ran over 180 s/],
    ['garbage', harness({ changed: ['ai-usages.json'], vitest: () => ({ ok: true, status: 1, stdout: 'Error: boom', stderr: 'stack' }) }), /could not read vitest's result/],
    ['file did not load', harness({ changed: ['ai-usages.json'], vitest: () => ({ ok: true, status: 1, stdout: vitestJson([{ name: 'x', status: 'failed', message: 'Failed to resolve import', assertionResults: [] }]) }) }), /did not load/],
  ];
  for (const [name, h, re] of cases) { assert.equal(h.run(), 3, name); assert.match(h.errs.join('\n'), re, name); assert.match(h.errs.join('\n'), /NOT blocked/, name); }
  for (const bad of ['--evil', 'a b', '']) { const h = harness({ changed: [] }); assert.equal(h.run(['--base', bad, '--repo', ROOT]), 3, bad); assert.match(h.errs.join('\n'), /is not a ref name/); }
  const g = harness({ changed: [] }); g.run = () => main(['--base', 'main', '--repo', ROOT], { log() {}, err: (l) => g.errs.push(l), env: {}, git: () => { throw new Error('git diff failed: bad ref'); }, vitest: () => ({ ok: true }) });
  assert.equal(g.run(), 3); assert.match(g.errs.join('\n'), /git diff failed/);
  assert.equal(harness().run(['--nope']), 3);
  const noData = fs.mkdtempSync(path.join(ROOT, 'operations', 'devops', '.t2376-tmp-'));
  try { const h = harness({ changed: ['ai-usages.json'] }); assert.equal(h.run(['--base', 'main', '--repo', noData]), 3); assert.match(h.errs.join('\n'), /could not run/); } finally { fs.rmSync(noData, { recursive: true, force: true }); }
});

test('main: --list prints what would run and runs nothing; --changed replaces git', () => {
  const h = harness({ changed: ['x'] });
  assert.equal(h.run(['--changed', 'ai-usages.json', '--list', '--repo', ROOT]), 0);
  assert.match(h.out.join('\n'), /usage-registry, usage-real-gate/); assert.deepEqual(h.calls, []);
});

const HAS_VITEST = fs.existsSync(path.join(ROOT, 'taxonomy-editor', 'node_modules', 'vitest', 'vitest.mjs'));
test('INTEGRATION (skipped without taxonomy-editor/node_modules): the real runner and the real vitest pass the two usage tests for a changed ai-usages.json', { skip: !HAS_VITEST && 'taxonomy-editor/node_modules is not installed' }, () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'operations', 'devops', 'run-completeness-tests.mjs'), '--changed', 'ai-usages.json', '--repo', ROOT], { encoding: 'utf8', timeout: 180000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /2 test file\(s\) in one vitest call: usage-registry, usage-real-gate/); assert.match(r.stdout, /assertion\(s\) in 2 file\(s\) passed/);
});
