// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/915 (TL p/16#551, SO p/252#122): the WIRING of the two-figure BYOK per-minute limit into POST /api/ai/generate,
// through the real handler. The rate limiter is stubbed to refuse and echo the limit it was asked to enforce, so the
// handler stops at the limiter (no provider call) and the 429 body's `limit` is exactly the RPM the handler chose:
// 120 for a call on the user's own key (stored or sent), 30 for the shared-pool fallback, none for an admin.
// byokRpm.test.ts covers the helper and the limiter; this proves the handler really calls the helper.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ admin: false, stored: [] as string[] }));
const BYOK = { level: 'byok', allowedBackends: ['gemini'], limits: { requestsPerMinute: 120, tokensPerDay: 2_000_000 } };

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../community/community.js', async (orig) => ({ ...(await orig<typeof import('../community/community.js')>()), isAdmin: () => h.admin }));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), getStoredUserKeysBeforeFreePool: async () => h.stored }));
vi.mock('../routes/generationContext.js', () => ({
  resolveGenerationContext: () => ({ tier: BYOK, isFree: false, limitKey: 'testuser', effectiveModel: 'gemini-2.5-flash', backend: 'gemini' }),
  enforceBackendAllowed: () => false,
  enforceAnonDebateGate: () => false,
}));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: vi.fn(() => ({ allowed: true })),
  // Refuse and echo the limit we were asked to enforce: the handler returns here, before any provider call.
  checkRequestRate: vi.fn((_key: string, limit: number) => ({ allowed: false, limit, current: limit, retryAfterMs: 1000 })),
  checkTokenLimit: vi.fn(() => ({ allowed: true })),
  recordTokenUsage: vi.fn(() => null),
  nextDailyResetUtc: vi.fn(() => '2026-12-02'),
}));

import { registerAiRoutes } from '../routes/ai.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
registerAiRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, {} as never);
const generate = handlers['POST /api/ai/generate'];

async function post(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> | undefined; headers: Record<string, string> }> {
  const out: { status: number; body?: Record<string, unknown>; headers: Record<string, string> } = { status: 200, headers: {} };
  const res = {
    writableEnded: false, headersSent: false, setHeader: (k: string, v: string) => { out.headers[k] = v; }, on: vi.fn(), write: vi.fn(() => true),
    writeHead: (s: number) => { out.status = s; },
    end: (b?: string) => { out.body = b ? JSON.parse(b) : undefined; },
  } as unknown as ServerResponse;
  const req = { headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn() } as unknown as IncomingMessage;
  await generate(req, res, { prompt: 'hello', model: 'gemini-2.5-flash', ...body });
  return out;
}

beforeEach(() => { h.admin = false; h.stored = []; });

describe('t/915: POST /api/ai/generate picks the per-minute limit by whose key the call runs on', () => {
  it('no sent key and no stored key (shared-pool fallback): the limiter is asked for 30', async () => {
    const r = await post({});
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ rate_limit_source: 'per_user_rpm', limit: 30 });
  });

  it("a stored Settings key: the limiter is asked for the BYOK tier's 120", async () => {
    h.stored = ['AIza-stored'];
    expect((await post({})).body).toMatchObject({ limit: 120 });
  });

  it("a key sent with the request: the limiter is asked for 120", async () => {
    expect((await post({ apiKey: 'AIza-client' })).body).toMatchObject({ limit: 120 });
  });

  // t/972 (TL p/16#602): the client paces from its first call, so the limit it is held to rides on the response.
  it('the response announces the limit the handler chose, in X-AI-Rpm-Limit', async () => {
    const first = await post({});
    expect(first.headers['X-AI-Rpm-Limit']).toBe('30');
    expect(first.headers['X-AI-Rpm-Replicas']).toBe('1');
    h.stored = ['AIza-stored'];
    expect((await post({})).headers['X-AI-Rpm-Limit']).toBe('120');
  });

  it('an admin gets no limit header (exempt from the limiter)', async () => {
    h.admin = true;
    expect((await post({})).headers['X-AI-Rpm-Limit']).toBeUndefined();
  });

  it('an admin is never asked for a limit at all (the per-minute check is skipped)', async () => {
    h.admin = true;
    const r = await post({});
    expect(r.body).not.toMatchObject({ rate_limit_source: 'per_user_rpm' }); // got past the limiter
  });
});
