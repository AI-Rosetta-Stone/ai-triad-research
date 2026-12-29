// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3682: the refresh lists OpenAI, Kimi (moonshot) and xAI. The vendor lists here are WRITTEN BY HAND from the id
// shapes in ai-models.json; none was recorded from a live API.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let fileContent = '';
vi.mock('fs', () => ({
  default: {
    readFileSync: () => fileContent,
    writeFileSync: (_path: string, data: string) => { fileContent = data; },
  },
}));

import { refreshAIModels, type RefreshResult } from './modelDiscovery.js';

/** Shaped like OpenAI's whole catalog: most of it is not a current text chat model. */
const OPENAI_LIST = [
  ...['gpt-3.5-turbo', 'gpt-3.5-turbo-0125', 'gpt-3.5-turbo-1106', 'gpt-3.5-turbo-16k', 'gpt-3.5-turbo-instruct', 'gpt-4', 'gpt-4-0613', 'gpt-4-turbo', 'gpt-4-turbo-2024-04-09'],
  ...['gpt-4o', 'gpt-4o-2024-05-13', 'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20', 'gpt-4o-mini', 'gpt-4o-mini-2024-07-18', 'gpt-4o-mini-search-preview', 'gpt-4o-mini-tts', 'gpt-4o-audio-preview', 'gpt-4o-realtime-preview', 'gpt-4o-transcribe'],
  ...['gpt-4.1', 'gpt-4.1-2025-04-14', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-5', 'gpt-5-chat-latest', 'gpt-5-mini', 'gpt-5-nano', 'gpt-5-pro', 'gpt-5-codex', 'gpt-5-search-api'],
  ...['gpt-5.1', 'gpt-5.1-codex-max', 'gpt-5.2', 'gpt-5.2-pro', 'gpt-5.3-codex', 'gpt-5.3-chat-latest', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.4-pro', 'gpt-5.5', 'gpt-5.5-2026-04-23', 'gpt-5.5-pro'],
  ...['gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-image-1', 'gpt-image-2', 'gpt-audio', 'gpt-realtime'],
  ...['o1', 'o1-pro', 'o3', 'o3-mini', 'o4-mini', 'o4-mini-deep-research', 'chatgpt-4o-latest'],
  ...['dall-e-3', 'sora-2', 'whisper-1', 'tts-1', 'text-embedding-3-large', 'omni-moderation-latest', 'babbage-002', 'davinci-002', 'computer-use-preview'],
];

const entry = (backend: string, id: string, apiModelId: string, extra: Record<string, unknown> = {}) => ({ id, apiModelId, label: id, backend, ...extra });
const openai = (api: string, extra: Record<string, unknown> = {}) => entry('openai', `openai-${api}`, api, extra);
const kimi = entry('moonshot', 'moonshot-kimi-k3.1-pro', 'kimi-k3.1-pro', { fixedTemperature: 1, minTimeoutMs: 600_000, picker: { label: 'K3.1 Pro', order: 10 } });
const grok = entry('xai', 'xai-grok-4-6', 'grok-4.6', { minTimeoutMs: 400_000 });
const glm = entry('zai', 'zai-glm-5-3', 'glm-5.3');

function seed(models: ReturnType<typeof entry>[]): void {
  fileContent = JSON.stringify({
    backends: ['openai', 'moonshot', 'xai', 'zai'].map((id) => ({ id, label: id })),
    models,
    defaults: {},
    debateTiers: {},
    fallbackChains: {},
    lastRefreshed: null,
  });
}

const stored = (): Record<string, unknown>[] => (JSON.parse(fileContent) as { models: Record<string, unknown>[] }).models;
const added = (r: RefreshResult): string[] => r.modelChanges!.added.map((m) => m.apiModelId).sort();
const removed = (r: RefreshResult): string[] => r.modelChanges!.removed.map((m) => m.apiModelId).sort();

let lists: Record<string, string[] | number | string>;
// A key only for the vendors a test lists: a keyed vendor with no chat models and nothing registered reads as a partial list.
const deps = { loadApiKey: (b: string): string | null => (b in lists ? 'test-key' : null), repoRoot: '/fake', codeReferencedIds: [] };
const run = (opts: Parameters<typeof refreshAIModels>[1] = { dryRun: true, skipBackends: ['ollama'] }) => refreshAIModels(deps, opts);
const accept = (r: RefreshResult) => run({ skipBackends: ['ollama'], accept: { proposal: r.proposal!, approvedBy: 'Test', reason: 'test', principal: 'test' } });
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  lists = {};
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const host = ['openai', 'moonshot', 'x.ai'].find((h) => String(url).includes(`api.${h}`));
    const list = lists[host === 'x.ai' ? 'xai' : host!];
    if (typeof list === 'number') return new Response('no', { status: list });
    if (typeof list === 'string') return new Response(list, { status: 200 });
    return new Response(JSON.stringify({ data: (list ?? []).map((id) => ({ id })) }), { status: 200 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); warn.mockRestore(); });

describe('OpenAI', () => {
  it("offers only the newest text chat model of each family from the whole catalog", async () => {
    seed([]);
    lists = { openai: OPENAI_LIST };
    const result = await run();
    expect(result.openai.ok).toBe(true);
    expect(added(result)).toEqual([
      'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.5', 'gpt-5.5-pro', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-6.2-astra', 'gpt-6.2-sol',
      'o1-pro', 'o3', 'o4-mini',
    ]);
    expect(result.modelChanges!.added.find((m) => m.apiModelId === 'gpt-5.5')).toMatchObject({ id: 'openai-gpt-5.5', label: 'GPT-5.5' });
  });

  it('warns about a new id it cannot read, and keeps one already registered', async () => {
    seed([openai('gpt-4o'), openai('gpt-5.5')]);
    lists = { openai: ['gpt-4o', 'gpt-4o-mini', 'gpt-5.5'] };
    const result = await run();
    expect(result.modelChanges).toMatchObject({ added: [], removed: [] });
    expect(warn.mock.calls.flat().join(' ')).toContain('gpt-4o-mini');
  });

  it('proposes removing registered dated, image and superseded entries, and writes nothing without an accept', async () => {
    seed([openai('gpt-5.5', { label: 'Hand label', picker: { label: 'GPT-5.5', order: 1 }, minTimeoutMs: 300_000 }), openai('gpt-5.5-2026-04-23'), openai('gpt-image-1'), openai('gpt-5.4')]);
    lists = { openai: ['gpt-5.5', 'gpt-5.5-2026-04-23', 'gpt-image-1', 'gpt-5.4'] };
    const before = fileContent;
    const result = await run({ skipBackends: ['ollama'] });
    expect(removed(result)).toEqual(['gpt-5.4', 'gpt-5.5-2026-04-23', 'gpt-image-1']);
    expect(result.written).toBe(false);
    expect(fileContent).toBe(before);

    expect((await accept(result)).written).toBe(true);
    expect(stored()).toEqual([expect.objectContaining({ label: 'Hand label', picker: { label: 'GPT-5.5', order: 1 }, minTimeoutMs: 300_000 })]);
  });
});

describe('Kimi and xAI', () => {
  it('gives a new Kimi model the temperature and timeout its calls need, and leaves hand-set values alone', async () => {
    seed([kimi]);
    lists = { moonshot: ['kimi-k3.1-pro', 'kimi-k4-pro-max', 'moonshot-v1-8k', 'kimi-k3-code'] };
    const result = await run();
    expect(added(result)).toEqual(['kimi-k4-pro-max']);
    expect(removed(result)).toEqual([]);
    await accept(result);
    expect(stored().find((m) => m.apiModelId === 'kimi-k4-pro-max')).toMatchObject({ id: 'moonshot-kimi-k4-pro-max', fixedTemperature: 1, minTimeoutMs: 400_000 });
    expect(stored().find((m) => m.apiModelId === 'kimi-k3.1-pro')).toMatchObject({ fixedTemperature: 1, minTimeoutMs: 600_000, label: kimi.label });
  });

  it('names a new Grok model as the registry does, without image models', async () => {
    seed([grok]);
    lists = { xai: ['grok-4.6', 'grok-4.7', 'grok-imagine-image', 'grok-code-fast-1'] };
    const result = await run();
    expect(result.modelChanges!.added).toEqual([expect.objectContaining({ id: 'xai-grok-4-7', apiModelId: 'grok-4.7' })]);
  });
});

describe('what changes nothing', () => {
  const all = [openai('gpt-5.5'), openai('gpt-5.4'), kimi, grok, glm];

  it('no key: each says so and keeps its entries', async () => {
    seed(all);
    const result = await refreshAIModels({ ...deps, loadApiKey: () => null }, { dryRun: true, skipBackends: ['ollama'] });
    for (const b of ['openai', 'moonshot', 'xai'] as const) expect(result[b], b).toMatchObject({ ok: false, error: 'No API key configured' });
    expect(result.modelChanges).toMatchObject({ added: [], removed: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([['an HTTP error', 500], ['a cut-short body', '{"data":[{"id":"gpt-'], ['a reply with no list', '{}']])('%s: nothing is removed', async (_name, reply) => {
    seed(all);
    lists = { openai: reply, moonshot: reply, xai: reply };
    const result = await run();
    for (const b of ['openai', 'moonshot', 'xai'] as const) expect(result[b].ok, b).toBe(false);
    expect(result.modelChanges).toMatchObject({ added: [], removed: [] });
  });

  it('a list missing most of what is registered is refused as partial', async () => {
    seed(all);
    lists = { openai: [], moonshot: ['kimi-k3.1-pro'], xai: ['grok-4.6'] };
    expect((await run()).refusal?.reason).toBe('suspected-partial-catalog');
  });

  it('Z.AI is not asked, and the result says why', async () => {
    seed(all);
    lists = { openai: ['gpt-5.5', 'gpt-5.4'], moonshot: ['kimi-k3.1-pro'], xai: ['grok-4.6'] };
    const result = await run();
    expect(result.zai).toMatchObject({ ok: false, count: 1, error: expect.stringContaining('no model list') });
    expect(removed(result)).not.toContain('glm-5.3');
  });
});

describe('where each key goes', () => {
  const HOSTS = {
    openai: 'https://api.openai.com/v1/models',
    moonshot: 'https://api.moonshot.ai/v1/models',
    xai: 'https://api.x.ai/v1/models',
  } as const;
  const only = (keys: Record<string, string>) => ({ ...deps, loadApiKey: (b: string): string | null => keys[b] ?? null });

  afterEach(() => { vi.unstubAllEnvs(); });

  it("sends each vendor its own key, at its own address, and nowhere else", async () => {
    seed([openai('gpt-5.5'), kimi, grok]);
    lists = { openai: ['gpt-5.5'], moonshot: ['kimi-k3.1-pro'], xai: ['grok-4.6'] };
    await refreshAIModels(only({ openai: 'key-openai', moonshot: 'key-moonshot', xai: 'key-xai' }), { dryRun: true, skipBackends: ['ollama'] });
    const sent = vi.mocked(fetch).mock.calls.map(([url, init]) => [String(url), (init?.headers as Record<string, string>).Authorization]);
    expect(sent.sort()).toEqual(Object.entries(HOSTS).map(([b, url]) => [url, `Bearer key-${b}`]).sort());
  });

  it.each(Object.keys(HOSTS))("refuses to send another backend's key to %s", async (backend) => {
    vi.stubEnv('GROQ_API_KEY', 'key-groq');
    seed([]);
    await expect(refreshAIModels(only({ [backend]: 'key-groq' }), { dryRun: true, skipBackends: ['ollama'] }))
      .rejects.toMatchObject({ refusalKind: 'AIApiKeyForeignCredentialRefused' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('writes a key as *** when the error holds it', async () => {
    const key = 'sk-secret\npart';
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError(`Headers.append: "Bearer ${key}" is an invalid header value.`); }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    seed([openai('gpt-5.5')]);
    const result = await refreshAIModels(only({ openai: `${key}\n` }), { dryRun: true, skipBackends: ['ollama'] });
    expect(result.openai.error).toContain('Bearer ***');
    expect(JSON.stringify([result, error.mock.calls])).not.toContain('sk-secret');
    error.mockRestore();
  });
});
