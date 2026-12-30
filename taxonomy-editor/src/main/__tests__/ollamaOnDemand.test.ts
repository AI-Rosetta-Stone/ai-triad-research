// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3760: a saved `ollama:` id after a restart. The real generateText, overlay and discovery run; the server is a
 * pretend one behind Electron's fetch, so nothing reaches a real Ollama.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  saved: 'http://ollama.invalid:11434',
  models: ['made-up:32b'] as string[],
  down: false,
  urls: [] as string[],
  warnings: [] as string[],
}));

vi.mock('electron', () => ({
  net: { fetch: vi.fn(async (url: string) => {
    h.urls.push(url.replace(h.saved, ''));
    if (h.down) throw new Error('connect ECONNREFUSED');
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.endsWith('/api/tags')) return json({ models: h.models.map((name) => ({ name, details: {} })) });
    if (url.endsWith('/api/show')) return json({ model_info: {}, capabilities: ['completion'] });
    if (url.endsWith('/api/ps')) return json({ models: [] });
    return new Response(`${JSON.stringify({ model: h.models[0], message: { content: 'a reply' }, done: true, done_reason: 'stop' })}\n`, { status: 200 });
  }) },
  app: { getPath: () => '.', getAppPath: () => process.cwd(), isPackaged: false },
}));
vi.mock('../ollamaSettings.js', () => ({
  readOllamaBaseUrl: async () => h.saved,
  resolveOllamaTarget: async (model: string) => {
    const { getDynamicModels } = await import('../../../../lib/ai-client/index.js');
    const entry = getDynamicModels('ollama').find((m) => m.id === model);
    return { resolvedModel: entry?.apiModelId ?? model, baseUrl: entry?.baseUrl };
  },
}));
vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: '/fake/root', resolveDataPath: (sub: string) => sub }));
vi.mock('../apiKeyStore.js', () => ({ loadApiKey: vi.fn(() => null), hasApiKey: vi.fn(() => false) }));
vi.mock('../modelConfigCache.js', () => ({ resolveModelEntry: () => undefined, getMainRegistry: () => ({ models: [] }), resetModelMapCache: vi.fn() }));
vi.mock('../../../../lib/search/tavily.js', () => ({ tavilySearch: vi.fn(), buildSearchAugmentedPrompt: vi.fn() }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (e: { level: string; message: string; component: string }) => { if (e.level === 'warn' && e.component === 'ollamaOnDemand') h.warnings.push(e.message); } }),
}));

import { clearDynamicModels, dynamicModelId } from '../../../../lib/ai-client/index.js';
import { generateText } from '../embeddings.js';

const id = (name = 'made-up:32b', url = h.saved): string => dynamicModelId(url, name);
const listings = (): number => h.urls.filter((u) => u === '/api/tags').length;
const calls = (): number => h.urls.filter((u) => u === '/api/chat').length;
const failure = (p: Promise<unknown>): Promise<string> => p.then(() => 'no error', (e: Error) => e.message);

beforeEach(() => {
  clearDynamicModels();
  h.models = ['made-up:32b']; h.down = false; h.urls = []; h.warnings = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('a saved Ollama model after a restart (t/3760)', () => {
  it('the first call lists the server once and works, with a warning; the next does not list again', async () => {
    await expect(generateText('a prompt', id())).resolves.toMatchObject({ text: 'a reply', servedModel: id() });
    await generateText('another', id());
    expect(listings()).toBe(1);
    expect(calls()).toBe(2);
    expect(h.warnings).toHaveLength(1);
  });

  it('two calls made at once share one listing', async () => {
    await Promise.all([generateText('one', id()), generateText('two', id())]);
    expect(listings()).toBe(1);
    expect(calls()).toBe(2);
  });

  it('a server that cannot be reached is named with the model, and a later call tries again', async () => {
    h.down = true;
    const message = await failure(generateText('a prompt', id()));
    expect(message).toContain("Can't reach the Ollama server at http://ollama.invalid:11434");
    expect(message).toContain('made-up:32b');
    h.down = false;
    await expect(generateText('a prompt', id())).resolves.toMatchObject({ text: 'a reply' });
  });

  it('a model the server no longer has is refused, and no other model is called', async () => {
    h.models = ['another:7b'];
    await expect(failure(generateText('a prompt', id()))).resolves.toContain('no longer has the model "made-up:32b"');
    expect(calls()).toBe(0);
  });

  it('a model from a different server is refused without anything being sent', async () => {
    const elsewhere = id('made-up:32b', 'http://elsewhere.invalid:11434');
    await expect(failure(generateText('a prompt', elsewhere))).resolves.toContain('chosen on a different Ollama server');
    expect(h.urls).toEqual([]);
  });
});
