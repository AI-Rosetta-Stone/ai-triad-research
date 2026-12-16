// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/704: the verdict of the two folded CI jobs. Includes the RED ARMS the TL asked for: one failing step turns the job red while the later steps
// (which the workflow runs under always()) still count, the table names the failed check, and the merge_group skip rule re-applies ci-gate's t/391.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { foldVerdict, REGISTRY } from './fold-checks-verdict.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, 'fold-checks-verdict.mjs');

/** A steps context where every registered step has `outcome` (default success), with per-id overrides. */
function stepsFor(job, over = {}, base = 'success') {
  const reg = REGISTRY[job];
  const s = {};
  for (const id of reg.setup) s[id] = { outcome: 'success', conclusion: 'success' };
  for (const c of reg.checks) for (const id of c.steps) s[id] = { outcome: base, conclusion: base };
  for (const [id, o] of Object.entries(over)) s[id] = { outcome: o, conclusion: o };
  return s;
}
const FULL = { full: 'true' };
const ALL_FALSE = { full: 'false', container: 'false', lib: 'false', 'lockfile-sync': 'false', 'bicep-env': 'false', 'bicep-resources': 'false', 'env-bicep-wiring': 'false', 'citation-link-ci': 'false' };

test('every check passes: ok, one row per check, no problems', () => {
  const v = foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks'), changes: FULL, event: 'pull_request' });
  assert.equal(v.ok, true, v.problems.join('; '));
  assert.equal(v.rows.length, REGISTRY['fast-checks'].checks.length);
  assert.match(v.table, /\| schema-version-bump \| ran \| pass \|/);
});

test('RED ARM: one failing middle check turns the job red, the table names it, and the checks AFTER it still count as run (always())', () => {
  const v = foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { 'bicep-env-drift': 'failure' }), changes: FULL, event: 'pull_request' });
  assert.equal(v.ok, false);
  assert.match(v.table, /\| bicep-env-drift \| ran \| FAIL \|/);
  assert.match(v.problems.join(';'), /bicep-env-drift failed/);
  // the later checks ran and passed: they are in the table as pass, not lost
  for (const later of ['schema-version-bump', 'bicep-aca-resources', 'container-var-isolation', 'merge-queue-f4-shim-test']) {
    assert.match(v.table, new RegExp(`\\| ${later} \\| ran \\| pass \\|`), later);
  }
  assert.equal(v.problems.length, 1, 'only the failed check is a problem');
});

test('a cancelled or missing step is a failure; a failed setup step is a failure', () => {
  assert.equal(foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { 'schema-version-bump': 'cancelled' }), changes: FULL, event: 'pull_request' }).ok, false);
  const s = stepsFor('fast-checks'); delete s['dependency-coverage'];
  const v = foldVerdict({ job: 'fast-checks', steps: s, changes: FULL, event: 'pull_request' });
  assert.equal(v.ok, false);
  assert.match(v.problems.join(';'), /dependency-coverage failed \(dependency-coverage=missing\)/);
  assert.equal(foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { 'setup-node': 'failure' }), changes: FULL, event: 'pull_request' }).ok, false);
  assert.equal(foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { checkout: 'failure' }), changes: FULL, event: 'pull_request' }).ok, false);
});

test('a soft check (the old continue-on-error ones) is shown as FAIL but never fails the job', () => {
  const v = foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { 'agents-md-budget': 'failure', 'lessons-index': 'failure' }), changes: FULL, event: 'pull_request' });
  assert.equal(v.ok, true, v.problems.join('; '));
  assert.match(v.table, /\| agents-md-budget \(warn-first ratchet\) \| ran \| FAIL \| non-blocking \(warn only\) \|/);
  const a = foldVerdict({ job: 'advisory-checks', steps: stepsFor('advisory-checks', { 'commit-hygiene': 'failure', 'ci-filter-coverage': 'failure' }), changes: FULL, event: 'pull_request' });
  assert.equal(a.ok, true);
  // but the BLOCKING agents-md-budget test suite failing does fail it
  assert.equal(foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { 'agents-md-budget-tests': 'failure' }), changes: FULL, event: 'pull_request' }).ok, false);
});

test('advisory-checks: a blocking-style check (code-root-allowlist) failing fails that job, which ci-gate does not read', () => {
  const v = foldVerdict({ job: 'advisory-checks', steps: stepsFor('advisory-checks', { 'code-root-allowlist-tests': 'failure' }), changes: FULL, event: 'pull_request' });
  assert.equal(v.ok, false);
  assert.match(v.table, /\| code-root-allowlist \| ran \| FAIL \|/);
});

test('t/2317: quality-gates is a check of fast-checks (gated), not of advisory-checks: its failure fails the gated job', () => {
  const v = foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { 'quality-gates': 'failure' }), changes: FULL, event: 'pull_request' });
  assert.equal(v.ok, false);
  assert.match(v.table, /\| quality-gates \| ran \| FAIL \|/);
  assert.ok(!REGISTRY['advisory-checks'].checks.some((c) => c.name === 'quality-gates'));
});

