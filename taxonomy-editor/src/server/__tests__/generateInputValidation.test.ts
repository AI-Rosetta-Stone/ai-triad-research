// @vitest-environment node
//
// t/1631 — POST /api/ai/generate rejects a missing, non-string or blank prompt with 400 INVALID_GENERATE_INPUT BEFORE any access check,
// key choice, reservation or provider call (found in t/1630: an empty request reached the provider and spent the free pool for anonymous callers).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';

const h = vi.hoisted(() => ({
  tier: null as unknown,
  backend: 'gemini' as string,
  isAllowlisted: false,
  paidKey: null as string | null,
  hasConfiguredKey: false,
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
  resolveTier: () => h.tier,
  isBackendAllowed: () => true,
  parseFreeTierKeys: () => [],
  byokGeminiFallbackApplies: () => false,
}));
const generateTextByUsage = vi.fn().mockResolvedValue({ text: 'ok', tokenUsage: undefined, servedModel: 'gemini-3.5-flash-lite' });
vi.mock('../ai/aiBackends.js', () => ({
  resolveBackend: () => h.backend,
  generateTextByUsage: (...a: unknown[]) => generateTextByUsage(...a),
  generateTextWithSearchByUsage: vi.fn(),
  is429Error: () => false,
  isContextTooLongError: () => false,
  retryAfterMs: () => 0,
}));
vi.mock('../config.js', () => ({
  hasApiKey: async () => h.hasConfiguredKey,
  getPaidGeminiFallbackKey: async () => h.paidKey,
}));
vi.mock('../storage/allowlistStore.js', () => ({
  isAllowlisted: () => h.isAllowlisted,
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

import { reserveDailyTokens } from '../routes/dailyTokenGate.js';
import { runWithUser, type UserContext } from '../security/userContext.js';
import { log } from '../logger.js';
import { createRouter } from '../httpKit.js';
import { registerAiRoutes } from '../routes/ai.js';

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


describe('t/1631 — POST /api/ai/generate input validation', () => {
  beforeEach(() => {
    h.tier = BYOK; h.backend = 'gemini'; h.isAllowlisted = false; h.paidKey = null; h.hasConfiguredKey = true;
    generateTextByUsage.mockClear();
    vi.mocked(reserveDailyTokens).mockClear();
  });

  const post = async (payload: unknown) => {
    const res = mockRes();
    await asUser('member-1', () => handlerFor('POST', '/api/ai/generate')(mockReq(), res, payload));
    return res;
  };

  it.each([
    ['an empty object', {}],
    ['a missing prompt', { model: 'gemini-2.5-flash' }],
    ['a null prompt', { prompt: null }],
    ['a number prompt', { prompt: 42 }],
    ['an object prompt', { prompt: { text: 'hi' } }],
    ['an array prompt', { prompt: ['hi'] }],
    ['an empty prompt', { prompt: '' }],
    ['a blank prompt', { prompt: '   \n\t ' }],
    ['malformed JSON that arrives as a raw string', '{"prompt": "hi"'],
    ['a null body', null],
  ])('400 INVALID_GENERATE_INPUT for %s, and neither the reservation nor the provider is reached', async (_label, payload) => {
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('INVALID_GENERATE_INPUT');
    expect(reserveDailyTokens).not.toHaveBeenCalled();
    expect(generateTextByUsage).not.toHaveBeenCalled();
  });

  it('a valid prompt is unaffected: it passes the check and reaches the provider', async () => {
    const res = await post({ prompt: 'hi', model: 'gemini-2.5-flash' });
    expect(res.statusCode).toBe(200);
    expect(generateTextByUsage).toHaveBeenCalledTimes(1);
  });

  it('a prompt of one non-space character is valid (the check is blank, not a length floor)', async () => {
    const res = await post({ prompt: 'x', model: 'gemini-2.5-flash' });
    expect(res.statusCode).toBe(200);
  });
});
