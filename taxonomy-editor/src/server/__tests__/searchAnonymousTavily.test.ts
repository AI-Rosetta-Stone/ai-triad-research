// @vitest-environment node
// t/1177 (TL p/16#717): an anonymous visitor's text never reaches Tavily on the NON-Gemini search path either.
// Signed-in callers with a Tavily key keep it; anonymous (and no request context) get plain generation, grounding 'none'.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockCallProvider, mockTavily, tavilyKeyRef, apiWarn } = vi.hoisted(() => ({
  mockCallProvider: vi.fn(), mockTavily: vi.fn(), tavilyKeyRef: { key: 'tvly-key' as string | null }, apiWarn: vi.fn(),
}));
vi.mock('../../../../lib/ai-client/index.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../../lib/ai-client/index.js')>();
  return { ...actual, callProvider: mockCallProvider, withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()) };
});
vi.mock('../../../../lib/search/tavily.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../../lib/search/tavily.js')>();
  return { ...actual, tavilySearch: mockTavily };
});
vi.mock('../logger.js', () => ({
  log: { api: { info: vi.fn(), warn: apiWarn, error: vi.fn(), debug: vi.fn() }, server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
  getRequestId: () => 'req-test', LOG_MAX_LINE_BYTES: 65536,
}));
vi.mock('../storage/readDataFile.js', () => ({ readDataFile: vi.fn(async () => Buffer.from('{}')) }));
vi.mock('../ai/fsCache.js', () => ({ readFileWithMtime: vi.fn(() => ({ content: '{}', mtimeMs: 1 })) }));
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({
  warmup: vi.fn(async () => false), tryWarmup: vi.fn(async () => false), computeEmbedding: vi.fn(async () => []), computeEmbeddings: vi.fn(async () => []),
}));
vi.mock('../../../../lib/embeddings/embeddingResolver.js', () => ({ resolveEmbeddings: vi.fn(async () => []) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));
vi.mock('../config.js', async (importActual) => {
  const actual = await importActual<typeof import('../config.js')>();
  return { ...actual, getApiKey: vi.fn(async (b: string) => (b === 'tavily' ? tavilyKeyRef.key : 'k1')), getProjectRoot: vi.fn(() => '/fake') };
});

import { generateTextWithSearch } from '../ai/aiBackends.js';
import { runWithUser } from '../security/userContext.js';

const NON_GEMINI = 'claude-haiku-5-5';
const user = (isAnonymous: boolean) => ({ principalName: 'p', idp: 'github', storageUserId: 'u1', isAnonymous }) as never;

beforeEach(() => {
  mockCallProvider.mockReset().mockResolvedValue({ text: 'plain answer', usage: {} });
  mockTavily.mockReset().mockResolvedValue({ answer: 'a', results: [{ title: 'T', url: 'https://example.org/x', content: 'c', score: 1 }] });
  apiWarn.mockReset();
  tavilyKeyRef.key = 'tvly-key';
});

describe('non-Gemini search path: Tavily is for signed-in callers only (t/1177)', () => {
  it('signed in + Tavily key: Tavily is used (grounding tavily)', async () => {
    const res = await runWithUser(user(false), () => generateTextWithSearch('claim', NON_GEMINI, 'key'));
    expect(mockTavily).toHaveBeenCalledTimes(1);
    expect(res.grounding).toBe('tavily');
  });
  it('anonymous + Tavily key: no Tavily fetch, plain generation, grounding none, WARN says anonymous', async () => {
    const res = await runWithUser(user(true), () => generateTextWithSearch('claim', NON_GEMINI, 'key'));
    expect(mockTavily).not.toHaveBeenCalled();
    expect(res).toMatchObject({ text: 'plain answer', grounding: 'none' });
    expect(apiWarn.mock.calls.some(c => /anonymous caller — Tavily not used/.test(String(c[1])) && c[0].anonymous === true)).toBe(true);
  });
  it('no request context counts as anonymous (fails closed)', async () => {
    const res = await generateTextWithSearch('claim', NON_GEMINI, 'key');
    expect(mockTavily).not.toHaveBeenCalled();
    expect(res.grounding).toBe('none');
  });
  it('anonymous without a Tavily key keeps the original no-key WARN (not the anonymous one)', async () => {
    tavilyKeyRef.key = null;
    await runWithUser(user(true), () => generateTextWithSearch('claim', NON_GEMINI, 'key'));
    expect(apiWarn.mock.calls.some(c => /no Tavily key — falling back/.test(String(c[1])))).toBe(true);
  });
  it('signed in without a Tavily key: plain generation and the original no-key WARN', async () => {
    tavilyKeyRef.key = null;
    const res = await runWithUser(user(false), () => generateTextWithSearch('claim', NON_GEMINI, 'key'));
    expect(res.grounding).toBe('none');
    expect(apiWarn.mock.calls.some(c => /no Tavily key — falling back/.test(String(c[1])))).toBe(true);
  });
});

describe('the caller\'s search query (t/3523)', () => {
  it('replaces the prompt in the Tavily query, and is not sent for an anonymous caller', async () => {
    await runWithUser(user(false), () => generateTextWithSearch('a long request', NON_GEMINI, 'key', 'the claim'));
    expect(mockTavily.mock.calls[0]?.[0]).toBe('the claim');
    mockTavily.mockClear();
    await runWithUser(user(true), () => generateTextWithSearch('a long request', NON_GEMINI, 'key', 'the claim'));
    expect(mockTavily).not.toHaveBeenCalled();
  });
});
