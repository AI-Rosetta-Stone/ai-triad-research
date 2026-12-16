// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293: the REAL collaborators of the hosted round titles route: where the stored debate comes from, the trusted write of the server-owned fields,
// the budget and its limits. The route's own decisions are in roundTitlesRoute.test.ts with fake deps.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  anonymous: false, userId: 'alice', stored: null as Record<string, unknown> | null, loadError: null as Error | null,
  fieldCalls: [] as unknown[][], loadIds: [] as string[], warn: vi.fn(),
  cfg: { roundTitles: { perUserPerDay: 7, dailyUsdCap: 0.5 } },
}));

vi.mock('../logger.js', () => ({ log: { api: { warn: m.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../runtimeConfig.js', () => ({ getConfig: () => m.cfg }));
vi.mock('../security/userContext.js', () => ({ isHostedAnonymousRequest: () => m.anonymous, getStorageUserId: () => m.userId }));
vi.mock('../storage/fileIO.js', () => ({
  loadDebateSession: async (id: string) => { m.loadIds.push(id); if (m.loadError) throw m.loadError; return m.stored; },
  saveServerOwnedFields: async (...a: unknown[]) => { m.fieldCalls.push(a); return { newVersion: 9 }; },
}));

import { createProductionRoundTitlesDeps } from '../roundTitlesHosted.js';

beforeEach(() => { m.anonymous = false; m.userId = 'alice'; m.stored = { id: 'd1', _saveVersion: 3 }; m.loadError = null; m.fieldCalls.length = 0; m.loadIds.length = 0; m.warn.mockClear(); });

describe('createProductionRoundTitlesDeps', () => {
  it('asks who the caller is from the request context', () => {
    const d = createProductionRoundTitlesDeps();
    expect(d.isAnonymous()).toBe(false);
    expect(d.userId()).toBe('alice');
    m.anonymous = true; m.userId = 'anon-1';
    expect(d.isAnonymous()).toBe(true);
    expect(d.userId()).toBe('anon-1');
  });

  it('the limits come from runtimeConfig roundTitles, read at call time', () => {
    const d = createProductionRoundTitlesDeps();
    expect(d.limits()).toEqual({ perUserPerDay: 7, dailyUsdCap: 0.5 });
    m.cfg = { roundTitles: { perUserPerDay: 3, dailyUsdCap: 2 } };
    expect(d.limits()).toEqual({ perUserPerDay: 3, dailyUsdCap: 2 });
  });

  it('the stored debate is the caller\'s own, and a debate that cannot be read is null with a WARN carrying the code only', async () => {
    const d = createProductionRoundTitlesDeps();
    expect(await d.loadStored('d1')).toEqual({ id: 'd1', _saveVersion: 3 });
    expect(m.loadIds).toEqual(['d1']);
    m.loadError = Object.assign(new Error('secret /data/path'), { code: 'DEBATE_NOT_FOUND' });
    expect(await d.loadStored('d1')).toBeNull();
    expect(JSON.stringify(m.warn.mock.calls)).toContain('DEBATE_NOT_FOUND');
    expect(JSON.stringify(m.warn.mock.calls)).not.toContain('/data/path');
  });

  it('the trusted write gets the debate id, ONLY the fields and the version read', async () => {
    const d = createProductionRoundTitlesDeps();
    await d.saveFields('d1', { round_titles_attempt: { at: 't', outcome: 'failed' } }, 3);
    expect(m.fieldCalls).toEqual([['d1', { round_titles_attempt: { at: 't', outcome: 'failed' } }, 3]]);
  });

  it('the clock is real time', () => {
    const before = Date.now();
    const t = createProductionRoundTitlesDeps().now().getTime();
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(Date.now());
  });
});
