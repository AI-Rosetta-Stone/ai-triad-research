// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1124 (pilot, packet 4267c6011d16): characterization of the POST /api/nli/classify handler in routes/ai.ts on the ORIGINAL
// code, before the refactor. freePoolGeoRouteIntegration.test.ts pins the geo-refusal and stored-key wiring; this file pins the
// rest: the embed rate gate, the key precedence (request key, stored key, free pool, none), what classifyNli is handed, the
// response, the failure record and the endpoint timeout label. The mock harness is that file's, with a capturing recorder and
// controllable rate limiter, tier and free-tier switch.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const getFreePoolKeys = vi.fn();
const classifyNli = vi.fn();
const generateTextByUsage = vi.fn();

vi.mock('../ai/freePoolKeyAccess.js', () => ({ getFreePoolKeys: (...a: unknown[]) => getFreePoolKeys(...a) }));

const records: Array<Record<string, unknown>> = [];
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }) }));

vi.mock('../security/accessControl.js', () => ({
  callerTierIdentity: vi.fn(() => ({ principalName: 'testuser', idp: 'aad' })),
  missingApiKeyError: vi.fn(() => null),
  expiredAuthCookies: vi.fn(() => []),
  clientSafeMessage: (msg: string) => msg,
}));

vi.mock('../security/userContext.js', () => ({
  getCurrentUser: vi.fn(() => ({ principalName: 'testuser', idp: 'aad' })),
  getCurrentUserId: vi.fn(() => 'testuser'),
  getStorageUserId: vi.fn(() => 'testuser'),
  getStableId: vi.fn(() => undefined), // t/4328: isAdmin() reads the stableId; testuser is not an admin
  isHostedAnonymousRequest: vi.fn(() => false), // t/723: signed-in caller, the anonymous debate limits don't apply
  isAuthDisabledMode: () => false, // t/746: the daily token gate asks whether this is single-operator local mode
}));

vi.mock('../logger.js', () => ({
  log: {
    api: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    fr: { info: vi.fn(), warn: vi.fn() },
  },
  getRequestContext: vi.fn(() => ({})),
  getRequestId: vi.fn(() => 'req-test'),
  LOG_MAX_LINE_BYTES: 65536,
}));

vi.mock('../../../../lib/ai-client/index.js', () => ({
  DEFAULT_MODEL: 'test-model',
  generateViaGeminiStream: vi.fn(),
}));

const rateCalls: unknown[][] = [];
const getStoredUserKeysBeforeFreePool = vi.fn(async (): Promise<string[]> => []);
vi.mock('../config.js', () => ({
  getStoredUserKeysBeforeFreePool: (...a: unknown[]) => getStoredUserKeysBeforeFreePool(...(a as [])),
  hasApiKey: vi.fn(() => false),
  getPaidGeminiFallbackKey: vi.fn(() => null),
  getApiKeys: vi.fn(() => ({})),
  getDataRoot: () => '/fake/data',
  getStateRoot: () => '/fake/state',
  getProjectRoot: () => '/fake/project',
  STORAGE_MODE: 'local',
}));

const FREE_TIER = {
  level: 'free', allowedBackends: ['gemini'], pinnedModel: 'gemini-2.5-flash',
  limits: { requestsPerMinute: 30, tokensPerDay: 100_000 }, serverProvidedKey: true,
};
// t/945: a BYOK tier with no Gemini key, so the fallback branch applies (serverProvidedKey:
// false distinguishes it from FREE_TIER — it must NOT take the free-tier branch).
const BYOK_TIER = {
  level: 'byok', allowedBackends: ['gemini'], pinnedModel: undefined,
  limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false,
};

const h = vi.hoisted(() => ({ tier: null as unknown, byokFallbackApplies: false, freeEnabled: true, rate: { allowed: true } as Record<string, unknown> }));

vi.mock('../ai/proxyTiers.js', () => ({
  resolveTier: vi.fn(() => h.tier),
  isBackendAllowed: vi.fn(() => true),
  // Like the real predicate, a key already in hand means no fallback (t/204's request-key case).
  byokGeminiFallbackApplies: vi.fn((_level: string, _backend: string, key: unknown) => h.byokFallbackApplies && !key),
  freeTierEnabled: vi.fn(() => h.freeEnabled),
  freeTierKeyCount: vi.fn(() => 1),
  LOCAL_EMBED_RPM_PER_IP: 120,
  LOCAL_EMBED_RPM_PER_USER: 60,
}));

vi.mock('../security/rateLimiter.js', () => ({
  checkRate: (...a: unknown[]) => { rateCalls.push(a); return h.rate; },
  checkRequestRate: vi.fn(() => ({ allowed: true })),
  checkTokenLimit: vi.fn(() => ({ allowed: true })),
  recordTokenUsage: vi.fn(() => null),
  nextDailyResetUtc: vi.fn(() => '2026-01-01'),
}));

