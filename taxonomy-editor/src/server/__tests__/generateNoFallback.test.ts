// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3819 (PI D-335): POST /api/ai/generate with `noFallback: true` reaches only the company of the model asked for, or is refused. Real route; the harness is
// generateKeyAndFallbackPins.test.ts's. The failure chain is pinned in noFallbackChain.test.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';

const S = vi.hoisted(() => ({
  tier: undefined as any, fallbackApplies: false, pool: undefined as any, stored: [] as string[], claudeKeys: [] as string[], hasKey: true, paidKey: null as string | null,
  paidReserve: undefined as any, is429: false, apiInfo: undefined as any, reserveFree: undefined as any, commitFree: undefined as any,
  releaseFree: undefined as any, debateAdmit: undefined as any, reserveDaily: undefined as any, byUsage: undefined as any, searchByUsage: undefined as any,
  warnSub: undefined as any, allowlisted: false, getPool: undefined as any, settle: undefined as any, ctx: false, srvWarn: undefined as any,
}));
const records: Array<Record<string, any>> = [];
const BASE = { allowedBackends: ['gemini', 'claude'], pinnedModel: undefined, limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 } };
const FREE = { ...BASE, level: 'free', serverProvidedKey: true };
const BYOK = { ...BASE, level: 'byok', serverProvidedKey: false };
const PLATFORM = { ...BASE, level: 'platform', serverProvidedKey: false };

vi.mock('../routes/dailyTokenGate.js', () => {
  const hold = { id: 'h', docName: 'd', keyTag: 't', reserved: 0, limit: 0, inMemory: false };
  S.reserveDaily = vi.fn(async () => ({ ok: true, hold }));
  S.settle = vi.fn(async () => undefined);
  S.paidReserve = vi.fn(async () => ({ proceed: true, hold: { id: 'paid' } }));
  return {
    reserveDailyTokens: (...a: unknown[]) => S.reserveDaily(...a),
    refuseDailyReserve: vi.fn(),
    settleDailyTokens: (...a: unknown[]) => S.settle(...a),
    assumedOutputCapTokens: () => 65_536,
    estimateUsage: () => ({ inputTokens: 11, outputTokens: 22 }),
    getDailyTokenBudget: vi.fn(),
    bookDailyTokens: vi.fn(async () => undefined),
    reservePaidFallback: (...a: unknown[]) => S.paidReserve(...a),
    estimateCallTokens: () => 2_000,
    dailyTokenBudgetHealth: () => ({ store: 'unused', durable: false }),
  };
});
vi.mock('../ai/proxyTiers.js', () => ({
  resolveTier: () => S.tier,
  isBackendAllowed: () => true,
  parseFreeTierKeys: () => [],
  freeTierKeyCount: () => 2,
  freeTierEnabled: () => true, // t/3697
  byokGeminiFallbackApplies: () => S.fallbackApplies,
}));
S.byUsage = vi.fn(); S.searchByUsage = vi.fn();
vi.mock('../ai/aiBackends.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/aiBackends.js')>()),
  resolveBackend: (m: string) => (m.startsWith('claude') ? 'claude' : 'gemini'),
  getModelRegistry: () => ({ models: [{ id: 'claude-sonnet-5' }, { id: 'gemini-3.5-flash-lite' }] }),
  generateTextByUsage: (...a: unknown[]) => S.byUsage(...a),
  generateTextWithSearchByUsage: (...a: unknown[]) => S.searchByUsage(...a),
  is429Error: (e: unknown) => S.is429 && (e as { is429?: boolean })?.is429 === true,
  isContextTooLongError: () => S.ctx,
  retryAfterMs: () => 0,
}));
vi.mock('../config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config.js')>()),
  hasApiKey: async () => S.hasKey, getPaidGeminiFallbackKey: async () => S.paidKey, getApiKey: async () => 'test-key',
  getStoredUserKeysBeforeFreePool: async (b: string) => (b === 'claude' ? S.claudeKeys : b === 'gemini' ? S.stored : []),
}));
S.getPool = vi.fn();
vi.mock('../ai/freePoolKeyAccess.js', () => ({ getFreePoolKeys: (...a: unknown[]) => S.getPool(...a) }));
S.reserveFree = vi.fn(); S.commitFree = vi.fn(async () => undefined); S.releaseFree = vi.fn(async () => undefined); S.debateAdmit = vi.fn();
vi.mock('../ai/freePoolBudgetGate.js', () => ({
  reserveFreePoolCall: (...a: unknown[]) => S.reserveFree(...a),
  commitFreePoolCall: (...a: unknown[]) => S.commitFree(...a),
  releaseFreePoolCall: (...a: unknown[]) => S.releaseFree(...a),
  getFreePoolHeadroomSnapshot: vi.fn(),
  admitOrDrawDownDebateCall: (...a: unknown[]) => S.debateAdmit(...a),
  reconcileDebateDrawDown: vi.fn(async () => undefined),
  FREE_POOL_CALL_TOKEN_ESTIMATE: 2_000,
}));
vi.mock('../storage/allowlistStore.js', () => ({ isAllowlisted: () => S.allowlisted }));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: () => ({ allowed: true }), checkRequestRate: () => ({ allowed: true }), checkTokenLimit: () => ({ allowed: true }),
  recordTokenUsage: () => null, nextDailyResetUtc: () => '2026-12-11T00:00:00Z',
}));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.5-flash' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, any>) => { records.push(r); } }) }));
S.apiInfo = vi.fn(); S.srvWarn = vi.fn();
vi.mock('../logger.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../logger.js')>();
  const api = Object.create(orig.log.api); api.info = (...a: unknown[]) => S.apiInfo(...a);
  const server = Object.create(orig.log.server); server.warn = (...a: unknown[]) => S.srvWarn(...a);
  return { ...orig, log: { ...orig.log, api, server } };
});
vi.mock('../featureFlags.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../featureFlags.js')>()), isAnonDebatesEnabled: () => true }));
vi.mock('../ai/modelSubstitution.js', () => { S.warnSub = vi.fn(); return { warnModelSubstitution: (...a: unknown[]) => S.warnSub(...a) }; });

