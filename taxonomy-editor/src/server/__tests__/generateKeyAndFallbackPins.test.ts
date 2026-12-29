// @vitest-environment node
//
// t/1877 (Quality's pins, p/17#200): POST /api/ai/generate, through the real route. The security-relevant steps a later edit could
// break silently: the free tier's geo gate, empty-pool 503 and key list; the BYOK Gemini fallback (stored keys, pool keys, the pool
// reservation, an empty pool); the gate order and refusals; the paid fallback's cap, WARN record, 3 s throttle and the stdout markers
// DevOps's overflow-cost alert keys on; the search path's pool commit; the served model; the clean-arm `finished` flag.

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
  resolveBackend: () => 'gemini',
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
const err429 = Object.assign(new Error('429 exhausted'), { is429: true });
const markers = () => S.apiInfo.mock.calls.map((c: unknown[]) => c[1]).filter((m: unknown) => /Paid fallback succeeded/.test(String(m)));
const keyArg = () => S.byUsage.mock.calls[0][4];

beforeEach(() => {
  records.length = 0; S.tier = BYOK; S.fallbackApplies = false; S.allowlisted = false; S.stored = []; S.claudeKeys = []; S.hasKey = true; S.paidKey = null; S.is429 = false;
  S.pool = { ok: true, keys: ['pool-1'] };
  // the real getFreePoolKeys writes the 403 itself when it refuses (t/4486)
  S.getPool.mockReset().mockImplementation(async (_req: unknown, res: any) => { if (!S.pool.ok) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'free_pool_region' })); } return S.pool; });
  S.reserveFree.mockReset().mockResolvedValue({ ok: true, reservationId: 'res-1' });
  S.commitFree.mockClear(); S.releaseFree.mockClear(); S.debateAdmit.mockReset();
  S.reserveDaily.mockClear(); S.paidReserve.mockReset().mockResolvedValue({ proceed: true, hold: { id: 'paid' } });
  S.apiInfo.mockClear(); S.warnSub.mockClear(); S.settle.mockClear(); S.srvWarn.mockClear(); S.ctx = false;
  S.byUsage.mockReset().mockResolvedValue(OK);
  S.searchByUsage.mockReset().mockResolvedValue({ text: 'found', citations: [], tokenUsage: { inputTokens: 5, outputTokens: 6 } });
});
afterEach(() => { vi.useRealTimers(); });

describe('t/1877 pins: the free tier key (resolveFreeTierKey)', () => {
  it('a region the geo gate refuses stops the call: no reservation, no provider call', async () => {
    S.tier = FREE; S.pool = { ok: false, keys: ['leak'] };
    const res = await call({ prompt: 'p' });
    expect(S.byUsage).not.toHaveBeenCalled();
    expect(S.reserveFree).not.toHaveBeenCalled();
    expect(res.statusCode).not.toBe(200);
  });
  it('an empty pool answers 503 "Free tier is not available" before any reservation or provider call', async () => {
    S.tier = FREE; S.pool = { ok: true, keys: [] };
    const res = await call({ prompt: 'p' });
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toEqual({ error: 'Free tier is not available' });
    expect(S.reserveFree).not.toHaveBeenCalled();
    expect(S.byUsage).not.toHaveBeenCalled();
  });
  it('one pool key is passed as a string; two keys are passed as the array (round-robin), after a pool reservation', async () => {
    S.tier = FREE; S.pool = { ok: true, keys: ['k1'] };
    await call({ prompt: 'p' });
    expect(keyArg()).toBe('k1');
    S.byUsage.mockClear(); S.reserveFree.mockClear();
    S.pool = { ok: true, keys: ['k1', 'k2'] };
    await call({ prompt: 'p' });
    expect(keyArg()).toEqual(['k1', 'k2']);
    expect(S.reserveFree).toHaveBeenCalledTimes(1);
  });
});

