// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4586 AC (flagged missing post-deploy, t/4586#4): GET /health's unauth
// branch must expose githubCircuitOpen — an unauthenticated alert (DevOps's
// poller, t/4586#5) watches rate limit AND circuit state, not just rate limit.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const { mockIsAdmin } = vi.hoisted(() => ({ mockIsAdmin: vi.fn(() => false) }));
vi.mock('../community/community.js', () => ({ isAdmin: mockIsAdmin, getAdminUsers: vi.fn(() => []) }));

vi.mock('../eventLoopMonitor.js', () => ({ getLastEventLoopSample: vi.fn(() => null) }));

vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>();
  return { ...actual, hasApiKey: vi.fn(async () => true) };
});

vi.mock('../ai/proxyTiers.js', () => ({ parseFreeTierKeys: vi.fn(() => ['k1']), freeTierKeyCount: vi.fn(() => 1) }));

import { registerMetaRoutes } from '../routes/meta.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;

function makeRouter() {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
  return { router: { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: reg('PATCH'), del: reg('DELETE') }, handlers };
}

function fakeRes() {
  const res: Record<string, unknown> = {
    writableEnded: false, headersSent: false, _statusCode: 200, _body: undefined,
    writeHead: vi.fn((code: number) => { res._statusCode = code; res.headersSent = true; }),
    end: vi.fn((b?: string) => { res._body = b !== undefined ? JSON.parse(b) : undefined; res.writableEnded = true; }),
    setHeader: vi.fn(),
  };
  return res as unknown as ServerResponse & { _body: Record<string, unknown>; _statusCode: number };
}

function registerAndGetHealthHandler(
  circuitState: 'closed' | 'open' | 'half-open' | null,
  observedAt: string | null = '2026-01-01T00:00:00Z',
): Handler {
  const r = makeRouter();
  const githubBackend = circuitState === null ? null : {
    getRateLimitRemaining: () => 1234,
    getRateLimitResetsAt: () => '2026-01-01T00:00:00Z',
    getRateLimitObservedAt: () => observedAt,
    getCircuitState: () => circuitState,
  };
  registerMetaRoutes(r.router as never, { getGithubBackend: () => githubBackend, topic: { stats: () => ({}) }, defaultTopicId: 'ai-policy' } as unknown as ServerCtx);
  return r.handlers['GET /health'];
}

describe('GET /health (unauth): githubCircuitOpen', () => {
  beforeEach(() => { mockIsAdmin.mockReturnValue(false); });

  it('is null when there is no GitHub backend (Electron/local filesystem mode)', async () => {
    const health = registerAndGetHealthHandler(null);
    const res = fakeRes();
    await health({} as IncomingMessage, res);
    expect(res._body.githubCircuitOpen).toBeNull();
  });

  it('is false when the circuit is closed', async () => {
    const health = registerAndGetHealthHandler('closed');
    const res = fakeRes();
    await health({} as IncomingMessage, res);
    expect(res._body.githubCircuitOpen).toBe(false);
  });

  it('is true when the circuit is open', async () => {
    const health = registerAndGetHealthHandler('open');
    const res = fakeRes();
    await health({} as IncomingMessage, res);
    expect(res._body.githubCircuitOpen).toBe(true);
  });

  it('is false when the circuit is half-open (probing, not fully tripped)', async () => {
    const health = registerAndGetHealthHandler('half-open');
    const res = fakeRes();
    await health({} as IncomingMessage, res);
    expect(res._body.githubCircuitOpen).toBe(false);
  });
});

describe('GET /health (unauth): githubRateLimitObservedAt (t/4699)', () => {
  beforeEach(() => { mockIsAdmin.mockReturnValue(false); });

  it('is null when there is no GitHub backend (Electron/local filesystem mode)', async () => {
    const health = registerAndGetHealthHandler(null);
    const res = fakeRes();
    await health({} as IncomingMessage, res);
    expect(res._body.githubRateLimitObservedAt).toBeNull();
  });

  it('is null when the backend has never observed a real rate-limit header', async () => {
    const health = registerAndGetHealthHandler('closed', null);
    const res = fakeRes();
    await health({} as IncomingMessage, res);
    expect(res._body.githubRateLimitObservedAt).toBeNull();
  });

  it('carries the ISO timestamp of the last observation, distinct from resetsAt', async () => {
    const health = registerAndGetHealthHandler('closed', '2026-11-06T14:59:00.000Z');
    const res = fakeRes();
    await health({} as IncomingMessage, res);
    expect(res._body.githubRateLimitObservedAt).toBe('2026-11-06T14:59:00.000Z');
    expect(res._body.githubRateLimitResetsAt).toBe('2026-01-01T00:00:00Z');
    expect(res._body.githubRateLimitObservedAt).not.toBe(res._body.githubRateLimitResetsAt);
  });
});

// t/503#22 (TL #5566 review): with shared overlay state off, or on but not draining, /health carries no
// sharedOverlayDrain key at all; while draining it carries the counts.
describe('GET /health (unauth): sharedOverlayDrain', () => {
  beforeEach(() => { mockIsAdmin.mockReturnValue(false); vi.unstubAllEnvs(); });

  function healthWithDrain(status: unknown): Handler {
    const r = makeRouter();
    const githubBackend = {
      getRateLimitRemaining: () => 1, getRateLimitResetsAt: () => null, getRateLimitObservedAt: () => null,
      getCircuitState: () => 'closed', getSharedOverlayDrainStatus: vi.fn(async () => status),
    };
    registerMetaRoutes(r.router as never, { getGithubBackend: () => githubBackend, topic: { stats: () => ({}) }, defaultTopicId: 'ai-policy' } as unknown as ServerCtx);
    return r.handlers['GET /health'];
  }

  it('is absent when shared state is off (the backend reports null), even with DRAINING=1', async () => {
    vi.stubEnv('OVERLAY_SHARED_STATE_DRAINING', '1');
    const res = fakeRes();
    await healthWithDrain(null)({} as IncomingMessage, res);
    expect(res._body).not.toHaveProperty('sharedOverlayDrain');
  });

  it('is absent when not draining', async () => {
    const res = fakeRes();
    await healthWithDrain({ draining: false, usersWithEntries: [], stagedEntries: 0 })({} as IncomingMessage, res);
    expect(res._body).not.toHaveProperty('sharedOverlayDrain');
  });

  it('while draining: counts only', async () => {
    vi.stubEnv('OVERLAY_SHARED_STATE_DRAINING', '1');
    const res = fakeRes();
    await healthWithDrain({ draining: true, usersWithEntries: ['u1'], stagedEntries: 3 })({} as IncomingMessage, res);
    expect(res._body.sharedOverlayDrain).toEqual({ draining: true, stagedEntries: 3, usersWithEntries: 1 });
  });
});
