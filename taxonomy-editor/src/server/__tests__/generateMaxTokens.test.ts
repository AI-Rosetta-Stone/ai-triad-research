// @vitest-environment node
//
// t/1906: POST /api/ai/generate takes an optional maxTokens (an untrusted input that scales spend) and answers the normalised
// stopReason next to servedModel. A positive integer passes; above the ceiling it is clamped (WARN); anything else is ignored (WARN).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';

const S = vi.hoisted(() => ({ warn: undefined as unknown, byUsage: undefined as unknown, cap: 65_536 }));
const BYOK = { level: 'byok', allowedBackends: ['gemini'], pinnedModel: undefined, limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false };

vi.mock('../routes/dailyTokenGate.js', () => ({
  reserveDailyTokens: vi.fn(async () => ({ ok: true, hold: { id: 'h', docName: 'd', keyTag: 't', reserved: 0, limit: 0, inMemory: false } })),
  refuseDailyReserve: vi.fn(), settleDailyTokens: vi.fn(async () => undefined), assumedOutputCapTokens: () => S.cap,
  estimateUsage: () => ({ inputTokens: 1, outputTokens: 1 }), getDailyTokenBudget: vi.fn(), bookDailyTokens: vi.fn(),
  reservePaidFallback: vi.fn(async () => ({ proceed: true, hold: null })), estimateCallTokens: () => 2_000,
  dailyTokenBudgetHealth: () => ({ store: 'unused', durable: false }),
}));
vi.mock('../ai/proxyTiers.js', () => ({ resolveTier: () => BYOK, isBackendAllowed: () => true, parseFreeTierKeys: () => [], freeTierKeyCount: () => 0, byokGeminiFallbackApplies: () => false }));
S.byUsage = vi.fn();
vi.mock('../ai/aiBackends.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/aiBackends.js')>()),
  resolveBackend: () => 'gemini', generateTextByUsage: (...a: unknown[]) => (S.byUsage as any)(...a),
  is429Error: () => false, isContextTooLongError: () => false, retryAfterMs: () => 0,
}));
vi.mock('../config.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../config.js')>()), hasApiKey: async () => true, getPaidGeminiFallbackKey: async () => null }));
vi.mock('../storage/allowlistStore.js', () => ({ isAllowlisted: () => false }));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: () => ({ allowed: true }), checkRequestRate: () => ({ allowed: true }), checkTokenLimit: () => ({ allowed: true }),
  recordTokenUsage: () => null, nextDailyResetUtc: () => '2026-12-11T00:00:00Z',
}));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.5-flash' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => {} }) }));
S.warn = vi.fn();
vi.mock('../logger.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../logger.js')>();
  const server = Object.create(orig.log.server); server.warn = (...a: unknown[]) => (S.warn as any)(...a);
  return { ...orig, log: { ...orig.log, server } };
});

import { runWithUser, type UserContext } from '../security/userContext.js';
import { createRouter } from '../httpKit.js';
import { registerAiRoutes, clampGenerateMaxTokens, GENERATE_MAX_TOKENS_CEILING } from '../routes/ai.js';

function mockRes() {
  const r = {
    statusCode: 0, body: '', headers: {} as Record<string, string>, writableEnded: false,
    writeHead(code: number, h?: Record<string, string>) { r.statusCode = code; if (h) Object.assign(r.headers, h); return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; },
    write() { return true; }, on() { return r; },
  };
  return r;
}
async function call(body: Record<string, unknown>) {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => unknown }> = [];
  registerAiRoutes(createRouter(routes as never) as never, { emitToUser: () => {} } as never);
  const h = routes.find(r => r.method === 'POST' && r.path === '/api/ai/generate')!.handler;
  const res = mockRes();
  const c: UserContext = { principalName: 'user-1', idp: 'aad', storageUserId: 'user-1', isAnonymous: false };
  const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' }, on: () => {} } as unknown as http.IncomingMessage;
  await runWithUser(c, () => h(req, res, body));
  return res;
}
const overrides = () => (S.byUsage as any).mock.calls[0][2] as Record<string, unknown>;
const warns = () => (S.warn as any).mock.calls.filter((c: unknown[]) => /maxTokens/.test(String(c[1])));