test('RED ARM (merge_group skip rule): a full run with ANY skipped check is red; a PR with the same skips is green', () => {
  const skipped = stepsFor('fast-checks', { 'schema-version-bump': 'skipped' });
  const mg = foldVerdict({ job: 'fast-checks', steps: skipped, changes: FULL, event: 'merge_group' });
  assert.equal(mg.ok, false);
  assert.match(mg.problems.join(';'), /schema-version-bump was skipped on a full merge_group run/);
  assert.equal(foldVerdict({ job: 'fast-checks', steps: skipped, changes: { full: 'true' }, event: 'pull_request' }).ok, true, 'on a PR a path-filtered skip is fine');
  // missing/odd full is NOT a positive false: it is a full run
  assert.equal(foldVerdict({ job: 'fast-checks', steps: skipped, changes: {}, event: 'merge_group' }).ok, false);
  assert.equal(foldVerdict({ job: 'fast-checks', steps: skipped, changes: { full: 'False' }, event: 'merge_group' }).ok, false);
});

test('merge_group scoped run (full=false): a skip needs EACH of its own filter keys at a positive false; a no-key check must never skip', () => {
  const dep = stepsFor('fast-checks', { 'dependency-coverage': 'skipped' });
  assert.equal(foldVerdict({ job: 'fast-checks', steps: dep, changes: ALL_FALSE, event: 'merge_group' }).ok, true);
  const oneTrue = foldVerdict({ job: 'fast-checks', steps: dep, changes: { ...ALL_FALSE, lib: 'true' }, event: 'merge_group' });
  assert.equal(oneTrue.ok, false);
  assert.match(oneTrue.problems.join(';'), /dependency-coverage was skipped but its filter lib="true" is not a positive false/);
  const missingKey = foldVerdict({ job: 'fast-checks', steps: dep, changes: { full: 'false', container: 'false' }, event: 'merge_group' });
  assert.equal(missingKey.ok, false, 'a key that is absent is not a positive false');
  const neverSkip = foldVerdict({ job: 'fast-checks', steps: stepsFor('fast-checks', { 'container-var-isolation': 'skipped' }), changes: ALL_FALSE, event: 'merge_group' });
  assert.equal(neverSkip.ok, false);
  assert.match(neverSkip.problems.join(';'), /container-var-isolation has no filter keys and must never skip/);
  // a multi-step check is skipped as a whole: both of bicep-aca-resources' steps skipped with its key false is fine
  const aca = stepsFor('fast-checks', { 'bicep-aca-pairs': 'skipped', 'bicep-expression-length': 'skipped' });
  assert.equal(foldVerdict({ job: 'fast-checks', steps: aca, changes: ALL_FALSE, event: 'merge_group' }).ok, true);
});

test('advisory-checks has no merge_group skip rule (not gated), and an unknown job is refused', () => {
  const skipped = stepsFor('advisory-checks', { 'env-bicep-wiring': 'skipped' });
  assert.equal(foldVerdict({ job: 'advisory-checks', steps: skipped, changes: FULL, event: 'merge_group' }).ok, true);
  assert.equal(foldVerdict({ job: 'nope', steps: {}, changes: {}, event: 'x' }).ok, false);
});

test('the registry has no duplicate step id and every check names at least one step', () => {
  for (const [job, reg] of Object.entries(REGISTRY)) {
    const ids = reg.checks.flatMap((c) => c.steps);
    assert.equal(new Set(ids).size, ids.length, `${job}: duplicate step id`);
    for (const c of reg.checks) assert.ok(c.steps.length > 0, `${job}/${c.name}`);
  }
});

function runCli(job, { steps, changes = FULL, event = 'pull_request', raw } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fcv-'));
  const summary = path.join(dir, 'summary.md');
  try {
    const r = spawnSync(process.execPath, [SCRIPT, job], {
      encoding: 'utf8',
      env: { ...process.env, STEPS_JSON: raw ?? JSON.stringify(steps), CHANGES_JSON: JSON.stringify(changes), EVENT_NAME: event, GITHUB_STEP_SUMMARY: summary },
    });
    return { status: r.status, out: r.stdout + r.stderr, summary: fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('CLI: exit 0 and a step-summary table when green; exit 1 with the ::error:: naming the failed check when one step fails', () => {
  const ok = runCli('fast-checks', { steps: stepsFor('fast-checks') });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.summary, /### fast-checks: per-check result/);
  const bad = runCli('fast-checks', { steps: stepsFor('fast-checks', { 'schema-version-bump': 'failure' }) });
  assert.equal(bad.status, 1);
  assert.match(bad.out, /::error::fast-checks: schema-version-bump failed/);
  assert.match(bad.summary, /\| schema-version-bump \| ran \| FAIL \|/);
});

test('CLI fails closed: unreadable STEPS_JSON, or an empty one, exits 1', () => {
  assert.equal(runCli('fast-checks', { raw: 'not json' }).status, 1);
  assert.equal(runCli('fast-checks', { raw: '' }).status, 1);
  assert.equal(runCli('fast-checks', { raw: '{}' }).status, 1, 'no steps at all: every setup and check is missing');
});
