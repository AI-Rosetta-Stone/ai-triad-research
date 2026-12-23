// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2028: pins camp-literal-report.mjs (t/1956), the place where a count could later become a ratchet.
// Run: node --test operations/devops/camp-literal-report.test.mjs   (picked up by ci.yml's gate-self-health `node --test operations/devops/*.test.mjs`)
//
// The script runs three counters. Each case runs the REAL script as a child process in a temp directory that holds fake
// baselines, a fake TypeScript counter (the script calls `node <path>`, so a stub file at that path), and `pwsh` and
// `python3` shims on PATH. Nothing real is counted. POSIX only: spawnSync cannot run a .cmd shim on Windows.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'camp-literal-report.mjs');
const skip = process.platform === 'win32' ? 'POSIX only (shims for pwsh and python3)' : false;

const write = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

// Shim body: CL_PS / CL_PY decide what the fake pwsh / python3 do. 'fail' exits 3; a number is the count.
const SHIM = `#!/bin/sh
case "$0" in
  *pwsh) v="$CL_PS" ;;
  *) v="$CL_PY" ;;
esac
[ "$v" = fail ] && { echo "stub counter failed" >&2; exit 3; }
if [ "$(basename "$0")" = pwsh ]; then
  out=""; while [ $# -gt 0 ]; do [ "$1" = -OutputPath ] && out="$2"; shift; done
  printf '{"totals":{"total":%s}}' "$v" > "$out"
else
  echo "camp literals (code): $v (baseline 0); stub"
fi
`;

/** Build a sandbox and run the real script in it. counts/baselines: {ts, ps, py} (number, or 'fail' for the count). */
function runReport({ now, base, tsBadOutput = false, wrapperJson, tsBaselineJson, contentStderr = false, contentFail = false }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'camp-report-test-'));
  write(path.join(dir, 'lib/eslint-rules/camp-literal-baseline.json'), JSON.stringify(tsBaselineJson ?? { __meta__: { total: base.ts }, 'lib/stub.ts': base.ts })); // t/2085: the report sums the file entries; __meta__.total is kept so the fixture reads the same before and after
  write(path.join(dir, 'tests/baselines/camp-literals.json'), JSON.stringify({ totals: { total: base.ps } }));
  write(path.join(dir, 'research/comp-linguist/docs/camp-literal-baseline.json'), JSON.stringify({ total_code: base.py }));
  write(path.join(dir, 'tests/baselines/content-camp-literals.json'), JSON.stringify({ total: base.content ?? 100 }));
  write(
    path.join(dir, 'lib/eslint-rules/generate-camp-literal-baseline.mjs'),
    now.ts === 'fail'
      ? 'process.stderr.write("stub ts failed"); process.exit(2);\n'
      : tsBadOutput ? 'console.log("not json");\n' : `console.log(JSON.stringify({ total: ${now.ts} }));\n`,
  );
  // t/2069: the stub wrapper counter prints wrapperJson (default: a healthy count), or exits 2 when wrapperJson is 'fail'.
  const wj = wrapperJson ?? { tag: '[topic-wrapper]', total: 7, wrappers: ['A', 'B'], byArea: { lib: 2, 'taxonomy-editor': 5 }, skipped: ['summary-viewer'], perFile: {} };
  write(
    path.join(dir, 'lib/eslint-rules/count-topic-wrappers.mjs'),
    wj === 'fail' ? 'process.stderr.write("stub wrapper count failed"); process.exit(2);\n' : `console.log(${JSON.stringify(JSON.stringify(wj))});\n`,
  );
  write(
    path.join(dir, 'operations/devops/count-content-camp-literals.mjs'),
    contentFail
      ? `process.stderr.write('required content input missing' + String.fromCharCode(10)); process.exit(2);`
      : contentStderr
        ? `process.stderr.write('[camp-literal-counter] WARN: .git was missing; using the folder walk, which can include untracked files.' + String.fromCharCode(10)); console.log(JSON.stringify({ total: Number(process.env.CL_CONTENT ?? 100) }));`
        : `console.log(JSON.stringify({ total: Number(process.env.CL_CONTENT ?? 100) }));`,
  );
  const bin = path.join(dir, 'bin');
  for (const name of ['pwsh', 'python3']) {
    write(path.join(bin, name), SHIM);
    chmodSync(path.join(bin, name), 0o755);
  }
  const summary = path.join(dir, 'summary.md');
  writeFileSync(summary, '');
  const r = spawnSync(process.execPath, [SCRIPT], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CL_PS: String(now.ps), CL_PY: String(now.py), CL_CONTENT: String(now.content ?? base.content ?? 100), GITHUB_STEP_SUMMARY: summary },
  });
  return { status: r.status, out: r.stdout, summary: readFileSync(summary, 'utf8') };
}

