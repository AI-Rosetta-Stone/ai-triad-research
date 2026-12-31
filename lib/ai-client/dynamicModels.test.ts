// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1512: the runtime overlay for discovered Ollama models, the base URL on the wire, and listing a remote server.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearGlobalRecorder, setGlobalRecorder } from '../flight-recorder/index.js';
import type { FlightRecorder } from '../flight-recorder/index.js';
import { DYNAMIC_MODEL_MIN_TIMEOUT_MS, getModelMinTimeout, resolveTimeout, clearDynamicModels, dynamicModelId, getDynamicModels, registerDynamicModels, resolveBackend, resolveModel } from './registry.js';
import type { ModelRegistry } from './registry.js';
import { OLLAMA_DEFAULT_BASE_URL, normalizeOllamaBaseUrl, ollamaHostHash } from './ollamaUrl.js';
import { generateViaOllama, isOllamaAvailable } from './providers/ollama.js';
import { createAIClient } from './client.js';
import { discoverOllamaModels, listOllamaModels } from '../electron-shared/modelDiscovery.js';
import { validateUserPreferencesOrDefault } from '../userPreferencesSchema.js';
import type { FetchFn } from './types.js';

const REMOTE = 'http://192.168.1.20:11434';
const registry = { models: [{ id: 'ollama-static', apiModelId: 'static:7b', label: 'S', backend: 'ollama' }] } as unknown as ModelRegistry;

afterEach(() => clearDynamicModels());

