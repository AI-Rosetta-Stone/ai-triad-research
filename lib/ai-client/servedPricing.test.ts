// Copyright (c) 2026 Snover International LLC. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAIClient } from './client.js';
import { priceCall } from './servedPricing.js';
import type { ModelRegistry } from './registry.js';

// One million input tokens per call, so a call costs exactly the entry's input price.
const REGISTRY: ModelRegistry = {
  backends: [],
  models: [
    { id: 'azure-gpt-4o', apiModelId: 'gpt-4o', backend: 'azure' },
    { id: 'azure-gpt-4o-mini', apiModelId: 'gpt-4o-mini', backend: 'azure' },
    { id: 'azure-new', apiModelId: 'gpt-new', backend: 'azure' },
    { id: 'openai-gpt-4o', apiModelId: 'gpt-4o', backend: 'openai' },
    { id: 'openai-big', apiModelId: 'gpt-big', backend: 'openai' },
    { id: 'azure-unpriced', apiModelId: 'gpt-unpriced', backend: 'azure' },
  ],
  pricing: {
    'azure-gpt-4o': { inputPer1M: 2, outputPer1M: 8 },
    'azure-gpt-4o-mini': { inputPer1M: 0.2, outputPer1M: 0.8 },
    'azure-new': { inputPer1M: 9, outputPer1M: 30 },
    'openai-gpt-4o': { inputPer1M: 3, outputPer1M: 12 },
    // Priced above every Azure entry: neither its price nor its worst case may come from here.
    'openai-big': { inputPer1M: 100, outputPer1M: 400 },
  },
};
const RETRY = { maxRetries: 1, strategy: 'exponential' as const, maxBackoffS: 0 };

function client(served: string | undefined) {
  const fetch = vi.fn(async () => new Response(JSON.stringify({
    ...(served ? { model: served } : {}),
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1_000_000, completion_tokens: 0, total_tokens: 1_000_000 },
  }), { status: 200 }));
  vi.stubEnv('AZURE_OPENAI_ENDPOINT', 'https://example.openai.azure.com');
  return { fetch, ai: createAIClient({ fetch, resolveApiKey: () => 'test-key' }, REGISTRY, RETRY) };
}

describe('createAIClient — an Azure reply is priced by the model that answered (t/3875)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { warn.mockRestore(); vi.unstubAllEnvs(); });

  const priceWarned = (): boolean => warn.mock.calls.some((c) => String(c[0]).includes('has no Azure price'));

  it.each([
    ['another model with an Azure price', 'gpt-new', 9],
    ['a dated name of that other model', 'gpt-new-2026-07-09', 9],
    ['a dated name of the same model', 'gpt-4o-2024-08-06', 2],
    ['a different model sharing a prefix', 'gpt-4o-mini', 0.2],
    ['no model name', undefined, 2],
  ])('%s', async (_label, served, usd) => {
    const { ai } = client(served);
    const r = await ai.generateText('p', 'azure-gpt-4o');
    expect(r.estimatedCostUsd).toBeCloseTo(usd, 6);
    expect(ai.getCostSummary()).toMatchObject({ pricedCalls: 1, unpricedCalls: 0 });
    expect(ai.getCostSummary().limitCostUsd).toBeCloseTo(usd, 6);
    expect(priceWarned()).toBe(false);
  });

  it.each([
    ['no registry entry', 'gpt-mystery'],
    ['a price on another backend only', 'gpt-big'],
    ['an Azure entry without a price', 'gpt-unpriced'],
  ])('%s: the cost is unknown, and a limit counts the highest Azure price', async (_label, served) => {
    const { ai, fetch } = client(served);
    const r = await ai.generateText('p', 'azure-gpt-4o', { maxCostUsd: 5 });
    expect(r.estimatedCostUsd).toBeUndefined();
    expect(ai.getCostSummary()).toEqual({ accumulatedCostUsd: 0, pricedCalls: 0, unpricedCalls: 1, limitCostUsd: 9 });
    expect(priceWarned()).toBe(true);
    await expect(ai.generateText('p', 'azure-gpt-4o', { maxCostUsd: 5 })).rejects.toThrow(/Budget exceeded/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('leaves other backends priced by the invoked id', () => {
    const usage = { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 };
    expect(priceCall(REGISTRY, 'openai-gpt-4o', 'gpt-new', usage)).toEqual({ estimatedUsd: 3, limitUsd: 3 });
  });
});
