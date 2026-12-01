// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/922 (SO p/252#124, TL p/16#554): POST /api/ai/chat-stream also falls back to the shared free pool for a signed-in
// BYOK caller with no key, so it must pick its per-minute limit the way generate does (t/915): 120 on the user's own key
// (sent with the request, or stored in Settings), 30 on the pool fallback. Through the real handler; the rate limiter is
// stubbed to refuse and record the limit it was asked to enforce, so the handler stops there (no provider call). Reverting
// the call site must fail the pool-fallback case. Inquiry has no pool fallback (it never reads the pool), so it is not
// covered here.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ stored: [] as string[], asked: [] as number[] }));
const BYOK = { level: 'byok', allowedBackends: ['gemini'], limits: { requestsPerMinute: 120, tokensPerDay: 2_000_000 } };

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), getStoredUserKeysBeforeFreePool: async () => h.stored }));
vi.mock('../routes/generationContext.js', () => ({
  resolveGenerationContext: () => ({ tier: BYOK, isFree: false, limitKey: 'testuser', effectiveModel: 'gemini-2.5-flash', backend: 'gemini' }),
  enforceBackendAllowed: () => false,
  enforceAnonDebateGate: () => false,
}));
vi.mock('../ai/proxyTiers.js', async (orig) => ({ ...(await orig<typeof import('../ai/proxyTiers.js')>()), isBackendAllowed: () => true }));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: vi.fn(() => ({ allowed: true })),
  // Refuse and record the limit we were asked to enforce: the handler returns here, before any provider call.
  checkRequestRate: vi.fn((_key: string, limit: number) => { h.asked.push(limit); return { allowed: false, limit, current: limit, retryAfterMs: 1000 }; }),
  checkTokenLimit: vi.fn(() => ({ allowed: true })),
  recordTokenUsage: vi.fn(() => null),
  nextDailyResetUtc: vi.fn(() => '2026-12-02'),
}));

import { registerChatRoutes } from '../routes/chat.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
registerChatRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, {} as never);
const chatStream = handlers['POST /api/ai/chat-stream'];

async function post(body: Record<string, unknown>): Promise<number> {
  let status = 200;
  const res = {
    writableEnded: false, headersSent: false, setHeader: vi.fn(), on: vi.fn(), write: vi.fn(() => true), end: vi.fn(),
    writeHead: (s: number) => { status = s; },
  } as unknown as ServerResponse;
  const req = { headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn() } as unknown as IncomingMessage;
  await chatStream(req, res, { messages: [{ role: 'user', content: 'hi' }], model: 'gemini-2.5-flash', ...body });
  return status;
}

beforeEach(() => { h.stored = []; h.asked = []; });

describe('t/922: POST /api/ai/chat-stream picks the per-minute limit by whose key the call runs on', () => {
  it('no sent key and no stored key (shared-pool fallback): the limiter is asked for 30', async () => {
    expect(await post({})).toBe(429);
    expect(h.asked).toEqual([30]);
  });

  it("a stored Settings key: the limiter is asked for the BYOK tier's 120", async () => {
    h.stored = ['AIza-stored'];
    expect(await post({})).toBe(429);
    expect(h.asked).toEqual([120]);
  });

  it('a key sent with the request: the limiter is asked for 120', async () => {
    expect(await post({ apiKey: 'AIza-client' })).toBe(429);
    expect(h.asked).toEqual([120]);
  });
});
