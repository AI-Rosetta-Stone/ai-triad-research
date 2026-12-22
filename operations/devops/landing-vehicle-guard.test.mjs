// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1568: the pre-push landing-vehicle name guard (landing-vehicle.mjs --classify + .githooks/pre-push).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRAIN_AREAS, PATH_AREAS, suggestTrainArea, branchRefusalMessage, BRANCH_REFUSED_EXIT } from './landing-vehicle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'operations', 'devops', 'landing-vehicle.mjs');
const HOOK = path.join(ROOT, '.githooks', 'pre-push');
const FAKE_SHA = '1'.repeat(40);
const ZERO = '0'.repeat(40);

const cli = (branch, paths = null) => spawnSync(process.execPath, [CLI, '--classify', branch, ...(paths ? ['--paths-stdin'] : [])], { input: paths ? paths.join('\n') : '', encoding: 'utf8' });
// FAKE_SHA is not HEAD, so a ref that passes the name guard stops at the "not the checked-out commit" WARN: no checks, no gh.
const hook = (remoteRef, { localSha = FAKE_SHA, env = {} } = {}) => spawnSync('sh', [HOOK], {
  cwd: ROOT, encoding: 'utf8', input: `refs/heads/x ${localSha} ${remoteRef} ${ZERO}\n`, env: { ...process.env, ...env },
});

test('refusal arms: unknown area, bad date, -pm suffix, feat/ and incident/ without t<N>', () => {
  for (const b of ['train/community-20261208', 'train/server-2026120', 'train/debate-20261204-pm', 'train/server-20261208bb', 'feat/nothing', 'incident/oops']) {
    const msg = branchRefusalMessage(b);
    assert.ok(msg, `${b} is refused`);
    assert.match(msg, /Goal:.*\nProblem:.*\nLocation:.*\nNext Steps:/s);
    assert.match(msg, /train\/server-YYYYMMDD/);
    assert.equal(cli(b).status, BRANCH_REFUSED_EXIT, b);
  }
});

test('accepted: every TRAIN_AREAS entry (with and without the letter), weekly, feature, incident, other prefixes, empty branch', () => {
  for (const a of TRAIN_AREAS) {
    assert.equal(branchRefusalMessage(`train/${a}-20261208`), null, a);
    assert.equal(branchRefusalMessage(`train/${a}-20261208b`), null, a);
  }
  for (const b of ['docs/weekly-2026-50', 'feat/t1500-thing', 'incident/t1501-down', 'wip/anything', 'dw/x', 'dependabot/npm/foo', 'main', '']) assert.equal(branchRefusalMessage(b), null, b);
  assert.equal(cli('train/server-20261208').status, 0);
  assert.equal(cli('wip/x').status, 0);
});

test('suggestTrainArea: community, server, renderer, main, debate, lib, powershell, devops, config; the majority wins; none is null', () => {
  const area = (...p) => suggestTrainArea(p)?.area;
  assert.equal(area('taxonomy-editor/src/server/community/a.ts'), 'server');
  assert.equal(area('taxonomy-editor/src/server/x.ts'), 'server');
  assert.equal(area('taxonomy-editor/src/renderer/a.tsx'), 'renderer');
  assert.equal(area('taxonomy-editor/src/main/a.ts'), 'renderer');
  assert.equal(area('lib/debate/a.ts'), 'debate');
  assert.equal(area('lib/ai-client/a.ts'), 'debate');
  assert.equal(area('lib/entities/a.ts'), 'lib');
  assert.equal(area('scripts/AITriad/Public/A.ps1'), 'powershell');
  assert.equal(area('operations/devops/a.mjs'), 'devops');
  assert.equal(area('.github/workflows/a.yml'), 'devops');
  assert.equal(area('ai-models.json'), 'config');
  assert.equal(area('taxonomy-editor/src/server/a.ts', 'taxonomy-editor/src/server/b.ts', 'lib/entities/a.ts'), 'server');
  assert.equal(area('taxonomy-editor/src\\server\\a.ts'), 'server');
  assert.deepEqual(suggestTrainArea(["summary-viewer/src/renderer/App.tsx"]), { area: "renderer", prefix: "summary-viewer/" });
  assert.equal(suggestTrainArea(['docs/x.md']), null);
  assert.equal(suggestTrainArea([]), null);
  for (const [, a] of PATH_AREAS) assert.ok(TRAIN_AREAS.includes(a), `${a} is a real train area`);
});