describe('t/1877 pins: the BYOK Gemini fallback key (resolveByokGeminiFallbackKey)', () => {
  beforeEach(() => { S.fallbackApplies = true; });
  it('stored Settings keys come first: one as a string, several as the list, and the pool is never read or reserved', async () => {
    S.stored = ['s1'];
    await call({ prompt: 'p' });
    expect(keyArg()).toBe('s1');
    S.byUsage.mockClear();
    S.stored = ['s1', 's2'];
    await call({ prompt: 'p' });
    expect(keyArg()).toEqual(['s1', 's2']);
    expect(S.getPool).not.toHaveBeenCalled();
    expect(S.reserveFree).not.toHaveBeenCalled();
  });
  it('with no stored key the pool keys are used (string for one, list for several) and the call reserves against the pool', async () => {
    S.pool = { ok: true, keys: ['p1'] };
    await call({ prompt: 'p' });
    expect(keyArg()).toBe('p1');
    expect(S.reserveFree).toHaveBeenCalledTimes(1);
    S.byUsage.mockClear(); S.reserveFree.mockClear();
    S.pool = { ok: true, keys: ['p1', 'p2'] };
    await call({ prompt: 'p' });
    expect(keyArg()).toEqual(['p1', 'p2']);
    expect(S.reserveFree).toHaveBeenCalledTimes(1);
  });
  it('a refused pool reservation stops the call', async () => {
    S.reserveFree.mockResolvedValue({ ok: false });
    await call({ prompt: 'p' });
    expect(S.byUsage).not.toHaveBeenCalled();
  });
  it('a geo-refused pool stops the call', async () => {
    S.pool = { ok: false, keys: ['leak'] };
    await call({ prompt: 'p' });
    expect(S.byUsage).not.toHaveBeenCalled();
    expect(S.reserveFree).not.toHaveBeenCalled();
  });
  it('an EMPTY pool is not an error: the call proceeds with no key, with no pool reservation', async () => {
    S.pool = { ok: true, keys: [] };
    const res = await call({ prompt: 'p' });
    expect(res.statusCode).toBe(200);
    expect(S.byUsage).toHaveBeenCalledTimes(1);
    expect(keyArg()).toBeUndefined();
    expect(S.reserveFree).not.toHaveBeenCalled();
  });
  it('a caller WITH a key of their own never gets the fallback', async () => {
    S.stored = ['s1'];
    await call({ prompt: 'p', apiKey: 'mine' });
    expect(keyArg()).toBe('mine');
    expect(S.getPool).not.toHaveBeenCalled();
    expect(S.reserveFree).not.toHaveBeenCalled();
  });
  it('a platform-tier caller ignores the client key (server-side keys)', async () => {
    S.tier = PLATFORM; S.fallbackApplies = false;
    await call({ prompt: 'p', apiKey: 'mine' });
    expect(keyArg()).toBeUndefined();
  });
});

describe('t/3697: a signed-in caller without a Gemini key runs on the free model on the free keys (generate)', () => {
  beforeEach(() => { S.fallbackApplies = true; });
  const asked = () => S.byUsage.mock.calls[0][2].model;
  it('another model asked for, with no stored key: the pool call is made with the free model', async () => {
    await call({ prompt: 'p', model: 'gemini-3.1-pro-preview' });
    expect(asked()).toBe(getConfig().tiers.free.pinnedModel);
  });
  it('a web search is pinned too, and the answer names the model that ran', async () => {
    const res = await call({ prompt: 'p', search: true, model: 'gemini-3.1-pro-preview' });
    expect(S.searchByUsage.mock.calls[0][2]).toEqual({ model: getConfig().tiers.free.pinnedModel });
    expect(JSON.parse(res.body).servedModel).toBe(getConfig().tiers.free.pinnedModel);
  });
  it('an allowlisted user runs on the paid key, with the model asked for, and the free keys are never read', async () => {
    S.allowlisted = true; S.paidKey = 'paid-key';
    await call({ prompt: 'p', model: 'gemini-3.1-pro-preview' });
    expect(keyArg()).toBe('paid-key');
    expect(asked()).toBe('gemini-3.1-pro-preview');
    expect(S.getPool).not.toHaveBeenCalled();
    expect(S.reserveFree).not.toHaveBeenCalled();
  });
  it('an allowlisted user with no paid key configured is treated as any user without a key', async () => {
    S.allowlisted = true; S.paidKey = null;
    await call({ prompt: 'p', model: 'gemini-3.1-pro-preview' });
    expect(keyArg()).toBe('pool-1');
    expect(asked()).toBe(getConfig().tiers.free.pinnedModel);
  });
  it('a user with no key gets no web search in a debate, as a visitor does', async () => {
    const res = await call({ prompt: 'p', search: true, debateId: 'deb-9' });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).reason).toBe('free_pool_search_blocked');
    expect(S.searchByUsage).not.toHaveBeenCalled();
  });
  it('a user with a Claude key keeps web search in a debate', async () => {
    S.claudeKeys = ['sk-test'];
    const res = await call({ prompt: 'p', search: true, debateId: 'deb-9' });
    expect(res.body).not.toContain('free_pool_search_blocked');
  });
  it('a user with no key is held to the debate limits: a debate that is not saved is refused before any provider call', async () => {
    const res = await call({ prompt: 'p', debateId: 'deb-9' });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body)).toMatchObject({ reason: 'anon_limit', signInRequired: false });
    expect(S.byUsage).not.toHaveBeenCalled();
  });
  it('with a stored Gemini key the asked-for model is kept', async () => {
    S.stored = ['s1'];
    await call({ prompt: 'p', model: 'gemini-3.1-pro-preview' });
    expect(asked()).toBe('gemini-3.1-pro-preview');
  });
});