vi.mock('../ai/aiBackends.js', () => ({
  resolveBackend: vi.fn(() => 'gemini'),
  getResolvedApiModelId: (m: string) => m, // t/491: the chat route reads this
  generateText: vi.fn(),
  generateTextByUsage: (...a: unknown[]) => generateTextByUsage(...a),
  generateTextWithSearchByUsage: vi.fn(),
  classifyNli: (...a: unknown[]) => classifyNli(...a),
  computeQueryEmbedding: vi.fn(),
  computeEmbeddings: vi.fn(),
  updateNodeEmbeddings: vi.fn(),
  getEmbeddingsCacheStatus: vi.fn(() => ({ present: true, nodeCount: 0 })),
  setDebateTemperature: vi.fn(),
  resolveEmbeddingsChunked: vi.fn(),
  isContextTooLongError: () => false,
  is429Error: () => false,
  retryAfterMs: () => 0,
  computeAvailableBackends: vi.fn(),
  EMBEDDING_COMPUTE_CHUNK: 128,
  EMBEDDINGS_REQUEST_TIMEOUT_MS: 45_000,
}));

vi.mock('./generationContext.js', () => ({
  resolveGenerationContext: vi.fn(() => ({
    tier: h.tier, isFree: (h.tier as { level: string } | null)?.level === 'free',
    limitKey: 'free:1.2.3.4', effectiveModel: 'gemini-2.5-flash', backend: 'gemini',
  })),
  enforceBackendAllowed: vi.fn(() => false),
  enforceAnonDebateGate: vi.fn(() => false),
}));

vi.mock('../embeddingsLoad.js', () => ({
  evaluateEmbeddingLoadShed: vi.fn(() => ({ shed: false })),
  embeddingLoadSnapshot: vi.fn(() => ({})),
  beginEmbeddingCompute: vi.fn(),
  endEmbeddingCompute: vi.fn(),
  isEmbeddingModelWarm: vi.fn(() => false),
  markEmbeddingModelWarm: vi.fn(),
}));

vi.mock('../storage/fileIO.js', () => ({
  loadDictionary: vi.fn(),
  loadAIModels: vi.fn(() => ({ backends: [], models: [] })),
  getTaxonomyDir: () => '/fake/taxonomy',
  resolveDataPath: () => '/fake/taxonomy',
  buildNodeSourceIndex: vi.fn(),
  isSafeId: vi.fn(() => true),
}));

vi.mock('../storage/allowlistStore.js', () => ({
  isAllowlisted: vi.fn(() => false),
}));

