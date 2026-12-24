// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2916 (Lead t/2916#3): the warn-only landing-vehicle signals through the PUBLIC production path only: the check-pr-vehicle.mjs CLI as the landing-vehicle-check
// workflow runs it (a real node process, its env, its stdout and exit code). This file imports nothing from the module, so run against the unfixed origin/main code
// it fails on its assertions (no `::warning` line is ever printed), not on a missing export. With no `gh` on PATH every API read fails, which is the path where the
// check must say so out loud instead of staying silent. The data-driven cases (real #7837 and #8191 fixtures) are in landing-vehicle-warnings.test.mjs.
// Run: node --test operations/devops/check-pr-vehicle-warnings-cli.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./check-pr-vehicle.mjs', import.meta.url));
const run = (over) => spawnSync(process.execPath, [SCRIPT], {
  env: { PR_HEAD_REF: 'train/devops-20261222a', PR_AUTHOR: 'someone', PR_NUMBER: '7837', PR_IS_DRAFT: 'true', PR_CREATED_AT: '2026-12-17T18:57:38Z', PR_BODY: '', GITHUB_REPOSITORY: 'AI-Rosetta-Stone/ai-triad-research', ...over, PATH: '' },
  encoding: 'utf8',
});
const warnings = (r) => r.stdout.split('\n').filter((l) => l.startsWith('::warning'));

test('a TRAIN: exit 0, the verdict line, and ONE visible warning that names all three unreadable lists (never silence)', () => {
  const r = run({});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /landing vehicle: train\/devops-20261222a is allowed \(train\)\./);
  const w = warnings(r);
  assert.equal(w.length, 1, r.stdout);
  assert.match(w[0], /^::warning title=landing-vehicle%3A warning checks not fully evaluated::#7837: /);
  assert.match(w[0], /could not read the commits/);
  assert.match(w[0], /could not read the reviews/);
  assert.match(w[0], /could not read the changed files/);
  assert.match(w[0], /warnings only, so this check is not affected/);
});

test('a FEATURE PR: the freeze data is not read at all (t/2886#1: freeze is for trains); the empty body now also shows the t/2865 PR-open ticket-table annotation (draft -> warning, never a silent pass)', () => {
  const r = run({ PR_HEAD_REF: 'feat/t7837-big-thing' });
  assert.equal(r.status, 0, r.stderr);
  const w = warnings(r);
  assert.equal(w.length, 2, r.stdout);   // the t/2865 PR-open annotation + the t/2916 freeze warning
  const ann = w.find((l) => l.includes('feature_too_small'));
  const freeze = w.find((l) => !l.includes('feature_too_small'));
  assert.ok(ann, r.stdout);
  assert.match(ann, /^::warning title=landing-vehicle%3A PR-open check::enqueue-pr: refusing to arm\/enqueue #7837/);
  assert.match(freeze, /could not read the changed files/);
  assert.doesNotMatch(freeze, /commits|reviews/);
});

test('a refused branch and an incident branch print no warning and keep their exit codes', () => {
  const refused = run({ PR_HEAD_REF: 'some-random-branch' });
  assert.equal(refused.status, 1);
  assert.deepEqual(warnings(refused), []);
  const incident = run({ PR_HEAD_REF: 'incident/t5-outage' });
  assert.equal(incident.status, 0);
  assert.deepEqual(warnings(incident), []);
});

test('a missing PR number: still exit 0 and a visible warning on a train (the verdict does not depend on the warning data)', () => {
  const r = run({ PR_NUMBER: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(warnings(r).length, 1);
  assert.match(warnings(r)[0], /PR_NUMBER is missing or invalid/);
});