test('the refusal names the area train for the pushed paths, only for a train/ branch', () => {
  const m = branchRefusalMessage('train/community-20261208', ['taxonomy-editor/src/server/community/a.ts']);
  assert.match(m, /mostly under taxonomy-editor\/src\/server\/: use train\/server-YYYYMMDD/);
  assert.doesNotMatch(branchRefusalMessage('train/community-20261208', ['docs/a.md']), /mostly under/);
  assert.doesNotMatch(branchRefusalMessage('feat/nothing', ['taxonomy-editor/src/server/a.ts']), /mostly under/);
  const r = cli('train/community-20261208', ['taxonomy-editor/src/server/community/a.ts']);
  assert.equal(r.status, BRANCH_REFUSED_EXIT);
  assert.match(r.stderr, /use train\/server-YYYYMMDD/);
});

test('hook: a non-vehicle train name is refused even under AITRIAD_PREPUSH=skip; a vehicle, a delete and other prefixes pass', () => {
  const bad = hook('refs/heads/train/community-20261208', { env: { AITRIAD_PREPUSH: 'skip' } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /BLOCKED train\/community-20261208 is not a landing vehicle/);
  assert.equal(hook('refs/heads/feat/nothing').status, 1);
  assert.equal(hook('refs/heads/incident/oops').status, 1);
  for (const ref of ['refs/heads/train/server-20261208', 'refs/heads/feat/t1-x', 'refs/heads/wip/x', 'refs/heads/docs/weekly-2026-50']) {
    const ok = hook(ref);
    assert.equal(ok.status, 0, `${ref}: ${ok.stderr}`);
    assert.doesNotMatch(ok.stderr, /BLOCKED/);
  }
  assert.equal(hook('refs/heads/train/community-20261208', { localSha: ZERO }).status, 0, 'a delete is untouched');
});

test('hook: AITRIAD_LANDING_VEHICLE=skip is its own visible override and WARNs', () => {
  const r = hook('refs/heads/train/community-20261208', { env: { AITRIAD_LANDING_VEHICLE: 'skip' } });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /WARN landing-vehicle name check skipped by AITRIAD_LANDING_VEHICLE=skip/);
  assert.doesNotMatch(r.stderr, /BLOCKED/);
});

test('hook: node missing WARNs and passes (fail open)', () => {
  const find = (name) => (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).map((d) => path.join(d, name + (process.platform === 'win32' ? '.exe' : ''))).find((p) => fs.existsSync(p));
  const shBin = find('sh');
  const gitBin = find('git');
  assert.ok(shBin && gitBin, 'sh and git are on the PATH');
  const dirs = [...new Set([path.dirname(shBin), path.dirname(gitBin)])];
  const r = spawnSync(shBin, [HOOK], { cwd: ROOT, encoding: 'utf8', input: `refs/heads/x ${FAKE_SHA} refs/heads/train/community-20261208 ${ZERO}
`, env: { ...process.env, PATH: dirs.join(path.delimiter), Path: dirs.join(path.delimiter) } });
  if (/BLOCKED/.test(r.stderr)) assert.fail('node was still on the PATH; cannot prove the arm here');
  assert.match(r.stderr, /WARN landing-vehicle name check unavailable/);
  assert.equal(r.status, 0);
});

test('hook: a name check that crashes (not the refusal exit) WARNs and does not block', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-hook-'));
  try {
    fs.mkdirSync(path.join(dir, 'operations', 'devops'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.githooks'));
    fs.copyFileSync(HOOK, path.join(dir, '.githooks', 'pre-push'));
    fs.writeFileSync(path.join(dir, 'operations', 'devops', 'landing-vehicle.mjs'), 'process.exit(5);\n');
    spawnSync('git', ['init', '-q'], { cwd: dir });
    const r = spawnSync('sh', [path.join(dir, '.githooks', 'pre-push')], { cwd: dir, encoding: 'utf8', input: `refs/heads/x ${FAKE_SHA} refs/heads/train/community-20261208 ${ZERO}\n` });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /landing-vehicle name check failed to run \(exit 5\); not blocking/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