import { runWithUser, type UserContext } from '../security/userContext.js';
import { createRouter } from '../httpKit.js';
import { registerAiRoutes } from '../routes/ai.js';
import { getConfig } from '../runtimeConfig.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

function mockReq(): http.IncomingMessage {
  return { headers: {}, socket: { remoteAddress: '127.0.0.1' }, on: () => {} } as unknown as http.IncomingMessage;
}
function mockRes() {
  const closers: Array<() => void> = [];
  const r = {
    statusCode: 0, body: '', headers: {} as Record<string, string>, writableEnded: false, closers,
    writeHead(code: number, hdrs?: Record<string, string>) { r.statusCode = code; if (hdrs) Object.assign(r.headers, hdrs); return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; },
    write() { return true; },
    on(ev: string, cb: () => void) { if (ev === 'close') closers.push(cb); return r; },
  };
  return r;
}
function handler() {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => unknown }> = [];
  registerAiRoutes(createRouter(routes as never) as never, { emitToUser: () => {}, topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
  return routes.find(r => r.method === 'POST' && r.path === '/api/ai/generate')!.handler;
}
function asUser<T>(fn: () => T): T {
  const c: UserContext = { principalName: 'user-1', idp: 'aad', storageUserId: 'user-1', isAnonymous: false };
  return runWithUser(c, fn);
}
async function call(body: Record<string, unknown>) {
  const res = mockRes();
  await asUser(() => handler()(mockReq(), res, body));
  return res;
}
/** Starts a call that waits on fake timers (the 3 s paid-fallback throttle); advances them and returns the finished response. */
async function callWithThrottle(body: Record<string, unknown>) {
  const res = mockRes();
  const p = asUser(() => handler()(mockReq(), res, body));
  await vi.advanceTimersByTimeAsync(2999);
  const before = { ended: res.writableEnded, paidCalls: S.byUsage.mock.calls.length + S.searchByUsage.mock.calls.length };
  await vi.advanceTimersByTimeAsync(1);
  await p;
  return { res, before };
}
const OK = { text: 'hello', tokenUsage: { inputTokens: 3, outputTokens: 4 }, servedModel: 'gemini-2.5-flash' };
const CLAUDE = 'claude-sonnet-5';
const GEMINI = 'gemini-3.5-flash-lite';
const draft = (over: Record<string, unknown> = {}) => ({ prompt: 'SECRET-DRAFT', model: CLAUDE, noFallback: true, ...over });
const noCall = () => {
  expect(S.byUsage).not.toHaveBeenCalled();
  expect(S.searchByUsage).not.toHaveBeenCalled();
  expect(S.reserveFree).not.toHaveBeenCalled(); // nothing taken from the free pool's budget
};

beforeEach(() => {
  records.length = 0; S.tier = BYOK; S.fallbackApplies = false; S.allowlisted = false; S.stored = []; S.claudeKeys = []; S.hasKey = true; S.paidKey = null; S.is429 = false;
  S.pool = { ok: true, keys: ['pool-1'] };
  S.getPool.mockReset().mockImplementation(async () => S.pool);
  S.reserveFree.mockReset().mockResolvedValue({ ok: true, reservationId: 'res-1' });
  S.byUsage.mockReset().mockResolvedValue({ text: 'hello', servedModel: CLAUDE });
  S.searchByUsage.mockReset();
});

describe('noFallback on /api/ai/generate (t/3819)', () => {
  it('no key for the chosen company: the usual 422, and no call to any company', async () => {
    S.hasKey = false;
    const res = await call(draft());
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body)).toMatchObject({ error: 'missing_api_key', backend: 'claude' });
    noCall();
  });

  it('with a key: the call goes to the asked model, marked so no other may serve it', async () => {
    const res = await call(draft());
    expect(res.statusCode).toBe(200);
    expect(S.byUsage).toHaveBeenCalledTimes(1);
    expect(S.byUsage.mock.calls[0][2]).toMatchObject({ model: CLAUDE });
    expect(S.byUsage.mock.calls[0][6]).toBe(true);
  });

  it('a free tier that pins another company refuses with the same 422, before the free pool is touched', async () => {
    S.tier = { ...FREE, pinnedModel: GEMINI };
    const res = await call(draft());
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body)).toMatchObject({ error: 'missing_api_key', backend: 'claude' });
    noCall();
    expect(res.body).not.toContain('SECRET');
  });

  // t/3860: a shared free key is never used for such a call.
  const expectRefusedWithoutSharedKey = async (body: Record<string, unknown>) => {
    const res = await call(body);
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body)).toMatchObject({ error: 'missing_api_key', backend: 'gemini' });
    noCall();
    expect(S.getPool).not.toHaveBeenCalled();
    expect(S.reserveDaily).not.toHaveBeenCalled();
  };

  it('the free tier is refused, with no reservation and no call', async () => {
    S.tier = { ...FREE, pinnedModel: GEMINI };
    await expectRefusedWithoutSharedKey(draft({ model: GEMINI }));
  });

  it('a signed-in caller with no key for that company is refused, with no reservation and no call', async () => {
    S.fallbackApplies = true;
    await expectRefusedWithoutSharedKey(draft({ model: GEMINI }));
  });

  it.each([
    ['their own stored key', () => { S.stored = ['mine']; }, 'mine'],
    ['an allowlisted paid key', () => { S.allowlisted = true; S.paidKey = 'paid-1'; }, 'paid-1'],
  ])('%s still serves the call', async (_name, arrange, key) => {
    S.fallbackApplies = true; arrange();
    expect((await call(draft({ model: GEMINI }))).statusCode).toBe(200);
    expect(S.byUsage.mock.calls[0][4]).toBe(key);
    expect(S.byUsage.mock.calls[0][6]).toBe(true);
  });

  it.each([
    ['the free tier', () => { S.tier = { ...FREE, pinnedModel: GEMINI }; }],
    ['a signed-in caller with no key', () => { S.fallbackApplies = true; }],
  ])('without the option, %s still runs on the free pool', async (_name, arrange) => {
    arrange();
    expect((await call(draft({ model: GEMINI, noFallback: undefined }))).statusCode).toBe(200);
    expect(S.byUsage.mock.calls[0][4]).toBe('pool-1');
  });

  it('a search call is refused: no web search company sees the text', async () => {
    const res = await call(draft({ search: true }));
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe('search_not_allowed');
    noCall();
  });

  it('a call naming no model is refused: no company was chosen', async () => {
    const res = await call(draft({ model: undefined }));
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe('model_required');
    noCall();
  });

  it('a model the registry does not list is refused: its company would only be a guess', async () => {
    const res = await call(draft({ model: 'somebodys-new-model' }));
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe('unknown_model');
    noCall();
  });

  it.each([
    { search: 'true' }, { search: 1 }, { search: null }, { noFallback: 'true' }, { noFallback: 1 },
  ])('a setting that is not true or false is refused before any key, reservation or call: %o', async (bad) => {
    for (const tier of [BYOK, { ...FREE, pinnedModel: GEMINI }]) {
      S.tier = tier;
      const res = await call(draft({ model: GEMINI, noFallback: undefined, debateId: 'd1', ...bad }));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toBe('invalid_request');
    }
    noCall();
    expect(S.getPool).not.toHaveBeenCalled();
  });

  it('without the option nothing changes: the free tier still runs its pinned model, and no flag is passed', async () => {
    S.tier = { ...FREE, pinnedModel: GEMINI };
    const res = await call(draft({ noFallback: undefined }));
    expect(res.statusCode).toBe(200);
    expect(S.byUsage.mock.calls[0][2]).toMatchObject({ model: GEMINI });
    expect(S.byUsage.mock.calls[0]).toHaveLength(6);
  });
});

