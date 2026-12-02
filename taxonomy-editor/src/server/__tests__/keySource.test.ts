// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/914 (Diagnostics p/324#9): which key served a generate call (client|stored|pool|platform) is on the
// `AI request rate-limited (RPM)` line and the `generate outcome` line, so a 429 at the pool-fallback rate never needs
// inferring. Real tierForRateLimit, real refuseRpm (via enforceAiRateLimits), real generateOutcomeLog; only the key
// store lookup and the logger are stubbed.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServerResponse } from 'http';

const h = vi.hoisted(() => ({ stored: [] as string[], warn: vi.fn(), info: vi.fn() }));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), getStoredUserKeysBeforeFreePool: async () => h.stored }));
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, server: { ...real.log.server, warn: h.warn }, api: { ...real.log.api, info: h.info, warn: h.warn } } };
});

import { tierForRateLimit, enforceAiRateLimits } from '../routes/ai.js';
import { logGenerateOutcome } from '../ai/generateOutcomeLog.js';
import { currentKeySource } from '../ai/keySourceTrace.js';
import { runWithUser, type UserContext } from '../security/userContext.js';

type Tier = Parameters<typeof enforceAiRateLimits>[3];
const tierOf = (level: string, rpm: number) => ({ level, limits: { requestsPerMinute: rpm, tokensPerDay: 10_000_000 }, allowedBackends: ['gemini'] }) as unknown as Tier;
const ctx = (id: string): UserContext => ({ principalName: id, idp: 'github', storageUserId: id, isAnonymous: false });
const res = () => ({ writeHead: () => undefined, end: () => undefined }) as unknown as ServerResponse;
let n = 0;
beforeEach(() => { h.stored = []; h.warn.mockClear(); h.info.mockClear(); n++; });

describe('t/914: keySource', () => {
  it('a key sent with the request: client', async () => {
    await runWithUser(ctx(`u-client-${n}`), async () => {
      await tierForRateLimit(tierOf('byok', 120), 'gemini', 'AIza-client');
      expect(currentKeySource()).toBe('client');
    });
  });
  it('a stored Settings key: stored', async () => {
    h.stored = ['AIza-stored'];
    await runWithUser(ctx(`u-stored-${n}`), async () => {
      await tierForRateLimit(tierOf('byok', 120), 'gemini', undefined);
      expect(currentKeySource()).toBe('stored');
    });
  });
  it('no client key and no stored key (the shared pool fallback): pool', async () => {
    await runWithUser(ctx(`u-pool-${n}`), async () => {
      await tierForRateLimit(tierOf('byok', 120), 'gemini', undefined);
      expect(currentKeySource()).toBe('pool');
    });
  });
  it('free and anonymous tiers: pool; platform tier: platform even with a client key', async () => {
    await runWithUser(ctx(`u-free-${n}`), async () => {
      await tierForRateLimit(tierOf('free', 12), 'gemini', undefined);
      expect(currentKeySource()).toBe('pool');
    });
    await runWithUser(ctx(`u-plat-${n}`), async () => {
      await tierForRateLimit(tierOf('platform', 60), 'gemini', 'AIza-ignored');
      expect(currentKeySource()).toBe('platform');
    });
  });
  it('is per request: one request\'s source is not visible in another', async () => {
    await runWithUser(ctx(`u-a-${n}`), () => tierForRateLimit(tierOf('byok', 120), 'gemini', 'AIza-client'));
    await runWithUser(ctx(`u-b-${n}`), async () => { expect(currentKeySource()).toBeUndefined(); });
  });
  it('outside a request context there is no source and nothing throws', async () => {
    await tierForRateLimit(tierOf('byok', 120), 'gemini', 'AIza-client');
    expect(currentKeySource()).toBeUndefined();
  });

  it('the RPM 429 line carries the pool source for a no-key caller', async () => {
    await runWithUser(ctx(`u-429-${n}`), async () => {
      const t = await tierForRateLimit(tierOf('byok', 120), 'gemini', undefined);
      const small = { ...t, limits: { ...t.limits, requestsPerMinute: 1 } } as Tier;
      expect(enforceAiRateLimits(res(), false, `user:k-${n}`, small, 'gemini')).toBe(false);
      expect(enforceAiRateLimits(res(), false, `user:k-${n}`, small, 'gemini')).toBe(true);
      expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ source: 'per_user_rpm', keySource: 'pool' }), 'AI request rate-limited (RPM)');
    });
  });
  it('the generate outcome line carries the source, and null when none was noted', async () => {
    await runWithUser(ctx(`u-out-${n}`), async () => {
      await tierForRateLimit(tierOf('byok', 120), 'gemini', 'AIza-client');
      logGenerateOutcome({ model: 'm', backend: 'gemini', retryCount: 0 });
      expect(h.info).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'ok', keySource: 'client' }), 'generate outcome');
    });
    logGenerateOutcome({ model: 'm', backend: 'gemini', retryCount: 0 });
    expect(h.info).toHaveBeenLastCalledWith(expect.objectContaining({ keySource: null }), 'generate outcome');
  });
});
