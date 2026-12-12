// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2085: the TypeScript camp-literal baseline total, computed from the per-file entries (every key except __meta__), NOT
// read from __meta__.total. The totals are leaving that file (t/2087) because every regeneration rewrote the same lines and
// count-changing PRs conflicted on them. This works on both shapes of lib/eslint-rules/camp-literal-baseline.json:
//   { "__meta__": { rule, mode, scan, excluded, total, files, byKind, byArea }, "<path>": <count>, ... }   (today)
//   { "__meta__": { rule, mode, scan, excluded },                               "<path>": <count>, ... }   (after t/2087)
// A baseline that cannot be read as a sum is an ERROR, never 0: not an object, no file entries at all, or an entry that is not
// a finite non-negative whole number. The caller (camp-literal-report.mjs) turns the error into its 'could not run' row.
export const META_KEY = '__meta__';

/** @param {unknown} json the parsed baseline file. @returns {number} the sum of its file entries. @throws {Error} naming the problem. */
export function typescriptBaselineTotal(json) {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('the TypeScript camp-literal baseline is not a JSON object');
  }
  let total = 0;
  let entries = 0;
  for (const [key, value] of Object.entries(json)) {
    if (key === META_KEY) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(`the TypeScript camp-literal baseline entry ${JSON.stringify(key)} is ${JSON.stringify(value)}, not a non-negative whole number`);
    }
    total += value;
    entries += 1;
  }
  if (entries === 0) throw new Error('the TypeScript camp-literal baseline has no per-file entries, so its total would read 0; an empty or wrongly shaped file is an error');
  return total;
}
