// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1126: the PR-open landing-vehicle check. Run: node --test operations/devops/check-pr-vehicle.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkPrVehicle, readOpenPullRequests, runCheck } from './check-pr-vehicle.mjs';
import { classifyBranch, vehicleRefusalMessage, vehicleVerdict } from './landing-vehicle.mjs';

const NOW = '2026-12-04T15:00:00Z'; // after the grandfather window, so a bad name is refused
const run = (head, over = {}) => runCheck({ PR_HEAD_REF: head, PR_AUTHOR: 'someone', PR_NUMBER: '5874', PR_CREATED_AT: NOW, GITHUB_REPOSITORY: 'o/r', PR_IS_DRAFT: 'true', ...over }, NOW, { readPullRequests: () => ({ ok: true, pullRequests: [] }) });
const activeRun = (head, over = {}, pullRequests = []) => runCheck({ PR_HEAD_REF: head, PR_AUTHOR: 'someone', PR_NUMBER: '7000', PR_CREATED_AT: NOW, GITHUB_REPOSITORY: 'o/r', PR_IS_DRAFT: 'false', ...over }, NOW, { readPullRequests: () => ({ ok: true, pullRequests }) });

test('valid vehicles pass: area trains with and without ONE letter suffix, weekly docs, feat/, incident/, re-pin', () => {
  for (const b of ['train/devops-20261204', 'train/devops-20261204b', 'train/debate-20261204', 'train/powershell-20261204a', 'train/security-20261204z',
    'docs/weekly-2026-49', 'feat/t1126-vehicle-check', 'incident/t900-prod-down', 'docker/base-repin-node-26.1']) {
    assert.equal(run(b).code, 0, b);
  }
});

