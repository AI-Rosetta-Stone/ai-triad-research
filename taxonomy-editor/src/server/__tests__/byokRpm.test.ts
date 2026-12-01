// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/914 / t/915 (TL t/914#2): a debate on the user's own key bursts about 45 calls a minute, so the BYOK tier allows
// 120 RPM; admins are exempt from the RPM limiter; a BYOK 429 is labelled per_user_rpm and never suggests 'use your own
// key'. The free tier is unchanged. The real rate limiter and the real runtime-config defaults; only isAdmin is stubbed.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServerResponse } from 'http';

const h = vi.hoisted(() => ({ admin: false }));
vi.mock('../community/community.js', async (orig) => ({ ...(await orig<typeof import('../community/community.js')>()), isAdmin: () => h.admin }));

import { enforceAiRateLimits, BYOK_RPM_MESSAGE } from '../routes/ai.js';
import { getDefaults } from '../runtimeConfig.js';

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
beforeEach(() => { h.admin = false; n++; });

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
