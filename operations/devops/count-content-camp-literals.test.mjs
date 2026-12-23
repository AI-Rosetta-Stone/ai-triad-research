// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2770: real-path tests for the manifest-derived fourth camp-literal counter.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { countContentCampLiterals } from './count-content-camp-literals.mjs';

const manifest = {
  topic: { framing: { domainPhrase: 'AI policy' } },
  camps: [
    { key: 'accelerationist', prefix: 'acc', label: 'Accelerationist', shortLabel: 'Acc' },
    { key: 'safetyist', prefix: 'saf', label: 'Safetyist', shortLabel: 'Saf' },
    { key: 'skeptic', prefix: 'skp', label: 'Skeptic', shortLabel: 'Skp' },
  ],
};

function sandbox() {
  const root = mkdtempSync(path.join(tmpdir(), 'camp-content-'));
  for (const dir of [
    'lib', 'scripts', 'taxonomy-editor/src', 'summary-viewer/src',
    'workflow-app', 'taxonomy/schemas', 'lib/topic', 'lib/prompts', 'tests',
  ]) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const file of [
    'package.json', 'pnpm-workspace.yaml', 'ai-models.json', 'ai-usages.json',
  ]) {
    writeFileSync(path.join(root, file), file.endsWith('.json') ? '{}' : '');
  }
  writeFileSync(
    path.join(root, 'lib/topic/builtin-ai-manifest.json'),
    JSON.stringify(manifest),
  );
  return root;
}

function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || '').trim());
  return r.stdout;
}

