// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (select: (s: unknown) => unknown) => select({ policyRegistry: [{ id: 'pol-012', action: 'License large models' }] }),
}));

import { usePolicySourceName } from './usePolicySourceName';

describe('usePolicySourceName (t/3325)', () => {
  it('names a listed policy and leaves any other reference alone', () => {
    const name = (ref: string) => renderHook(() => usePolicySourceName(ref)).result.current;
    expect(name('pol-012')).toBe('License large models (pol-012)');
    expect(name('pol-999')).toBe('pol-999');
    expect(name('https://example.org/a')).toBe('https://example.org/a');
  });
});
