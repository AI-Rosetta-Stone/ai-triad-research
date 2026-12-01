// t/937: tests for last-line-guard-scan.mjs (a TEXT HEURISTIC, see its header for the limits) and the standing scan
// of every yml under .github/ and operations/. A guard list (`[ ... ] && cmd`) as the last command makes a bash -e
// step exit 1 when the test is false (the t/891 defect).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWLIST, scanText, applyAllowlist, scanRepo, normalise } from './last-line-guard-scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const wf = (script, ind = '        ') => `jobs:\n  j:\n    steps:\n      - name: s\n        run: |\n${script.split('\n').map((l) => (l === '' ? '' : ind + '  ' + l)).join('\n')}\n      - name: next\n        run: echo done\n`;
const hitsOf = (script) => scanText('w.yml', wf(script));

test('t/937 scanner: the t/891 shape (a guard as the last command inside a final if/else) is flagged', () => {
  const h = hitsOf([
    'now=$(date +%s)',
    'if [ "$EVENT" != workflow_run ]; then',
    '  echo "due=true" >> "$GITHUB_OUTPUT"',
    'elif [[ "$last" =~ ^[0-9]+$ ]]; then',
    '  echo "due=false" >> "$GITHUB_OUTPUT"',
    'else',
    '  echo "due=true" >> "$GITHUB_OUTPUT"',
    '  [ -z "$last" ] && echo "::warning::no marker"',
    'fi',
  ].join('\n'));
  assert.equal(h.length, 1);
  assert.equal(h[0].cmd, '[ -z "$last" ] && echo "::warning::no marker"');
});

test('t/937 scanner: the same guard written as an `if` is NOT flagged (the t/937 fix)', () => {
  assert.deepEqual(hitsOf([
    'if [ -z "$last" ]; then',
    '  echo "::warning::no marker"',
    'fi',
  ].join('\n')), []);
});

test('t/937 scanner: a multi-line `if` condition is NOT flagged', () => {
  assert.deepEqual(hitsOf([
    'if [ -z "$a" ] \\',
    '   && [ -n "$b" ]; then',
    '  echo hi',
    'fi',
  ].join('\n')), []);
  assert.deepEqual(hitsOf([
    'if [ -z "$a" ] && \\',
    '   [ -n "$b" ]; then',
    '  echo hi',
    'fi',
  ].join('\n')), []);
});

test('t/937 scanner: a plain last-line guard, a backslash-continued guard, and a single-line run are flagged', () => {
  assert.equal(hitsOf('echo start\n[ -n "$x" ] && echo yes').length, 1);
  assert.equal(hitsOf('echo start\n[[ -n "$x" ]] && echo yes').length, 1);
  assert.equal(hitsOf('echo start\ntest -n "$x" && echo yes').length, 1);
  const cont = hitsOf('echo start\n[ -n "$x" ] \\\n  && echo yes');
  assert.equal(cont.length, 1);
  assert.equal(cont[0].cmd, '[ -n "$x" ] && echo yes');
  assert.equal(scanText('w.yml', 'jobs:\n  j:\n    steps:\n      - run: [ -n "$x" ] && echo yes\n').length, 1);
});

test('t/937 scanner: a guard with `|| true`, a guard that is not last, and one followed by exit 0 are NOT flagged', () => {
  assert.deepEqual(hitsOf('[ -n "$x" ] && echo yes || true'), []);
  assert.deepEqual(hitsOf('[ -n "$x" ] && echo yes\necho after'), []);
  assert.deepEqual(hitsOf('[ -n "$x" ] && echo yes\nexit 0'), []);
  assert.deepEqual(hitsOf('# [ -n "$x" ] && echo commented out'), []);
});

test('t/937 scanner: a guard at the end of the THEN branch, with only an else branch after it, is flagged; with a command after the fi it is not', () => {
  const body = ['if [ "$a" = 1 ]; then', '  [ -n "$x" ] && echo yes', 'else', '  echo no', 'fi'];
  assert.equal(hitsOf(body.join('\n')).length, 1);
  assert.deepEqual(hitsOf([...body, 'echo after'].join('\n')), []);
});

