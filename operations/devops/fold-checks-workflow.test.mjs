// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/704: ci.yml's two folded jobs (fast-checks, advisory-checks) against operations/devops/fold-checks-verdict.mjs's REGISTRY, which is the
// list the verdict step judges. A step that is in the job but not the registry would never be judged; a registry step the job lacks would be
// "missing" (a failure) on every run; a changed path condition would silently change what skips. Each of those fails here first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTRY } from './fold-checks-verdict.mjs';
import { jobBlock } from './rate-limit-snapshot-targets.mjs';

// (Not imported from ci-filter-coverage.test.mjs: importing a test file would register its tests a second time.)
/** The job's body text (its lines after the header), or null. */
function bodyOf(yml, job) { const b = jobBlock(yml, job); return b === null ? null : b.split('\n').slice(1).join('\n'); }
/** Preamble + one chunk per `      - ` step, each with its own step-level `if:` ('' when none). */
function stepChunks(body) {
  const lines = body.split('\n');
  const starts = lines.map((l, i) => (/^ {6}- /.test(l) ? i : -1)).filter((i) => i >= 0);
  const chunks = [{ text: lines.slice(0, starts[0] ?? lines.length).join('\n'), ifText: '' }];
  starts.forEach((st, k) => {
    const text = lines.slice(st, k + 1 < starts.length ? starts[k + 1] : lines.length).join('\n');
    chunks.push({ text, ifText: /^ {8}if: (.*)$/m.exec(text)?.[1] ?? '' });
  });
  return chunks;
}
const gateKeys = (ifText) => [...ifText.matchAll(/needs\.changes\.outputs\.([\w-]+)/g)].map((m) => m[1]).filter((k) => k !== 'full');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CI = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');

const OLD_FAST = ['test-electron-matrix-membership', 'dependency-coverage', 'lockfile-overrides-check', 'bicep-env-drift', 'schema-version-bump', 'bicep-aca-resources', 'container-var-isolation', 'merge-queue-f4-shim-test', 'agents-md-budget'];
const OLD_ADVISORY = ['quality-gates', 'commit-hygiene', 'ci-filter-coverage', 'env-bicep-wiring', 'code-root-allowlist', 'citation-link-ci-fixture'];
const KEPT_SEPARATE = ['workflow-lint', 'joint-gv-guard', 'contrast-check'];
const MG_FULL = "(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || (github.event_name == 'merge_group' && needs.changes.outputs.full != 'false')";

/** PURE. The steps of a folded job: [{ id, ifText, coe, text }] (every `- ` step, with its id when it has one). */
export function stepsOf(yml, job) {
  const body = bodyOf(yml, job);
  if (body === null) return null;
  return stepChunks(body).slice(1).map((c) => ({ id: (/^ {8}id: (\S+)/m.exec(c.text) ?? /^ {6}- id: (\S+)/m.exec(c.text))?.[1] ?? null, ifText: c.ifText, coe: /^ {8}continue-on-error: true$/m.test(c.text), text: c.text }));
}

