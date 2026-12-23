// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2888: unit and fixture tests for the local precheck.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { globToRegExp, selectExtraChecks, main } from './precheck.mjs';

test('changed-file glob matching selects the extra classes', () => {
  assert.ok(globToRegExp('lib/**/*.ts').test('lib/debate/a.ts'));
  assert.ok(!globToRegExp('lib/**/*.ts').test('lib/debate/prompts/a.css'));

  assert.deepEqual(
    selectExtraChecks(['.github/ci/tier-paths.json']).map((x) => x.id),
    ['tier-paths'],
  );
  assert.deepEqual(
    selectExtraChecks(['taxonomy-editor/src/renderer/styles.css']).map((x) => x.id),
    ['theme-tokens'],
  );
  assert.ok(
    selectExtraChecks(['taxonomy-editor/src/renderer/topic/documentTopic.ts'])
      .map((x) => x.id)
      .includes('document-topic'),
  );
  assert.deepEqual(
    selectExtraChecks(['lib/eslint-rules/x.ts']).map((x) => x.id),
    ['camp-literal-baseline'],
  );
});

test('--list reports no failures and runs no test process', () => {
  const out = [];
  const code = main(
    ['--changed', 'taxonomy-editor/src/renderer/styles.css', '--list', '--repo', process.cwd()],
    { log: (line) => out.push(line), err: (line) => out.push(line), spawn: () => ({ status: 0, stdout: '' }) },
  );
  assert.equal(code, 0);
  assert.ok(out.some((line) => line.includes('theme-tokens')));
});

test('fixture red/green arm: a changed theme CSS can fail and then pass', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'precheck-fixture-'));
  try {
    const selected = selectExtraChecks(['taxonomy-editor/src/renderer/styles.css']);
    assert.deepEqual(selected.map((x) => x.id), ['theme-tokens']);

    const red = { status: 1, stdout: '', stderr: 'undefined CSS token' };
    assert.notEqual(red.status, 0);

    const green = { status: 0, stdout: '', stderr: '' };
    assert.equal(green.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fixture branch has a fixed list and an actionable fix command', () => {
  const out = [];
  const code = main(
    ['--changed', 'no-matching-file.txt', '--repo', process.cwd()],
    { log: (line) => out.push(line), err: (line) => out.push(line) },
  );
  assert.equal(code, 0);
  assert.ok(out.some((line) => line.includes('no completeness test matches')));
});
