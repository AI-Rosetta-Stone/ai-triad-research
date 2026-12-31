// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823: both builds pass their calls through the confinement.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { api as desktop } from './index';
import { api as website } from './web-bridge';
import { setDraftConfinement } from './draftConfinement';
import registry from '../../../../ai-models.json';

afterEach(() => setDraftConfinement(() => null));

describe.each([['desktop', desktop], ['website', website]])('the %s bridge', (_name, api) => {
  it('refuses a search, and a model from a company the author did not choose', async () => {
    setDraftConfinement(() => ({ use: 'test_draft', debate_model: 'not-in-the-registry' }));
    await expect(api.generateTextWithSearch('p')).rejects.toThrow(/another company/);
    await expect(api.generateText('p', 'also-unknown')).rejects.toThrow(/another company/);
  });
});

describe('the website bridge (t/3823)', () => {
  const claude = registry.models.find(m => m.backend === 'claude')!.id;
  afterEach(() => vi.unstubAllGlobals());

  it('tells the server not to fall back to another company', async () => {
    setDraftConfinement(() => ({ use: 'test_draft', debate_model: claude }));
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ text: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchSpy);
    await website.generateText('p', claude);
    const call = (fetchSpy.mock.calls as unknown as [string, RequestInit][]).find(c => String(c[0]).includes('/api/ai/generate'))!;
    expect(JSON.parse(call[1].body as string)).toMatchObject({ model: claude, noFallback: true });
  });

  it('refuses the claim-relation check, which the server sends to Gemini', async () => {
    setDraftConfinement(() => ({ use: 'test_draft', debate_model: claude }));
    await expect(website.nliClassify([])).rejects.toThrow(/another company/);
  });
});
