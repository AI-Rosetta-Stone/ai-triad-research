// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/914 / t/915 (TL t/914#2): a debate on the user's own key bursts about 45 calls a minute, so the BYOK tier allows
// 120 RPM; admins are exempt from the RPM limiter; a BYOK 429 is labelled per_user_rpm and never suggests 'use your own
// key'. The free tier is unchanged. The real rate limiter and the real runtime-config defaults; only isAdmin is stubbed.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServerResponse } from 'http';

const h = vi.hoisted(() => ({ admin: false, stored: [] as string[] }));
vi.mock('../community/community.js', async (orig) => ({ ...(await orig<typeof import('../community/community.js')>()), isAdmin: () => h.admin }));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), getStoredUserKeysBeforeFreePool: async () => h.stored }));

import { enforceAiRateLimits, tierForRateLimit, BYOK_RPM_MESSAGE } from '../routes/ai.js';
import { getDefaults, getConfig } from '../runtimeConfig.js';

type Tier = Parameters<typeof enforceAiRateLimits>[3];
const byokRpm = getDefaults().tiers.byok.requestsPerMinute;
const byok = { level: 'byok', limits: { requestsPerMinute: byokRpm, tokensPerDay: 10_000_000 }, allowedBackends: ['gemini'] } as unknown as Tier;
const free = { level: 'free', limits: { requestsPerMinute: 6, tokensPerDay: 10_000_000 }, allowedBackends: ['gemini'] } as unknown as Tier;

function res(): { r: ServerResponse; out: { status?: number; body?: Record<string, unknown> } } {
  const out: { status?: number; body?: Record<string, unknown> } = {};
  const r = { writeHead: (s: number) => { out.status = s; }, end: (b?: string) => { out.body = b ? JSON.parse(b) : undefined; } } as unknown as ServerResponse;
  return { r, out };
}
let n = 0;
beforeEach(() => { h.admin = false; h.stored = []; n++; });

describe('t/914: BYOK and admin RPM', () => {
  it('the BYOK default is 120 requests a minute', () => {
    expect(byokRpm).toBe(120);
  });

  it(`a BYOK caller gets ${byokRpm} calls a minute, then a 429 labelled per_user_rpm with the honest message`, () => {
    const key = `user:byok-${n}`;
    for (let i = 0; i < byokRpm; i++) expect(enforceAiRateLimits(res().r, false, key, byok, 'gemini')).toBe(false);
    const { r, out } = res();
    expect(enforceAiRateLimits(r, false, key, byok, 'gemini')).toBe(true);
    expect(out.status).toBe(429);
    expect(out.body).toMatchObject({ rate_limit_source: 'per_user_rpm', message: BYOK_RPM_MESSAGE });
    expect(JSON.stringify(out.body)).not.toMatch(/own (API )?key/i);
  });

  it('an admin is not RPM-limited', () => {
    h.admin = true;
    const key = `user:admin-${n}`;
    for (let i = 0; i < byokRpm * 2; i++) expect(enforceAiRateLimits(res().r, false, key, byok, 'gemini')).toBe(false);
  });

  it('the free tier is unchanged: per-IP, 429 per_ip_rpm, no BYOK message', () => {
    const key = `free:198.51.100.${n}`;
    for (let i = 0; i < 6; i++) expect(enforceAiRateLimits(res().r, true, key, free, 'gemini')).toBe(false);
    const { r, out } = res();
    expect(enforceAiRateLimits(r, true, key, free, 'gemini')).toBe(true);
    expect(out.body).toMatchObject({ rate_limit_source: 'per_ip_rpm' });
    expect(out.body).not.toHaveProperty('message');
  });
});

// t/915 (TL p/16#551, SO p/252#122): the 120 RPM is for a call on the user's OWN key (a client key or a stored Settings
// key). A byok caller with neither falls back to the shared free pool, so that call gets sessions.byokPoolFallbackRpm.
describe("t/915: 120 RPM only on the user's own key; the pool fallback stays at 30", () => {
  const poolRpm = getDefaults().sessions.byokPoolFallbackRpm;
  /** Calls admitted before the first refusal (capped at 400). */
  const admitted = (t: Tier, key: string): number => {
    let ok = 0;
    for (let i = 0; i < 400; i++) { if (enforceAiRateLimits(res().r, false, key, t, 'gemini')) break; ok++; }
    return ok;
  };

  it('the pool-fallback default is 30', () => {
    expect(poolRpm).toBe(30);
  });

  it('a stored Settings key: the caller keeps 120 a minute', async () => {
    h.stored = ['AIza-stored'];
    const t = await tierForRateLimit(byok, 'gemini', undefined);
    expect(t.limits.requestsPerMinute).toBe(byokRpm);
    expect(admitted(t, `user:own-stored-${n}`)).toBe(byokRpm);
  });

  it('a key sent with the request: the caller keeps 120 a minute', async () => {
    const t = await tierForRateLimit(byok, 'gemini', 'AIza-client');
    expect(t.limits.requestsPerMinute).toBe(byokRpm);
  });

  it('no client key and no stored key (the call falls back to the shared pool): 30 a minute, then a 429', async () => {
    const t = await tierForRateLimit(byok, 'gemini', undefined);
    expect(t.limits.requestsPerMinute).toBe(poolRpm);
    const key = `user:pool-${n}`;
    expect(admitted(t, key)).toBe(poolRpm);
    const { r, out } = res();
    expect(enforceAiRateLimits(r, false, key, t, 'gemini')).toBe(true);
    expect(out.status).toBe(429);
    expect(out.body).toMatchObject({ rate_limit_source: 'per_user_rpm', limit: poolRpm });
  });

  it('the fallback figure is live config, and never raises the tier above its own limit', async () => {
    const sess = getConfig().sessions;
    const saved = sess.byokPoolFallbackRpm;
    try {
      sess.byokPoolFallbackRpm = 10;
      expect((await tierForRateLimit(byok, 'gemini', undefined)).limits.requestsPerMinute).toBe(10);
      sess.byokPoolFallbackRpm = 5_000;
      expect((await tierForRateLimit(byok, 'gemini', undefined)).limits.requestsPerMinute).toBe(byokRpm);
    } finally { sess.byokPoolFallbackRpm = saved; }
  });

  it('only the gemini fallback is affected: another backend, the free tier and the platform tier are untouched', async () => {
    expect(await tierForRateLimit(byok, 'claude' as never, undefined)).toBe(byok);
    expect(await tierForRateLimit(free, 'gemini', undefined)).toBe(free);
    const platform = { ...byok, level: 'platform' } as unknown as Tier;
    expect(await tierForRateLimit(platform, 'gemini', undefined)).toBe(platform);
  });

  it('an admin is still not RPM-limited on the pool fallback', async () => {
    h.admin = true;
    const t = await tierForRateLimit(byok, 'gemini', undefined);
    expect(admitted(t, `user:admin-pool-${n}`)).toBe(400); // never refused
  });
});