describe('t/3937: the temperature belongs to the call', () => {
  const overridesOf = (i: number) => S.byUsage.mock.calls[i][2] as { temperature?: number };

  it('uses each call\'s own temperature, or none', async () => {
    S.byUsage.mockResolvedValue(OK);
    await call({ prompt: 'p', model: GEMINI, temperature: 0.2 });
    await call({ prompt: 'p', model: GEMINI });
    expect(overridesOf(0).temperature).toBe(0.2);
    expect(overridesOf(1)).not.toHaveProperty('temperature');
  });

  it('keeps 0', async () => {
    S.byUsage.mockResolvedValue(OK);
    await call({ prompt: 'p', model: GEMINI, temperature: 0 });
    expect(overridesOf(0).temperature).toBe(0);
  });

  it.each([[null, undefined], [2, 2]])('accepts %j', async (temperature, passed) => {
    S.byUsage.mockResolvedValue(OK);
    const res = await call({ prompt: 'p', model: GEMINI, temperature });
    expect(res.statusCode).toBe(200);
    expect(overridesOf(0).temperature).toBe(passed);
  });

  it.each([-0.1, 2.1, '0.5', true, {}])('refuses %j before any provider call', async (temperature) => {
    const res = await call({ prompt: 'p', model: GEMINI, temperature });
    expect(res.statusCode).toBe(400);
    noCall();
  });
});
