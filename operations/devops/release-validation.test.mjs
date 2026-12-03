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

/** t/870 commit 3: the PowerShell jobs have pnpm, node and the tsx install, at ci.yml's versions (they cannot drift apart). */
export function nodeSetupViolations(text, ciText) {
  const t = stripComments(text);
  const ci = stripComments(jobText(ciText, 'test-powershell') ?? '');
  const out = [];
  const pick = (s, re) => (s.match(re) ?? [])[1] ?? null;
  const ciPnpm = pick(ci, /pnpm\/action-setup@[0-9a-f]{40}[^\n]*\n\s*with:\s*\n\s*version:\s*'([^']+)'/);
  const ciNode = pick(ci, /actions\/setup-node@[0-9a-f]{40}[^\n]*\n\s*with:\s*\n\s*node-version:\s*'([^']+)'/);
  if (!ciPnpm || !ciNode) out.push("could not read ci.yml test-powershell's pnpm/node versions");
  for (const name of ['validate-powershell', 'validate-slow-and-build']) {
    const job = jobText(t, name);
    if (!job) { out.push(`no ${name} job`); continue; }
    const pnpm = pick(job, /pnpm\/action-setup@[0-9a-f]{40}[^\n]*\n\s*with:\s*\n\s*version:\s*'([^']+)'/);
    const node = pick(job, /actions\/setup-node@[0-9a-f]{40}[^\n]*\n\s*with:\s*\n\s*node-version:\s*'([^']+)'/);
    if (!pnpm) out.push(`${name}: no pnpm setup`); else if (pnpm !== ciPnpm) out.push(`${name}: pnpm ${pnpm} != ci.yml's ${ciPnpm}`);
    if (!node) out.push(`${name}: no node setup`); else if (node !== ciNode) out.push(`${name}: node ${node} != ci.yml's ${ciNode}`);
    if (!/pnpm install --frozen-lockfile --filter taxonomy-editor/.test(job)) out.push(`${name}: no frozen-lockfile pnpm install (tsx)`);
    if (!/timeout 4m pnpm install/.test(job) || !/timeout-minutes:\s*15/.test(job)) out.push(`${name}: the pnpm install is not bounded`);
    const iPnpm = job.indexOf('pnpm/action-setup'), iNode = job.indexOf('actions/setup-node'), iInst = job.indexOf('pnpm install');
    const iPester = job.search(/Invoke-Pester|Install-Module Pester/);
    if (!(iPnpm >= 0 && iPnpm < iNode && iNode < iInst && iInst < iPester)) out.push(`${name}: pnpm, node and the install must come before the Pester steps`);
  }
  return out;
}

test('t/870 commit 3: the real file sets up pnpm, node and tsx like ci.yml', () => {
  assert.deepEqual(nodeSetupViolations(RV, read('.github/workflows/ci.yml')), []);
});

test('t/870 commit 3: each node-setup rule fails on a mutated copy', () => {
  const ci = read('.github/workflows/ci.yml');
  const cases = [
    ['pnpm drifts', (t) => t.replace("version: '11.20.0'", "version: '10.0.0'")],
    ['node drifts', (t) => t.replace("node-version: '26'", "node-version: '22'")],
    ['no install', (t) => t.split('pnpm install --frozen-lockfile --filter taxonomy-editor').join('echo skipped')],
    ['unbounded install', (t) => t.split('timeout 4m pnpm install').join('pnpm install')],
    ['no node setup', (t) => t.replace(/ {6}- uses: actions\/setup-node@[^\n]*\n {8}with:\n {10}node-version: '26'\n {10}cache: 'pnpm'\n {10}cache-dependency-path: 'pnpm-lock.yaml'\n\n/, '')],
  ];
  for (const [name, mutate] of cases) {
    const mutated = mutate(RV);
    assert.notEqual(mutated, RV, `mutation '${name}' did not change the file`);
    assert.ok(nodeSetupViolations(mutated, ci).length > 0, `mutation '${name}' was not caught`);
  }
  // A Pester step before the node setup in the matrix job.
  const early = RV.replace('      # t/870: tsx and node were absent', '      - name: early\n        run: Install-Module Pester\n\n      # t/870: tsx and node were absent');
  assert.notEqual(early, RV);
  assert.ok(nodeSetupViolations(early, ci).some((v) => v.includes('must come before')), 'a Pester step before the node setup was not caught');
});

// t/1048: `pnpm run --if-present test:slow` passed silently when taxonomy-editor has no test:slow script. The step now says so
// (::notice::) when the script is absent, and runs it (failing on its failure) when present. These tests run the step's real
// script in a scratch folder with a stub pnpm.
import { spawnSync } from 'node:child_process';
import os from 'node:os';

/** The run: script of the 'Run @slow tests' step, or null. */
export function slowStepScript(text) {
  const m = text.match(/- name: Run @slow tests\n(?: {8}[^\n]*\n)*? {8}run: \|\n((?: {10}[^\n]*\n)+)/);
  return m ? m[1].replace(/^ {10}/gm, '') : null;
}

