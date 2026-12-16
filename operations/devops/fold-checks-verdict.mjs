#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/704: sixteen sub-30-second CI check jobs were folded into two jobs (`fast-checks`, gated by ci-gate; `advisory-checks`, not gated),
// to save job slots in a run (t/512: one CI run creates 44 to 59 jobs against a limit of about 60). In a single job a failing step
// would normally stop the later ones and a step skipped by its own `if:` is invisible to ci-gate, so each check keeps its own step
// (an `id`, the old path condition, `always()`), and the LAST step of each folded job runs this script. It
//   - writes a per-check table (ran or skipped, pass or fail) to the step summary,
//   - exits 1 if the setup failed or any BLOCKING check failed or was cancelled (a soft check, which was `continue-on-error` as a job,
//     is shown but never fails the job),
//   - in `fast-checks` on merge_group, re-applies ci-gate's merge-group skip integrity (t/391) PER CHECK: on a full run
//     (`full != 'false'`) no check may be skipped; on a scoped run a skipped check is accepted only if every filter key it carries is
//     exactly 'false', and a check with no keys must never skip. (ci-gate's JOB_FAMILIES sees only the folded job, which never skips.)
// The check registry below is the single source of the folded jobs' contents; fold-checks-workflow.test.mjs fails if ci.yml's steps,
// ids or path conditions drift from it. FAIL CLOSED: unreadable input is a failure, never a pass.
//
// Usage (the last step of each folded job): node operations/devops/fold-checks-verdict.mjs <fast-checks|advisory-checks>
//   env: STEPS_JSON=${{ toJSON(steps) }}  CHANGES_JSON=${{ toJSON(needs.changes.outputs) }}  EVENT_NAME=${{ github.event_name }}

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** One entry per OLD job. `steps`: the step ids that made up the old job. `keys`: the `needs.changes.outputs.<key>` filters of its old
 * path condition (empty: it never skipped). `soft`: its failure never failed the old job's gating (continue-on-error). */
export const REGISTRY = Object.freeze({
  'fast-checks': Object.freeze({
    gated: true,
    setup: ['checkout', 'setup-node'],
    checks: Object.freeze([
      { name: 'test-electron-matrix-membership', steps: ['test-electron-matrix-membership'], keys: [] },
      { name: 'quality-gates', steps: ['quality-gates'], keys: [] },   // t/2317: moved from advisory-checks, which ci-gate does not read
      { name: 'dependency-coverage', steps: ['dependency-coverage'], keys: ['container', 'lib'] },
      { name: 'lockfile-overrides-check', steps: ['lockfile-overrides-check'], keys: ['lockfile-sync'] },
      { name: 'bicep-env-drift', steps: ['bicep-env-drift'], keys: ['bicep-env'] },
      { name: 'schema-version-bump', steps: ['schema-version-bump'], keys: ['lib'] },
      { name: 'bicep-aca-resources', steps: ['bicep-aca-pairs', 'bicep-expression-length'], keys: ['bicep-resources'] },
      { name: 'container-var-isolation', steps: ['container-var-isolation'], keys: [] },
      // The two that change the working tree go last.
      { name: 'merge-queue-f4-shim-test', steps: ['f4-shim', 'c5-lookup-failure', 'c5-headgreen'], keys: [] },
      { name: 'agents-md-budget', steps: ['agents-md-budget-tests'], keys: [] },
      { name: 'agents-md-budget (warn-first ratchet)', steps: ['agents-md-budget'], keys: [], soft: true },
      { name: 'agents-md-budget (lessons index, warn-only)', steps: ['lessons-index'], keys: [], soft: true },
    ]),
  }),
  'advisory-checks': Object.freeze({
    gated: false,
    setup: ['checkout', 'setup-node'],
    checks: Object.freeze([
      { name: 'commit-hygiene', steps: ['commit-hygiene'], keys: [], soft: true },
      { name: 'ci-filter-coverage', steps: ['ci-filter-coverage'], keys: [], soft: true },
      { name: 'env-bicep-wiring', steps: ['env-bicep-wiring'], keys: ['env-bicep-wiring'] },
      { name: 'code-root-allowlist', steps: ['code-root-allowlist-tests', 'code-root-allowlist'], keys: [] },
      { name: 'citation-link-ci-fixture', steps: ['citation-link-ci-fixture'], keys: ['citation-link-ci'] },
    ]),
  }),
});

