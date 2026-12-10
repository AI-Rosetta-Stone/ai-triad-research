// @vitest-environment node
//
// t/4125 — POST /api/ai/generate: the response body must carry `servedModel`
// (the registry id of the chain link that answered). Covers: successful generate
// forwards servedModel; search=true path omits servedModel (generateWithSearch has
// no servedModel field — speaker turns never use search).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';

const h = vi.hoisted(() => ({
  servedModel: 'gemini-3.5-flash-lite' as string | undefined,
}));

const BYOK = { level: 'byok', allowedBackends: ['gemini', 'claude'], pinnedModel: undefined, limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false };

// t/746: these tests are about the route's other behaviour; the durable daily allowance is covered in dailyTokenGateWiring.test.ts.
vi.mock('../routes/dailyTokenGate.js', () => ({
  reserveDailyTokens: vi.fn(async () => ({ ok: true, hold: { id: 'h', docName: 'd', keyTag: 't', reserved: 0, limit: 0, inMemory: false } })),
  refuseDailyReserve: vi.fn(),
  settleDailyTokens: vi.fn(async () => undefined),
  assumedOutputCapTokens: () => 65_536,
  estimateUsage: () => ({ inputTokens: 0, outputTokens: 0 }),
  getDailyTokenBudget: vi.fn(),
  bookDailyTokens: vi.fn(async () => undefined),
  reservePaidFallback: vi.fn(async () => ({ proceed: true, hold: null })),
  estimateCallTokens: () => 2_000,
  dailyTokenBudgetHealth: () => ({ store: 'unused', durable: false }),
}));

vi.mock('../ai/proxyTiers.js', () => ({
  resolveTier: () => BYOK,
  isBackendAllowed: () => true,
  parseFreeTierKeys: () => [],
  byokGeminiFallbackApplies: () => false,
}));
const generateTextByUsage = vi.fn();
const generateTextWithSearchByUsage = vi.fn();
vi.mock('../ai/aiBackends.js', () => ({
  resolveBackend: () => 'gemini',
  generateTextByUsage: (...a: unknown[]) => generateTextByUsage(...a),
  generateTextWithSearchByUsage: (...a: unknown[]) => generateTextWithSearchByUsage(...a),
  is429Error: () => false,
  isContextTooLongError: () => false,
  retryAfterMs: () => 0,
}));
vi.mock('../config.js', () => ({
  hasApiKey: async () => true,
  getPaidGeminiFallbackKey: async () => null,
  getApiKey: async () => 'test-key',
}));
vi.mock('../storage/allowlistStore.js', () => ({
  isAllowlisted: () => false,
}));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: () => ({ allowed: true }),
  checkRequestRate: () => ({ allowed: true }),
  checkTokenLimit: () => ({ allowed: true }),
  recordTokenUsage: () => null,
  nextDailyResetUtc: () => '',
}));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.5-flash' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { runWithUser, type UserContext } from '../security/userContext.js';
import { createRouter } from '../httpKit.js';
import { registerAiRoutes } from '../routes/ai.js';
import { log } from '../logger.js';

function mockReq(): http.IncomingMessage {
  return { headers: {}, socket: { remoteAddress: '127.0.0.1' }, on: () => {} } as unknown as http.IncomingMessage;
}
function mockRes() {
  const r = {
    statusCode: 0, body: '', headers: {} as Record<string, string>, writableEnded: false,
    writeHead(code: number, hdrs?: Record<string, string>) { r.statusCode = code; if (hdrs) Object.assign(r.headers, hdrs); return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; },
    write() { return true; },
    on() { return r; },
  };
  return r;
}
function handlerFor(method: string, path: string) {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => unknown }> = [];
  registerAiRoutes(createRouter(routes as never) as never, { emitToUser: () => {} } as never);
  return routes.find(r => r.method === method && r.path === path)!.handler;
}
function asUser<T>(storageUserId: string, fn: () => T): T {
  const c: UserContext = { principalName: storageUserId, idp: 'aad', storageUserId, isAnonymous: false };
  return runWithUser(c, fn);
}

describe('t/4125 — POST /api/ai/generate: servedModel forwarded in response', () => {
  beforeEach(() => {
    generateTextByUsage.mockReset();
    generateTextWithSearchByUsage.mockReset();
  });

  it('successful generate → response body carries servedModel from the chain link', async () => {
    generateTextByUsage.mockResolvedValue({ text: 'hello', tokenUsage: undefined, servedModel: 'gemini-3.5-flash-lite' });
    const res = mockRes();
    await asUser('user-1', () =>
      handlerFor('POST', '/api/ai/generate')(mockReq(), res, { prompt: 'hi', model: 'gemini-2.5-flash' }),
    );

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.servedModel).toBe('gemini-3.5-flash-lite');
    expect(body.text).toBe('hello');
  });

  it('servedModel is undefined when the backend omits it → field absent from response body', async () => {
    generateTextByUsage.mockResolvedValue({ text: 'hello', tokenUsage: undefined, servedModel: undefined });
    const res = mockRes();
    await asUser('user-1', () =>
      handlerFor('POST', '/api/ai/generate')(mockReq(), res, { prompt: 'hi', model: 'gemini-2.5-flash' }),
    );

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    // undefined fields are omitted by JSON.stringify — the key must not appear
    expect(Object.prototype.hasOwnProperty.call(body, 'servedModel')).toBe(false);
  });
});

// t/1769: a different served model than the requested one is logged once; the response and routing are unchanged.
describe('t/1769 — POST /api/ai/generate logs a served model that differs from the requested one', () => {
  const substituted = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c) => (c[0] as { event?: string })?.event === 'model-substituted');
  beforeEach(() => { generateTextByUsage.mockReset(); });

  it('served model differs: one WARN naming both ids and the reason, and the response still carries the served model', async () => {
    const spy = vi.spyOn(log.api, 'warn').mockImplementation(() => {});
    generateTextByUsage.mockResolvedValue({ text: 'hello', tokenUsage: undefined, servedModel: 'gemini-3.5-flash-lite' });
    const res = mockRes();
    await asUser('user-1', () => handlerFor('POST', '/api/ai/generate')(mockReq(), res, { prompt: 'hi', model: 'gemini-4-hydrogen' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).servedModel).toBe('gemini-3.5-flash-lite'); // unchanged
    const calls = substituted(spy);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toMatchObject({ requested_model: 'gemini-4-hydrogen', served_model: 'gemini-3.5-flash-lite', reason: 'served-model-differs', tier_level: 'byok' });
    spy.mockRestore();
  });

  it('served model equals the requested one, or none is reported: no substitution WARN', async () => {
    const spy = vi.spyOn(log.api, 'warn').mockImplementation(() => {});
    for (const served of ['gemini-2.5-flash', undefined]) {
      generateTextByUsage.mockResolvedValue({ text: 'hello', tokenUsage: undefined, servedModel: served });
      await asUser('user-1', () => handlerFor('POST', '/api/ai/generate')(mockReq(), mockRes(), { prompt: 'hi', model: 'gemini-2.5-flash' }));
    }
    expect(substituted(spy)).toHaveLength(0);
    spy.mockRestore();
  });
});