describe('t/1877 pins: gate order and refusals', () => {
  it('a refused key resolution stops the request before the daily reservation, the request record and the provider', async () => {
    S.tier = FREE; S.pool = { ok: false, keys: ['leak'] };
    await call({ prompt: 'p' });
    expect(S.reserveDaily).not.toHaveBeenCalled();
    expect(S.byUsage).not.toHaveBeenCalled();
    expect(records.filter(r => r.type === 'ai.request')).toEqual([]);
  });
  it('a BYOK caller with no usable key for the backend gets 422 before the daily reservation and the provider', async () => {
    S.hasKey = false;
    const res = await call({ prompt: 'p' });
    expect(res.statusCode).toBe(422);
    expect(S.reserveDaily).not.toHaveBeenCalled();
    expect(S.byUsage).not.toHaveBeenCalled();
  });
  it('the pool budget key is the debateId, or the constant "generate" without one', async () => {
    S.tier = FREE;
    await call({ prompt: 'p' });
    expect(S.reserveFree.mock.calls[0][1]).toBe('generate');
    S.reserveFree.mockClear();
    S.debateAdmit.mockResolvedValue({ ok: true, fallbackReservationId: 'fb', debateReservationId: null });
    await call({ prompt: 'p', debateId: 'deb-9' });
    expect(S.debateAdmit).toHaveBeenCalledTimes(1);
    expect(S.debateAdmit.mock.calls[0][2]).toBe('deb-9');
    expect(S.reserveFree).not.toHaveBeenCalled();
  });
});

describe('t/1877 pins: the paid fallback', () => {
  beforeEach(() => { vi.useFakeTimers(); S.tier = FREE; S.is429 = true; S.paidKey = 'paid-key'; });
  const freeThenPaid = () => S.byUsage.mockRejectedValueOnce(err429).mockResolvedValueOnce(OK);
  const searchFreeThenPaid = () => S.searchByUsage.mockRejectedValueOnce(err429).mockResolvedValueOnce({ text: 'found', citations: [] });

  it('chat: waits the 3 s throttle before the paid call, records ai.fallback at WARN, and emits the stdout marker', async () => {
    freeThenPaid();
    const { res, before } = await callWithThrottle({ prompt: 'p' });
    expect(before.paidCalls).toBe(1);
    expect(res.statusCode).toBe(200);
    expect(S.byUsage).toHaveBeenCalledTimes(2);
    expect(S.byUsage.mock.calls[1][0]).toBe('server.chat-response:paid-fallback');
    expect(S.byUsage.mock.calls[1][4]).toBe('paid-key');
    const fb = records.find(r => r.type === 'ai.fallback');
    expect(fb?.level).toBe('warn');
    expect(fb?.data.freeKeyCount).toBe(2);
    expect(markers()).toEqual(['Paid fallback succeeded for gemini/gemini-2.5-flash']);
  });
  it('chat: over the day\'s paid cap the original 429 stands: no paid call, no throttle, no marker', async () => {
    S.byUsage.mockRejectedValueOnce(err429);
    S.paidReserve.mockResolvedValue({ proceed: false });
    const res = mockRes();
    await asUser(() => handler()(mockReq(), res, { prompt: 'p' }));
    expect(S.byUsage).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(429);
    expect(markers()).toEqual([]);
  });
  it('search: waits the 3 s throttle, records ai.fallback at WARN, and the stdout marker names "(search)" on the paid branch', async () => {
    searchFreeThenPaid();
    const { res, before } = await callWithThrottle({ prompt: 'p', search: true });
    expect(before.paidCalls).toBe(1);
    expect(res.statusCode).toBe(200);
    expect(S.searchByUsage).toHaveBeenCalledTimes(2);
    expect(S.searchByUsage.mock.calls[1][0]).toBe('server.search:paid-fallback');
    expect(records.find(r => r.type === 'ai.fallback')?.level).toBe('warn');
    expect(markers()).toEqual(['Paid fallback succeeded (search) gemini/gemini-2.5-flash']);
    const ok = records.find(r => r.type === 'ai.response');
    expect(ok?.message).toBe('Paid fallback succeeded (search) gemini/gemini-2.5-flash');
  });
  it('search: over the day\'s paid cap the original 429 stands: no paid call, no marker', async () => {
    S.searchByUsage.mockRejectedValueOnce(err429);
    S.paidReserve.mockResolvedValue({ proceed: false });
    const res = mockRes();
    await asUser(() => handler()(mockReq(), res, { prompt: 'p', search: true }));
    expect(S.searchByUsage).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(429);
    expect(markers()).toEqual([]);
  });
  it('search: a plain (non-paid) success records "generate+search success" and writes NO stdout marker', async () => {
    const res = await call({ prompt: 'p', search: true });
    expect(res.statusCode).toBe(200);
    expect(markers()).toEqual([]);
    expect(records.find(r => r.type === 'ai.response')?.message).toBe('generate+search success gemini/gemini-2.5-flash');
  });
});