const chatReply = { choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }], usage: {}, model: 'llama3:8b' };
function recordingFetch(urls: string[]): FetchFn {
  return async (url) => {
    if (String(url).endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    urls.push(String(url));
    return new Response(JSON.stringify({ message: { content: 'ok' }, done: true, done_reason: 'stop' }));
  };
}

describe('normalizeOllamaBaseUrl and ollamaHostHash', () => {
  it('canonicalizes: trims, drops the trailing slash, keeps host and port', () => {
    expect(normalizeOllamaBaseUrl(' http://Host:11434/ ')).toBe('http://host:11434');
    expect(normalizeOllamaBaseUrl('https://ollama.example.com/base//')).toBe('https://ollama.example.com/base');
  });
  it('refuses other schemes, credentials, and junk', () => {
    for (const bad of ['', 'not a url', 'ftp://h:1', 'file:///etc/passwd', 'http://u:p@h:11434']) expect(() => normalizeOllamaBaseUrl(bad)).toThrow();
  });
  it('hash is 8 hex, the same for equivalent spellings, and fixed (a saved overlay id stays valid across processes)', () => {
    expect(ollamaHostHash('http://h:1/')).toBe(ollamaHostHash('http://h:1'));
    expect(ollamaHostHash(REMOTE)).toMatch(/^[0-9a-f]{8}$/);
    expect(ollamaHostHash(REMOTE)).not.toBe(ollamaHostHash(OLLAMA_DEFAULT_BASE_URL));
    expect(ollamaHostHash('http://localhost:11434')).toBe('bd38822b'); // pinned (FNV-1a checked independently): changing the hash invalidates saved ids
  });
});

describe('overlay resolution (registry first, then overlay, never the prefix)', () => {
  it('resolves the backend and wire name from the overlay and carries the server URL', () => {
    const [entry] = registerDynamicModels('ollama', [{ name: 'llama3:8b', num_ctx: 8192 }], { baseUrl: REMOTE });
    expect(entry.id).toBe(dynamicModelId(REMOTE, 'llama3:8b'));
    expect(entry).toMatchObject({ backend: 'ollama', apiModelId: 'llama3:8b', baseUrl: REMOTE, supportsTools: false, contextWindow: 8192 });
    expect(resolveBackend(entry.id, registry)).toBe('ollama');
    expect(resolveModel(registry, entry.id)).toEqual({ apiModelId: 'llama3:8b', backend: 'ollama', baseUrl: REMOTE });
  });
  it('a registered model wins over the overlay and carries no baseUrl', () => {
    registerDynamicModels('ollama', [{ name: 'static:7b' }], { baseUrl: REMOTE });
    expect(resolveModel(registry, 'ollama-static')).toMatchObject({ apiModelId: 'static:7b', backend: 'ollama' });
    expect(resolveModel(registry, 'ollama-static').baseUrl).toBeUndefined();
  });
  it('an overlay-shaped id that was never discovered FAILS CLOSED, naming the missing entry (not a verbatim wire name)', () => {
    const id = dynamicModelId(REMOTE, 'llama3:8b');
    expect(() => resolveModel(registry, id)).toThrow(/has not discovered/);
    expect(() => resolveBackend(id, registry)).toThrow(/has not discovered/);
  });
  it('registering a host again REPLACES that host only', () => {
    registerDynamicModels('ollama', [{ name: 'a' }, { name: 'b' }], { baseUrl: REMOTE });
    registerDynamicModels('ollama', [{ name: 'x' }], { baseUrl: 'http://other:11434' });
    registerDynamicModels('ollama', [{ name: 'a' }], { baseUrl: REMOTE });
    expect(getDynamicModels('ollama', REMOTE).map((e) => e.apiModelId)).toEqual(['a']);
    expect(getDynamicModels('ollama', 'http://other:11434').map((e) => e.apiModelId)).toEqual(['x']);
    expect(getDynamicModels()).toHaveLength(2);
  });
  it('an unknown plain id still fails closed', () => {
    expect(() => resolveBackend('mystery-model', registry)).toThrow(/refusing to guess/);
  });
});

describe('the base URL on the wire', () => {
  const opts = { timeoutMs: 5000 };
  it('generateViaOllama posts to opts.baseUrl', async () => {
    const urls: string[] = [];
    await generateViaOllama(recordingFetch(urls), 'p', 'llama3:8b', '', { ...opts, baseUrl: `${REMOTE}/` });
    expect(urls).toEqual([`${REMOTE}/api/chat`]);
  });
  it('without baseUrl it uses the default localhost', async () => {
    const urls: string[] = [];
    await generateViaOllama(recordingFetch(urls), 'p', 'x', '', opts);
    expect(urls).toEqual([`${OLLAMA_DEFAULT_BASE_URL}/api/chat`]);
  });
  it('createAIClient fills baseUrl and the wire name from the overlay when only the overlay id is passed', async () => {
    const [entry] = registerDynamicModels('ollama', [{ name: 'llama3:8b' }], { baseUrl: REMOTE });
    const urls: string[] = [];
    const sent: string[] = [];
    const base = recordingFetch(urls);
    const fetchFn: FetchFn = async (u, init) => { sent.push(JSON.parse(String((init as RequestInit).body)).model); return base(u, init); };
    const client = createAIClient({ fetch: fetchFn, resolveApiKey: async () => '' } as never, registry);
    await client.generateText('p', entry.id, { timeoutMs: 5000 });
    expect(urls).toEqual([`${REMOTE}/api/chat`]);
    expect(sent).toEqual(['llama3:8b']);
  });
  it('a baseUrl the caller sets wins over the overlay entry', async () => {
    const [entry] = registerDynamicModels('ollama', [{ name: 'llama3:8b' }], { baseUrl: REMOTE });
    const urls: string[] = [];
    const client = createAIClient({ fetch: recordingFetch(urls), resolveApiKey: async () => '' } as never, registry);
    await client.generateText('p', entry.id, { timeoutMs: 5000, baseUrl: 'http://elsewhere:1' });
    expect(urls).toEqual(['http://elsewhere:1/api/chat']);
  });
});

describe('the cloud flag on a registered model (t/3873)', () => {
  it('is null when the caller says nothing: not checked must not read as local', () => {
    const [entry] = registerDynamicModels('ollama', [{ name: 'llama3:8b' }], { baseUrl: REMOTE });
    expect(entry.remote).toBeNull();
  });
});

describe('listOllamaModels and discoverOllamaModels', () => {
  const tags = { models: [
    { name: 'llama3:8b', size: 4_700_000_000, details: { family: 'llama', parameter_size: '8B', quantization_level: 'Q4_0' } },
    { name: 'tiny:1b', size: 1, remote: null },
  ] };
  function ollamaFetch(urls: string[]): FetchFn {
    return async (url, init) => {
      urls.push(String(url));
      if (String(url).endsWith('/api/tags')) return { ok: true, status: 200, json: async () => tags } as unknown as Response;
      const model = JSON.parse(String((init as RequestInit).body)).model as string;
      return model === 'llama3:8b'
        ? ({ ok: true, status: 200, json: async () => ({ model_info: { 'llama.context_length': 8192 } }) } as unknown as Response)
        : ({ ok: false, status: 500 } as unknown as Response);
    };
  }
  it('lists from the given URL and reads num_ctx where /api/show has it; a failed show is a gap, not an error', async () => {
    const urls: string[] = [];
    const models = await listOllamaModels(`${REMOTE}/`, ollamaFetch(urls));
    expect(urls[0]).toBe(`${REMOTE}/api/tags`);
    expect(urls.slice(1)).toEqual([`${REMOTE}/api/show`, `${REMOTE}/api/show`]);
    expect(models).toEqual([
      { name: 'llama3:8b', size: 4_700_000_000, family: 'llama', parameter_size: '8B', quantization: 'Q4_0', num_ctx: 8192, remote: false },
      { name: 'tiny:1b', size: 1, remote: null },
    ]);
  });
  it('throws an ActionableError that names the URL when the server is unreachable or answers non-2xx', async () => {
    await expect(listOllamaModels(REMOTE, async () => { throw new Error('ECONNREFUSED'); })).rejects.toThrow(/Can't reach Ollama at http:\/\/192\.168\.1\.20:11434: ECONNREFUSED/);
    await expect(listOllamaModels(REMOTE, async () => ({ ok: false, status: 404 }) as Response)).rejects.toThrow(/HTTP 404/);
  });
  describe('models that cannot chat (capabilities from /api/show)', () => {
    const record = vi.fn();
    afterEach(() => clearGlobalRecorder());
    const names = ['llama3:8b', 'nomic-embed-text:latest', 'old:7b', 'weird:1b'];
    const caps: Record<string, unknown> = { 'llama3:8b': ['completion', 'tools'], 'nomic-embed-text:latest': ['embedding'], 'old:7b': undefined, 'weird:1b': 'completion' };
    const capFetch: FetchFn = async (url, init) => {
      if (String(url).endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: names.map((name) => ({ name, size: 1 })) }) } as unknown as Response;
      const model = JSON.parse(String((init as RequestInit).body)).model as string;
      return { ok: true, status: 200, json: async () => ({ capabilities: caps[model] }) } as unknown as Response;
    };
    it('drops a model whose capabilities lack completion; keeps one with completion; keeps one with none reported, with a WARN (no name guessing)', async () => {
      record.mockClear();
      setGlobalRecorder({ record } as unknown as FlightRecorder);
      const models = await listOllamaModels(REMOTE, capFetch);
      expect(models.map((m) => m.name)).toEqual(['llama3:8b', 'old:7b', 'weird:1b']);
      const warns = record.mock.calls.map((c) => c[0]).filter((e) => e.level === 'warn' && /no capabilities/.test(e.message));
      expect(warns).toHaveLength(1);
      expect(warns[0].message).toContain('2 model(s) (old:7b, weird:1b)');
    });
    it('the overlay and the picker list never contain the embedding model', async () => {
      const entries = await discoverOllamaModels(REMOTE, capFetch);
      expect(entries.map((e) => e.apiModelId)).toEqual(['llama3:8b', 'old:7b', 'weird:1b']);
      expect(getDynamicModels('ollama', REMOTE).map((e) => e.apiModelId)).not.toContain('nomic-embed-text:latest');
    });
  });
  it('a reply that is not an Ollama model list is rejected as a plain SyntaxError (not ActionableError); models: [] stays valid', async () => {
    const reply = (body: unknown): FetchFn => async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
    for (const body of [{}, { error: 'x' }, { models: null }, { models: 'llama' }, [], null]) {
      const err = await listOllamaModels(REMOTE, reply(body)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyntaxError);
      expect(String((err as Error).message)).toMatch(/does not look like an Ollama server/);
    }
    await expect(listOllamaModels(REMOTE, async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response)).rejects.toBeInstanceOf(SyntaxError);
    expect(await listOllamaModels(REMOTE, reply({ models: [] }))).toEqual([]);
    await expect(discoverOllamaModels(REMOTE, reply({}))).rejects.toBeInstanceOf(SyntaxError);
    expect(getDynamicModels('ollama', REMOTE)).toEqual([]);
  });
  it('discoverOllamaModels registers the overlay and returns entries a picker can show and a call can resolve', async () => {
    const entries = await discoverOllamaModels(REMOTE, ollamaFetch([]));
    expect(entries.map((e) => e.label)).toEqual(['llama3:8b (8B) Q4_0', 'tiny:1b']);
    expect(resolveModel(registry, entries[0].id)).toMatchObject({ apiModelId: 'llama3:8b', baseUrl: REMOTE });
    expect(entries[0].contextWindow).toBe(8192);
  });
});

