// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2084 (t/1576): pins buildSynthesisInput's policy-lines branch (synthesisSlice.ts L1049), the two survivors RefactorerComplex found in the
// #6742 re-gate. The prompt cannot tell [] from undefined (synthesisPhases reads `policyLines?.length`), so the pin reads the input itself.

import { describe, it, expect } from 'vitest';
import { makeSession } from './storeTestHarness';
import { buildSynthesisInput } from '../slices/synthesisSlice';

const debate = () => makeSession({ phase: 'debate', transcript: [] }) as never;
const registry = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `pol-${String(i + 1).padStart(3, '0')}`, action: `Action ${i + 1}` })) as never;

describe('buildSynthesisInput policy lines (t/2084)', () => {
  it('an empty registry gives undefined policyLines, not an empty list', () => {
    expect(buildSynthesisInput(debate(), undefined as never, [] as never, 'm').policyLines).toBeUndefined();
  });

  it('a one-entry registry gives one "<id>: <action>" line', () => {
    expect(buildSynthesisInput(debate(), undefined as never, registry(1), 'm').policyLines).toEqual(['pol-001: Action 1']);
  });

  it('a long registry is cut to its first 10 entries', () => {
    const lines = buildSynthesisInput(debate(), undefined as never, registry(12), 'm').policyLines!;
    expect(lines).toHaveLength(10);
    expect(lines[9]).toBe('pol-010: Action 10');
  });
});
