// t/2834: Rule 1 gate verification for the runner webhook fail-closed guard.
// One fault per decision site (docs/CodeReview/gate-signal-integrity.md Rule 1,
// t/4093 proportionate form): each fault test below names its site and the
// condition it exercises. The success arm is the clean-summary test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSummary, guardVerdict } from './runner-webhook-guard.mjs';

const CLEAN = [
  'TAP version 13',
  '# Subtest: C1 registration-token handling',
  'ok 1 - C1 registration-token handling',
  '# tests 14',
  '# pass 14',
  '# fail 0',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 1234',
].join('\n');

test('parseSummary: reads all six counts from a clean node --test summary', () => {
  const c = parseSummary(CLEAN);
  assert.deepEqual(c, { tests: 14, pass: 14, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
});

test('parseSummary: unparseable input yields all-null counts (fail closed)', () => {
  const c = parseSummary('node: not found\r\nnpm ERR! code ENOTFOUND');
  assert.deepEqual(c, { tests: null, pass: null, fail: null, cancelled: null, skipped: null, todo: null });
});

test('guardVerdict: clean counts -> ok (success arm)', () => {
  const v = guardVerdict(parseSummary(CLEAN));
  assert.equal(v.ok, true);
  assert.deepEqual(v.problems, []);
});

test('guardVerdict: tests<14 refuses (site guardVerdict:tests)', () => {
  const v = guardVerdict({ tests: 13, pass: 14, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site), ['guardVerdict:tests']);
});

test('guardVerdict: pass<14 refuses (site guardVerdict:pass)', () => {
  const v = guardVerdict({ tests: 14, pass: 13, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site), ['guardVerdict:pass']);
});

test('guardVerdict: fail!=0 refuses (site guardVerdict:fail)', () => {
  const v = guardVerdict({ tests: 14, pass: 14, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site), ['guardVerdict:fail']);
});

test('guardVerdict: cancelled!=0 refuses (site guardVerdict:cancelled)', () => {
  const v = guardVerdict({ tests: 14, pass: 14, fail: 0, cancelled: 1, skipped: 0, todo: 0 });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site), ['guardVerdict:cancelled']);
});

test('guardVerdict: skipped!=0 refuses (site guardVerdict:skipped)', () => {
  const v = guardVerdict({ tests: 14, pass: 14, fail: 0, cancelled: 0, skipped: 1, todo: 0 });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site), ['guardVerdict:skipped']);
});

test('guardVerdict: todo!=0 refuses (site guardVerdict:todo)', () => {
  const v = guardVerdict({ tests: 14, pass: 14, fail: 0, cancelled: 0, skipped: 0, todo: 1 });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site), ['guardVerdict:todo']);
});

test('guardVerdict: empty/unparseable input refuses on all six sites (fail closed)', () => {
  const v = guardVerdict(parseSummary(''));
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site).sort(), [
    'guardVerdict:cancelled',
    'guardVerdict:fail',
    'guardVerdict:pass',
    'guardVerdict:skipped',
    'guardVerdict:tests',
    'guardVerdict:todo',
  ]);
});

test('guardVerdict: partial summary (missing fields) refuses on the missing sites', () => {
  const v = guardVerdict({ tests: 14, pass: null, fail: 0, cancelled: null, skipped: 0, todo: 0 });
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => p.site), ['guardVerdict:pass', 'guardVerdict:cancelled']);
});

// t/2834#12 (DevOps Lead; TL concurs p/9#2380): a read failure of the guard's input is reported
// as-is — ::error:: naming the input path and the original error — and exits 1 directly. It is
// never substituted with empty input (silent diagnostic degradation, docs/error-handling.md).
test('CLI: unreadable input exits 1 with ::error:: naming the path and the original error (t/2834#12)', () => {
  const missing = fileURLToPath(new URL('./runner-webhook-guard-does-not-exist.tap', import.meta.url));
  const guard = fileURLToPath(new URL('./runner-webhook-guard.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [guard, missing], { encoding: 'utf8' });
  assert.equal(r.status, 1, `exit code must be 1, got ${r.status}; stdout:\n${r.stdout}`);
  assert.match(r.stdout, /::error::/, 'a read failure must surface as a ::error:: annotation');
  assert.match(r.stdout, /ENOENT|EPERM|EACCES/, 'the original read error must be reported, not swallowed');
  assert.ok(r.stdout.includes(missing), `the input path must be named in the error; stdout:\n${r.stdout}`);
  assert.doesNotMatch(r.stdout, /summary:/, 'a read failure exits directly; the verdict path must not run');
});