describe('listOllamaModels limits and isOllamaAvailable (Quality surviving mutants, p/8#365)', () => {
  afterEach(() => vi.restoreAllMocks());
  const okJson = (body: unknown): Response => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

  it('gives the list call an 8 s timeout and each /api/show call a 3 s timeout', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    const f: FetchFn = async (url) => okJson(String(url).endsWith('/api/tags') ? { models: [{ name: 'a:1b', size: 1 }] } : {});
    await listOllamaModels(REMOTE, f);
    expect(spy.mock.calls.map((c) => c[0])).toEqual([8000, 3000]);
  });
  it('asks /api/show about at most 50 models; the rest are kept with no capabilities known', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `m${i}:1b`);
    let shows = 0;
    const f: FetchFn = async (url) => {
      if (String(url).endsWith('/api/tags')) return okJson({ models: names.map((name) => ({ name, size: 1 })) });
      shows++;
      return okJson({ capabilities: ['completion'] });
    };
    const models = await listOllamaModels(REMOTE, f);
    expect(shows).toBe(50);
    expect(models).toHaveLength(60);
  });
  it("keeps a model only when its capabilities include exactly 'completion'", async () => {
    const caps: Record<string, string[]> = { 'a:1b': ['completion'], 'b:1b': ['chat'], 'c:1b': ['Completion'], 'd:1b': [] };
    const f: FetchFn = async (url, init) => {
      if (String(url).endsWith('/api/tags')) return okJson({ models: Object.keys(caps).map((name) => ({ name, size: 1 })) });
      return okJson({ capabilities: caps[JSON.parse(String((init as RequestInit).body)).model as string] });
    };
    expect((await listOllamaModels(REMOTE, f)).map((m) => m.name)).toEqual(['a:1b']);
  });
  it('isOllamaAvailable probes the baseUrl it is given (normalized), and the localhost default only when none is given', async () => {
    const urls: string[] = [];
    const f: FetchFn = async (url) => { urls.push(String(url)); return okJson({}); };
    expect(await isOllamaAvailable(f, `${REMOTE}/`)).toBe(true);
    expect(await isOllamaAvailable(f)).toBe(true);
    expect(urls).toEqual([`${REMOTE}/api/tags`, `${OLLAMA_DEFAULT_BASE_URL}/api/tags`]);
  });
  it('isOllamaAvailable gives its probe a 3 s timeout and answers false on a non-2xx or a thrown fetch', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    await isOllamaAvailable(async () => okJson({}), REMOTE);
    expect(spy.mock.calls[0][0]).toBe(3000);
    expect(await isOllamaAvailable(async () => ({ ok: false, status: 500 }) as Response, REMOTE)).toBe(false);
    expect(await isOllamaAvailable(async () => { throw new Error('down'); }, REMOTE)).toBe(false);
  });
});

