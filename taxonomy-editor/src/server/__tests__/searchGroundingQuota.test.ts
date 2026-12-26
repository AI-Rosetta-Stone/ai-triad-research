// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1168 (TL decision t/1107#13). Gemini's grounded-search QUOTA is its own bucket: it must cool a key for SEARCH only, never for
// plain generation; when every key is search-cooled, degrade to Tavily (if configured) else ungrounded generation, observably:
// the result's `grounding`, a WARN with the reason, and a fallback counter. A model quota or an unrecognised 429 keeps today's
// behaviour (cool the key). Arms: grounding quota, model quota, unrecognised 429, plain generate while search cools.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ActionableError } from '../../../../lib/debate/errors.js';

const { mockGroundedSearch, mockCallProvider, mockTavily, tavilyKeyRef, apiWarn } = vi.hoisted(() => ({
  mockGroundedSearch: vi.fn(), mockCallProvider: vi.fn(), mockTavily: vi.fn(), tavilyKeyRef: { key: null as string | null }, apiWarn: vi.fn(),
}));

vi.mock('../../../../lib/ai-client/index.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../../lib/ai-client/index.js')>();
  return {
    ...actual,
    geminiGroundedSearch: mockGroundedSearch,
    callProvider: mockCallProvider,
    withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()), // one pass: no real backoff sleeps
  };
});
vi.mock('../../../../lib/search/tavily.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../../lib/search/tavily.js')>();
  return { ...actual, tavilySearch: mockTavily };
});
vi.mock('../logger.js', () => ({
  log: {
    api: { info: vi.fn(), warn: apiWarn, error: vi.fn(), debug: vi.fn() },
    server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  },
  getRequestId: () => 'req-test',
  LOG_MAX_LINE_BYTES: 65536,
}));
vi.mock('../storage/readDataFile.js', () => ({ readDataFile: vi.fn(async () => Buffer.from('{}')) }));
vi.mock('../ai/fsCache.js', () => ({ readFileWithMtime: vi.fn(() => ({ content: '{}', mtimeMs: 1 })) }));
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({
  warmup: vi.fn(async () => false), tryWarmup: vi.fn(async () => false),
  computeEmbedding: vi.fn(async () => []), computeEmbeddings: vi.fn(async () => []),
}));
vi.mock('../../../../lib/embeddings/embeddingResolver.js', () => ({ resolveEmbeddings: vi.fn(async () => []) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));
vi.mock('../config.js', async (importActual) => {
  const actual = await importActual<typeof import('../config.js')>();
  return {
    ...actual,
    getApiKey: vi.fn(async (b: string) => (b === 'tavily' ? tavilyKeyRef.key : 'k1')),
    getProjectRoot: vi.fn(() => '/fake'),
  };
});

import { generateTextWithSearch, generateText, getGroundingFallbackCounts, _resetGroundingFallbackCountsForTest } from '../ai/aiBackends.js';
import { resetRotator, callWithKeyRotation } from '../ai/keyRotator.js';
import { resetLimiters } from '../ai/rpmLimiter.js';
import { classifyQuota429, GroundingQuotaError } from '../ai/providerErrors.js';
import { runWithUser } from '../security/userContext.js';

const POOL = ['k1', 'k2', 'k3'];
const signedIn = <T,>(fn: () => Promise<T>): Promise<T> =>
  runWithUser({ principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false } as never, fn);
const MODEL = 'gemini-3.5-flash-lite';

/** What lib/ai-client/providers/gemini-search.ts throws: goal and nextSteps say "grounded search" on EVERY failure. */
function geminiSearchError(status: number, body: string): ActionableError {
  return new ActionableError({
    goal: 'Perform grounded search via Gemini', problem: `API error ${status}: ${body}`, location: 'ai-client.geminiGroundedSearch',
    nextSteps: ['Check your Gemini API key', 'Verify the model supports grounded search', 'Try again'],
  });
}
const GROUNDING_QUOTA = 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/grounding_requests_per_day, limit: 500';
const MODEL_QUOTA = 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 15, model: gemini-3.5-flash-lite';

beforeEach(() => {
  resetRotator(); resetLimiters();
  mockGroundedSearch.mockReset(); mockCallProvider.mockReset(); mockTavily.mockReset(); apiWarn.mockReset();
  _resetGroundingFallbackCountsForTest();
  tavilyKeyRef.key = null;
  mockCallProvider.mockResolvedValue({ text: 'plain answer', usage: {} });
  process.env.FREE_TIER_GEMINI_KEY = POOL.join(',');
});
afterEach(() => { delete process.env.FREE_TIER_GEMINI_KEY; });

describe('classifyQuota429 reads only the provider body (t/1168)', () => {
  it('a grounding metric is grounding, a generate_content metric is model, bare text is unknown', () => {
    expect(classifyQuota429(geminiSearchError(429, GROUNDING_QUOTA))).toBe('grounding');
    expect(classifyQuota429(geminiSearchError(429, MODEL_QUOTA))).toBe('model');
    expect(classifyQuota429(geminiSearchError(429, 'Too Many Requests'))).toBe('unknown');
  });
  it('the "grounded search" words in the ActionableError goal alone never make a model quota a grounding quota', () => {
    expect(classifyQuota429(geminiSearchError(429, 'RESOURCE_EXHAUSTED'))).toBe('unknown');
    expect(classifyQuota429(new Error('429 Perform grounded search via Gemini failed'))).not.toBe('grounding');
  });
  it('GroundingQuotaError reads as non-retryable to withRetry', () => {
    const m = new GroundingQuotaError(30_000).message.toLowerCase();
    for (const w of ['429', '503', 'rate limit', 'rate_limit', 'unavailable', 'network', 'timed out', 'per day', 'quota']) expect(m).not.toContain(w);
  });
});

describe('grounding quota: search-only cooldown, then Tavily or ungrounded (t/1168)', () => {
  it('every key grounding-quota 429s, no Tavily: ungrounded text, grounding none, one WARN naming the reason, counter 1', async () => {
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, GROUNDING_QUOTA));
    const res = await generateTextWithSearch('claim', MODEL, POOL);
    expect(res).toMatchObject({ text: 'plain answer', grounding: 'none' });
    expect(mockGroundedSearch).toHaveBeenCalledTimes(POOL.length); // each key tried once
    const w = apiWarn.mock.calls.find(c => /grounded-search quota spent/.test(String(c[1])));
    expect(w).toBeTruthy();
    expect(w![0]).toMatchObject({ fallback: 'none' });
    expect(String(w![0].provider_detail)).toContain('grounding_requests_per_day');
    expect(getGroundingFallbackCounts()).toEqual({ tavily: 0, none: 1 });
  });

  it('a SIGNED-IN caller with a Tavily key falls back to Tavily results: grounding tavily, counter tavily 1', async () => {
    tavilyKeyRef.key = 'tvly-key';
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, GROUNDING_QUOTA));
    mockTavily.mockResolvedValue({ answer: 'a', results: [{ title: 'T', url: 'https://example.org/x', content: 'c', score: 1 }] });
    const res = await signedIn(() => generateTextWithSearch('claim', MODEL, POOL));
    expect(mockTavily).toHaveBeenCalledTimes(1);
    expect(res.grounding).toBe('tavily');
    expect(res.text).toBe('plain answer');
    expect(getGroundingFallbackCounts()).toEqual({ tavily: 1, none: 0 });
  });

  it('that fallback asks Tavily the caller\'s search query when there is one (t/3523)', async () => {
    tavilyKeyRef.key = 'tvly-key';
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, GROUNDING_QUOTA));
    mockTavily.mockResolvedValue({ answer: 'a', results: [] });
    await signedIn(() => generateTextWithSearch('a long request', MODEL, POOL, 'the claim'));
    expect(mockTavily.mock.calls[0]?.[0]).toBe('the claim');
  });

  it('an ANONYMOUS caller never reaches Tavily even with a Tavily key: grounding none, no Tavily fetch, WARN says anonymous (TL t/1107#14)', async () => {
    tavilyKeyRef.key = 'tvly-key';
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, GROUNDING_QUOTA));
    const explicitAnon = await runWithUser({ principalName: 'anon', idp: '_anon', storageUserId: 'anon-1', isAnonymous: true } as never,
      () => generateTextWithSearch('claim', MODEL, POOL));
    const noContext = await generateTextWithSearch('claim', MODEL, POOL); // no request context counts as anonymous
    for (const res of [explicitAnon, noContext]) expect(res).toMatchObject({ text: 'plain answer', grounding: 'none' });
    expect(mockTavily).not.toHaveBeenCalled();
    expect(apiWarn.mock.calls.some(c => /grounded-search quota spent/.test(String(c[1])) && c[0].anonymous === true && c[0].fallback === 'none')).toBe(true);
    expect(getGroundingFallbackCounts()).toEqual({ tavily: 0, none: 2 });
  });

  it('once every key is search-cooled the next search skips Gemini entirely (no upstream call)', async () => {
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, GROUNDING_QUOTA));
    await generateTextWithSearch('first', MODEL, POOL);
    mockGroundedSearch.mockClear();
    const res = await generateTextWithSearch('second', MODEL, POOL);
    expect(mockGroundedSearch).not.toHaveBeenCalled();
    expect(res.grounding).toBe('none');
    expect(getGroundingFallbackCounts().none).toBe(2);
  });

  it('plain generate calls still run on the same keys while search is cooling', async () => {
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, GROUNDING_QUOTA));
    await generateTextWithSearch('claim', MODEL, POOL);
    mockCallProvider.mockClear();
    const plain = await generateText('hello', MODEL, undefined, undefined, POOL);
    expect(plain.text).toBe('plain answer');
    expect(mockCallProvider).toHaveBeenCalledTimes(1); // the keys were not plain-cooled
  });

  it('one key rotates past a grounding quota to a healthy key and still returns google grounding', async () => {
    const seen: string[] = [];
    mockGroundedSearch.mockImplementation(async (_f: unknown, _p: string, _m: string, key: string) => {
      seen.push(key);
      if (seen.length === 1) throw geminiSearchError(429, GROUNDING_QUOTA);
      return { text: 'grounded answer', citations: [] };
    });
    const res = await generateTextWithSearch('claim', MODEL, POOL);
    expect(res).toMatchObject({ text: 'grounded answer', grounding: 'google' });
    expect(getGroundingFallbackCounts()).toEqual({ tavily: 0, none: 0 });
  });
});

