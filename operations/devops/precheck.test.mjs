// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXES, globToRegExp, selectExtraChecks, main } from './precheck.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function copyTrackedFiles(scratch) {
  spawnSync('git', ['-C', scratch, 'init', '--quiet']);
  const r = spawnSync('git', ['-C', REPO, 'ls-files'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'git ls-files failed');
  for (const rel of r.stdout.split(String.fromCharCode(10)).filter(Boolean)) {
    const src = path.join(REPO, rel);
    const dst = path.join(scratch, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  spawnSync('git', ['-C', scratch, 'add', '-A']);
}

function runMain(repo, changed, injections = {}) {
  const out = [];
  const errs = [];
  const code = main(['--changed', changed, '--repo', repo], {
    log: (line) => out.push(line),
    err: (line) => errs.push(line),
    ...injections,
  });
  return { code, out: out.join(String.fromCharCode(10)), err: errs.join(String.fromCharCode(10)) };
}

function vitestReport(status, name = 'fixture assertion') {
  return JSON.stringify({
    testResults: [{
      name: 'fixture.test.ts',
      status,
      assertionResults: [{ status: status === 'passed' ? 'passed' : 'failed', title: name, ancestorTitles: [], failureMessages: ['fixture failure'] }],
    }],
  });
}

for (const id of ['camp-literal-baseline', 'theme-tokens', 'document-topic']) {
  test(`${id}: vitest failed/passed/could-not-run`, () => {
    const changed = id === 'camp-literal-baseline'
      ? 'lib/debate/helpers.ts'
      : id === 'theme-tokens'
        ? 'taxonomy-editor/src/renderer/styles.css'
        : 'taxonomy-editor/src/renderer/hooks/test.ts';
    const check = selectExtraChecks([changed]).find((candidate) => candidate.id === id);
    assert.ok(check, `${id} must be selected`);

    const failed = runMain(REPO, changed, {
      runVitestCheck: () => ({ ok: true, stdout: vitestReport('failed', `${id} fixture`) }),
      runCompleteness: () => 0,
    });
    assert.equal(failed.code, 1, failed.err || failed.out);
    assert.match(failed.err, new RegExp(`FAILED\\s+${id}`));
    assert.ok(FIXES[id]);
    assert.match(failed.err, new RegExp(FIXES[id].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    const passed = runMain(REPO, changed, {
      runVitestCheck: () => ({ ok: true, stdout: vitestReport('passed') }),
      runCompleteness: () => 0,
    });
    assert.equal(passed.code, 0, passed.err || passed.out);

    const unavailable = runMain(REPO, changed, {
      runVitestCheck: () => ({ ok: false, why: 'fixture vitest could not run' }),
      runCompleteness: () => 0,
    });
    assert.equal(unavailable.code, 3, unavailable.err || unavailable.out);
    assert.match(unavailable.err, /COULD NOT RUN/);
  });
}
test('behaviour revision failure runs with other checks', () => {
  let vitestCalls = 0;
  const result = runMain(REPO, 'taxonomy-editor/src/renderer/styles.css', {
    runCompleteness: () => 1,
    runVitestCheck: () => { vitestCalls += 1; return { ok: true, stdout: vitestReport('passed') }; },
  });
  assert.equal(result.code, 1, result.err || result.out);
  assert.equal(vitestCalls, 1, 'a selected extra vitest check must still run');
});

test('could-not-run is exit 3', () => {
  const result = runMain(REPO, 'taxonomy-editor/src/renderer/styles.css', {
    runCompleteness: () => 3,
  });
  assert.equal(result.code, 3, result.err || result.out);
  assert.match(result.err, /check\(s\) could not run|could not run|WARN/i);
});

test('tier-paths real red/green in scratch copy', { timeout: 600000 }, () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'precheck-tier-'));
  try {
    copyTrackedFiles(scratch);
    const rel = '.github/ci/tier-paths.json';
    const target = path.join(scratch, rel);
    const original = fs.readFileSync(target, 'utf8');
    const j = JSON.parse(original);
    j.r1Paths = [];
    j.r1Globs = [];
    fs.writeFileSync(target, JSON.stringify(j, null, 2), 'utf8');

    const red = runMain(scratch, rel);
    assert.equal(red.code, 1, red.err || red.out);
    assert.match(red.err, /FAILED\s+tier-paths/);
    console.log('RED tier-paths:' + String.fromCharCode(10) + (red.err || red.out));

    fs.writeFileSync(target, original, 'utf8');
    const green = runMain(scratch, rel);
    assert.equal(green.code, 0, green.err || green.out);
    assert.match(green.out, /tier-paths passed/);
    console.log('GREEN tier-paths:' + String.fromCharCode(10) + (green.err || green.out));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('scheduled-workflow-list real red/green in scratch copy', { timeout: 600000 }, () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'precheck-schedule-'));
  try {
    copyTrackedFiles(scratch);
    const rel = 'operations/devops/scheduled-workflows.json';
    const target = path.join(scratch, rel);
    const original = fs.readFileSync(target, 'utf8');
    const j = JSON.parse(original);
    j.workflows = j.workflows.filter((w) => w.file !== 'sbom.yml');
    fs.writeFileSync(target, JSON.stringify(j, null, 2) + String.fromCharCode(10), 'utf8');

    const red = runMain(scratch, '.github/workflows/sbom.yml');
    assert.equal(red.code, 1, red.err || red.out);
    assert.match(red.err, /FAILED\s+scheduled-workflow-list/);
    assert.match(red.err, /Missing: sbom\.yml/);
    console.log('RED scheduled-workflow-list:' + String.fromCharCode(10) + (red.err || red.out));

    fs.writeFileSync(target, original, 'utf8');
    const green = runMain(scratch, '.github/workflows/sbom.yml');
    assert.equal(green.code, 0, green.err || green.out);
    assert.match(green.out, /scheduled-workflow-list passed/);
    console.log('GREEN scheduled-workflow-list:' + String.fromCharCode(10) + (green.err || green.out));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('changed globs select actual checks', () => {
  assert.deepEqual(selectExtraChecks(['.github/ci/tier-paths.json']).map((x) => x.id), ['tier-paths']);
  assert.ok(selectExtraChecks(['taxonomy-editor/src/renderer/hooks/x.ts']).map((x) => x.id).includes('document-topic'));
  assert.deepEqual(selectExtraChecks(['.github/workflows/new.yml']).map((x) => x.id), ['scheduled-workflow-list']);
});

test('globToRegExp escapes literal dots while preserving wildcard matching', () => {
  const pattern = globToRegExp('operations/devops/*.json');
  assert.equal(pattern.test('operations/devops/scheduled-workflows.json'), true);
  assert.equal(pattern.test('operations/devops/scheduled-workflowsXjson'), false);
  assert.equal(pattern.test('operations/devops/scheduled-workflows.jsonx'), false);
});
