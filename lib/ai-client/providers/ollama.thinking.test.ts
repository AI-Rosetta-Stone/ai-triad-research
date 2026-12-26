// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3423: a discovered model that reasons first gets an output allowance for both the reasoning and the answer.

import { describe, it, expect, afterEach } from 'vitest';
import type { FetchFn } from '../types.js';
import { discoverOllamaModels } from '../../electron-shared/modelDiscovery.js';
import { clearDynamicModels } from '../registry.js';
import { generateViaOllama, OLLAMA_THINKING_MIN_MAX_TOKENS } from './ollama.js';

const BASE = 'http://gpu-box:11434';
const CAPABILITIES: Record<string, string[]> = { 'reasoner:latest': ['completion', 'thinking'], 'plain:latest': ['completion'] };

let sent: number[] = [];
const server: FetchFn = (async (url: string, init?: { body?: string }) => {
  const body = init?.body ? JSON.parse(init.body) as { model: string; options: { num_predict: number } } : undefined;
  if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: Object.keys(CAPABILITIES).map((name) => ({ name })) }));
  if (url.endsWith('/api/show')) return new Response(JSON.stringify({ capabilities: CAPABILITIES[body!.model] }));
  if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
  sent.push(body!.options.num_predict);
  return new Response(JSON.stringify({ message: { content: 'ok' }, done: true, done_reason: 'stop' }));
}) as unknown as FetchFn;

const budgetFor = async (model: string, maxTokens?: number): Promise<number> => {
  sent = [];
  await generateViaOllama(server, 'q', model, '', { baseUrl: BASE, timeoutMs: 1000, ...(maxTokens === undefined ? {} : { maxTokens }) });
  return sent[0];
};

afterEach(() => clearDynamicModels());

describe('Ollama output allowance (t/3423)', () => {
  it('discovery marks the model that lists `thinking`, and only that one', async () => {
    const found = await discoverOllamaModels(BASE, server);
    expect(found.filter((m) => m.thinks_by_default).map((m) => m.apiModelId)).toEqual(['reasoner:latest']);
    expect(found.map((m) => m.minTimeoutMs)).toEqual([900_000, 300_000]); // room to write what it is allowed to
  });

  it('raises a reasoning model to the minimum, whether or not the caller set a budget', async () => {
    await discoverOllamaModels(BASE, server);
    expect(await budgetFor('reasoner:latest')).toBe(OLLAMA_THINKING_MIN_MAX_TOKENS);
    expect(await budgetFor('reasoner:latest', 500)).toBe(OLLAMA_THINKING_MIN_MAX_TOKENS);
    expect(await budgetFor('reasoner:latest', 64_000)).toBe(64_000);
  });

  it('leaves other models as they were', async () => {
    await discoverOllamaModels(BASE, server);
    expect(await budgetFor('plain:latest')).toBe(8192);
    expect(await budgetFor('plain:latest', 500)).toBe(500);
  });
});