/** PURE. Problems of one folded job against its registry entry. */
export function foldProblems(yml, job) {
  const problems = [];
  const reg = REGISTRY[job];
  const steps = stepsOf(yml, job);
  if (!steps) return [`${job}: not a job in ci.yml`];
  const jobText = bodyOf(yml, job);
  if (!/^ {4}if: always\(\) && !cancelled\(\)$/m.test(jobText)) problems.push(`${job}: its job-level if must be exactly "always() && !cancelled()" (it must never skip on a path)`);
  if (!/^ {4}needs: \[changes\]$/m.test(jobText)) problems.push(`${job}: needs must be [changes]`);
  if (!/^ {4}timeout-minutes: \d+/m.test(jobText)) problems.push(`${job}: no job-level timeout-minutes`);
  if (!/^ {4}permissions:\n {6}contents: read\n(?! {6}\S)/m.test(jobText)) problems.push(`${job}: permissions must be exactly contents: read`);
  const registered = new Set([...reg.setup, ...reg.checks.flatMap((c) => c.steps)]);
  const ids = steps.map((s) => s.id);
  for (const id of ids) if (id && !registered.has(id)) problems.push(`${job}: step id ${id} is not in the verdict registry (it would never be judged)`);
  for (const id of registered) if (!ids.includes(id)) problems.push(`${job}: registry step ${id} is not in the job (the verdict would call it missing)`);
  if (new Set(ids.filter(Boolean)).size !== ids.filter(Boolean).length) problems.push(`${job}: a step id is duplicated`);
  const last = steps.at(-1);
  if (!last || !/fold-checks-verdict\.mjs /.test(last.text) || !last.text.includes(`fold-checks-verdict.mjs ${job}`)) problems.push(`${job}: the last step must run fold-checks-verdict.mjs ${job}`);
  else {
    if (last.ifText !== 'always()') problems.push(`${job}: the verdict step must be if: always()`);
    for (const need of ['STEPS_JSON: ${{ toJSON(steps) }}', 'CHANGES_JSON: ${{ toJSON(needs.changes.outputs) }}', 'EVENT_NAME: ${{ github.event_name }}']) if (!last.text.includes(need)) problems.push(`${job}: the verdict step lacks env ${need}`);
  }
  for (const c of reg.checks) {
    for (const id of c.steps) {
      const s = steps.find((x) => x.id === id);
      if (!s) continue;
      if (!s.ifText.startsWith('always() && !cancelled()')) problems.push(`${job}/${id}: its if must start with "always() && !cancelled()" so a failing earlier step never stops it`);
      const keys = gateKeys(s.ifText);
      if (JSON.stringify(keys) !== JSON.stringify(c.keys)) problems.push(`${job}/${id}: its filter keys ${JSON.stringify(keys)} differ from the registry's ${JSON.stringify(c.keys)}`);
      if (c.keys.length && !s.ifText.includes(MG_FULL)) problems.push(`${job}/${id}: a path-filtered step must keep the schedule/dispatch/merge_group-full clause`);
      if (!!s.coe !== !!c.soft) problems.push(`${job}/${id}: continue-on-error is ${!!s.coe} but the registry says soft=${!!c.soft}`);
    }
  }
  // The checks that change the working tree run last, before the verdict.
  if (job === 'fast-checks') {
    const order = ids.filter(Boolean);
    const at = (id) => order.indexOf(id);
    for (const late of ['f4-shim', 'c5-lookup-failure', 'c5-headgreen', 'agents-md-budget-tests', 'agents-md-budget', 'lessons-index']) {
      for (const early of ['test-electron-matrix-membership', 'dependency-coverage', 'lockfile-overrides-check', 'bicep-env-drift', 'schema-version-bump', 'bicep-aca-pairs', 'container-var-isolation']) {
        if (at(late) < at(early)) problems.push(`${job}: ${late} changes the working tree and must run after ${early}`);
      }
    }
    if (at('lessons-index') < at('agents-md-budget')) problems.push(`${job}: lessons-index rewrites docs/lessons/INDEX.md and must be the last check`);
  }
  return problems;
}

test('t/704: fast-checks and advisory-checks match the verdict registry, step by step', () => {
  assert.deepEqual(foldProblems(CI, 'fast-checks'), []);
  assert.deepEqual(foldProblems(CI, 'advisory-checks'), []);
});

test('t/704: the sixteen old jobs are gone; workflow-lint, joint-gv-guard and contrast-check stay as their own jobs', () => {
  const jobs = [...CI.slice(CI.indexOf('\njobs:\n')).matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]);
  for (const n of [...OLD_FAST, ...OLD_ADVISORY]) assert.ok(!jobs.includes(n), `${n} must not still be a job`);
  for (const n of KEPT_SEPARATE) assert.ok(jobs.includes(n), `${n} must stay a job`);
});

