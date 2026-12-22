// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1877 — POST /api/embeddings/compute, characterised BEFORE its handler was refactored to CC <= 10: the batch refusals (413, 400),
// the load-shed 503 (block) and the warn-first path, the keyed-miss and large-recompute WARNs, the chunk-timeout 503, the body.
// The same file passes on the original handler and on the refactored one.
//
// Harness: embeddingsLargeRecomputeWarn.test.ts (shared hoisted spies).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

// ── Hoisted shared spies (vi.hoisted → initialized before any vi.mock factory runs, so the
// factories can reference them eagerly, e.g. `record: recordSpy` / `warn: apiWarn`) ──
const { computeEmbeddings, evaluateEmbeddingLoadShed, recordSpy, apiWarn, apiInfo, cacheStatus } = vi.hoisted(() => ({
  computeEmbeddings: vi.fn(),
  apiInfo: vi.fn(),
  cacheStatus: vi.fn(),
  evaluateEmbeddingLoadShed: vi.fn(),
  recordSpy: vi.fn(),
  apiWarn: vi.fn(),
}));

// ── Module mocks (hoisted before import) ──────────────────────────────────────
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: recordSpy }),
}));

const endpointTimeouts = vi.hoisted(() => [] as number[]);
vi.mock('../httpKit.js', async (orig) => {
  const real = await orig<typeof import('../httpKit.js')>();
  return { ...real, withEndpointTimeout: ((res: unknown, ms: number, ...rest: unknown[]) => { endpointTimeouts.push(ms); return (real.withEndpointTimeout as (...a: unknown[]) => unknown)(res, ms, ...rest); }) as typeof real.withEndpointTimeout };
});

vi.mock('../security/accessControl.js', () => ({
  callerTierIdentity: () => ({ principalName: 'testuser', idp: 'aad' }),
  missingApiKeyError: vi.fn(() => null),
  expiredAuthCookies: vi.fn(() => []),
  clientSafeMessage: (msg: string) => msg,
}));

vi.mock('../security/userContext.js', () => ({
  getCurrentUser: vi.fn(() => ({ principalName: 'testuser', idp: 'aad' })),
  getCurrentUserId: vi.fn(() => 'testuser'),
}));

vi.mock('../logger.js', () => ({
  log: {
    api: { info: apiInfo, warn: apiWarn, error: vi.fn(), debug: vi.fn() },
    server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    fr: { info: vi.fn(), warn: vi.fn() },
  },
  getRequestContext: vi.fn(() => ({})),
  getRequestId: vi.fn(() => 'req-test'),
  LOG_MAX_LINE_BYTES: 65536,
}));

vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'test-model' }));

vi.mock('../config.js', () => ({
  hasApiKey: vi.fn(() => false),
  getPaidGeminiFallbackKey: vi.fn(() => null),
  getDataRoot: () => '/fake/data',
  getStateRoot: () => '/fake/state',
  getProjectRoot: () => '/fake/project',
  STORAGE_MODE: 'local',
}));

vi.mock('../ai/proxyTiers.js', () => ({
  resolveTier: vi.fn(() => ({ level: 'platform', limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 } })),
  LOCAL_EMBED_RPM_PER_IP: 120,
  LOCAL_EMBED_RPM_PER_USER: 300,
  getTierKey: vi.fn(() => 'platform'),
}));

vi.mock('../security/rateLimiter.js', () => ({
  checkRate: vi.fn(() => ({ allowed: true })),
  checkRequestRate: vi.fn(() => ({ allowed: true })),
  checkTokenBudget: vi.fn(() => ({ allowed: true })),
  resetRateLimiters: vi.fn(),
}));

vi.mock('../ai/aiBackends.js', () => ({
  computeEmbeddings: (...a: unknown[]) => computeEmbeddings(...a),
  getEmbeddingsCacheStatus: () => cacheStatus(),
  computeQueryEmbedding: vi.fn(),
  generateText: vi.fn(),
  generateTextByUsage: vi.fn(),
  classifyNli: vi.fn(),
  updateNodeEmbeddings: vi.fn(),
  setDebateTemperature: vi.fn(),
  resolveEmbeddingsChunked: vi.fn(),
  EMBEDDING_COMPUTE_CHUNK: 128, // t/4287: routes/ai.ts scales its endpoint timeout by this
  EMBEDDINGS_REQUEST_TIMEOUT_MS: 45_000,
}));

