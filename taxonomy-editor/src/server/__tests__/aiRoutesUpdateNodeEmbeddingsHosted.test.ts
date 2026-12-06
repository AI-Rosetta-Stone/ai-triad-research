// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1456: POST /api/embeddings/update-nodes. On hosted (STORAGE_MODE=github-api) embeddings.json cannot be written, so the
// route skips with a WARN and a 200; in filesystem mode it calls updateNodeEmbeddings as before (and a throw is still a 500).
// Mock harness: aiRoutesNliClassify.test.ts's.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const getFreePoolKeys = vi.fn();
const classifyNli = vi.fn();
const updateNodeEmbeddings = vi.fn();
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
  get STORAGE_MODE() { return h.mode; },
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

const h = vi.hoisted(() => ({ mode: 'filesystem' as string, tier: null as unknown, byokFallbackApplies: false, freeEnabled: true, rate: { allowed: true } as Record<string, unknown> }));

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
  updateNodeEmbeddings: (...a: unknown[]) => updateNodeEmbeddings(...a),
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
const NODES = [{ id: 'acc-beliefs-001', text: 'A description.', pov: 'accelerationist' }];
function update(body: Record<string, unknown> = { nodes: NODES }) {
  const { router, handlers } = makeRouter();
  registerAiRoutes(router as never, {} as never);
  const res = fakeRes();
  return { res, done: Promise.resolve(handlers['POST /api/embeddings/update-nodes'](fakeReq(), res, body)) };
}

describe('POST /api/embeddings/update-nodes (t/1456)', () => {
  beforeEach(() => { h.mode = 'filesystem'; records.length = 0; updateNodeEmbeddings.mockReset().mockResolvedValue(undefined); });

  it('hosted (github-api): 200 { ok, skipped, reason }, nothing is encoded or written, and a warn is recorded', async () => {
    h.mode = 'github-api';
    const { res, done } = update(); await done;
    expect(res._statusCode).toBe(200);
    expect(res._body).toEqual({ ok: true, skipped: true, reason: 'hosted-read-only' });
    expect(updateNodeEmbeddings).not.toHaveBeenCalled();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ type: 'system.error', level: 'warn', component: 'server' });
  });

  it('filesystem mode: updateNodeEmbeddings is called with the nodes and the answer is { ok: true }', async () => {
    const { res, done } = update(); await done;
    expect(res._statusCode).toBe(200);
    expect(res._body).toEqual({ ok: true });
    expect(updateNodeEmbeddings).toHaveBeenCalledWith(NODES);
  });

  it('filesystem mode: a failed write is still a 500 with an error record', async () => {
    updateNodeEmbeddings.mockRejectedValue(new Error('EROFS'));
    const { res, done } = update(); await done;
    expect(res._statusCode).toBe(500);
    expect(records.at(-1)).toMatchObject({ level: 'error', message: 'Failed to update node embeddings' });
  });
});
