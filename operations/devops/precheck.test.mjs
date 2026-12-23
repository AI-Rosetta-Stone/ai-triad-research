// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { selectExtraChecks, main } from './precheck.mjs';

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
  for (const rel of ['node_modules', 'taxonomy-editor/node_modules']) {
    const src = path.join(REPO, rel);
    const dst = path.join(scratch, rel);
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.symlinkSync(src, dst, 'junction');
    }
  }
}

function runMain(repo, changed) {
  const out = [];
  const errs = [];
  const code = main(['--changed', changed, '--repo', repo], {
    log: (line) => out.push(line),
    err: (line) => errs.push(line),
  });
  return { code, out: out.join(String.fromCharCode(10)), err: errs.join(String.fromCharCode(10)) };
}

test('changed globs select actual checks', () => {
  assert.deepEqual(selectExtraChecks(['.github/ci/tier-paths.json']).map((x) => x.id), ['tier-paths']);
  assert.ok(selectExtraChecks(['taxonomy-editor/src/renderer/hooks/x.ts']).map((x) => x.id).includes('document-topic'));
  assert.deepEqual(selectExtraChecks(['.github/workflows/new.yml']).map((x) => x.id), ['scheduled-workflow-list']);
});

test('could-not-run is exit 3', () => {
  const errs = [];
  const code = main(['--changed', 'taxonomy-editor/src/renderer/styles.css', '--repo', REPO], {
    log: () => {}, err: (line) => errs.push(line), runCompleteness: () => 3,
  });
  assert.equal(code, 3);
  assert.match(errs.join(String.fromCharCode(10)), /could not run|WARN/i);
});

test('real tier red/green in scratch copy', { timeout: 600000 }, () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'precheck-repo-'));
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
    assert.notEqual(red.code, 0, red.err || red.out);
    console.log('RED tier-paths:' + String.fromCharCode(10) + (red.err || red.out));
    fs.writeFileSync(target, original, 'utf8');
    const green = runMain(scratch, rel);
    assert.equal(green.code, 0, green.err || green.out);
    console.log('GREEN tier-paths:' + String.fromCharCode(10) + (green.err || green.out));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