const BASE = { ts: 100, ps: 50, py: 10, content: 100 };
const notice = (out, name) => out.split('\n').find((l) => l.startsWith(`::notice::t/1956 camp literals ${name}:`));
const row = (summary, name) => summary.split('\n').find((l) => l.startsWith(`| ${name} |`));

test('unchanged counts: a notice and a summary row each say unchanged, exit 0', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE });
  assert.equal(r.status, 0);
  assert.equal(notice(r.out, 'TypeScript'), '::notice::t/1956 camp literals TypeScript: 100 (baseline 100, change +0, unchanged)');
  assert.equal(notice(r.out, 'PowerShell'), '::notice::t/1956 camp literals PowerShell: 50 (baseline 50, change +0, unchanged)');
  assert.equal(notice(r.out, 'Python'), '::notice::t/1956 camp literals Python: 10 (baseline 10, change +0, unchanged)');
  assert.equal(row(r.summary, 'TypeScript'), '| TypeScript | 100 | 100 | +0 | unchanged |');
  assert.ok(!r.out.includes('::warning::'));
});

test('a fall is reported as down (good) with a negative change, exit 0', { skip }, () => {
  const r = runReport({ now: { ts: 90, ps: 50, py: 10 }, base: BASE });
  assert.equal(r.status, 0);
  assert.equal(notice(r.out, 'TypeScript'), '::notice::t/1956 camp literals TypeScript: 90 (baseline 100, change -10, down (good))');
  assert.equal(row(r.summary, 'TypeScript'), '| TypeScript | 90 | 100 | -10 | down (good) |');
});

test('a rise is reported as UP with a positive change, and still exits 0 (counting mode)', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 57, py: 10 }, base: BASE });
  assert.equal(r.status, 0, 'a rise must not fail the build');
  assert.equal(notice(r.out, 'PowerShell'), '::notice::t/1956 camp literals PowerShell: 57 (baseline 50, change +7, UP)');
  assert.equal(row(r.summary, 'PowerShell'), '| PowerShell | 57 | 50 | +7 | UP |');
});

for (const [name, now, label] of [
  ['TypeScript', { ts: 'fail', ps: 50, py: 10 }, 'TypeScript'],
  ['PowerShell', { ts: 100, ps: 'fail', py: 10 }, 'PowerShell'],
  ['Python', { ts: 100, ps: 50, py: 'fail' }, 'Python'],
]) {
  test(`${name} counter cannot run: a warning and a "could not run" row, the other two still report, exit 0`, { skip }, () => {
    const r = runReport({ now, base: BASE });
    assert.equal(r.status, 0, 'a counter that cannot run must not fail the build');
    assert.match(r.out, new RegExp(`::warning::t/1956 camp-literal count ${label} could not run \\(counting mode: the build is not failed\\)`));
    assert.match(row(r.summary, label), /could not run:/);
    assert.equal(notice(r.out, label), undefined, 'no notice for the count that did not run');
    const others = ['TypeScript', 'PowerShell', 'Python'].filter((n) => n !== label);
    for (const o of others) assert.match(notice(r.out, o), /unchanged/, `${o} still reports`);
  });
}