beforeEach(() => {
  (S.warn as any).mockClear(); S.cap = 65_536;
  (S.byUsage as any).mockReset().mockResolvedValue({ text: 'hi', tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, servedModel: 'gemini-2.5-flash', stopReason: 'max_tokens' });
});

describe('t/1906: clampGenerateMaxTokens', () => {
  it('passes a positive integer up to the ceiling unchanged, with no WARN', () => {
    expect(clampGenerateMaxTokens(1)).toBe(1);
    expect(clampGenerateMaxTokens(24_576)).toBe(24_576);
    expect(clampGenerateMaxTokens(GENERATE_MAX_TOKENS_CEILING)).toBe(GENERATE_MAX_TOKENS_CEILING);
    expect(warns()).toEqual([]);
  });
  it('treats an absent value as absent, with no WARN', () => {
    expect(clampGenerateMaxTokens(undefined)).toBeUndefined();
    expect(warns()).toEqual([]);
  });
  it('clamps a value above the ceiling to it, with a WARN', () => {
    expect(clampGenerateMaxTokens(GENERATE_MAX_TOKENS_CEILING + 1)).toBe(GENERATE_MAX_TOKENS_CEILING);
    expect(clampGenerateMaxTokens(1e9)).toBe(GENERATE_MAX_TOKENS_CEILING);
    expect(warns()).toHaveLength(2);
  });
  it.each([0, -5, 1.5, NaN, Infinity, '100', null, true, {}, []])('ignores %j with a WARN', (bad) => {
    expect(clampGenerateMaxTokens(bad)).toBeUndefined();
    expect(warns()).toHaveLength(1);
  });
  it('with the configured daily output cap below 32,000, the request is clamped to that cap, with a WARN', () => {
    S.cap = 4_096;
    expect(clampGenerateMaxTokens(20_000)).toBe(4_096);
    expect(warns()).toHaveLength(1);
    expect(clampGenerateMaxTokens(4_096)).toBe(4_096);
    expect(clampGenerateMaxTokens(100)).toBe(100);
    expect(warns()).toHaveLength(1);
  });
  it('with the configured cap above 32,000, 32,000 is still the ceiling', () => {
    S.cap = 100_000;
    expect(clampGenerateMaxTokens(50_000)).toBe(32_000);
  });
  it('the ceiling is 32,000, the desktop handler\'s', () => { expect(GENERATE_MAX_TOKENS_CEILING).toBe(32_000); });
});

describe('t/1906: POST /api/ai/generate', () => {
  it('hands a valid maxTokens to the provider as a usage override, and answers stopReason with servedModel', async () => {
    const res = await call({ prompt: 'p', maxTokens: 24_576 });
    expect(overrides().maxTokens).toBe(24_576);
    expect(JSON.parse(res.body)).toMatchObject({ text: 'hi', servedModel: 'gemini-2.5-flash', stopReason: 'max_tokens' });
  });
  it('a request above the configured daily output cap reaches the provider clamped to that cap', async () => {
    S.cap = 4_096;
    await call({ prompt: 'p', maxTokens: 20_000 });
    expect(overrides().maxTokens).toBe(4_096);
  });
  it('clamps an oversized maxTokens before the provider sees it', async () => {
    await call({ prompt: 'p', maxTokens: 10_000_000 });
    expect(overrides().maxTokens).toBe(GENERATE_MAX_TOKENS_CEILING);
    expect(warns()).toHaveLength(1);
  });
  it('drops an invalid maxTokens (the provider default applies) and still answers the call', async () => {
    const res = await call({ prompt: 'p', maxTokens: -1 });
    expect(res.statusCode).toBe(200);
    expect('maxTokens' in overrides()).toBe(false);
    expect(warns()).toHaveLength(1);
  });
  it('sends no maxTokens when the caller gave none', async () => {
    await call({ prompt: 'p' });
    expect('maxTokens' in overrides()).toBe(false);
    expect(warns()).toEqual([]);
  });
  it('omits stopReason from the answer when the provider reported none', async () => {
    (S.byUsage as any).mockResolvedValue({ text: 'hi', servedModel: 'gemini-2.5-flash' });
    const res = await call({ prompt: 'p' });
    expect('stopReason' in JSON.parse(res.body)).toBe(false);
  });
});
