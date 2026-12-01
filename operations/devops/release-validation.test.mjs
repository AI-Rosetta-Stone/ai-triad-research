// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/870: release-validation.yml never passed. Its validate-powershell job ran the whole tests/ tree in ONE Pester process (29
// typed-class-collision failures, then an OOM kill with exit 137), checked out the data repo with continue-on-error (a rate limit
// left the tests running blind: ~16 failures) and had no node/tsx (4 failures). These pins keep it on ci.yml's setup. Each rule is a
// pure function over workflow text, so every rule has a clean arm (the real file) and a failing arm (a mutated copy).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const stripComments = (t) => t.replace(/^\s*#.*$/gm, '');
const RV = read('.github/workflows/release-validation.yml');

/** The text of one top-level job (from `  name:` to the next job), or null. */
export function jobText(text, name) {
  const m = text.match(new RegExp(`^  ${name}:\\n[\\s\\S]*?(?=^  [a-z][\\w-]*:\\n|(?![\\s\\S]))`, 'm'));
  return m ? m[0] : null;
}

/** Violations of the t/870 shard rules in the validate-powershell job. Empty = fine. */
export function shardViolations(text) {
  const job = jobText(text, 'validate-powershell');
  if (!job) return ['no validate-powershell job'];
  const j = stripComments(job);
  const out = [];
  const matrix = j.match(/matrix:\s*\n\s*shard:\s*\[([^\]]*)\]/);
  const n = matrix ? matrix[1].split(',').map((s) => s.trim()).filter(Boolean).length : 0;
  if (n < 2) out.push('the job has no shard matrix of 2 or more');
  const total = j.match(/SHARD_TOTAL:\s*'(\d+)'/);
  if (!total) out.push('no SHARD_TOTAL');
  else if (Number(total[1]) !== n) out.push(`SHARD_TOTAL ${total[1]} != matrix length ${n}`);
  if (!/MATRIX_JOB_TOTAL:\s*\$\{\{\s*strategy\.job-total\s*\}\}/.test(j)) out.push('SHARD_TOTAL is not checked against strategy.job-total');
  if (/Run\.Path\s*=\s*['"]\.\/tests\/?['"]/.test(j)) out.push('a Pester run still takes the whole tests/ tree in one process');
  if (!/Get-ShardAssignment\b/.test(j) || !/Test-ShardAssignmentCoverage\b/.test(j)) out.push('no balanced shard assignment with a coverage check');
  if (!/\.\s+\.\/operations\/devops\/ShardBalancer\.ps1/.test(j)) out.push('ShardBalancer.ps1 is not dot-sourced');
  if (!/ExcludePath\s*=\s*Get-PesterExcludePaths/.test(j)) out.push('the run does not use Get-PesterExcludePaths');
  if (!j.includes("-replace '\\\\', '/'")) out.push('the path normalisation is not -replace with TWO backslashes (one backslash is an invalid regex: every shard would see zero files)');
  if (!/\$r\.Result\s+-eq\s+'Passed'/.test(j)) out.push('no verdict on the Pester result');
  if (!/\$null\s+-eq\s+\$r/.test(j)) out.push('a null Pester result is not failed safe');
  if (!/Run\.Exit\s*=\s*\$false/.test(j) || !/PassThru\s*=\s*\$true/.test(j)) out.push('the run does not own its verdict (Run.Exit false and PassThru true)');
  if (/@\('slow'\)|Build-Module/.test(j)) out.push('the @slow tests or the module build sit in the matrix job (they would run once per shard)');
  return out;
}

/** The @slow tests and the module build are one job, not a matrix member. */
export function slowJobViolations(text) {
  const job = jobText(text, 'validate-slow-and-build');
  if (!job) return ['no validate-slow-and-build job'];
  const j = stripComments(job);
  const out = [];
  if (/matrix:/.test(j)) out.push('the slow/build job has a matrix');
  if (!/Filter\.Tag\s*=\s*@\('slow'\)/.test(j)) out.push('no @slow run');
  if (!/Build-Module\.ps1/.test(j)) out.push('no module build');
  if (!/ExcludePath\s*=\s*Get-PesterExcludePaths/.test(j)) out.push('the @slow run does not use Get-PesterExcludePaths');
  return out;
}

test('t/870 commit 1: the real release-validation.yml passes the shard rules', () => {
  assert.deepEqual(shardViolations(RV), []);
  assert.deepEqual(slowJobViolations(RV), []);
});

test('t/870 commit 1: each shard rule fails on a mutated copy', () => {
  const cases = [
    ['no matrix', (t) => t.replace(/ {4}strategy:\n {6}fail-fast: false\n {6}matrix:\n {8}shard: \[[^\]]*\]\n/, '')],
    ['SHARD_TOTAL mismatch', (t) => t.replace("SHARD_TOTAL: '8'", "SHARD_TOTAL: '6'")],
    ['no job-total check', (t) => t.replace('MATRIX_JOB_TOTAL: ${{ strategy.job-total }}', "MATRIX_JOB_TOTAL: '8'")],
    ['whole tree again', (t) => t.replace('$config.Run.Path = $mine', "$config.Run.Path = './tests/'")],
    ['no coverage check', (t) => t.replace(/Test-ShardAssignmentCoverage/g, 'Skip-Coverage')],
    ['balancer not sourced', (t) => t.replace('. ./operations/devops/ShardBalancer.ps1', '')],
    ['no exclude paths', (t) => t.replace('$config.Run.ExcludePath = Get-PesterExcludePaths\n          $config.Output.Verbosity', '$config.Output.Verbosity')],
    ['single-backslash regex', (t) => t.split("-replace '\\\\', '/'").join("-replace '\\', '/'")],
    ['no verdict', (t) => t.replace("if ($r.Result -eq 'Passed') { exit 0 }", '')],
    ['null result passes', (t) => t.replace('$null -eq $r', '$false')],
    ['run owns no verdict', (t) => t.replace('$config.Run.Exit = $false', '$config.Run.Exit = $true')],
  ];
  for (const [name, mutate] of cases) {
    const mutated = mutate(RV);
    assert.notEqual(mutated, RV, `mutation '${name}' did not change the file`);
    assert.ok(shardViolations(mutated).length > 0, `mutation '${name}' was not caught`);
  }
  // The slow/build steps back inside the matrix job.
  const slowInMatrix = RV.replace('      - name: Run Pester tests (shard', "      - name: Build module\n        run: ./scripts/Build-Module.ps1 -Clean\n      - name: Run Pester tests (shard");
  assert.ok(shardViolations(slowInMatrix).length > 0, 'module build in the matrix job was not caught');
  const slowMatrix = RV.replace('  validate-slow-and-build:\n    runs-on: ubuntu-latest\n', '  validate-slow-and-build:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        shard: [1, 2]\n');
  assert.ok(slowJobViolations(slowMatrix).length > 0, 'matrix on the slow job was not caught');
});

test('t/870 commit 1: the ci.yml pieces it reuses still exist', () => {
  for (const f of ['operations/devops/ShardBalancer.ps1', 'operations/devops/Get-PesterExcludePaths.ps1', 'operations/devops/test-powershell-shard-durations.json']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} is missing`);
  }
});