test('a counter that prints unreadable output is a "could not run", not a pass; exit 0', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE, tsBadOutput: true });
  assert.equal(r.status, 0);
  assert.match(r.out, /::warning::t\/1956 camp-literal count TypeScript could not run/);
  assert.match(row(r.summary, 'TypeScript'), /could not run:/);
});

test('every counter failing still exits 0 with three warnings and three rows', { skip }, () => {
  const r = runReport({ now: { ts: 'fail', ps: 'fail', py: 'fail' }, base: BASE });
  assert.equal(r.status, 0);
  assert.equal((r.out.match(/::warning::t\/1956 camp-literal count/g) ?? []).length, 3);
  assert.equal((r.summary.match(/could not run:/g) ?? []).length, 3);
});

// ── t/2069: the topic-wrapper row ───────────────────────────────────────────────────────────────────────
test('wrapper row: total, wrapper count, per-area numbers and the not-counted area; no baseline, no UP/down verdict; exit 0', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE });
  assert.equal(r.status, 0);
  const n = r.out.split('\n').find((l) => l.startsWith('::notice::t/2069 topic-wrapper references:'));
  assert.match(n, /: 7 \(2 wrappers; lib 2, taxonomy-editor 5; not counted: summary-viewer; built-in context imports: not available;/);
  assert.ok(!/\bUP\b|down \(good\)/.test(n), 'a rise here is legitimate, never labelled a regression');
  assert.equal(row(r.summary, 'Topic wrappers (references)'), '| Topic wrappers (references) | 7 | no baseline | n/a | 2 wrappers; lib 2, taxonomy-editor 5; not counted: summary-viewer; built-in context imports: not available |');
});

test('wrapper row: a second number the script prints is shown; a rise in the count is still not a verdict', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE, wrapperJson: { total: 9, wrappers: ['A'], byArea: { lib: 9 }, skipped: [], builtinContextImports: { total: 4, files: [], edges: ['e1', 'e2'], byArea: {}, perFile: {} } } });
  assert.match(row(r.summary, 'Topic wrappers (references)'), /\| 9 \| no baseline \| n\/a \| 1 wrapper; lib 9; built-in context imports: 4 files import the built-in context \(2 named edges excluded\) \|$/);
});

test('wrapper row: a failing counter, unreadable output or areas that do not sum are a warning and a "could not run" row, never 0; the literal rows still report; exit 0', { skip }, () => {
  for (const wrapperJson of ['fail', { total: 'x', wrappers: [], byArea: { lib: 0 } }, { total: 5, wrappers: [], byArea: { lib: 2 } }, { total: 0, wrappers: [], byArea: {}, skipped: ['lib', 'summary-viewer'] }]) {
    const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE, wrapperJson });
    assert.equal(r.status, 0, JSON.stringify(wrapperJson));
    assert.match(r.out, /::warning::t\/2069 topic-wrapper count could not run \(counting mode: the build is not failed\)/, JSON.stringify(wrapperJson));
    assert.match(row(r.summary, 'Topic wrappers (references)'), /could not run:/);
    assert.match(notice(r.out, 'TypeScript'), /unchanged/);
  }
});

// ── Quality's pins on #6904 (p/119#346): a `|` in the wrapper row's text must not add a table cell ──────────────────────
// Both .replace(/\|/g, '/') calls on the wrapper row are pinned: dropping either puts an extra `|` in the row and breaks the table.
const pipes = (line) => (line.match(/\|/g) ?? []).length;
test('wrapper row: a `|` in a not-counted area name does not add a cell (the note is cleaned: a|b becomes a/b); the row keeps the five cells', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE, wrapperJson: { tag: 'x', total: 7, wrappers: ['A'], byArea: { lib: 7 }, skipped: ['a|b'], perFile: {} } });
  assert.equal(r.status, 0);
  const wrapper = row(r.summary, 'Topic wrappers (references)');
  assert.ok(wrapper, r.summary);
  assert.equal(pipes(wrapper), pipes(row(r.summary, 'TypeScript')), 'the same number of table separators as an ordinary row');
  assert.ok(wrapper.includes('not counted: a/b'), wrapper);
  assert.ok(!wrapper.includes('a|b'), wrapper);
});