describe('t/1877 pins: generate, the rest', () => {
  it('a search call on the free pool commits the pool reservation with the provider\'s usage', async () => {
    S.tier = FREE; S.pool = { ok: true, keys: ['k1'] };
    const res = await call({ prompt: 'p', search: true });
    expect(res.statusCode).toBe(200);
    expect(S.commitFree).toHaveBeenCalledTimes(1);
    expect(S.commitFree).toHaveBeenCalledWith('res-1', { calls: 1, tokens: 11 });
  });
  it('a search call on the free pool whose result has no usage commits the call estimate', async () => {
    S.tier = FREE; S.pool = { ok: true, keys: ['k1'] };
    S.searchByUsage.mockResolvedValue({ text: 'found', citations: [] });
    await call({ prompt: 'p', search: true });
    expect(S.commitFree).toHaveBeenCalledWith('res-1', { calls: 1, tokens: 2_000 });
  });
  it('the chat answer carries the served model, and a substitution is warned with the requested and served models and the tier', async () => {
    S.byUsage.mockResolvedValue({ ...OK, servedModel: 'gemini-failover' });
    const res = await call({ prompt: 'p' });
    expect(JSON.parse(res.body).servedModel).toBe('gemini-failover');
    expect(S.warnSub).toHaveBeenCalledWith('gemini-2.5-flash', 'gemini-failover', 'served-model-differs', 'byok');
  });
  it('a normal completion sets finished: a later close does not abort the provider signal', async () => {
    const res = mockRes();
    res.end = (b?: string) => { res.body = b ?? ''; return res; }; // the response is out but writableEnded is not yet set: only run.finished guards the abort
    await asUser(() => handler()(mockReq(), res, { prompt: 'p' }));
    const signal = S.byUsage.mock.calls[0][5] as AbortSignal;
    res.closers.forEach(c => c());
    expect(signal.aborted).toBe(false);
  });
});