vi.mock('./generationContext.js', () => ({
  resolveGenerationContext: vi.fn(() => ({ model: 'test-model', backend: 'gemini' })),
  enforceBackendAllowed: vi.fn(() => false),
}));

vi.mock('../embeddingsLoad.js', () => ({
  evaluateEmbeddingLoadShed: (...a: unknown[]) => evaluateEmbeddingLoadShed(...a),
  embeddingLoadSnapshot: vi.fn(() => ({
    in_flight_embedding_computes: 0, heap_limit_mb: 512, heap_used_mb: 100, rss_mb: 200, event_loop_delay_max_ms: 0,
  })),
  beginEmbeddingCompute: vi.fn(),
  endEmbeddingCompute: vi.fn(),
  isEmbeddingModelWarm: vi.fn(() => false),
  markEmbeddingModelWarm: vi.fn(),
  decideLoadShed: vi.fn(),
  inFlightEmbeddingComputes: vi.fn(() => 0),
  embeddingLoadShedMode: vi.fn(() => 'warn'),
  readRecentLoopDelayMaxMs: vi.fn(() => 0),
  resetEmbeddingModelWarm: vi.fn(),
}));

vi.mock('../storage/fileIO.js', () => ({
  loadDictionary: vi.fn(),
  getTaxonomyDir: () => '/fake/taxonomy',
  resolveDataPath: () => '/fake/taxonomy',
  buildNodeSourceIndex: vi.fn(),
  isSafeId: vi.fn(() => true),
}));

import { registerAiRoutes } from '../routes/ai.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

// ── Helpers ───────────────────────────────────────────────────────────────────
type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;