describe('timeout floor for discovered models (t/1512, the PI hit a 120 s timeout)', () => {
  afterEach(() => { clearGlobalRecorder(); });
  it('an overlay entry carries minTimeoutMs 300000', () => {
    const [e] = registerDynamicModels('ollama', [{ name: 'big:120b' }], { baseUrl: REMOTE });
    expect(e.minTimeoutMs).toBe(300_000);
    expect(DYNAMIC_MODEL_MIN_TIMEOUT_MS).toBe(300_000);
  });
  it('resolveTimeout for a discovered model is at least 300000, with or without a shorter caller timeoutMs, and does not WARN', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as unknown as FlightRecorder);
    const [e] = registerDynamicModels('ollama', [{ name: 'big:120b' }], { baseUrl: REMOTE });
    expect(getModelMinTimeout(e.id, registry)).toBe(300_000);
    expect(resolveTimeout(undefined, e.id, registry)).toBeGreaterThanOrEqual(300_000);
    expect(resolveTimeout(60_000, e.id, registry)).toBe(300_000);
    expect(resolveTimeout(900_000, e.id, registry)).toBe(900_000);
    expect(record).not.toHaveBeenCalled();
  });
  it('an undiscovered ollama: id gets no overlay floor', () => {
    expect(getModelMinTimeout('ollama:deadbeef:x', registry)).toBe(0);
  });
});

describe('userPreferences.ollamaBaseUrl', () => {
  it('is stored normalized and round-trips', () => {
    expect(validateUserPreferencesOrDefault({ viewMode: 'advanced', ollamaBaseUrl: ' http://h:11434/ ' }, 't')).toMatchObject({ viewMode: 'advanced', ollamaBaseUrl: 'http://h:11434' });
  });
  it('is optional, and an unusable value is dropped alone: the other preferences survive', () => {
    expect(validateUserPreferencesOrDefault({ viewMode: 'advanced' }, 't').ollamaBaseUrl).toBeUndefined();
    const r = validateUserPreferencesOrDefault({ viewMode: 'advanced', ollamaBaseUrl: 'ftp://x' }, 't');
    expect(r.viewMode).toBe('advanced');
    expect(r.ollamaBaseUrl).toBeUndefined();
  });
});
