// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1126: the PR-open landing-vehicle check. Run: node --test operations/devops/check-pr-vehicle.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkPrVehicle, runCheck } from './check-pr-vehicle.mjs';
import { classifyBranch, vehicleRefusalMessage, vehicleVerdict } from './landing-vehicle.mjs';

const NOW = '2026-12-04T15:00:00Z'; // after the grandfather window, so a bad name is refused
const run = (head, over = {}) => runCheck({ PR_HEAD_REF: head, PR_AUTHOR: 'someone', PR_NUMBER: '5874', PR_CREATED_AT: NOW, GITHUB_REPOSITORY: 'o/r', ...over }, NOW);

test('valid vehicles pass: area trains with and without ONE letter suffix, weekly docs, feat/, incident/, re-pin', () => {
  for (const b of ['train/devops-20261204', 'train/devops-20261204b', 'train/debate-20261204', 'train/powershell-20261204a', 'train/security-20261204z',
    'docs/weekly-2026-49', 'feat/t1126-vehicle-check', 'incident/t900-prod-down', 'docker/base-repin-node-26.1']) {
    assert.equal(run(b).code, 0, b);
  }
});

test('feat/ and incident/ branches pass here even though enqueue may still ask for a ticket table or an open INCIDENT', () => {
  assert.equal(classifyBranch('feat/t5-x').kind, 'feature');
  const r = run('feat/t5-x');
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /checked when it is enqueued/);
  assert.equal(run('incident/t5-x').code, 0);
});

test('the -pm case (#5865, #5874): a two-letter suffix fails with enqueue-pr\'s message and names the pattern', () => {
  for (const b of ['train/debate-20261204-pm', 'train/powershell-20261204-pm', 'train/debate-20261204pm', 'train/debate-20261204-b']) {
    const r = run(b);
    assert.equal(r.code, 1, b);
    const text = r.lines.join('\n');
    const same = vehicleRefusalMessage({ repo: 'o/r', prNumber: 5874, verdict: vehicleVerdict({ pr: { headRefName: b, author: 'someone', createdAt: NOW, body: '' }, nowIso: NOW }) });
    assert.ok(text.includes(same), 'the text contains the exact message enqueue-pr gives');
    assert.match(text, /\(not_a_vehicle\)/);
    assert.match(text, /train\/devops-YYYYMMDD/);
    assert.match(text, /ONE optional lowercase letter/);
    assert.match(text, /train\/devops-20261204b/);
  }
});

test('other bad names fail; a Dependabot PR passes whatever its branch', () => {
  assert.equal(run('fix/something').code, 1);
  assert.equal(run('main').code, 1);
  assert.equal(run('train/other-20261204').code, 1, 'an area that is not a train area');
  assert.equal(run('dependabot/npm_and_yarn/x-1.2.3', { PR_AUTHOR: 'dependabot[bot]' }).code, 0);
  assert.equal(run('dependabot/npm_and_yarn/x-1.2.3', { PR_AUTHOR: 'app/dependabot' }).code, 0);
});

test('a missing PR_HEAD_REF is exit 2 (the check could not run), never a pass', () => {
  assert.equal(run('').code, 2);
  assert.equal(runCheck({}, NOW).code, 2);
});

test('the head ref is data: a branch name with shell metacharacters is just refused, nothing is executed', () => {
  const r = run('train/devops-20261204$(touch pwned)');
  assert.equal(r.code, 1);
  assert.equal(fs.existsSync('pwned'), false);
});

test('checkPrVehicle without a PR number still names the vehicles', () => {
  const r = checkPrVehicle({ pr: { headRefName: 'oops', author: 'x', createdAt: NOW }, nowIso: NOW });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /train\/devops-YYYYMMDD/);
});

test('the CLI reads the env, prints the message to stderr and exits 1 on a bad name', () => {
  const script = fileURLToPath(new URL('./check-pr-vehicle.mjs', import.meta.url));
  const bad = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, PR_HEAD_REF: 'train/debate-20261204-pm', PR_AUTHOR: 'x', PR_NUMBER: '7', PR_CREATED_AT: NOW, GITHUB_REPOSITORY: 'o/r' } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /refusing to arm\/enqueue #7 on o\/r \(not_a_vehicle\)/);
  const good = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, PR_HEAD_REF: 'train/debate-20261204b', PR_AUTHOR: 'x', PR_NUMBER: '7', PR_CREATED_AT: NOW } });
  assert.equal(good.status, 0);
  assert.match(good.stdout, /allowed \(train\)/);
});