function makeRouter() {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
  return { router: { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') }, handlers };
}

function fakeRes() {
  const res: Record<string, unknown> = {
    writableEnded: false, headersSent: false, _statusCode: 200, _headers: {}, _body: undefined,
    writeHead: vi.fn((code: number, headers?: Record<string, string>) => { res._statusCode = code; if (headers) Object.assign(res._headers as object, headers); res.headersSent = true; }),
    end: vi.fn((b?: string) => { res._body = b !== undefined ? JSON.parse(b) : undefined; res.writableEnded = true; }),
    setHeader: vi.fn(),
  };
  return res as unknown as ServerResponse & { _body: Record<string, unknown>; _statusCode: number };
}

const records = (re: RegExp) => recordSpy.mock.calls.map(c => c[0] as { level?: string; message?: string; data?: Record<string, unknown> }).filter(r => re.test(r?.message ?? ''));
const warnLines = (re: RegExp) => apiWarn.mock.calls.filter(c => re.test(String(c[c.length - 1] ?? '')));
const texts = (n: number) => Array.from({ length: n }, (_, i) => `t-${i}`);

describe('t/1877: POST /api/embeddings/compute', () => {
  let compute: Handler;
  beforeEach(() => {
    recordSpy.mockReset(); apiWarn.mockReset(); apiInfo.mockReset(); computeEmbeddings.mockReset();
    cacheStatus.mockReturnValue({ present: true, nodeCount: 4144 });
    evaluateEmbeddingLoadShed.mockReturnValue({ shed: false });
    const { router, handlers } = makeRouter();
    registerAiRoutes(router as never, { defaultTopicId: 'ai-triad', topic: { forRequest: async () => ({ id: 'ai-triad' }) } } as unknown as Parameters<typeof registerAiRoutes>[1]);
    compute = handlers['POST /api/embeddings/compute'];
  });
  const run = async (body: unknown, result = { cacheHits: 0, cacheMisses: 0 }) => {
    computeEmbeddings.mockResolvedValue({ vectors: [[0.1]], ...result });
    const res = fakeRes();
    await compute({} as IncomingMessage, res, body);
    return res as unknown as { _statusCode: number; _headers: Record<string, string>; _body: Record<string, any> };
  };

  it('refuses a batch over 512 with 413 naming the count, accepts exactly 512, and names a non-array', async () => {
    let res = await run({ texts: texts(513) });
    expect(res._statusCode).toBe(413);
    expect(JSON.stringify(res._body)).toContain('Batch too large (513) — max 512 texts per request');
    expect(computeEmbeddings).not.toHaveBeenCalled();
    res = await run({ texts: texts(512) });
    expect(res._statusCode).toBe(200);
    res = await run({ texts: 'x' });
    expect(res._statusCode).toBe(413);
    expect(JSON.stringify(res._body)).toContain('Batch too large (non-array) — max 512 texts per request');
  });

  it('refuses a non-string element with 400 INVALID_EMBEDDING_INPUT naming the index', async () => {
    const res = await run({ texts: ['ok', 7] });
    expect(res._statusCode).toBe(400);
    expect(res._body.code).toBe('INVALID_EMBEDDING_INPUT');
    expect(JSON.stringify(res._body)).toContain('texts[1] must be a string');
    expect(computeEmbeddings).not.toHaveBeenCalled();
  });

  it('a load-shed in block mode answers 503 with Retry-After rounded up, the body, and a WARN; nothing is computed', async () => {
    evaluateEmbeddingLoadShed.mockReturnValue({ shed: true, mode: 'block', reason: 'event_loop_lag', retryAfterMs: 1500 });
    const res = await run({ texts: texts(2) });
    expect(res._statusCode).toBe(503);
    expect(res._headers['Retry-After']).toBe('2');
    expect(res._body).toEqual({ error: 'Embedding service is at capacity; retry shortly.', retryable: true, reason: 'event_loop_lag', retryAfterMs: 1500 });
    expect(computeEmbeddings).not.toHaveBeenCalled();
    expect(warnLines(/load-shed 503/)).toHaveLength(1);
  });

  it('a load-shed in warn mode computes anyway and logs the WOULD-shed WARN', async () => {
    evaluateEmbeddingLoadShed.mockReturnValue({ shed: true, mode: 'warn', reason: 'in_flight', retryAfterMs: 1000 });
    const res = await run({ texts: texts(2) });
    expect(res._statusCode).toBe(200);
    expect(computeEmbeddings).toHaveBeenCalledTimes(1);
    expect(warnLines(/WOULD load-shed/)).toHaveLength(1);
    expect(warnLines(/load-shed 503/)).toHaveLength(0);
  });

  it('the success body carries the vectors, the cache counts and the corpus node count (0 when the cache reports none); the entry log carries the item count', async () => {
    let res = await run({ texts: texts(2) }, { cacheHits: 1, cacheMisses: 1 });
    expect(res._body).toEqual({ vectors: [[0.1]], cacheHits: 1, cacheMisses: 1, corpusNodeCount: 4144 });
    const entry = apiInfo.mock.calls.find(c => c[c.length - 1] === 'embeddings.compute: entry');
    expect(entry?.[0]).toMatchObject({ item_count: 2, request_id: 'req-test' });
    cacheStatus.mockReturnValue(undefined);
    res = await run({ texts: texts(2) });
    expect(res._body.corpusNodeCount).toBe(0);
  });

  it('keyed texts that missed the cache WARN on the recorder and the log; no ids, or no misses, stay silent', async () => {
    await run({ texts: texts(3), ids: ['a', 'b', 'c'] }, { cacheHits: 2, cacheMisses: 1 });
    const recs = records(/cache miss — re-computing 1 of 3 keyed texts \(resolved 2 from cache\)/);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ level: 'warn', data: expect.objectContaining({ cache_hits: 2, cache_misses: 1, item_count: 3 }) });
    expect(warnLines(/cache miss — re-computing/)).toHaveLength(1);
    recordSpy.mockReset(); apiWarn.mockReset();
    await run({ texts: texts(3), ids: ['a', 'b', 'c'] }, { cacheHits: 3, cacheMisses: 0 });
    await run({ texts: texts(3) }, { cacheHits: 0, cacheMisses: 3 });
    expect(records(/cache miss — re-computing/)).toHaveLength(0);
    expect(warnLines(/cache miss — re-computing/)).toHaveLength(0);
  });

  it('the volume WARN needs no cache hit at all: one hit in a large batch is silent; the message names keyed-but-unresolved when ids are given', async () => {
    await run({ texts: texts(100) }, { cacheHits: 1, cacheMisses: 99 });
    expect(records(/large no-cache recompute/)).toHaveLength(0);
    await run({ texts: texts(100), ids: texts(100) }, { cacheHits: 0, cacheMisses: 100 });
    const recs = records(/large no-cache recompute/);
    expect(recs).toHaveLength(1);
    expect(recs[0].message).toContain('keyed but unresolved');
    expect(recs[0].data).toMatchObject({ has_ids: true });
  });

  it('a chunk timeout answers a retryable 503 with Retry-After 5; a bad-input code a 400; anything else a 500; each records the failure', async () => {
    computeEmbeddings.mockRejectedValue(Object.assign(new Error('slow'), { timeout: true }));
    let res = fakeRes(); await compute({} as IncomingMessage, res, { texts: texts(2) });
    expect(res._statusCode).toBe(503);
    expect((res as any)._headers['Retry-After']).toBe('5');
    expect(res._body).toEqual({ error: 'Embedding compute timed out — retry after backoff', retryable: true, retryAfterMs: 5000 });
    computeEmbeddings.mockRejectedValue(Object.assign(new Error('bad text'), { code: 'INVALID_EMBEDDING_INPUT' }));
    res = fakeRes(); await compute({} as IncomingMessage, res, { texts: texts(2) });
    expect(res._statusCode).toBe(400);
    expect(res._body.code).toBe('INVALID_EMBEDDING_INPUT');
    computeEmbeddings.mockRejectedValue(new Error('worker died'));
    res = fakeRes(); await compute({} as IncomingMessage, res, { texts: texts(2) });
    expect(res._statusCode).toBe(500);
    expect(records(/Failed to compute embeddings/)).toHaveLength(3);
  });
});

