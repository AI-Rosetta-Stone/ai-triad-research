// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4018: generateText hands the serving link's backend to mapUsage, so a Claude reply keeps its stored and re-read input.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l() } };
});
vi.mock('../../../../lib/ai-client/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../../../../lib/ai-client/index.js')>()),
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  callProvider: vi.fn(async () => ({ text: 'ok', usage: { promptTokens: 1000, completionTokens: 200, cachedTokens: 4000, cacheWriteTokens: 2000, totalTokens: 1200 } })),
}));

import { generateText } from '../ai/aiBackends.js';

describe('generateText token counts (t/4018)', () => {
  it('a Claude reply counts every input token and keeps the split for pricing', async () => {
    const r = await generateText('p', 'claude-haiku-5-5', undefined, undefined, 'test-key', { noFallback: true });
    expect(r.tokenUsage).toMatchObject({ inputTokens: 7000, outputTokens: 200, totalTokens: 7200, priced: { promptTokens: 1000, cachedTokens: 4000, cacheWriteTokens: 2000 } });
  });
});