describe('t/1877 pins (RefactorerComplex gate, ranges a, b and c)', () => {
  it('a geo-refused free tier keeps the 403 the geo gate wrote: no 500, no failure record', async () => {
    S.tier = FREE; S.pool = { ok: false, keys: ['leak'] };
    const res = await call({ prompt: 'p' });
    expect(res.statusCode).toBe(403);
    expect(records.filter((r) => r.type === 'system.error')).toEqual([]);
  });
  it('a geo-refused BYOK Gemini fallback keeps the 403 as well', async () => {
    S.fallbackApplies = true; S.pool = { ok: false, keys: ['leak'] };
    const res = await call({ prompt: 'p' });
    expect(res.statusCode).toBe(403);
    expect(records.filter((r) => r.type === 'system.error')).toEqual([]);
  });

  describe('the paid fallback records', () => {
    beforeEach(() => { vi.useFakeTimers(); S.tier = FREE; S.is429 = true; S.paidKey = 'paid-key'; });
    it('chat: the ai.fallback WARN says what happened, and the paid success is recorded as ai.response by ai-generate with its message and fields', async () => {
      S.byUsage.mockRejectedValueOnce(err429).mockResolvedValueOnce(OK);
      await callWithThrottle({ prompt: 'p' });
      expect(records.find((r) => r.type === 'ai.fallback')?.message).toBe('Free-tier keys exhausted — waiting 3s before paid fallback');
      const ok = records.filter((r) => r.type === 'ai.response' && /Paid fallback succeeded/.test(r.message));
      expect(ok).toHaveLength(1);
      expect(ok[0]).toMatchObject({ component: 'ai-generate', level: 'info', message: 'Paid fallback succeeded for gemini/gemini-2.5-flash' });
      expect(ok[0].data).toMatchObject({ model: 'gemini-2.5-flash', backend: 'gemini', fallback: 'paid', responseLength: 5 });
    });
    it('search: a plain success record has no fallback key; the paid success record has fallback paid; both are ai.response by ai-generate', async () => {
      S.tier = BYOK; S.is429 = false;
      await call({ prompt: 'p', search: true });
      const plain = records.find((r) => r.type === 'ai.response');
      expect(plain).toMatchObject({ component: 'ai-generate', level: 'info', message: 'generate+search success gemini/gemini-2.5-flash' });
      expect(plain!.data).not.toHaveProperty('fallback');
      expect(plain!.data).toMatchObject({ search: true, responseLength: 5 });
      records.length = 0;
      S.tier = FREE; S.is429 = true;
      S.searchByUsage.mockReset().mockRejectedValueOnce(err429).mockResolvedValueOnce({ text: 'found', citations: [] });
      await callWithThrottle({ prompt: 'p', search: true });
      const paid = records.find((r) => r.type === 'ai.response');
      expect(paid).toMatchObject({ component: 'ai-generate', message: 'Paid fallback succeeded (search) gemini/gemini-2.5-flash' });
      expect(paid!.data).toMatchObject({ fallback: 'paid', search: true });
    });
    it('search with a model hands the provider { model }; with none, no overrides', async () => {
      S.tier = BYOK; S.is429 = false;
      await call({ prompt: 'p', search: true, model: 'gemini-2.5-flash' });
      expect(S.searchByUsage.mock.calls[0][2]).toEqual({ model: 'gemini-2.5-flash' });
      S.searchByUsage.mockClear();
      await call({ prompt: 'p', search: true });
      expect(S.searchByUsage.mock.calls[0][2]).toBeUndefined();
    });
    it('search: when the free pool and the paid retry both fail, the paid hold is released with null and the client gets the 429', async () => {
      S.searchByUsage.mockReset().mockRejectedValue(err429);
      const { res } = await callWithThrottle({ prompt: 'p', search: true });
      expect(res.statusCode).toBe(429);
      expect(S.searchByUsage).toHaveBeenCalledTimes(2);
      expect(S.settle).toHaveBeenCalledWith({ id: 'paid' }, null);
      expect(records.find((r) => r.message === 'Paid search fallback also failed')).toMatchObject({ level: 'warn', type: 'ai.error' });
    });
    it('chat: a failing paid retry releases the paid hold with null and the client gets the original 429', async () => {
      S.byUsage.mockReset().mockRejectedValue(err429);
      const { res } = await callWithThrottle({ prompt: 'p' });
      expect(res.statusCode).toBe(429);
      expect(S.settle).toHaveBeenCalledWith({ id: 'paid' }, null);
    });
  });

  it('a context-too-long failure answers 400 and writes one stdout WARN naming the model label', async () => {
    S.ctx = true; S.is429 = false;
    S.byUsage.mockRejectedValue(new Error('too long'));
    const res = await call({ prompt: 'p' });
    expect(res.statusCode).toBe(400);
    expect(S.srvWarn).toHaveBeenCalledWith({ component: 'ai-generate', model: 'default' }, 'AI generate input exceeds model context window');
  });
});