test('t/704: ci-gate needs fast-checks (and not advisory-checks), none of the nine; JOB_FAMILIES lists fast-checks with no keys', () => {
  const g = CI.match(/ {2}ci-gate:\n {4}name: ci-gate\n {4}needs: \[([^\]]+)\]/);
  assert.ok(g, 'ci-gate header');
  const needs = g[1].split(',').map((x) => x.trim());
  assert.ok(needs.includes('fast-checks'));
  assert.ok(!needs.includes('advisory-checks'), 'nothing in advisory-checks may become blocking');
  for (const n of OLD_FAST) assert.ok(!needs.includes(n), `${n} is folded into fast-checks and must not stay in needs`);
  for (const n of ['workflow-lint', 'contrast-check']) assert.ok(needs.includes(n), `${n} stays gated`);
  const fam = JSON.parse(/JOB_FAMILIES: '(\{.*\})'/.exec(CI)[1]);
  assert.deepEqual(fam['fast-checks'], []);
  for (const n of OLD_FAST) assert.ok(!(n in fam), `${n} left JOB_FAMILIES`);
  assert.match(CI, /# lint:tolerated-skip: fast-checks t\/704/);
  assert.doesNotMatch(CI, /# lint:tolerated-skip: agents-md-budget/);
});

test('t/704 arms: every drift in the folded jobs is reported', () => {
  const swap = (from, to) => { const t = CI.replace(from, to); assert.notEqual(t, CI, `fixture: ${String(from).slice(0, 50)}`); return t; };
  // an unregistered extra step id
  assert.match(foldProblems(swap('        id: lessons-index\n', '        id: lessons-index-renamed\n'), 'fast-checks').join('\n'), /lessons-index-renamed is not in the verdict registry[\s\S]*registry step lessons-index is not in the job/);
  // a path condition lost on a path-filtered step
  assert.match(foldProblems(swap(/(        id: schema-version-bump\n        if: )[^\n]*/, "$1always() && !cancelled()"), 'fast-checks').join('\n'), /schema-version-bump: its filter keys \[\] differ/);
  // a step that would stop after an earlier failure
  assert.match(foldProblems(swap(/(        id: dependency-coverage\n        if: )always\(\) && !cancelled\(\)/, '$1!cancelled()'), 'fast-checks').join('\n'), /dependency-coverage: its if must start with "always\(\) && !cancelled\(\)"/);
  // a soft step made blocking and a blocking one made soft
  assert.match(foldProblems(swap(/(        id: agents-md-budget\n        if: [^\n]*\n)        continue-on-error: true\n/, '$1'), 'fast-checks').join('\n'), /agents-md-budget: continue-on-error is false but the registry says soft=true/);
  // the verdict step made conditional, or removed
  assert.match(foldProblems(swap(/(      - name: Per-check verdict and table \(t\/704\)\n        if: )always\(\)/, '$1success()'), 'fast-checks').join('\n'), /the verdict step must be if: always\(\)/);
  // the job-level if given a path (the job could skip)
  assert.match(foldProblems(swap(/(  fast-checks:\n    needs: \[changes\]\n    if: )always\(\) && !cancelled\(\)/, "$1always() && !cancelled() && needs.changes.outputs.lib == 'true'"), 'fast-checks').join('\n'), /its job-level if must be exactly/);
});

// t/876 (merge_group scoping, #5693): the scope base is main's tip (steps.mgbase.outputs.base), computed in the `changes` job. The folded jobs' skip rule must
// read ONLY the `changes` job's outputs, never merge_group.base_sha or any base of its own, so it follows the new base through `changes`.
test('t/704 x t/876: the verdict step reads needs.changes.outputs only; no folded job or the verdict script reads a base SHA', () => {
  const script = fs.readFileSync(path.join(ROOT, 'operations', 'devops', 'fold-checks-verdict.mjs'), 'utf8');
  assert.doesNotMatch(script.replace(/^\s*(\/\/|\*).*$/gm, ''), /base_sha|BASE_SHA|mgbase|merge_group\.|github\.event/);
  for (const job of ['fast-checks', 'advisory-checks']) {
    const body = bodyOf(CI, job).replace(/^\s*#.*$/gm, '');
    assert.doesNotMatch(body, /base_sha|mgbase|merge_group\.base|steps\.mgbase/, `${job} must not read a merge-group base itself`);
    assert.match(body, /CHANGES_JSON: \$\{\{ toJSON\(needs\.changes\.outputs\) \}\}/);
  }
  // and the changes job really computes its scope from the new base
  assert.match(CI, /base: \$\{\{ steps\.mgbase\.outputs\.base \}\}/);
});
