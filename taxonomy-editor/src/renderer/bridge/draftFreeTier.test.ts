// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3859: the guard every AI call of a draft debate passes on the website, so an existing draft or a copy cannot reach the free service.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { confineDraftCalls, setDraftConfinement } from './draftConfinement';
import { DRAFT_NEEDS_KEY_TO_RUN, draftTierCheck } from './draftFreeTier';
import type { AppAPI } from './types';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const generateText = vi.fn().mockResolvedValue({ text: 'ok' });
const bridge = (allowed: boolean) => confineDraftCalls({ generateText } as unknown as AppAPI, [], async () => allowed);

afterEach(() => { vi.clearAllMocks(); setDraftConfinement(() => null); });

describe('a draft debate on the website', () => {
  const draft = { id: 'd', use: 'test_draft', debate_model: 'gemini-3.5-flash-lite' };

  it('sends nothing without the reader\u2019s own key, and says why', async () => {
    setDraftConfinement(() => draft);
    await expect(bridge(false).generateText('p', draft.debate_model)).rejects.toThrow(DRAFT_NEEDS_KEY_TO_RUN);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('sends with it', async () => {
    setDraftConfinement(() => draft);
    await bridge(true).generateText('p', draft.debate_model);
    expect(generateText).toHaveBeenCalledOnce();
  });

  it('leaves other debates alone', async () => {
    setDraftConfinement(() => ({ id: 'e' }));
    await bridge(false).generateText('p', 'gemini-3.5-flash-lite');
    expect(generateText).toHaveBeenCalledOnce();
  });
});

describe('who may send to which company', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    ['gemini', { level: 'byok', helperStepsUseFreeKey: true }, false],
    ['claude', { level: 'byok', helperStepsUseFreeKey: true }, true],
    ['gemini', { level: 'byok', helperStepsUseFreeKey: false }, true],
    ['claude', { level: 'free' }, false],
    ['claude', { level: 'anonymous' }, false],
  ])('%s with %o: %s', async (company, tier, allowed) => {
    vi.stubEnv('VITE_TARGET', 'web');
    expect(await draftTierCheck(async () => tier)(company)).toBe(allowed);
  });
});
