// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3523: what Tavily is asked for POST /api/ai/generate with search, through the real route, usage wrapper and search path.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage } from 'http';

const h = vi.hoisted(() => ({ callProvider: vi.fn(), tavily: vi.fn() }));
const TIER = { level: 'byok', allowedBackends: ['claude'], pinnedModel: undefined, limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false };

vi.mock('../../../../lib/ai-client/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../../lib/ai-client/index.js')>()),
  callProvider: h.callProvider, withRetry: async (fn: () => Promise<unknown>) => fn(),
}));
vi.mock('../../../../lib/search/tavily.js', async (orig) => ({ ...(await orig<typeof import('../../../../lib/search/tavily.js')>()), tavilySearch: h.tavily }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));
vi.mock('../config.js', async (orig) => ({
  ...(await orig<typeof import('../config.js')>()),
  hasApiKey: async () => true, getApiKey: async () => 'test-key', getPaidGeminiFallbackKey: async () => null,
}));
vi.mock('../ai/proxyTiers.js', () => ({ resolveTier: () => TIER, isBackendAllowed: () => true, parseFreeTierKeys: () => [], byokGeminiFallbackApplies: () => false }));
vi.mock('../storage/allowlistStore.js', () => ({ isAllowlisted: () => false }));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: () => ({ allowed: true }), checkRequestRate: () => ({ allowed: true }), checkTokenLimit: () => ({ allowed: true }),
  recordTokenUsage: () => null, nextDailyResetUtc: () => '',
}));
vi.mock('../routes/dailyTokenGate.js', () => ({
  reserveDailyTokens: async () => ({ ok: true, hold: null }), refuseDailyReserve: vi.fn(), settleDailyTokens: async () => undefined,
  assumedOutputCapTokens: () => 1_000, estimateUsage: () => ({ inputTokens: 0, outputTokens: 0 }), getDailyTokenBudget: vi.fn(), bookDailyTokens: async () => undefined,
  reservePaidFallback: async () => ({ proceed: false, reason: 'x' }), estimateCallTokens: () => 1_000, dailyTokenBudgetHealth: () => ({ store: 'unused', durable: false }),
}));

import { createRouter } from '../httpKit.js';
import { registerAiRoutes } from '../routes/ai.js';
import { runWithUser } from '../security/userContext.js';

const PROMPT = `Fixed instructions. ${'x'.repeat(500)} The claim is at the end.`;

async function generate(extra: Record<string, unknown>): Promise<number> {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => Promise<unknown> }> = [];
  registerAiRoutes(createRouter(routes as never) as never, { emitToUser: () => {}, topic: { current: async () => ({}) } } as never);
  const res = { statusCode: 0, writableEnded: false, writeHead(code: number) { res.statusCode = code; return res; }, setHeader: () => {}, end() { res.writableEnded = true; return res; }, write: () => true, on: () => res };
  const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' }, on: () => {} } as unknown as IncomingMessage;
  const user = { principalName: 'p', idp: 'aad', storageUserId: 'u1', isAnonymous: false };
  await runWithUser(user, () => routes.find(r => r.method === 'POST' && r.path === '/api/ai/generate')!.handler(req, res, { prompt: PROMPT, model: 'claude-haiku-5-5', search: true, apiKey: 'byok-key', ...extra }));
  return res.statusCode;
}
const asked = (): unknown => h.tavily.mock.calls[0]?.[0];

describe('POST /api/ai/generate with search: the query Tavily is asked (t/3523)', () => {
  beforeEach(() => {
    h.callProvider.mockReset().mockResolvedValue({ text: 'answer', usage: {} });
    h.tavily.mockReset().mockResolvedValue({ answer: 'a', results: [] });
  });

  it('is the searchQuery the caller sends, in place of the prompt', async () => {
    expect(await generate({ searchQuery: 'the claim' })).toBe(200);
    expect(asked()).toBe('the claim');
  });

  it('is cut to 400 characters', async () => {
    await generate({ searchQuery: 'c'.repeat(1_000) });
    expect(asked()).toBe('c'.repeat(400));
  });

  it.each([['none is sent', {}], ['it is blank', { searchQuery: '   ' }], ['it is not a string', { searchQuery: { claim: 'x' } }]])('is the start of the prompt when %s', async (_name, extra) => {
    expect(await generate(extra)).toBe(200);
    expect(asked()).toBe(PROMPT.slice(0, 400));
  });
});
