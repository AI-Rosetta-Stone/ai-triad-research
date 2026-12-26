// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1513 (Quality mutation sweep, p/8#365): generateText and generateChatStream must send a remote Ollama model's
 * request to the SAVED ollamaBaseUrl. Runs the real callProvider and Ollama provider; only Electron's net.fetch is
 * faked, so the assertion is on the URL the request actually goes to. With no saved URL the request goes to the
 * default localhost server and the provider records its fallback WARN.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { ModelRegistry } from '../../../../lib/ai-client/index.js';

const h = vi.hoisted(() => ({ userData: '', fetchMock: vi.fn(), records: [] as { level?: string; message?: string }[] }));

vi.mock('electron', () => ({
  net: { fetch: h.fetchMock },
  app: { getPath: vi.fn(() => h.userData) },
}));
vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: '/fake/root', resolveDataPath: vi.fn() }));
vi.mock('../apiKeyStore.js', () => ({ loadApiKey: vi.fn(() => 'unused') }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: vi.fn(() => ({ record: (e: { level?: string; message?: string }) => { h.records.push(e); } })),
  setGlobalRecorder: vi.fn(),
}));
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({ tryWarmup: vi.fn(), computeEmbedding: vi.fn(), computeEmbeddings: vi.fn(), getExecutionProvider: vi.fn(), dispose: vi.fn() }));
vi.mock('../../../../lib/embeddings/embeddingResolver.js', () => ({ resolveEmbeddings: vi.fn() }));
vi.mock('../../../../lib/electron-shared/embeddingIO.js', () => ({ createEmbeddingIO: vi.fn(() => ({ read: vi.fn(), write: vi.fn(), invalidateCache: vi.fn() })) }));
vi.mock('../../../../lib/search/tavily.js', () => ({ tavilySearch: vi.fn(), buildSearchAugmentedPrompt: vi.fn() }));

const REGISTRY: ModelRegistry = {
  backends: [{ id: 'ollama', label: 'Ollama' }],
  models: [{ id: 'ollama-test', apiModelId: 'llama3:8b', label: 'Llama 3 (test)', backend: 'ollama' }],
};
vi.mock('../modelConfigCache.js', () => ({
  resolveModelEntry: (_cfg: string, id: string) => REGISTRY.models.find(m => m.id === id),
  getMainRegistry: () => REGISTRY,
  resetModelMapCache: vi.fn(),
  resolveDebateTierModel: vi.fn(),
}));

import { generateText, generateChatStream } from '../embeddings.js';
import { resetOllamaFallbackWarning } from '../../../../lib/ai-client/providers/ollama.js';

// The /api/chat reply (t/3432): one JSON line. The /api/ps read before it gets the same body, which lists no models.
function ollamaOk(): Response {
  return new Response(JSON.stringify({ model: 'llama3:8b', message: { content: 'hi' }, done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
}
const allUrls = (): string[] => h.fetchMock.mock.calls.map(c => String(c[0]));
const requestedUrls = (): string[] => allUrls().filter(u => !u.endsWith('/api/ps'));
/** Where the loaded-window reads went: they must reach the same server as the request (t/1513). */
const psUrls = (): string[] => allUrls().filter(u => u.endsWith('/api/ps'));
const savePrefs = (prefs: object): void => fs.writeFileSync(path.join(h.userData, 'preferences.json'), JSON.stringify(prefs));

beforeAll(() => { h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ollama-url-')); });
afterAll(() => { fs.rmSync(h.userData, { recursive: true, force: true }); });
beforeEach(() => {
  h.fetchMock.mockReset();
  h.fetchMock.mockImplementation(async () => ollamaOk());
  h.records.length = 0;
  resetOllamaFallbackWarning();
  fs.rmSync(path.join(h.userData, 'preferences.json'), { force: true });
});

describe('a registry Ollama model reaches the saved server (t/1513)', () => {
  it('generateText posts to the saved ollamaBaseUrl', async () => {
    savePrefs({ viewMode: 'simple', ollamaBaseUrl: 'http://remote:11434' });
    await generateText('hello', 'ollama-test');
    expect(requestedUrls()).toEqual(['http://remote:11434/api/chat']);
    expect(psUrls()).toEqual(['http://remote:11434/api/ps']);
    expect(h.records.some(r => r.level === 'warn' && /falling back to/.test(r.message ?? ''))).toBe(false);
  });

  it('generateChatStream posts to the saved ollamaBaseUrl', async () => {
    savePrefs({ viewMode: 'simple', ollamaBaseUrl: 'http://remote:11434' });
    await generateChatStream('system', [{ role: 'user', content: 'hi' }], vi.fn(), 'ollama-test');
    expect(requestedUrls()).toEqual(['http://remote:11434/api/chat']);
    expect(psUrls()).toEqual(['http://remote:11434/api/ps']);
  });

  it('with no saved URL the request goes to the default server and the provider logs its fallback WARN', async () => {
    await generateText('hello', 'ollama-test');
    expect(requestedUrls()).toEqual(['http://localhost:11434/api/chat']);
    expect(psUrls()).toEqual(['http://localhost:11434/api/ps']);
    expect(h.records.some(r => r.level === 'warn' && /falling back to http:\/\/localhost:11434/.test(r.message ?? ''))).toBe(true);
  });

  it('WARNs once per process: two default-localhost calls record one fallback WARN', async () => {
    await generateText('hello', 'ollama-test');
    await generateText('again', 'ollama-test');
    expect(requestedUrls()).toEqual(['http://localhost:11434/api/chat', 'http://localhost:11434/api/chat']);
    expect(psUrls()).toEqual(['http://localhost:11434/api/ps', 'http://localhost:11434/api/ps']);
    expect(h.records.filter(r => r.level === 'warn' && /falling back to/.test(r.message ?? ''))).toHaveLength(1);
  });
});

describe('a JSON request reaches an Ollama model (t/3434)', () => {
  const sentBody = (): Record<string, unknown> => JSON.parse(String((h.fetchMock.mock.calls.find(c => String(c[0]).endsWith('/api/chat'))![1] as RequestInit).body)) as Record<string, unknown>;

  it('jsonMode asks Ollama for JSON', async () => {
    await generateText('hello', 'ollama-test', undefined, { jsonMode: true });
    expect(sentBody().format).toBe('json');
  });

  it('without jsonMode the request asks for no format', async () => {
    await generateText('hello', 'ollama-test');
    expect(sentBody()).not.toHaveProperty('format');
  });
});