test('t/2865 (TL t/2865#11): feat/ branches carry the ticket-table rule at PR open -- ready + too-small table fails with enqueue-pr\'s text, draft warns; incident keeps its enqueue-time pass', () => {
  assert.equal(classifyBranch('feat/t5-x').kind, 'feature');
  const draft = run('feat/t5-x');   // run() is PR_IS_DRAFT: 'true', empty body
  assert.equal(draft.code, 0);
  assert.match(draft.lines[0], /^::warning title=/);
  assert.match(draft.lines.join('\n'), /feature_too_small/);
  const ready = activeRun('feat/t5-x');   // ready for review: the check fails, as it does for a bad branch name
  assert.equal(ready.code, 1);
  assert.match(ready.lines.join('\n'), /refusing to arm\/enqueue #7000 on o\/r \(feature_too_small\)/);
  assert.equal(run('incident/t5-x').code, 0);
  assert.equal(activeRun('incident/t5-x').code, 0);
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

test('one non-draft open train per area: a second train fails with the existing PR and a fold-or-draft remedy', () => {
  const r = activeRun('train/devops-20261204b', { PR_NUMBER: '7000' }, [
    { number: 5874, isDraft: false, headRefName: 'train/devops-20261204' },
    { number: 7000, isDraft: false, headRefName: 'train/devops-20261204b' },
  ]);
  assert.equal(r.code, 1);
  assert.match(r.lines.join('\n'), /second open devops train \(other open train #5874\)/);
  assert.match(r.lines.join('\n'), /Fold this PR into #5874, or mark this PR draft/);
});

test('draft trains, the current PR, and trains in another area do not collide', () => {
  const r = activeRun('train/devops-20261204b', { PR_NUMBER: '7000' }, [
    { number: 5874, isDraft: true, headRefName: 'train/devops-20261204' },
    { number: 7000, isDraft: false, headRefName: 'train/devops-20261204b' },
    { number: 7111, isDraft: false, headRefName: 'train/renderer-20261204' },
  ]);
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /allowed \(train\)/);
});

test('parallel-train requires a non-empty line and passes only with the TL-reporting exception', () => {
  const pullRequests = [{ number: 5874, isDraft: false, headRefName: 'train/devops-20261204' }];
  for (const body of ['parallel-train:', 'parallel-train:   ', 'parallel-train:   \n']) {
    assert.equal(activeRun('train/devops-20261204b', { PR_BODY: body }, pullRequests).code, 1, JSON.stringify(body));
  }
  const r = activeRun('train/devops-20261204b', { PR_BODY: 'parallel-train: release-blocking deployment' }, pullRequests);
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /PR Doctor will report it to the Tech Lead/);
});

test('t/2865#14 reports a refused train branch and unknown Requires role together on drafts and ready PRs', () => {
  const branch = 'train/devops-20261204-pm';
  const body = 'Requires: Quality (review at the head)';
  const draft = run(branch, { PR_BODY: body });
  assert.equal(draft.code, 1);
  assert.match(draft.lines.join('\n'), /::warning/);
  assert.match(draft.lines.join('\n'), /does not know \(Quality \(review at the head\)\)/);
  assert.match(draft.lines.join('\n'), /refusing to arm\/enqueue #5874 on o\/r \(not_a_vehicle\)/);
  const ready = activeRun(branch, { PR_BODY: body });
  assert.equal(ready.code, 1);
  assert.match(ready.lines.join('\n'), /does not know \(Quality \(review at the head\)\)/);
  assert.match(ready.lines.join('\n'), /refusing to arm\/enqueue #7000 on o\/r \(not_a_vehicle\)/);
});

test('an open-train conflict is reported alongside an unknown Requires role', () => {
  const r = activeRun('train/devops-20261204b', { PR_BODY: 'Requires: Quality (review at the head)' }, [
    { number: 5874, isDraft: false, headRefName: 'train/devops-20261204' },
  ]);
  assert.equal(r.code, 1);
  assert.match(r.lines.join('\n'), /second open devops train/);
  assert.match(r.lines.join('\n'), /does not know \(Quality \(review at the head\)\)/);
});

test('an unreadable open-PR list is exit 2 and never a pass', () => {
  const r = runCheck({ PR_HEAD_REF: 'train/devops-20261204', PR_NUMBER: '7', PR_IS_DRAFT: 'false', GITHUB_REPOSITORY: 'o/r' }, NOW, { readPullRequests: () => ({ ok: false, error: 'API unavailable' }) });
  assert.equal(r.code, 2);
  assert.match(r.lines[0], /API unavailable.*Refusing to pass/);
  assert.equal(runCheck({ PR_HEAD_REF: 'train/devops-20261204', PR_NUMBER: '7', GITHUB_REPOSITORY: 'o/r' }, NOW).code, 2, 'missing draft state is not assumed');
});

test('the open-PR reader validates response shape and refuses a capped list', () => {
  const ok = readOpenPullRequests('o/r', (cmd, args, options) => {
    assert.equal(cmd, 'gh');
    assert.ok(args.includes('--state') && args.includes('open'));
    assert.equal(options.encoding, 'utf8');
    return JSON.stringify([{ number: 7, isDraft: false, headRefName: 'train/devops-20261204' }]);
  });
  assert.deepEqual(ok, { ok: true, pullRequests: [{ number: 7, isDraft: false, headRefName: 'train/devops-20261204' }] });
  assert.equal(readOpenPullRequests('o/r', () => 'not-json').ok, false);
  assert.equal(readOpenPullRequests('o/r', () => '[{"number":7,"headRefName":"train/devops-20261204"}]').ok, false);
  assert.equal(readOpenPullRequests('o/r', () => JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({ number: i + 1, isDraft: false, headRefName: 'main' })))).ok, false);
  assert.equal(readOpenPullRequests('', () => '[]').ok, false);
});

test('drafts and non-train branches do not query the open-PR API', () => {
  let reads = 0;
  const reader = () => { reads++; return { ok: true, pullRequests: [] }; };
  assert.equal(runCheck({ PR_HEAD_REF: 'train/devops-20261204', PR_IS_DRAFT: 'true', PR_NUMBER: '7' }, NOW, { readPullRequests: reader }).code, 0);
  // t/2865: a ready feat/ PR passes only with a complete ticket table; the table check never queries the open-PR API.
  const tableBody = 'Tier: T1\n\n| Ticket | Owner |\n| --- | --- |\n| t/1 | a |\n| t/2 | b |\n| t/3 | a |\n';
  assert.equal(runCheck({ PR_HEAD_REF: 'feat/t5-change', PR_IS_DRAFT: 'false', PR_NUMBER: '7', PR_BODY: tableBody }, NOW, { readPullRequests: reader }).code, 0);
  assert.equal(reads, 0);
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
  const good = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, PR_HEAD_REF: 'train/debate-20261204b', PR_AUTHOR: 'x', PR_NUMBER: '7', PR_CREATED_AT: NOW, PR_IS_DRAFT: 'true', GITHUB_REPOSITORY: 'o/r' } });
  assert.equal(good.status, 0);
  assert.match(good.stdout, /allowed \(train\)/);
});
