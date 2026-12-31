// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823: both builds pass their calls through the confinement.
import { describe, it, expect, afterEach } from 'vitest';
import { api as desktop } from './index';
import { api as website } from './web-bridge';
import { setDraftConfinement } from './draftConfinement';

afterEach(() => setDraftConfinement(() => null));

describe.each([['desktop', desktop], ['website', website]])('the %s bridge', (_name, api) => {
  it('refuses a search, and a model from a company the author did not choose', async () => {
    setDraftConfinement(() => ({ use: 'test_draft', debate_model: 'not-in-the-registry' }));
    await expect(api.generateTextWithSearch('p')).rejects.toThrow(/another company/);
    await expect(api.generateText('p', 'also-unknown')).rejects.toThrow(/another company/);
  });
});