const BAD = new Set(['failure', 'cancelled']);

/** PURE. Which of a check's step ids failed / were all skipped / ran, from the `steps` context. A step missing from the context is
 * treated as failed (the workflow and the registry disagree: never a pass). */
function statusOfCheck(check, steps) {
  const outcomes = check.steps.map((id) => (steps?.[id] ? String(steps[id].outcome) : 'missing'));
  if (outcomes.some((o) => BAD.has(o) || o === 'missing')) return { status: 'fail', outcomes };
  if (outcomes.every((o) => o === 'skipped')) return { status: 'skipped', outcomes };
  return { status: 'pass', outcomes };
}

/**
 * PURE. The verdict for one folded job.
 * `steps`: the workflow's `steps` context ({ id: { outcome, conclusion } }). `changes`: needs.changes.outputs. `event`: github.event_name.
 * Returns { ok, problems: [string], rows: [{ name, ran, result, note }], table }.
 */
export function foldVerdict({ job, steps, changes, event }) {
  const reg = REGISTRY[job];
  if (!reg) return { ok: false, problems: [`unknown folded job ${JSON.stringify(job)}`], rows: [], table: '' };
  const problems = [];
  for (const id of reg.setup) {
    const o = steps?.[id] ? String(steps[id].outcome) : 'missing';
    if (o !== 'success') problems.push(`setup step ${id} is ${o}`);
  }
  const ch = changes && typeof changes === 'object' ? changes : {};
  const rows = [];
  for (const c of reg.checks) {
    const { status, outcomes } = statusOfCheck(c, steps);
    let note = '';
    let result = status === 'skipped' ? 'skipped' : status === 'pass' ? 'pass' : 'FAIL';
    if (status === 'fail') {
      if (c.soft) note = 'non-blocking (warn only)';
      else problems.push(`${c.name} failed (${c.steps.map((id, i) => `${id}=${outcomes[i]}`).join(', ')})`);
    }
    if (status === 'skipped' && reg.gated && event === 'merge_group') {
      if (ch.full !== 'false') problems.push(`${c.name} was skipped on a full merge_group run (full=${JSON.stringify(ch.full)})`);
      else if (!c.keys.length) problems.push(`${c.name} has no filter keys and must never skip`);
      else {
        const notFalse = c.keys.filter((k) => ch[k] !== 'false');
        if (notFalse.length) problems.push(`${c.name} was skipped but its filter ${notFalse.map((k) => `${k}=${JSON.stringify(ch[k])}`).join(', ')} is not a positive false`);
      }
    }
    rows.push({ name: c.name, ran: status === 'skipped' ? 'skipped' : 'ran', result, note });
  }
  const table = [`### ${job}: per-check result (t/704)`, '', '| check | ran | result | note |', '|---|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${r.ran} | ${r.result} | ${r.note} |`), '',
    problems.length ? `**${job} FAILED:** ${problems.join('; ')}` : `${job}: every blocking check passed or was legitimately skipped.`].join('\n');
  return { ok: problems.length === 0, problems, rows, table };
}

function main() {
  const job = process.argv[2];
  let steps; let changes;
  try {
    steps = JSON.parse(process.env.STEPS_JSON ?? '');
    changes = JSON.parse(process.env.CHANGES_JSON || '{}');
  } catch (e) {
    console.log(`::error::fold-checks-verdict: unreadable STEPS_JSON or CHANGES_JSON (${String(e.message).slice(0, 100)}); failing closed.`);
    process.exit(1);
  }
  const v = foldVerdict({ job, steps, changes, event: process.env.EVENT_NAME ?? '' });
  console.log(v.table);
  if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${v.table}\n`); } catch (e) { console.log(`::warning::fold-checks-verdict: could not write the step summary (${e.message})`); } }
  if (!v.ok) { console.log(`::error::${job}: ${v.problems.join('; ')}`); process.exit(1); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