test('t/937 scanner: only the LAST step command matters across steps (a guard last in one run block is flagged, the next step is unaffected)', () => {
  const y = 'jobs:\n  j:\n    steps:\n      - name: a\n        run: |\n          echo hi\n          [ -n "$x" ] && echo yes\n      - name: b\n        run: |\n          [ -n "$x" ] && echo yes\n          echo ok\n';
  assert.deepEqual(scanText('w.yml', y).map((h) => h.line), [7]);
});

test('t/937 allowlist: keyed by file + the command TEXT, so moving the line keeps it allowed; another file or another text is flagged', () => {
  const verdict = ALLOWLIST[0];
  assert.equal(verdict.file, '.github/workflows/ci.yml');
  const y = (pad) => `jobs:\n  j:\n    steps:\n      - name: s\n        run: |\n${'          echo pad\n'.repeat(pad)}          node check.mjs\n          ${verdict.text}\n`;
  for (const pad of [0, 5, 40]) {
    const h = scanText(verdict.file, y(pad));
    assert.equal(h.length, 1, `pad ${pad}: the verdict line is found`);
    assert.deepEqual(applyAllowlist(h).flagged, [], `pad ${pad}: allowed wherever its line number is`);
    assert.equal(applyAllowlist(h).allowed.length, 1);
  }
  const h = scanText(verdict.file, y(1));
  assert.equal(applyAllowlist(scanText('.github/workflows/other.yml', y(1))).flagged.length, 1, 'the same text in another file is flagged');
  assert.equal(applyAllowlist(scanText(verdict.file, y(1).replace('$check_rc', '$other_rc'))).flagged.length, 1, 'different text in the same file is flagged');
  assert.equal(h.length, 1);
});

test('t/937 allowlist: whitespace in the allowlist text does not matter (normalised)', () => {
  assert.equal(normalise('[ "$a"   -eq 0 ]   &&  [ "$b" -eq 0 ]'), '[ "$a" -eq 0 ] && [ "$b" -eq 0 ]');
});

test('t/937 standing scan: no yml under .github/ or operations/ ends a run block on an un-allowlisted guard list', () => {
  const { files, hits } = scanRepo(root);
  assert.ok(files.length > 30, `scanned ${files.length} yml files`);
  const { flagged } = applyAllowlist(hits);
  assert.deepEqual(flagged, [], `a run: block ends on \`[ ... ] && cmd\`, which exits 1 when the test is false (bash -e fails the step). Use \`if ...; then ...; fi\` or add \`|| true\`; if the line IS the step's verdict, add it to ALLOWLIST in last-line-guard-scan.mjs with a reason:\n${flagged.map((h) => `  ${h.file}:${h.line}: ${h.cmd}`).join('\n')}`);
});

test('t/937 standing scan: every ALLOWLIST entry still matches a real hit (a stale entry fails, so the list cannot rot)', () => {
  const { hits } = scanRepo(root);
  for (const a of ALLOWLIST) {
    assert.ok(hits.some((h) => h.file === a.file && h.cmd === normalise(a.text)), `ALLOWLIST entry for ${a.file} (${a.text}) matches no run: block's last line; delete it`);
    assert.ok(a.why && a.why.length > 20, 'each entry says why');
  }
});

test('t/937 standing scan red arm: the t/891 gate as it was on origin/main is flagged (the old step text)', () => {
  const old = [
    'now=$(date +%s)', 'last=${MATCHED#rerun-marker-}', 'if [ "$EVENT" != workflow_run ]; then', '  echo "due=true" >> "$GITHUB_OUTPUT"',
    'elif [[ "$last" =~ ^[0-9]+$ ]] && [ $((now - last)) -lt "$MIN_INTERVAL_SECONDS" ]; then', '  echo "due=false" >> "$GITHUB_OUTPUT"',
    'else', '  echo "due=true" >> "$GITHUB_OUTPUT"', '  echo "now=$now" >> "$GITHUB_OUTPUT"',
    '  [ -z "$last" ] && echo "::warning::t/891: no sweep marker found, sweeping now."', 'fi',
  ].join('\n');
  const { flagged } = applyAllowlist(scanText('.github/workflows/enqueue-sweep.yml', wf(old)));
  assert.equal(flagged.length, 1);
  assert.match(flagged[0].cmd, /^\[ -z "\$last" \] && echo/);
});
