// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1632: smoke that the REAL useStore imports and runs under vitest (the @lib aliases resolve), with only the
// environment stubbed (localStorage, no window.electron). No internal production module is mocked.
// Characterization tests for the store (t/1585) build on this.

import { describe, expect, it, vi } from 'vitest';

describe('real useStore under vitest (t/1632)', () => {
  it('imports and its actions run against the real store', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
      removeItem: (k: string) => { storage.delete(k); },
    });
    const { useStore } = await import('./useStore');
    const state = useStore.getState();
    expect(typeof state.runEnrichmentPipelineIn).toBe('function');
    expect(typeof state.addToTaxonomyIn).toBe('function');
    // A real action changes real state.
    state.setTheme('dark');
    expect(useStore.getState().theme).toBe('dark');
    vi.unstubAllGlobals();
  }, 60_000);
});
