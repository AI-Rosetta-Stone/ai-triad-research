// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3818: matching asked to stay on this computer throws when it fails, so the caller sends nothing.
import { describe, it, expect } from 'vitest';
import { mockApi } from '../__tests__/storeTestHarness';
import { getRelevantTaxonomyContext } from './taxonomyContext';

const select = (options?: { localOnly?: boolean }) => getRelevantTaxonomyContext('safetyist', 'text', '', undefined, options);

describe('getRelevantTaxonomyContext when the matching fails', () => {
  it('throws when it was asked to stay on this computer, and falls back otherwise', async () => {
    (mockApi as Record<string, unknown>).fetchRelevantNodes = async () => { throw new Error('no local model'); };
    await expect(select({ localOnly: true })).rejects.toThrow('no local model');
    await expect(select()).resolves.toBeDefined();
  });
});