describe('t/1877 (gate, range d and e): the volume message and the endpoint timeout of POST /api/embeddings/compute', () => {
  let compute: Handler;
  beforeEach(() => {
    recordSpy.mockReset(); apiWarn.mockReset(); apiInfo.mockReset(); computeEmbeddings.mockReset(); endpointTimeouts.length = 0;
    cacheStatus.mockReturnValue({ present: true, nodeCount: 4144 });
    evaluateEmbeddingLoadShed.mockReturnValue({ shed: false });
    const { router, handlers } = makeRouter();
    registerAiRoutes(router as never, { defaultTopicId: 'ai-triad', topic: { forRequest: async () => ({ id: 'ai-triad' }) } } as unknown as Parameters<typeof registerAiRoutes>[1]);
    compute = handlers['POST /api/embeddings/compute'];
  });
  const go = async (body: unknown, result = { cacheHits: 0, cacheMisses: 0 }) => {
    computeEmbeddings.mockResolvedValue({ vectors: [[0.1]], ...result });
    await compute({} as IncomingMessage, fakeRes(), body);
  };

  it('the large-recompute record says exactly how many texts and whether they were keyed', async () => {
    await go({ texts: texts(100) }, { cacheHits: 0, cacheMisses: 100 });
    await go({ texts: texts(100), ids: texts(100) }, { cacheHits: 0, cacheMisses: 100 });
    const recs = records(/large no-cache recompute/);
    expect(recs.map((r) => r.message)).toEqual([
      'embeddings.compute: large no-cache recompute — 100 texts, 0 cache hits (novel no-ids text — volume, not a cache miss)',
      'embeddings.compute: large no-cache recompute — 100 texts, 0 cache hits (keyed but unresolved)',
    ]);
  });

  it('the endpoint timeout is one request budget plus 5 s per started chunk of 128 texts: 50 s up to 128 texts (and for none or a non-array), 95 s from 129', async () => {
    for (const body of [{ texts: texts(1) }, { texts: texts(128) }, { texts: [] }, { texts: 'x' }, {}]) await go(body);
    expect(endpointTimeouts).toEqual([50_000, 50_000, 50_000, 50_000, 50_000]);
    endpointTimeouts.length = 0;
    await go({ texts: texts(129) });
    await go({ texts: texts(256) });
    await go({ texts: texts(257) });
    expect(endpointTimeouts).toEqual([95_000, 95_000, 140_000]);
  });
});

