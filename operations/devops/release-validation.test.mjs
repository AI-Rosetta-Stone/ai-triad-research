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

/** t/870 commit 2: every job gets the data repo through ci.yml's composite, and a failed fetch fails the job. */
export function dataCheckoutViolations(text) {
  const t = stripComments(text);
  const out = [];
  const jobs = ['validate-powershell', 'validate-slow-and-build', 'validate-electron'];
  for (const name of jobs) {
    const job = jobText(t, name);
    if (!job) { out.push(`no ${name} job`); continue; }
    const m = job.match(/uses:\s*\.\/\.github\/actions\/checkout-ai-triad-data\s*\n\s*with:\s*\n\s*continue-on-error:\s*'(\w+)'/);
    if (!m) out.push(`${name}: the data repo is not checked out with the checkout-ai-triad-data composite`);
    else if (m[1] !== 'false') out.push(`${name}: the data checkout tolerates failure (continue-on-error '${m[1]}')`);
  }
  if (/repository:\s*AI-Rosetta-Stone\/ai-triad-data/.test(t)) out.push('a plain actions/checkout of the data repo is back');
  if (/continue-on-error:\s*true/.test(t)) out.push('a step has continue-on-error: true (it hid the 2026-11-30 data failure)');
  if (/ln -s "\$GITHUB_WORKSPACE\/ai-triad-data"/.test(t)) out.push('a hand-made data symlink is back (the composite makes it)');
  return out;
}

test('t/870 commit 2: the real file checks the data repo out through the composite and fails loudly', () => {
  assert.deepEqual(dataCheckoutViolations(RV), []);
  assert.ok(fs.existsSync(path.join(ROOT, '.github/actions/checkout-ai-triad-data/action.yml')));
});

test('t/870 commit 2: each data-checkout rule fails on a mutated copy', () => {
  const tolerant = RV.replace("continue-on-error: 'false'", "continue-on-error: 'true'");
  assert.ok(dataCheckoutViolations(tolerant).some((v) => v.includes('tolerates failure')), 'continue-on-error true on a data checkout was not caught');
  const plain = RV.split('uses: ./.github/actions/checkout-ai-triad-data').join('uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
  assert.ok(dataCheckoutViolations(plain).length >= 3, 'the plain checkout was not caught in every job');
  const stepHidden = RV.replace('      - name: Build module\n', '      - name: Build module\n        continue-on-error: true\n');
  assert.ok(dataCheckoutViolations(stepHidden).some((v) => v.includes('continue-on-error: true')), 'a continue-on-error step was not caught');
  const old = RV.replace(/uses: \.\/\.github\/actions\/checkout-ai-triad-data\n {8}with:\n {10}continue-on-error: 'false'\n/, 'uses: actions/checkout@x\n        with:\n          repository: AI-Rosetta-Stone/ai-triad-data\n          path: ai-triad-data\n');
  assert.ok(dataCheckoutViolations(old).some((v) => v.includes('plain actions/checkout')), 'the old plain data checkout was not caught');
});
