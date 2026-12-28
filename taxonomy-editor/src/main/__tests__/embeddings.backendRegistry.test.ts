// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4141 — generateText, generateChatStream and generateTextWithSearch must resolve `backend`
// from the REGISTRY, never an id-prefix guess. Each one passes resolveBackend's model id to a
// registry entry whose backend DISAGREES with what the id's prefix would suggest — the exact
// shape of the bug class t/4087/t/4099/t/4101 fixed elsewhere in the repo. `backend` isn't
// cosmetic here: it picks which backend's key is loaded (loadApiKey(backend)) and which provider
// receives the request, so a wrong value is a real key-routing/request-routing bug, not forensics.
//
// Mock scaffold mirrors embeddings.servedModel.test.ts.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import type { ModelRegistry } from '../../../../lib/ai-client/index.js';

const mockNetFetch = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  net: { fetch: mockNetFetch },
  app: { getPath: vi.fn(() => '/tmp/test-app') },
}));

vi.mock('../fileIO.js', () => ({
  PROJECT_ROOT: '/fake/root',
  resolveDataPath: vi.fn(),
}));

const mockLoadApiKey = vi.hoisted(() => vi.fn(() => 'fake-api-key'));
vi.mock('../apiKeyStore.js', () => ({
  loadApiKey: mockLoadApiKey,
  hasApiKey: vi.fn(() => true),
}));

vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: vi.fn(() => null),
  setGlobalRecorder: vi.fn(),
}));

vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({
  tryWarmup: vi.fn(), computeEmbedding: vi.fn(), computeEmbeddings: vi.fn(),
  getExecutionProvider: vi.fn(), dispose: vi.fn(),
}));
vi.mock('../../../../lib/embeddings/embeddingResolver.js', () => ({ resolveEmbeddings: vi.fn() }));
vi.mock('../../../../lib/electron-shared/embeddingIO.js', () => ({
  createEmbeddingIO: vi.fn(() => ({ read: vi.fn(), write: vi.fn(), invalidateCache: vi.fn() })),
}));

const mockTavilySearch = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/search/tavily.js', () => ({
  tavilySearch: mockTavilySearch,
  buildSearchAugmentedPrompt: vi.fn((prompt: string) => ({ augmentedPrompt: prompt, searchQueries: [], citations: [] })),
}));

const mockCallProvider = vi.hoisted(() => vi.fn());
const mockGenerateViaGeminiStream = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/ai-client/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/ai-client/index.js')>();
  return {
    ...actual,
    callProvider: mockCallProvider,
    withRetry: actual.withRetry,
    generateViaDeepSeekStream: vi.fn(),
    generateViaGeminiStream: mockGenerateViaGeminiStream,
  };
});

// Two mismatches, each direction: an id prefixed 'claude' registered as 'gemini', and an id
// prefixed 'gemini' registered as 'claude'. inferBackend (the prefix table) would get both wrong.
const FAKE_REGISTRY: ModelRegistry = {
  backends: [
    { id: 'gemini', label: 'Google Gemini' },
    { id: 'claude', label: 'Anthropic Claude' },
  ],
  models: [
    { id: 'claude-lookalike-t4141', apiModelId: 'claude-lookalike-t4141-api', label: 'Lookalike A', backend: 'gemini' }, // model-lint:allow-nonselect synthetic registry entry: proves Backend comes from the registry, not the id prefix (t/4141)
    { id: 'gemini-lookalike-t4141', apiModelId: 'gemini-lookalike-t4141-api', label: 'Lookalike B', backend: 'claude' }, // model-lint:allow-nonselect synthetic registry entry (t/4141)
  ],
};

const FAKE_FD = 99;
const FAKE_MTIME = 1_700_000_000_000;

import { generateText, generateChatStream, generateTextWithSearch } from '../embeddings.js';

beforeAll(() => {
  vi.spyOn(fs, 'existsSync').mockReturnValue(false);
  vi.spyOn(fs, 'openSync').mockReturnValue(FAKE_FD as ReturnType<typeof fs.openSync>);
  vi.spyOn(fs, 'fstatSync').mockReturnValue({ mtimeMs: FAKE_MTIME } as unknown as fs.Stats);
  vi.spyOn(fs, 'readFileSync').mockImplementation(
    ((fdOrPath: unknown) =>
      fdOrPath === FAKE_FD ? JSON.stringify(FAKE_REGISTRY) : '') as typeof fs.readFileSync,
  );
  vi.spyOn(fs, 'closeSync').mockImplementation((() => {}) as typeof fs.closeSync);
});