import { registerAiRoutes } from '../routes/ai.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
function makeRouter() {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, hh: Handler) => { handlers[`${m} ${p}`] = hh; };
  return { router: { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') }, handlers };
}
function fakeReq(): IncomingMessage {
  return { headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn() } as unknown as IncomingMessage;
}
function fakeRes() {
  const res: Record<string, unknown> = {
    writableEnded: false, headersSent: false, _statusCode: 200, _body: undefined as unknown,
    writeHead: vi.fn((code: number) => { res._statusCode = code; res.headersSent = true; }),
    end: vi.fn((b?: string) => { res._body = b !== undefined ? JSON.parse(b) : undefined; res.writableEnded = true; }),
    setHeader: vi.fn(), write: vi.fn(() => true), on: vi.fn(),
  };
  return res as unknown as ServerResponse & { _body: Record<string, unknown>; _statusCode: number };
}
const PAIRS = [{ text_a: 'a', text_b: 'b' }];
function nli(body: Record<string, unknown> = { pairs: PAIRS }) {
  const { router, handlers } = makeRouter();
  registerAiRoutes(router as never, {} as never);
  const res = fakeRes();
  return { res, done: Promise.resolve(handlers['POST /api/nli/classify'](fakeReq(), res, body)) };
}

describe('POST /api/nli/classify characterization (t/1124)', () => {
  beforeEach(() => {
    h.tier = FREE_TIER; h.byokFallbackApplies = false; h.freeEnabled = true; h.rate = { allowed: true };
    records.length = 0; rateCalls.length = 0;
    getFreePoolKeys.mockReset().mockResolvedValue({ ok: true, keys: ['pool-key'] });
    getStoredUserKeysBeforeFreePool.mockReset().mockResolvedValue([]);
    classifyNli.mockReset().mockResolvedValue(['r1']);
  });

  it('a free caller is rate-gated on embed:<ip> at the per-IP limit over 60 s', async () => {
    const { done } = nli(); await done;
    expect(rateCalls).toEqual([['embed:203.0.113.9', 120, 60000]]);
  });

  it('a non-free caller is gated per user on embed:user:<idp>:<principal> at the per-user limit', async () => {
    h.tier = BYOK_TIER;
    const { done } = nli(); await done;
    expect(rateCalls).toEqual([['embed:user:aad:testuser', 60, 60000]]);
  });

  it('a blocked gate answers 429 with the embed limit body and touches nothing else', async () => {
    h.rate = { allowed: false, retryAfterMs: 4321, limit: 120, current: 121 };
    const { res, done } = nli(); await done;
    expect(res._statusCode).toBe(429);
    expect(res._body).toEqual({ error: 'Rate limit exceeded', limitType: 'embed_requests_per_minute', rate_limit_source: 'per_ip_rpm', rate_limit_type: 'local_compute', retryAfterMs: 4321, limit: 120, current: 121 });
    expect(getStoredUserKeysBeforeFreePool).not.toHaveBeenCalled();
    expect(getFreePoolKeys).not.toHaveBeenCalled();
    expect(classifyNli).not.toHaveBeenCalled();
  });

  it('a blocked per-user gate reports per_user_rpm', async () => {
    h.tier = BYOK_TIER; h.rate = { allowed: false, retryAfterMs: 1, limit: 60, current: 61 };
    const { res, done } = nli(); await done;
    expect(res._body).toMatchObject({ rate_limit_source: 'per_user_rpm' });
  });

  it('a request (BYOK) key is used alone: no stored-key lookup, no free pool', async () => {
    const { res, done } = nli({ pairs: PAIRS, apiKey: 'byok' }); await done;
    expect(classifyNli).toHaveBeenCalledWith(PAIRS, ['byok']);
    expect(getStoredUserKeysBeforeFreePool).not.toHaveBeenCalled();
    expect(getFreePoolKeys).not.toHaveBeenCalled();
    expect(res._body).toEqual({ results: ['r1'] });
    expect(res._statusCode).toBe(200);
  });

  it('the stored key lookup is for the gemini backend', async () => {
    getStoredUserKeysBeforeFreePool.mockResolvedValue(['stored']);
    const { done } = nli(); await done;
    expect(getStoredUserKeysBeforeFreePool).toHaveBeenCalledWith('gemini');
    expect(classifyNli).toHaveBeenCalledWith(PAIRS, ['stored']);
  });

  it('with no stored key and the free tier on, the free pool keys are used', async () => {
    const { res, done } = nli(); await done;
    expect(getFreePoolKeys).toHaveBeenCalledTimes(1);
    expect(classifyNli).toHaveBeenCalledWith(PAIRS, ['pool-key']);
    expect(res._body).toEqual({ results: ['r1'] });
  });

  it('with no stored key and the free tier off, classifyNli gets no keys and the pool is not consulted', async () => {
    h.freeEnabled = false;
    const { done } = nli(); await done;
    expect(getFreePoolKeys).not.toHaveBeenCalled();
    expect(classifyNli).toHaveBeenCalledWith(PAIRS, undefined);
  });

  it('a pool that returns no keys is passed on as undefined, not an empty list', async () => {
    getFreePoolKeys.mockResolvedValue({ ok: true, keys: [] });
    const { done } = nli(); await done;
    expect(classifyNli).toHaveBeenCalledWith(PAIRS, undefined);
  });

  it('a pool refusal stops the request: nothing classified and no result written by the route', async () => {
    getFreePoolKeys.mockResolvedValue({ ok: false });
    const { res, done } = nli(); await done;
    expect(classifyNli).not.toHaveBeenCalled();
    expect(res._body).toBeUndefined();
  });

  it('a classifyNli failure records one error and answers 500', async () => {
    classifyNli.mockRejectedValue(new Error('nli exploded'));
    const { res, done } = nli(); await done;
    expect(res._statusCode).toBe(500);
    const rec = records.find(r => r.message === 'Failed to classify NLI pairs') as { type: string; component: string; level: string; error: { name: string; message: string; stack: unknown } };
    expect(rec).toMatchObject({ type: 'system.error', component: 'server', level: 'error', error: { name: 'Error' } });
    expect(rec.error.message).toContain('nli exploded');
    expect(typeof rec.error.stack).toBe('string');
  });

  it('a success records nothing', async () => {
    const { done } = nli(); await done;
    expect(records).toEqual([]);
  });

  it('the endpoint timeout guard is 35 s and labelled nli-classify', async () => {
    vi.useFakeTimers();
    try {
      classifyNli.mockReturnValue(new Promise(() => {}));
      const { res } = nli();
      await vi.advanceTimersByTimeAsync(34_999);
      expect(res._statusCode).toBe(200);
      await vi.advanceTimersByTimeAsync(2);
      expect(res._statusCode).toBe(504);
      expect(JSON.stringify(res._body)).toContain('nli-classify timed out after 35s');
    } finally { vi.useRealTimers(); }
  });
});
