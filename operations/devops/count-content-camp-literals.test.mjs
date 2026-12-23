// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2770: real-path tests for the manifest-derived fourth camp-literal counter.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
  mkdirSync(path.join(root, 'lib/topic'), { recursive: true });
  mkdirSync(path.join(root, 'lib/prompts'), { recursive: true });
  mkdirSync(path.join(root, 'tests'), { recursive: true });
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, 'lib/topic/builtin-ai-manifest.json'), JSON.stringify(manifest));
  return root;
}

test('an added prompt camp literal raises the real report count', () => {
  const root = sandbox();
  try {
    const prompt = path.join(root, 'lib/prompts/voice.prompt');
    writeFileSync(prompt, 'Neutral prompt');
    assert.equal(countContentCampLiterals(root).total, 0);
    writeFileSync(prompt, 'Accelerationist framing in acc-category-001');
    const result = countContentCampLiterals(root).total;
    assert.equal(result, 4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('excluded tests and the manifest itself do not count', () => {
  const root = sandbox();
  try {
    writeFileSync(path.join(root, 'tests/test.prompt'), 'Accelerationist Acc acc-category-001 AI policy');
    writeFileSync(path.join(root, 'lib/prompts/test.json'), 'ordinary content');
    assert.equal(countContentCampLiterals(root).total, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing manifest is a failure and no zero fallback is returned', () => {
  const root = sandbox();
  try {
    rmSync(path.join(root, 'lib/topic/builtin-ai-manifest.json'));
    assert.throws(() => countContentCampLiterals(root), /builtin-ai-manifest.json/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('domain phrase, camp labels and ID-shaped prefixes are counted but common code is ignored', () => {
  const root = sandbox();
  try {
    writeFileSync(path.join(root, 'scripts/AIEnrich.psm1'), 'AI policy: Safetyist and saf-category-001');
    const result = countContentCampLiterals(root);
    assert.equal(result.total, 5);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
