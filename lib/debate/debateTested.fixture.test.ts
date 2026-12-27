// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The tier cases shared with the PowerShell port (Get-DebateTestedTier.ps1): a change on one side fails here or in Pester.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeTierAndSortKey } from './debateTested.js';
import type { DebateTestedEntry, DebateTestedRevision } from './taxonomyTypes.js';

interface TierCase {
  id: string;
  record: DebateTestedEntry[];
  revisions: DebateTestedRevision[];
  expect: { tier: string; sort_key?: number; sort_key_range?: { min_inclusive: number; max_exclusive: number } };
}

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/tier-sort-key-cases.json');
const { constants, cases } = JSON.parse(fs.readFileSync(FIXTURE, 'utf-8')) as { constants: Record<string, number>; cases: TierCase[] };

describe('computeTierAndSortKey: the cases shared with PowerShell', () => {
  it.each(cases)('$id', ({ record, revisions, expect: want }) => {
    const got = computeTierAndSortKey(record, revisions, constants);
    expect(got.tier).toBe(want.tier);
    if (want.sort_key !== undefined) expect(got.sort_key).toBe(want.sort_key);
    if (want.sort_key_range) {
      expect(got.sort_key).toBeGreaterThanOrEqual(want.sort_key_range.min_inclusive);
      expect(got.sort_key).toBeLessThan(want.sort_key_range.max_exclusive);
    }
  });
});