describe('t/2735: POST /api/embeddings/compute for another topic', () => {
  const energy = nonAiTopicContext();
  const corpusFile = JSON.stringify({ model: 'all-MiniLM-L6-v2', dimension: 384, node_count: 2, nodes: { 'utl-1': { pov: 'utl', vector: [1] }, 'utl-2': { pov: 'utl', vector: [2] } } });
  const handlerFor = (b: { readFile: (p: string) => Promise<string | null> }): Handler => {
    const { router, handlers } = makeRouter();
    registerAiRoutes(router as never, { defaultTopicId: 'ai-triad', topic: { forRequest: async () => energy }, topicBackends: { get: async () => ({ backend: b }) } } as unknown as Parameters<typeof registerAiRoutes>[1]);
    return handlers['POST /api/embeddings/compute'];
  };
  beforeEach(() => {
    recordSpy.mockReset(); apiWarn.mockReset(); apiInfo.mockReset(); computeEmbeddings.mockReset();
    cacheStatus.mockReturnValue({ present: true, nodeCount: 4144 });
    evaluateEmbeddingLoadShed.mockReturnValue({ shed: false });
    computeEmbeddings.mockResolvedValue({ vectors: [[0.1]], cacheHits: 1, cacheMisses: 0 });
  });
  const call = async (h: Handler, body: unknown) => { const res = fakeRes(); await h({} as IncomingMessage, res, body); return res as unknown as { _statusCode: number; _body: Record<string, any> }; };

  it('resolves ids against the topic own corpus and reports ITS node count, not the process-wide 4144', async () => {
    const res = await call(handlerFor({ readFile: async () => corpusFile }), { texts: ['a'], ids: ['utl-1'] });
    expect(res._statusCode).toBe(200);
    expect(res._body.corpusNodeCount).toBe(2);
    const opts = computeEmbeddings.mock.calls[0][3] as { corpus?: { nodes: Record<string, unknown> } };
    expect(Object.keys(opts.corpus!.nodes)).toEqual(['utl-1', 'utl-2']);
  });
  it('a topic with no embeddings.json computes from the texts (corpus null) and reports a node count of 0', async () => {
    const res = await call(handlerFor({ readFile: async () => null }), { texts: ['a'], ids: ['utl-1'] });
    expect(res._body.corpusNodeCount).toBe(0);
    expect((computeEmbeddings.mock.calls[0][3] as { corpus?: unknown }).corpus).toBeNull();
  });
  it('a failed read for the topic answers its own status with a fixed message and no backend text: 503 for a transient failure, 500 for an unparsable file; nothing is computed (Quality p/17#476)', async () => {
    const transient = Object.assign(new Error('rate limited by github'), { kind: 'transient' });
    const r503 = await call(handlerFor({ readFile: async () => { throw transient; } }), { texts: ['a'], ids: ['utl-1'] });
    expect(r503._statusCode).toBe(503);
    expect(r503._body.error).toBe('The embeddings of this topic could not be read');
    expect(JSON.stringify(r503._body)).not.toContain('rate limited');
    const r500 = await call(handlerFor({ readFile: async () => '{ not json' }), { texts: ['a'], ids: ['utl-1'] });
    expect(r500._statusCode).toBe(500);
    expect(r500._body.error).toBe('The embeddings of this topic could not be read');
    expect(JSON.stringify(r500._body)).not.toContain('not json');
    expect(computeEmbeddings).not.toHaveBeenCalled();
    expect(JSON.stringify(r503._body) + JSON.stringify(r500._body)).not.toContain('4144');
  });
});