test('wrapper row: a `|` in the counter\'s ERROR text does not add a cell either (the "could not run" row is cleaned the same way)', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE, wrapperJson: { total: 'a|b', wrappers: [], byArea: { lib: 0 } } });
  assert.equal(r.status, 0);
  const wrapper = row(r.summary, 'Topic wrappers (references)');
  assert.ok(wrapper, r.summary);
  assert.match(wrapper, /could not run: .*a\/b/);
  assert.ok(!wrapper.includes('a|b'), wrapper);
  assert.equal(pipes(wrapper), pipes(row(r.summary, 'TypeScript')), 'the same number of table separators as an ordinary row');
});

// ── t/2091 (Quality p/262#218, survivor on #6835): the TypeScript baseline is the SUM of the file entries ─────────────────
// The default fixture has __meta__.total equal to its one file entry, so reading __meta__.total (or 0) passed every test. These fixtures make the three readings differ.
test('t/2091 the TypeScript baseline is the sum of the file entries, not __meta__.total (a decoy 999) and not 0', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10 }, base: BASE, tsBaselineJson: { __meta__: { total: 999 }, 'lib/a.ts': 60, 'lib/b.ts': 30, 'lib/c.ts': 10 } });
  assert.equal(r.status, 0);
  assert.equal(notice(r.out, 'TypeScript'), '::notice::t/1956 camp literals TypeScript: 100 (baseline 100, change +0, unchanged)');
  assert.equal(row(r.summary, 'TypeScript'), '| TypeScript | 100 | 100 | +0 | unchanged |');
});

test('t/2091 a baseline with no __meta__.total at all (after t/2087) still gives the sum of its file entries', { skip }, () => {
  const r = runReport({ now: { ts: 95, ps: 50, py: 10 }, base: BASE, tsBaselineJson: { __meta__: { rule: 'camp-literal' }, 'lib/a.ts': 70, 'lib/b.ts': 30 } });
  assert.equal(r.status, 0);
  assert.equal(notice(r.out, 'TypeScript'), '::notice::t/1956 camp literals TypeScript: 95 (baseline 100, change -5, down (good))');
});

test('t/2091 a TypeScript baseline with no file entries is "could not run", never a baseline of 0 (a count of 5 is not reported as UP +5)', { skip }, () => {
  const r = runReport({ now: { ts: 5, ps: 50, py: 10 }, base: BASE, tsBaselineJson: { __meta__: { total: 0 } } });
  assert.equal(r.status, 0);
  assert.match(r.out, /::warning::t\/1956 camp-literal count TypeScript could not run/);
  assert.match(row(r.summary, 'TypeScript'), /could not run:/);
  assert.equal(notice(r.out, 'TypeScript'), undefined);
  assert.match(notice(r.out, 'PowerShell'), /unchanged/, 'the other counts still report');
});

test('no-.git fallback warning is propagated by the real report even though JSON result succeeds', { skip }, () => {
  const r = runReport({ now: { ts: 100, ps: 50, py: 10, content: 712 }, base: BASE, contentStderr: true });
  assert.equal(r.status, 0);
  assert.match(r.out, /::warning::t\/1956 camp-literal counter node emitted a visible warning.*\.git was missing/);
  assert.match(r.out, /Content files: 712/);
});
test('failed content required input is a warning and could-not-run row; valid zero is numeric', { skip }, () => {
  const failed = runReport({ now: { ts: 100, ps: 50, py: 10, content: 100 }, base: BASE, contentFail: true });
  assert.equal(failed.status, 0);
  assert.match(failed.out, /::warning::t\/1956 camp-literal count Content files could not run/);
  assert.match(row(failed.summary, 'Content files'), /could not run:/);

  const zero = runReport({ now: { ts: 100, ps: 50, py: 10, content: 0 }, base: { ...BASE, content: 0 } });
  assert.equal(zero.status, 0);
  assert.match(row(zero.summary, 'Content files'), /\| 0 \| 0 \| \+0 \| unchanged \|/);
});