describe('keyRotator: a grounding quota cools the key for search only (t/1168)', () => {
  it('after key 1 grounding-429s a search call, a plain call round-robin still uses key 1', async () => {
    const searchSeen: string[] = [];
    await callWithKeyRotation('gemini', POOL, async (k) => {
      searchSeen.push(k);
      if (searchSeen.length === 1) throw geminiSearchError(429, GROUNDING_QUOTA);
      return 'ok';
    }, { search: true });
    expect(searchSeen).toEqual(['k1', 'k2']); // key 1 search-cooled, the call rotated on
    const plain: string[] = [];
    for (let i = 0; i < 2; i++) await callWithKeyRotation('gemini', POOL, async (k) => { plain.push(k); return k; });
    expect(plain).toEqual(['k3', 'k1']); // k1 is NOT skipped for plain calls
    // ...but a search call skips it
    const again: string[] = [];
    for (let i = 0; i < 3; i++) await callWithKeyRotation('gemini', POOL, async (k) => { again.push(k); return k; }, { search: true });
    expect(again).not.toContain('k1');
  });
});

describe('model quota and unrecognised 429 keep today\'s behaviour (t/1168)', () => {
  it('a model quota 429 on every key surfaces the 429 (no fallback, no counter)', async () => {
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, MODEL_QUOTA));
    await expect(generateTextWithSearch('claim', MODEL, POOL)).rejects.toThrow(/429/);
    expect(mockGroundedSearch).toHaveBeenCalledTimes(POOL.length);
    expect(getGroundingFallbackCounts()).toEqual({ tavily: 0, none: 0 });
  });

  it('an unrecognised 429 surfaces too, cools the key, and WARNs the unmatched text', async () => {
    mockGroundedSearch.mockRejectedValue(geminiSearchError(429, 'Too Many Requests'));
    await expect(generateTextWithSearch('claim', MODEL, POOL)).rejects.toThrow(/429/);
    const w = apiWarn.mock.calls.find(c => /unrecognised 429 text on a search call/.test(String(c[1])));
    expect(w).toBeTruthy();
    expect(w![0]).toMatchObject({ quota_kind: 'unknown' });
    expect(String(w![0].provider_detail)).toContain('Too Many Requests');
    expect(getGroundingFallbackCounts()).toEqual({ tavily: 0, none: 0 });
  });

  it('a mixed pool (one grounding quota, one model quota) surfaces the 429 instead of degrading', async () => {
    let n = 0;
    mockGroundedSearch.mockImplementation(async () => { n++; throw geminiSearchError(429, n === 1 ? GROUNDING_QUOTA : MODEL_QUOTA); });
    await expect(generateTextWithSearch('claim', MODEL, POOL)).rejects.toThrow(/429/);
  });
});
