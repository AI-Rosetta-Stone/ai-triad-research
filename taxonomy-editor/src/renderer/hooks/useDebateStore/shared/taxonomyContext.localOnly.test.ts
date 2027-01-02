// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3818: matching asked to stay on this computer throws when it fails, so the caller sends nothing.
import { describe, it, expect, vi } from 'vitest';
import { mockApi } from '../__tests__/storeTestHarness';
import { getRelevantTaxonomyContext } from './taxonomyContext';

const select = (options?: { localOnly?: boolean; draftText?: boolean }) => getRelevantTaxonomyContext('safetyist', 'text', '', undefined, options);

describe('getRelevantTaxonomyContext asked to stay on this computer (t/3818)', () => {
  it('says so in the request, and not otherwise', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('no local model'));
    (mockApi as Record<string, unknown>).fetchRelevantNodes = fetch;
    await select({ localOnly: true }).catch(() => undefined);
    await select();
    expect(fetch.mock.calls[0][0]).toMatchObject({ localOnly: true });
    expect(fetch.mock.calls[1][0]).not.toHaveProperty('localOnly');
  });

  it('says the text is a draft only when told so (t/3983)', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('no local model'));
    (mockApi as Record<string, unknown>).fetchRelevantNodes = fetch;
    await select({ localOnly: true, draftText: true }).catch(() => undefined);
    await select({ localOnly: true }).catch(() => undefined);
    expect(fetch.mock.calls[0][0]).toMatchObject({ draftText: true });
    expect(fetch.mock.calls[1][0]).not.toHaveProperty('draftText');
  });

  it('throws when it was asked to stay on this computer, and falls back otherwise', async () => {
    (mockApi as Record<string, unknown>).fetchRelevantNodes = async () => { throw new Error('no local model'); };
    await expect(select({ localOnly: true })).rejects.toThrow('no local model');
    await expect(select()).resolves.toBeDefined();
  });
});