function runSlowStep(script, { slowScript, pnpmRc = 0, rawPackage = null, noPackage = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1048-'));
  try {
    if (!noPackage) fs.writeFileSync(path.join(dir, 'package.json'), rawPackage ?? JSON.stringify({ scripts: slowScript ? { 'test:slow': slowScript } : { test: 'x' } }));
    const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\necho "pnpm $*" >> "${dir.replace(/\\/g, '/')}/calls.txt"\nexit ${pnpmRc}\n`, { mode: 0o755 });
    const sh = ['sh', 'C:\\Program Files\\Git\\bin\\sh.exe'].find((c) => spawnSync(c, ['-c', 'exit 0']).status === 0);
    if (!sh) return null;
    const r = spawnSync(sh, ['-e', '-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
    const calls = fs.existsSync(path.join(dir, 'calls.txt')) ? fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').trim() : '';
    return { status: r.status, out: r.stdout + r.stderr, calls };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const NOTICE = '::notice::@slow tests: taxonomy-editor has no test:slow script, nothing run';

/** Failures of the t/1048 contract for a given workflow text. Empty = fine. */
export function slowStepProblems(text) {
  const script = slowStepScript(text);
  if (!script) return ['no multi-line run: in the Run @slow tests step'];
  const out = [];
  const absent = runSlowStep(script, {});
  if (!absent) return ['no POSIX sh to run the step'];
  if (absent.status !== 0) out.push(`absent script: exit ${absent.status}, want 0`);
  if (!absent.out.includes(NOTICE)) out.push('absent script: the notice is missing');
  if (absent.calls) out.push('absent script: pnpm was called');
  const present = runSlowStep(script, { slowScript: 'echo slow' });
  if (present.status !== 0 || present.calls !== 'pnpm run test:slow') out.push(`present script: want exit 0 and 'pnpm run test:slow', got ${present.status} / '${present.calls}'`);
  if (present.out.includes('::notice::')) out.push('present script: a notice was printed');
  const failing = runSlowStep(script, { slowScript: 'exit 1', pnpmRc: 1 });
  if (failing.status === 0) out.push('present script that fails: the step passed');
  // t/1074 B5: a package.json that is missing or unparsable is NOT 'script absent': exit 2, an ::error::, no notice, pnpm never called.
  for (const [what, opts] of [['missing', { noPackage: true }], ['unparsable', { rawPackage: '{ not json' }], ['empty', { rawPackage: '' }]]) {
    const bad = runSlowStep(script, opts);
    if (bad.status !== 2) out.push(`${what} package.json: exit ${bad.status}, want 2`);
    if (bad.out.includes('::notice::')) out.push(`${what} package.json: reported as 'script absent' (a notice)`);
    if (!/::error::@slow tests: taxonomy-editor\/package\.json could not be read or parsed/.test(bad.out)) out.push(`${what} package.json: no ::error:: annotation`);
    if (bad.calls) out.push(`${what} package.json: pnpm was called`);
  }
  // No scripts key, or scripts: null, is simply 'script absent' (the notice, exit 0), not a read error.
  for (const raw of ['{}', '{"scripts":null}']) {
    const none = runSlowStep(script, { rawPackage: raw });
    if (none.status !== 0 || !none.out.includes(NOTICE)) out.push(`package.json ${raw}: want the notice and exit 0, got ${none.status}`);
  }
  return out;
}

test('t/1048: the real @slow step notices an absent script, and runs a present one (failing on its failure)', () => {
  assert.deepEqual(slowStepProblems(RV), []);
});

test('t/1048: each arm fails on a mutated copy of the step', () => {
  const cases = [
    ['no notice', (t) => t.replace('echo "::notice::@slow tests: taxonomy-editor has no test:slow script, nothing run"', 'true')],
    ['back to --if-present', (t) => t.replace(/ {8}run: \|\n {10}rc=0[\s\S]*?\n {10}fi\n/, '        run: pnpm run --if-present test:slow\n')],
    ['failure swallowed', (t) => t.replace('            pnpm run test:slow', '            pnpm run test:slow || true')],
    ['always notices', (t) => t.replace("then\n            pnpm run test:slow", "then\n            echo \"::notice::@slow tests: taxonomy-editor has no test:slow script, nothing run\"\n            pnpm run test:slow")],
    ['runs pnpm when absent', (t) => t.replace("process.exit(s && s['test:slow'] ? 0 : 1); }", 'process.exit(0); }')],
    // t/1074 B5: the unreadable-package.json arm.
    ['a throw exits 1, the same as absent', (t) => t.replace('process.exit(2); }" || rc=$?', 'process.exit(1); }" || rc=$?')],
    ['unreadable does not fail the step', (t) => t.replace('            exit 2\n', '            exit 0\n')],
    ['probe has no try/catch', (t) => t.replace("try { const s = require('./package.json').scripts; process.exit(s && s['test:slow'] ? 0 : 1); } catch (e) { console.error(e.message); process.exit(2); }", "const s = require('./package.json').scripts; process.exit(s && s['test:slow'] ? 0 : 1);")],
    ['unreadable gets the notice', (t) => t.replace('::error::@slow tests: taxonomy-editor/package.json could not be read', '::notice::@slow tests: taxonomy-editor/package.json could not be read')],
  ];
  for (const [name, mutate] of cases) {
    const mutated = mutate(RV);
    assert.notEqual(mutated, RV, `mutation '${name}' did not change the file`);
    assert.ok(slowStepProblems(mutated).length > 0, `mutation '${name}' was not caught`);
  }
});
