// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3697: a signed-in caller without a Gemini key gets the free model on the free keys; everyone else keeps their choice.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';

const stored = vi.fn(async (_backend: string) => [] as string[]);
vi.mock('../config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config.js')>()),
  getStoredUserKeysBeforeFreePool: (backend: string) => stored(backend),
}));

import { limitFreeKeyUser as pinModelOnFreeKeys } from '../routes/freeKeyUser.js';
import { resetModelSubstitutionForTest } from '../ai/modelSubstitution.js';
import { getConfig } from '../runtimeConfig.js';
import { log } from '../logger.js';
import type { TierLevel } from '../ai/proxyTiers.js';

const OTHER = 'gemini-3.1-pro-preview';
const generation = (level: TierLevel, backend: 'gemini' | 'claude' = 'gemini', effectiveModel: string | undefined = OTHER) =>
  ({ tier: { level, limits: { requestsPerMinute: 120, tokensPerDay: 2_000_000 } }, backend, effectiveModel });

describe('pinModelOnFreeKeys (t/3697)', () => {
  const free = () => getConfig().tiers.free.pinnedModel;

  beforeEach(() => {
    vi.stubEnv('FREE_TIER_GEMINI_KEY', 'test-free-key');
    stored.mockReset();
    stored.mockResolvedValue([]);
    resetModelSubstitutionForTest();
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('pins a signed-in caller with no Gemini key, and warns once', async () => {
    const warn = vi.spyOn(log.api, 'warn');
    for (let call = 0; call < 2; call++) {
      expect((await pinModelOnFreeKeys(generation('byok'))).effectiveModel).toBe(free());
    }
    const substitutions = warn.mock.calls.filter(c => (c[0] as { event?: string }).event === 'model-substituted');
    expect(substitutions).toHaveLength(1);
    expect(substitutions[0][0]).toMatchObject({ requested_model: OTHER, served_model: free(), reason: 'keyless-free-key-pinned-model' });
  });

  it('pins a request that names no model, without a warning', async () => {
    const warn = vi.spyOn(log.api, 'warn');
    const unnamed = { ...generation('byok'), effectiveModel: undefined }; // generation() would fill in a default
    expect((await pinModelOnFreeKeys(unnamed)).effectiveModel).toBe(free());
    expect(warn.mock.calls.filter(c => (c[0] as { event?: string }).event === 'model-substituted')).toEqual([]);
  });

  it.each([
    ['a key sent with the request', () => pinModelOnFreeKeys(generation('byok'), 'own-key')],
    ['a non-Gemini call', () => pinModelOnFreeKeys(generation('byok', 'claude'))],
    ['a platform user', () => pinModelOnFreeKeys(generation('platform'))],
    ['a free-tier visitor (already pinned by the tier)', () => pinModelOnFreeKeys(generation('free'))],
  ])('leaves %s alone', async (_name, run) => {
    expect((await run()).effectiveModel).toBe(OTHER);
  });

  it('leaves a user with a stored Gemini key alone', async () => {
    stored.mockResolvedValue(['their-key']);
    expect((await pinModelOnFreeKeys(generation('byok'))).effectiveModel).toBe(OTHER);
    expect(stored).toHaveBeenCalledWith('gemini');
  });

  it('does nothing when there are no free keys', async () => {
    vi.stubEnv('FREE_TIER_GEMINI_KEY', '');
    expect((await pinModelOnFreeKeys(generation('byok'))).effectiveModel).toBe(OTHER);
    expect(stored).not.toHaveBeenCalled();
  });
});

// The chat stream and op-ed handlers reach the free keys too. A source pin, so that dropping the call there fails a test.
describe('every route that hands out the free keys to a signed-in caller pins the model (t/3697)', () => {
  it.each(['ai.ts', 'chat.ts', 'oped.ts'])('routes/%s', (file) => {
    const source = readFileSync(new URL(`../routes/${file}`, import.meta.url), 'utf8');
    expect(source).toContain('await limitFreeKeyUser(resolveGenerationContext(req, ');
  });
});