test('an added prompt camp literal raises once per text span', () => {
  const root = sandbox();
  try {
    const prompt = path.join(root, 'lib/prompts/voice.prompt');
    writeFileSync(prompt, 'Neutral prompt');
    assert.equal(countContentCampLiterals(root).total, 0);
    writeFileSync(prompt, 'Accelerationist framing in acc-category-001');
    assert.equal(countContentCampLiterals(root).total, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('nested exclusions and saved evidence do not count', () => {
  const root = sandbox();
  try {
    const excludedFiles = [
      'lib/nested/tests/test.prompt',
      'lib/nested/__tests__/fixture.json',
      'lib/nested/docs/readme.md',
      'lib/nested/__fixtures__/fixture.json',
      'lib/debate/exp-1438-results/result.json',
      'scripts/fol-eval-fn-fixture.json',
      'scripts/data-mutations/frozen.json',
      'scripts/TalmudicDebate/Log-From-Run-TalmudicDebate.txt',
    ];
    for (const file of excludedFiles) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), 'Accelerationist saf-category-001 AI policy');
    }
    assert.equal(countContentCampLiterals(root).total, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing manifest and required roots fail visibly', () => {
  const root = sandbox();
  try {
    rmSync(path.join(root, 'lib/topic/builtin-ai-manifest.json'));
    assert.throws(() => countContentCampLiterals(root), /builtin-ai-manifest.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const missing = sandbox();
  try {
    rmSync(path.join(missing, 'summary-viewer/src'), { recursive: true, force: true });
    assert.throws(
      () => countContentCampLiterals(missing),
      /required content root summary-viewer/,
    );
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
});

test('malformed camp fields fail visibly', () => {
  const root = sandbox();
  try {
    writeFileSync(
      path.join(root, 'lib/topic/builtin-ai-manifest.json'),
      JSON.stringify({ topic: { framing: { domainPhrase: 'AI policy' } }, camps: [{ key: '', prefix: 'acc', label: 'Accelerationist', shortLabel: 'Acc' }] }),
    );
    assert.throws(() => countContentCampLiterals(root), /missing key/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('no-git folder walk warns on stderr and still returns JSON', () => {
  const root = sandbox();
  try {
    writeFileSync(path.join(root, 'lib/prompts/voice.prompt'), 'Accelerationist');
    const counter = path.join(path.dirname(fileURLToPath(import.meta.url)), 'count-content-camp-literals.mjs');
    const r = spawnSync(process.execPath, [counter], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0);
    assert.match(r.stderr, /camp-literal-counter\] WARN.*folder walk/);
    assert.equal(JSON.parse(r.stdout).total, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('ai-usages and malformed manifest inputs fail visibly', () => {
  const root = sandbox();
  try {
    writeFileSync(path.join(root, 'ai-usages.json'), '{bad');
    assert.throws(() => countContentCampLiterals(root), /ai-usages.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AIEnrich and ai-usages count each text span once', () => {
  const root = sandbox();
  try {
    writeFileSync(
      path.join(root, 'scripts/AIEnrich.psm1'),
      'AI policy: Safetyist and saf-category-001',
    );
    writeFileSync(
      path.join(root, 'ai-usages.json'),
      JSON.stringify({ test: { systemMessage: 'Accelerationist guidance' } }),
    );
    assert.equal(countContentCampLiterals(root).total, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pnpm-workspace YAML registry is counted in folder-walk and git paths', () => {
  const walk = sandbox();
  try {
    writeFileSync(path.join(walk, 'pnpm-workspace.yaml'), 'Accelerationist saf-category-001');
    assert.equal(countContentCampLiterals(walk).total, 2);
  } finally {
    rmSync(walk, { recursive: true, force: true });
  }

  const tracked = sandbox();
  try {
    git(tracked, ['init', '-q']);
    git(tracked, ['config', 'user.email', 'test@example.invalid']);
    git(tracked, ['config', 'user.name', 'Test']);
    writeFileSync(path.join(tracked, 'pnpm-workspace.yaml'), 'Accelerationist saf-category-001');
    for (const file of ['pnpm-workspace.yaml', 'lib/topic/builtin-ai-manifest.json', 'ai-usages.json', 'package.json', 'ai-models.json']) {
      git(tracked, ['add', file]);
    }
    git(tracked, ['commit', '-qm', 'fixture']);
    assert.equal(countContentCampLiterals(tracked).total, 2);
  } finally {
    rmSync(tracked, { recursive: true, force: true });
  }
});
test('git ls-files path excludes untracked prompt files', () => {
  const root = sandbox();
  try {
    git(root, ['init', '-q']);
    git(root, ['config', 'user.email', 'test@example.invalid']);
    git(root, ['config', 'user.name', 'Test']);

    const prompt = path.join(root, 'lib/prompts/tracked.prompt');
    writeFileSync(prompt, 'Neutral prompt');

    for (const file of [
      'lib/prompts/tracked.prompt',
      'lib/topic/builtin-ai-manifest.json',
      'ai-usages.json',
      'package.json',
      'pnpm-workspace.yaml',
      'ai-models.json',
    ]) {
      git(root, ['add', file]);
    }
    git(root, ['commit', '-qm', 'fixture']);

    assert.equal(countContentCampLiterals(root).total, 0);
    writeFileSync(prompt, 'Accelerationist');
    assert.equal(countContentCampLiterals(root).total, 1);

    writeFileSync(
      path.join(root, 'lib/prompts/untracked.prompt'),
      'Accelerationist Accelerationist',
    );
    assert.equal(
      countContentCampLiterals(root).total,
      1,
      'untracked files must not affect the git ls-files count',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('real report row exists and has two numeric cells, not an exact total', () => {
  const repo = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..',
  );
  const r = spawnSync(
    process.execPath,
    ['operations/devops/camp-literal-report.mjs'],
    { cwd: repo, encoding: 'utf8', timeout: 300_000 },
  );

  assert.equal(r.status, 0);
  assert.match(
    r.stdout,
    /::notice::t\/1956 camp literals Content files:/,
  );

  const row = r.stdout
    .split('\n')
    .find((line) => line.startsWith('| Content files |'));
  assert.ok(row, r.stdout);

  const cells = row.split('|').map((cell) => cell.trim());
  assert.match(cells[2], /^\d+$/, row);
  assert.match(cells[3], /^\d+$/, row);
});

test('real report before and after a prompt camp literal goes up', () => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'camp-content-e2e-'));

  try {
    const thisFile = fileURLToPath(import.meta.url);
    const devopsDir = path.dirname(thisFile);
    const repo = path.resolve(devopsDir, '../..');

    for (const dir of [
      'lib/topic', 'lib/prompts', 'scripts', 'operations/devops',
      'tests/baselines', 'lib/eslint-rules', 'research/comp-linguist/docs',
      'taxonomy-editor/src', 'summary-viewer/src', 'workflow-app', 'taxonomy/schemas',
    ]) {
      mkdirSync(path.join(scratch, dir), { recursive: true });
    }

    const copies = [
      ['lib/topic/builtin-ai-manifest.json', 'lib/topic/builtin-ai-manifest.json'],
      ['ai-usages.json', 'ai-usages.json'],
      ['ai-models.json', 'ai-models.json'],
      ['package.json', 'package.json'],
      ['pnpm-workspace.yaml', 'pnpm-workspace.yaml'],
      ['operations/devops/count-content-camp-literals.mjs', 'operations/devops/count-content-camp-literals.mjs'],
      ['operations/devops/camp-literal-report.mjs', 'operations/devops/camp-literal-report.mjs'],
      ['operations/devops/camp-literal-baseline-total.mjs', 'operations/devops/camp-literal-baseline-total.mjs'],
      ['operations/devops/topic-wrapper-row.mjs', 'operations/devops/topic-wrapper-row.mjs'],
    ];
    for (const [from, to] of copies) {
      cpSync(path.join(repo, from), path.join(scratch, to));
    }

    writeFileSync(path.join(scratch, 'lib/prompts/voice.prompt'), 'Neutral prompt');
    writeFileSync(
      path.join(scratch, 'tests/baselines/content-camp-literals.json'),
      JSON.stringify({ total: 0 }),
    );
    writeFileSync(
      path.join(scratch, 'lib/eslint-rules/camp-literal-baseline.json'),
      JSON.stringify({ 'lib/stub.ts': 0 }),
    );
    writeFileSync(
      path.join(scratch, 'lib/eslint-rules/generate-camp-literal-baseline.mjs'),
      'console.log(JSON.stringify({ total: 0 }));\n',
    );
    writeFileSync(
      path.join(scratch, 'lib/eslint-rules/count-topic-wrappers.mjs'),
      'console.log(JSON.stringify({ total: 0, wrappers: [], byArea: {}, skipped: [], perFile: {} }));\n',
    );
    writeFileSync(
      path.join(scratch, 'tests/baselines/camp-literals.json'),
      JSON.stringify({ totals: { total: 0 } }),
    );
    writeFileSync(
      path.join(scratch, 'research/comp-linguist/docs/camp-literal-baseline.json'),
      JSON.stringify({ total_code: 0 }),
    );

    git(scratch, ['init', '-q']);
    git(scratch, ['config', 'user.email', 'test@example.invalid']);
    git(scratch, ['config', 'user.name', 'Test']);
    git(scratch, ['add', '.']);
    git(scratch, ['commit', '-qm', 'before']);

    const before = spawnSync(
      process.execPath,
      ['operations/devops/camp-literal-report.mjs'],
      { cwd: scratch, encoding: 'utf8', timeout: 300_000 },
    );
    assert.equal(before.status, 0);

    writeFileSync(
      path.join(scratch, 'lib/prompts/voice.prompt'),
      'Accelerationist',
    );

    const after = spawnSync(
      process.execPath,
      ['operations/devops/camp-literal-report.mjs'],
      { cwd: scratch, encoding: 'utf8', timeout: 300_000 },
    );
    assert.equal(after.status, 0);

    const beforeRow = before.stdout
      .split('\n')
      .find((line) => line.startsWith('| Content files |'));
    const afterRow = after.stdout
      .split('\n')
      .find((line) => line.startsWith('| Content files |'));

    assert.ok(beforeRow, before.stdout);
    assert.ok(afterRow, after.stdout);

    const beforeNow = Number(beforeRow.split('|')[2].trim());
    const afterNow = Number(afterRow.split('|')[2].trim());
    assert.equal(beforeNow, 0);
    assert.equal(afterNow, 1);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('real report no-git fallback, missing input, and valid zero use the real counter', { timeout: 300000 }, () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const scratch = mkdtempSync(path.join(tmpdir(), 'camp-content-real-report-'));

  try {
    for (const dir of [
      'lib/topic', 'lib/prompts', 'scripts', 'operations/devops',
      'tests/baselines', 'lib/eslint-rules', 'research/comp-linguist/docs',
      'taxonomy-editor/src', 'summary-viewer/src', 'workflow-app', 'taxonomy/schemas',
    ]) mkdirSync(path.join(scratch, dir), { recursive: true });

    for (const file of [
      'lib/topic/builtin-ai-manifest.json', 'ai-usages.json', 'ai-models.json',
      'package.json', 'pnpm-workspace.yaml',
      'operations/devops/count-content-camp-literals.mjs',
      'operations/devops/camp-literal-report.mjs',
      'operations/devops/camp-literal-baseline-total.mjs',
      'operations/devops/topic-wrapper-row.mjs',
    ]) cpSync(path.join(repo, file), path.join(scratch, file));

    writeFileSync(path.join(scratch, 'lib/prompts/voice.prompt'), 'Neutral prompt');
    writeFileSync(path.join(scratch, 'tests/baselines/content-camp-literals.json'), JSON.stringify({ total: 0 }));
    writeFileSync(path.join(scratch, 'lib/eslint-rules/camp-literal-baseline.json'), JSON.stringify({ 'lib/stub.ts': 0 }));
    writeFileSync(path.join(scratch, 'lib/eslint-rules/generate-camp-literal-baseline.mjs'), 'console.log(JSON.stringify({ total: 0 }));\n');
    writeFileSync(path.join(scratch, 'lib/eslint-rules/count-topic-wrappers.mjs'), 'console.log(JSON.stringify({ total: 0, wrappers: [], byArea: {}, skipped: [], perFile: {} }));\n');
    writeFileSync(path.join(scratch, 'tests/baselines/camp-literals.json'), JSON.stringify({ totals: { total: 0 } }));
    writeFileSync(path.join(scratch, 'research/comp-linguist/docs/camp-literal-baseline.json'), JSON.stringify({ total_code: 0 }));

    const env = { ...process.env };

    const zero = spawnSync(process.execPath, ['operations/devops/camp-literal-report.mjs'], { cwd: scratch, encoding: 'utf8', timeout: 300000, env });
    assert.equal(zero.status, 0, zero.stderr);
    assert.match(zero.stdout, /::warning::t\/1956 camp-literal counter node emitted a visible warning.*\.git was missing/);
    assert.match(zero.stdout, /\| Content files \| 0 \| 0 \| \+0 \| unchanged \|/);

    rmSync(path.join(scratch, 'lib/topic/builtin-ai-manifest.json'));
    const missing = spawnSync(process.execPath, ['operations/devops/camp-literal-report.mjs'], { cwd: scratch, encoding: 'utf8', timeout: 300000, env });
    assert.equal(missing.status, 0, missing.stderr);
    assert.match(missing.stdout, /::warning::t\/1956 camp-literal count Content files could not run/);
    assert.match(missing.stdout, /\| Content files \| \| \| \| could not run:/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
