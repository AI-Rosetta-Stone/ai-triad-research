// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/803 (TL p/16#539): signed-in free-pool op-ed runs are admitted against the DURABLE daily token count. The real
// DailyTokenBudget on an in-memory doc store; only the pool keys and the pool admission are stubbed in the wiring
// tests. Anonymous runs are unchanged (their spend ledger and per-run cap bound them).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServerResponse, IncomingMessage } from 'http';

const h = vi.hoisted(() => ({ admit: vi.fn() }));
vi.mock('../ai/freePoolKeyAccess.js', () => ({ getFreePoolKeys: async () => ({ ok: true, keys: ['pool-key'] }) }));
vi.mock('../ai/opedPoolAdmission.js', async (orig) => ({
  ...(await orig<typeof import('../ai/opedPoolAdmission.js')>()),
  admitOpEdRun: (...a: unknown[]) => h.admit(...a),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { checkDailyAllowanceDurable, _setDailyTokenBudgetForTest, bookDailyTokens } from '../routes/dailyTokenGate.js';
import { resolveOpEdFunding } from '../routes/opedFunding.js';
import { DailyTokenBudget } from '../security/dailyTokenBudget.js';
import { InMemoryJsonDocStore } from '../storage/jsonDocStore.js';
import { runWithUser } from '../security/userContext.js';
import { log } from '../logger.js';

const KEY = 'free:user:alice';
const LIMIT = 1_000;
let store: InMemoryJsonDocStore;
const budget = (): DailyTokenBudget => new DailyTokenBudget(store as never, { perCallCeilingTokens: 2_000_000 });

beforeEach(() => {
  store = new InMemoryJsonDocStore({ prefix: '_system/daily-tokens' });
  _setDailyTokenBudgetForTest(budget());
  h.admit.mockReset().mockResolvedValue({ ok: true, reservationId: 'r-1' });
});

describe('t/803: checkDailyAllowanceDurable', () => {
  it('under the allowance: ok, and it leaves no hold behind', async () => {
    const b = budget(); _setDailyTokenBudgetForTest(b);
    expect((await checkDailyAllowanceDurable(KEY, LIMIT, true)).ok).toBe(true);
    expect(await b.usage(KEY)).toMatchObject({ tokensToday: 0, heldTokens: 0 });
  });

  it('refuses daily_limit once the durable count is at the allowance, and the count survives a restart', async () => {
    await bookDailyTokens(KEY, LIMIT, { inputTokens: 600, outputTokens: 400 }, true); // exactly at the limit
    _setDailyTokenBudgetForTest(budget()); // a new process on the same store
    const r = await checkDailyAllowanceDurable(KEY, LIMIT, true);
    expect(r).toMatchObject({ ok: false, reason: 'daily_limit' });
  });

  it('booking a finished call warns of nothing and counts its tokens (t/3506)', async () => {
    const b = budget(); _setDailyTokenBudgetForTest(b);
    const warn = vi.spyOn(log.server, 'warn');
    await bookDailyTokens(KEY, LIMIT, { inputTokens: 200, outputTokens: 100 }, true);
    expect(warn).not.toHaveBeenCalled();
    expect(await b.usage(KEY)).toEqual({ tokensToday: 300, heldTokens: 0 });
    warn.mockRestore();
  });

  it('one token under the allowance is still admitted (the residual is one run, stated in the code)', async () => {
    await bookDailyTokens(KEY, LIMIT, { inputTokens: 999, outputTokens: 0 }, true);
    expect((await checkDailyAllowanceDurable(KEY, LIMIT, true)).ok).toBe(true);
  });
});

describe('t/803: resolveOpEdFunding admits signed-in pool runs against the durable count', () => {
  const tier = { level: 'free', serverProvidedKey: true, limits: { tokensPerDay: LIMIT } } as never;
  const input = { tier, backend: 'gemini' as const, limitKey: KEY, model: 'gemini-3.5-flash-lite', runId: 'run-1', voices: 1, sourceMaterial: undefined, outlet: undefined, wordCount: 600 };
  const alice = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false, stableId: 'github:9' };
  const anon = { principalName: '_local', idp: '', storageUserId: 'anon-1', isAnonymous: true, anonymousSessionId: 'x' };

  async function fund(user: typeof alice | typeof anon): Promise<{ ok: boolean; status?: number; body?: string }> {
    const out: { status?: number; body?: string } = {};
    const res = {
      writeHead: (s: number) => { out.status = s; }, end: (b?: string) => { out.body = b; }, setHeader: () => {},
    } as unknown as ServerResponse;
    const req = { headers: {}, socket: { remoteAddress: '198.51.100.1' } } as unknown as IncomingMessage;
    const r = await runWithUser(user, () => resolveOpEdFunding(req, res, input));
    return { ok: r.ok, ...out };
  }

  it('signed in, at the allowance: 429 daily limit, and the run is never admitted to the pool', async () => {
    await bookDailyTokens(KEY, LIMIT, { inputTokens: LIMIT, outputTokens: 0 }, true);
    const r = await fund(alice);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(429);
    expect(r.body).toContain('Daily token limit exceeded');
    expect(h.admit).not.toHaveBeenCalled();
  });

  it('signed in, under the allowance: admitted to the pool as before', async () => {
    const r = await fund(alice);
    expect(r.ok).toBe(true);
    expect(h.admit).toHaveBeenCalledTimes(1);
  });

  it('anonymous runs skip the durable check (bounded by their spend ledger and per-run cap)', async () => {
    await bookDailyTokens(KEY, LIMIT, { inputTokens: LIMIT, outputTokens: 0 }, true);
    const r = await fund(anon);
    expect(r.ok).toBe(true);
    expect(h.admit).toHaveBeenCalledTimes(1);
  });
});
