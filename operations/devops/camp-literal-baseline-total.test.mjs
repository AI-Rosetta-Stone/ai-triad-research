// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2085: pins typescriptBaselineTotal(): the sum of the per-file entries, on both shapes of the baseline file, and an error
// (never 0) for anything that cannot be read as a sum.
// Run: node --test operations/devops/camp-literal-baseline-total.test.mjs   (gate-self-health runs operations/devops/*.test.mjs)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { META_KEY, typescriptBaselineTotal } from './camp-literal-baseline-total.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRIES = { 'lib/a.ts': 3, 'lib/b.ts': 5, 'taxonomy-editor/c.tsx': 1 };
const WITH_TOTAL = { __meta__: { rule: 'local/no-camp-literal', mode: 'counting', scan: ['lib'], excluded: [], total: 9, files: 3 }, ...ENTRIES };
const WITHOUT_TOTAL = { __meta__: { rule: 'local/no-camp-literal', mode: 'counting', scan: ['lib'], excluded: [] }, ...ENTRIES };

test('shape today: __meta__ still holds total; the sum of the entries is returned', () => {
  assert.equal(typescriptBaselineTotal(WITH_TOTAL), 9);
});

test('shape after t/2087: __meta__ holds only rule, mode, scan and excluded; the same sum', () => {
  assert.equal(typescriptBaselineTotal(WITHOUT_TOTAL), 9);
});

test('the sum does not read __meta__.total: a stale or wrong total in __meta__ changes nothing', () => {
  assert.equal(typescriptBaselineTotal({ __meta__: { total: 99999 }, ...ENTRIES }), 9);
  assert.equal(typescriptBaselineTotal({ __meta__: { total: 'not a number' }, ...ENTRIES }), 9);
});

test('an entry of 0 is a valid entry (a file can be listed with no occurrences left)', () => {
  assert.equal(typescriptBaselineTotal({ ...WITHOUT_TOTAL, 'lib/zero.ts': 0 }), 9);
});

test('errors, never 0: not an object, an array, null, no file entries (meta only or empty)', () => {
  for (const bad of [null, undefined, 'x', 7, [], [1, 2]]) {
    assert.throws(() => typescriptBaselineTotal(bad), /not a JSON object/, String(bad));
  }
  assert.throws(() => typescriptBaselineTotal({}), /no per-file entries/);
  assert.throws(() => typescriptBaselineTotal({ __meta__: WITH_TOTAL.__meta__ }), /no per-file entries/);
});

test('errors, never 0: a non-numeric, fractional, negative, null, NaN or nested entry names its key', () => {
  for (const bad of ['3', 3.5, -1, null, Number.NaN, Number.POSITIVE_INFINITY, { n: 3 }, [3]]) {
    assert.throws(() => typescriptBaselineTotal({ ...ENTRIES, 'lib/bad.ts': bad }), /entry "lib\/bad\.ts"/, JSON.stringify(bad));
  }
});

test('META_KEY is the one key skipped', () => {
  assert.equal(META_KEY, '__meta__');
  assert.equal(typescriptBaselineTotal({ [META_KEY]: 'anything', 'a.ts': 2 }), 2);
});

test('the real baseline file: the sum is a positive whole number, and equals __meta__.total while that field exists', () => {
  const file = path.join(HERE, '..', '..', 'lib', 'eslint-rules', 'camp-literal-baseline.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const sum = typescriptBaselineTotal(json);
  assert.ok(Number.isInteger(sum) && sum > 0, `sum ${sum}`);
  if (typeof json.__meta__?.total === 'number') assert.equal(sum, json.__meta__.total, 'the sum of the entries equals the recorded total (today)');
});
