// @vitest-environment node
//
// t/1877: POST /api/ai/search, characterised BEFORE its handler was refactored to CC <= 10: the success path, the backend gate,
// and the three failure arms (context too long, upstream 429, anything else): the HTTP answer, the flight-recorder record and the
// Pino line. The same file passes on the original handler and on the refactored one.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';

const state = vi.hoisted(() => ({ allowed: true }));
const records: Array<Record<string, any>> = [];

const BYOK = { level: 'byok', allowedBackends: ['gemini', 'claude'], pinnedModel: undefined, limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false };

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
  isBackendAllowed: () => state.allowed,
  parseFreeTierKeys: () => [],
  byokGeminiFallbackApplies: () => false,
}));
const generateTextWithSearchByUsage = vi.fn();
vi.mock('../ai/aiBackends.js', () => ({
  resolveBackend: () => 'gemini',
  generateTextByUsage: vi.fn(),
  generateTextWithSearchByUsage: (...a: unknown[]) => generateTextWithSearchByUsage(...a),
  is429Error: (e: unknown) => (e as { kind?: string })?.kind === '429',
  isContextTooLongError: (e: unknown) => (e as { kind?: string })?.kind === 'ctx',
  retryAfterMs: () => 4200,
}));
vi.mock('../config.js', () => ({ hasApiKey: async () => true, getPaidGeminiFallbackKey: async () => null, getApiKey: async () => 'test-key' }));
vi.mock('../storage/allowlistStore.js', () => ({ isAllowlisted: () => false }));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: () => ({ allowed: true }), checkRequestRate: () => ({ allowed: true }), checkTokenLimit: () => ({ allowed: true }),
  recordTokenUsage: () => null, nextDailyResetUtc: () => '',
}));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.5-flash' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, any>) => { records.push(r); } }) }));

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

const failure = (kind: string, message = 'boom') => Object.assign(new Error(message), { kind });
const searchRecords = () => records.filter((r) => r.component === 'ai-search');
async function call(body: unknown) {
  const res = mockRes();
  await asUser('user-1', () => handlerFor('POST', '/api/ai/search')(mockReq(), res, body));
  return res;
}

describe('t/1877: POST /api/ai/search', () => {
  beforeEach(() => { generateTextWithSearchByUsage.mockReset(); records.length = 0; state.allowed = true; vi.restoreAllMocks(); });

  it('a success answers 200 with the provider result and calls the search usage with the model override', async () => {
    generateTextWithSearchByUsage.mockResolvedValue({ text: 'found', citations: [] });
    const res = await call({ prompt: 'q', model: 'gemini-2.5-flash' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ text: 'found', citations: [] });
    expect(generateTextWithSearchByUsage).toHaveBeenCalledWith('server.search', { prompt: 'q' }, { model: 'gemini-2.5-flash' });
    expect(searchRecords()).toHaveLength(0);
  });

  it('a backend the tier does not allow is refused before the provider is called', async () => {
    state.allowed = false;
    const res = await call({ prompt: 'q', model: 'gemini-2.5-flash' });
    expect(res.statusCode).toBe(403);
    expect(generateTextWithSearchByUsage).not.toHaveBeenCalled();
  });

  it('a context-too-long error: 400 context_too_long, a WARN record with source context_overflow, one WARN line', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(log.server, 'error').mockImplementation(() => {});
    generateTextWithSearchByUsage.mockRejectedValue(failure('ctx'));
    const res = await call({ prompt: 'twelve chars', model: 'gemini-2.5-flash' });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe('context_too_long');
    const [rec] = searchRecords();
    expect(rec).toMatchObject({ type: 'ai.error', component: 'ai-search', level: 'warn', message: 'AI search failed: Error: boom' });
    expect(rec.error).toMatchObject({ name: 'Error', message: 'Error: boom' });
    expect(rec.data).toEqual({ model: 'gemini-2.5-flash', promptLength: 12, source: 'context_overflow' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ component: 'ai-search', model: 'gemini-2.5-flash' }, 'AI search input exceeds model context window');
    expect(error).not.toHaveBeenCalled();
  });

  it('an upstream 429: 429 with Retry-After, a WARN record with the rate-limit details, one WARN line', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(log.server, 'error').mockImplementation(() => {});
    generateTextWithSearchByUsage.mockRejectedValue(failure('429'));
    const res = await call({ prompt: 'q' });
    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('5');
    const [rec] = searchRecords();
    expect(rec.level).toBe('warn');
    expect(rec.data).toEqual({ model: 'default', promptLength: 1, source: 'upstream', rate_limit_source: 'api_key_exhausted', retryAfterMs: 4200 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ component: 'ai-search', model: 'default', retryAfterMs: 4200 }, 'AI search upstream rate-limited — returning 429');
    expect(error).not.toHaveBeenCalled();
  });

  it('any other failure: 500, an ERROR record with source error and no rate-limit keys, one ERROR line carrying the error', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(log.server, 'error').mockImplementation(() => {});
    const err = failure('other', 'kaput');
    generateTextWithSearchByUsage.mockRejectedValue(err);
    const res = await call({ prompt: 'q', model: 'gemini-2.5-flash' });
    expect(res.statusCode).toBe(500);
    const [rec] = searchRecords();
    expect(rec).toMatchObject({ level: 'error', message: 'AI search failed: Error: kaput' });
    expect(rec.data).toEqual({ model: 'gemini-2.5-flash', promptLength: 1, source: 'error' });
    // the shared error() helper also logs the 500, so count the route's own line by its message
    expect(error.mock.calls.filter((c) => c[1] === 'AI search failed')).toHaveLength(1);
    expect(error).toHaveBeenCalledWith({ component: 'ai-search', model: 'gemini-2.5-flash', err }, 'AI search failed');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('t/1877 (gate, range d and e): the /api/ai/search failure lines without a model, and a thrown non-Error', () => {
  beforeEach(() => { generateTextWithSearchByUsage.mockReset(); records.length = 0; state.allowed = true; vi.restoreAllMocks(); });

  it('an unexpected failure with no model names "default" on the ERROR line and in the record', async () => {
    vi.spyOn(log.server, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(log.server, 'error').mockImplementation(() => {});
    const err = failure('other', 'kaput');
    generateTextWithSearchByUsage.mockRejectedValue(err);
    await call({ prompt: 'q' });
    expect(error).toHaveBeenCalledWith({ component: 'ai-search', model: 'default', err }, 'AI search failed');
    expect(searchRecords()[0].data).toMatchObject({ model: 'default', source: 'error' });
  });

  it('a context-too-long failure with no model names "default" on its WARN line', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => {});
    vi.spyOn(log.server, 'error').mockImplementation(() => {});
    generateTextWithSearchByUsage.mockRejectedValue(failure('ctx'));
    await call({ prompt: 'q' });
    expect(warn).toHaveBeenCalledWith({ component: 'ai-search', model: 'default' }, 'AI search input exceeds model context window');
  });

  it('a thrown string (no name) is recorded with the error name "Error", a 500 and its text', async () => {
    vi.spyOn(log.server, 'warn').mockImplementation(() => {});
    vi.spyOn(log.server, 'error').mockImplementation(() => {});
    generateTextWithSearchByUsage.mockRejectedValue('plain string failure');
    const res = await call({ prompt: 'q' });
    expect(res.statusCode).toBe(500);
    const [rec] = searchRecords();
    expect(rec.error).toMatchObject({ name: 'Error', message: 'plain string failure' });
    expect(rec.message).toBe('AI search failed: plain string failure');
  });
});
