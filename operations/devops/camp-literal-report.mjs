// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/1956 (platform separation phase 0, t/1931): run the three camp-literal counts and print each total and its change
// against the committed baseline. COUNTING MODE: this script NEVER fails a build. It exits 0 whatever happens, and a
// count that could not run is a ::warning:: line plus a "could not run" row, never a pass that hides it.
//
//   node operations/devops/camp-literal-report.mjs            from the repo root; needs lib's dependencies (the TS count)
//
// The counts (each owner's script and baseline are the source of truth; this only reports):
//   TypeScript   node lib/eslint-rules/generate-camp-literal-baseline.mjs --check   vs lib/eslint-rules/camp-literal-baseline.json (the sum of its file entries, t/2085)
//   PowerShell   pwsh scripts/Measure-CampLiteral.ps1 -OutputPath <tmp>             vs tests/baselines/camp-literals.json (totals.total)
//   Topic wrappers (t/2069) node lib/eslint-rules/count-topic-wrappers.mjs: shown with no baseline and no verdict (it rises legitimately)
//   Python       python research/comp-linguist/scripts/count_camp_literals.py       vs research/comp-linguist/docs/camp-literal-baseline.json (total_code)
// Output: one ::notice:: line per count, a table in the job summary ($GITHUB_STEP_SUMMARY) and on stdout.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { typescriptBaselineTotal } from './camp-literal-baseline-total.mjs';
import { topicWrapperRow } from './topic-wrapper-row.mjs';

const TIMEOUT_MS = 240_000;

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`${cmd} did not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} exited ${r.status}: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ')}`);
  if (r.stderr && r.stderr.trim()) {
    console.log(`::warning::t/1956 camp-literal counter ${cmd} emitted a visible warning: ${r.stderr.trim().replace(/\|/g, '/')}`);
  }
  return r.stdout;
}
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

const counts = [
  {
    name: 'TypeScript',
    baselinePath: 'lib/eslint-rules/camp-literal-baseline.json',
    baseline: (j) => typescriptBaselineTotal(j), // t/2085: the sum of the file entries, not __meta__.total (leaving the file, t/2087)
    current: () => JSON.parse(run('node', ['lib/eslint-rules/generate-camp-literal-baseline.mjs', '--check'])).total,
  },
  {
    name: 'PowerShell',
    baselinePath: 'tests/baselines/camp-literals.json',
    baseline: (j) => j.totals.total,
    current: () => {
      const out = join(mkdtempSync(join(tmpdir(), 'camp-ps-')), 'camp-literals.json');
      run('pwsh', ['-NoProfile', '-File', 'scripts/Measure-CampLiteral.ps1', '-OutputPath', out]);
      return readJson(out).totals.total;
    },
  },
  {
    name: 'Python',
    baselinePath: 'research/comp-linguist/docs/camp-literal-baseline.json',
    baseline: (j) => j.total_code,
    // The script prints "camp literals (code): N (baseline M); ok" and always exits 0; read N.
    current: () => {
      const m = /camp literals \(code\):\s*(\d+)/.exec(run('python3', ['research/comp-linguist/scripts/count_camp_literals.py']));
      if (!m) throw new Error('count_camp_literals.py printed no "camp literals (code): N" line');
      return Number(m[1]);
    },
  },
  {
    name: 'Content files',
    baselinePath: 'tests/baselines/content-camp-literals.json',
    baseline: (j) => j.total,
    current: () => JSON.parse(run('node', ['operations/devops/count-content-camp-literals.mjs'])).total,
  },
];

const rows = [];
for (const c of counts) {
  try {
    const base = c.baseline(readJson(c.baselinePath));
    const now = c.current();
    if (!Number.isFinite(base) || !Number.isFinite(now)) throw new Error(`non-numeric count (baseline ${base}, current ${now})`);
    const delta = now - base;
    const verdict = delta === 0 ? 'unchanged' : delta < 0 ? 'down (good)' : 'UP';
    rows.push({ name: c.name, base, now, delta, verdict });
    console.log(`::notice::t/1956 camp literals ${c.name}: ${now} (baseline ${base}, change ${delta >= 0 ? '+' : ''}${delta}, ${verdict})`);
  } catch (err) {
    rows.push({ name: c.name, error: String(err.message || err) });
    console.log(`::warning::t/1956 camp-literal count ${c.name} could not run (counting mode: the build is not failed): ${String(err.message || err)}`);
  }
}

// t/2069: the topic-wrapper row. A different kind of number (no baseline, no verdict), so it is not one of `counts` above.
let wrapperRow = null;
try {
  wrapperRow = topicWrapperRow(JSON.parse(run('node', ['lib/eslint-rules/count-topic-wrappers.mjs'])));
  console.log(wrapperRow.notice);
} catch (err) {
  wrapperRow = { error: String(err.message || err) };
  console.log(`::warning::t/2069 topic-wrapper count could not run (counting mode: the build is not failed): ${wrapperRow.error}`);
}

const lines = [
  '### Camp-literal counts (counting mode, never fails a build; t/1956)',
  '',
  '| Count | Now | Baseline | Change | |',
  '|---|---:|---:|---:|---|',
  ...rows.map((r) => (r.error
    ? `| ${r.name} | | | | could not run: ${r.error.replace(/\|/g, '/')} |`
    : `| ${r.name} | ${r.now} | ${r.base} | ${r.delta >= 0 ? '+' : ''}${r.delta} | ${r.verdict} |`)),
  wrapperRow.error
    ? `| Topic wrappers (references) | | | | could not run: ${wrapperRow.error.replace(/\|/g, '/')} |`
    : `| ${wrapperRow.cells.name} | ${wrapperRow.cells.now} | no baseline | n/a | ${wrapperRow.cells.note.replace(/\|/g, '/')} |`,
  '',
];
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) {
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  } catch (err) {
    console.log(`::warning::t/1956 could not write the job summary: ${String(err.message || err)}`);
  }
}
process.exit(0);