beforeEach(() => {
  mockCallProvider.mockReset();
  mockCallProvider.mockResolvedValue({ text: 'ok' });
  mockGenerateViaGeminiStream.mockReset();
  mockGenerateViaGeminiStream.mockResolvedValue({ text: 'ok' });
  mockLoadApiKey.mockClear();
  mockTavilySearch.mockReset();
});

describe('generateText: backend is the registry value, not a prefix guess (t/4141)', () => {
  it("an id prefixed 'claude' but registered as 'gemini' loads a gemini key and calls the gemini-registered provider", async () => {
    await generateText('prompt', 'claude-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(mockLoadApiKey).toHaveBeenCalledWith('gemini');
    expect(mockCallProvider.mock.calls[0]?.[1]).toBe('gemini'); // callProvider(fetch, backend, ...)
  });

  it("an id prefixed 'gemini' but registered as 'claude' loads a claude key and calls the claude-registered provider", async () => {
    await generateText('prompt', 'gemini-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(mockLoadApiKey).toHaveBeenCalledWith('claude');
    expect(mockCallProvider.mock.calls[0]?.[1]).toBe('claude');
  });
});

describe('generateChatStream: backend is the registry value, not a prefix guess (t/4141)', () => {
  it("an id prefixed 'claude' but registered as 'gemini' takes the gemini stream path, not the generic provider path", async () => {
    await generateChatStream('system', [{ role: 'user', content: 'hi' }], () => {}, 'claude-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(mockLoadApiKey).toHaveBeenCalledWith('gemini');
    expect(mockGenerateViaGeminiStream).toHaveBeenCalledTimes(1);
    expect(mockCallProvider).not.toHaveBeenCalled();
  });

  it("an id prefixed 'gemini' but registered as 'claude' takes the generic provider path with backend 'claude'", async () => {
    await generateChatStream('system', [{ role: 'user', content: 'hi' }], () => {}, 'gemini-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(mockLoadApiKey).toHaveBeenCalledWith('claude');
    expect(mockGenerateViaGeminiStream).not.toHaveBeenCalled();
    expect(mockCallProvider.mock.calls[0]?.[1]).toBe('claude');
  });
});

describe('generateTextWithSearch: what Tavily is asked (t/3523)', () => {
  beforeEach(() => {
    mockLoadApiKey.mockImplementation((backend?: string) => (backend === 'tavily' ? 'fake-tavily-key' : 'fake-api-key'));
    // The search result is all this needs: the generation after it is not under test.
    mockTavilySearch.mockRejectedValue(new Error('stop after the search'));
  });
  const asked = async (prompt: string, searchQuery?: string): Promise<unknown> => {
    await expect(generateTextWithSearch(prompt, 'gemini-lookalike-t4141', searchQuery)).rejects.toThrow('stop after the search'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    return mockTavilySearch.mock.calls.at(-1)![0];
  };
  const prompt = `${'Fixed wording. '.repeat(40)}The claim is at the end.`;

  it('asks the search query when one is given, cut at 400 characters', async () => {
    expect(await asked(prompt, 'The claim is at the end.')).toBe('The claim is at the end.');
    expect(await asked(prompt, 'c'.repeat(500))).toBe('c'.repeat(400));
  });

  it('asks the start of the prompt without one, or with a blank one', async () => {
    expect(await asked(prompt)).toBe(prompt.slice(0, 400));
    expect(await asked(prompt, '  ')).toBe(prompt.slice(0, 400));
  });
});

describe('generateTextWithSearch: no search without a key (t/3609)', () => {
  afterEach(() => { vi.unstubAllEnvs(); mockLoadApiKey.mockImplementation(() => 'fake-api-key'); });

  it('answers without searching, and warns', async () => {
    mockLoadApiKey.mockImplementation((backend?: string) => (backend === 'tavily' ? '' : 'fake-api-key'));
    vi.stubEnv('TAVILY_API_KEY', '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await generateTextWithSearch('prompt', 'gemini-lookalike-t4141')).toEqual({ text: 'ok' }); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(mockTavilySearch).not.toHaveBeenCalled();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('no web search'))).toBe(true);
    warn.mockRestore();
  });
});

describe('generateTextWithSearch: the steps down from Gemini search (t/3614)', () => {
  const GEMINI_MODEL = 'claude-lookalike-t4141'; // model-lint:allow-nonselect synthetic registry entry, registered as gemini (t/4141)
  const keys = (stored: Record<string, string>) => mockLoadApiKey.mockImplementation((backend?: string) => stored[backend ?? ''] ?? '');
  const refused = (status: number) => mockNetFetch.mockResolvedValue({ ok: false, status, text: async () => 'RESOURCE_EXHAUSTED', headers: new Headers() });
  let warn: ReturnType<typeof vi.spyOn>;
  const warned = (words: string) => warn.mock.calls.some((c: unknown[]) => String(c[0]).includes(words));

  beforeEach(() => {
    vi.stubEnv('TAVILY_API_KEY', '');
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockNetFetch.mockReset();
    mockTavilySearch.mockResolvedValue({ results: [] });
  });
  afterEach(() => { warn.mockRestore(); vi.unstubAllEnvs(); mockLoadApiKey.mockImplementation(() => 'fake-api-key'); });

  it('searches with Tavily and judges with the same model when the search quota is spent', async () => {
    keys({ gemini: 'fake-gemini-key', tavily: 'fake-tavily-key' });
    refused(429);
    expect(await generateTextWithSearch('prompt', GEMINI_MODEL, 'the claim')).toMatchObject({ text: 'ok' });
    expect(mockTavilySearch.mock.calls.at(-1)![0]).toBe('the claim');
    expect(mockCallProvider.mock.calls.at(-1)?.[1]).toBe('gemini');
    expect(warned('searching with Tavily')).toBe(true);
  });

  it('fails as before when the quota is spent and there is no Tavily key', async () => {
    keys({ gemini: 'fake-gemini-key' });
    refused(429);
    await expect(generateTextWithSearch('prompt', GEMINI_MODEL)).rejects.toThrow('429');
    expect(mockTavilySearch).not.toHaveBeenCalled();
    expect(warned('there is no Tavily key')).toBe(true);
  });

  it('does not take another error for a spent quota', async () => {
    keys({ gemini: 'fake-gemini-key', tavily: 'fake-tavily-key' });
    refused(500);
    await expect(generateTextWithSearch('prompt', GEMINI_MODEL)).rejects.toThrow('500');
    expect(mockTavilySearch).not.toHaveBeenCalled();
  });

  it('refuses a Gemini model with no Gemini key, with the words the caller retries on, and warns', async () => {
    keys({ tavily: 'fake-tavily-key' });
    await expect(generateTextWithSearch('prompt', GEMINI_MODEL)).rejects.toThrow(/No Gemini API key configured/);
    expect(mockTavilySearch).not.toHaveBeenCalled();
    expect(warned('no Gemini API key')).toBe(true);
  });

  it('reports a failed Tavily search without the key in it', async () => {
    keys({ gemini: 'fake-gemini-key', tavily: 'fake-tavily-key' });
    refused(429);
    mockTavilySearch.mockRejectedValue(new Error('Tavily API error 401: bad key fake-tavily-key'));
    const error = await generateTextWithSearch('prompt', GEMINI_MODEL).catch((e: Error) => e);
    expect((error as Error).message).toContain('Tavily API error 401: bad key ***');
    expect((error as Error).message).not.toContain('fake-tavily-key');
  });
});

describe('generateTextWithSearch: backend is the registry value, not a prefix guess (t/4141)', () => {
  it("an id prefixed 'claude' but registered as 'gemini' takes the Gemini grounded-search branch, never Tavily", async () => {
    mockNetFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }),
    });
    await generateTextWithSearch('prompt', 'claude-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(mockLoadApiKey).toHaveBeenCalledWith('gemini');
    expect(mockTavilySearch).not.toHaveBeenCalled();
  });

  it("an id prefixed 'gemini' but registered as 'claude' takes the non-Gemini (Tavily/generateText) branch", async () => {
    mockLoadApiKey.mockImplementation((backend?: string) => (backend === 'tavily' ? 'fake-tavily-key' : 'fake-api-key'));
    mockTavilySearch.mockResolvedValue({ answer: 'ok', results: [] });
    await generateTextWithSearch('prompt', 'gemini-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(mockTavilySearch).toHaveBeenCalledTimes(1);
  });
});

describe('generateTextWithSearch: the recorded queries are the ones searched (t/3417)', () => {
  const answer = (groundingMetadata: unknown) => mockNetFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] }, groundingMetadata }] }),
  });
  const chunks = [{ web: { uri: 'https://e.example/a', title: 'A source title' } }];

  it("takes Gemini's queries, and keeps the titles on the citations", async () => {
    answer({ webSearchQueries: ['new york congestion toll 2026'], groundingChunks: chunks });
    const result = await generateTextWithSearch('prompt', 'claude-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(result.searchQueries).toEqual(['new york congestion toll 2026']);
    expect(result.citations?.[0].title).toBe('A source title');
  });

  it('records no queries when Gemini reports none', async () => {
    answer({ groundingChunks: chunks });
    const result = await generateTextWithSearch('prompt', 'claude-lookalike-t4141'); // model-lint:allow-nonselect synthetic registry entry (t/4141)
    expect(result.searchQueries).toBeUndefined();
  });
});
