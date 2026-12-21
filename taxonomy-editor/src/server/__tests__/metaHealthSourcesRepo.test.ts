// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2038 (D-146 C): GET /health carries the sourcesRepo block: { configured: false } until the sources reader is configured, then its
// counts and flags (never a repo name, token or path), for an unauthenticated caller and for an admin.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';

const { mockIsAdmin } = vi.hoisted(() => ({ mockIsAdmin: vi.fn(() => false) }));
vi.mock('../community/community.js', () => ({ isAdmin: mockIsAdmin, getAdminUsers: vi.fn(() => []) }));
vi.mock('../eventLoopMonitor.js', () => ({ getLastEventLoopSample: vi.fn(() => null) }));
vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>();
  return { ...actual, hasApiKey: vi.fn(async () => true) };
});
vi.mock('../ai/proxyTiers.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../ai/proxyTiers.js')>()), parseFreeTierKeys: vi.fn(() => ['k1']), freeTierKeyCount: vi.fn(() => 1) }));

import { registerMetaRoutes } from '../routes/meta.js';
import { configureSourcesReader } from '../storage/hostedEvidenceReader.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;

function healthHandler(): Handler {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
  const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: reg('PATCH'), del: reg('DELETE') };
  const known: Record<string, () => unknown> = { getRateLimitRemaining: () => 1234, getRateLimitResetsAt: () => '2026-01-01T00:00:00Z', getRateLimitObservedAt: () => '2026-01-01T00:00:00Z', getCircuitState: () => 'closed' };
  // the admin body reads many more backend gauges; an unknown one answers null, which is all this test needs
  const githubBackend = new Proxy(known, { get: (target, prop: string) => target[prop] ?? (() => null) });
  registerMetaRoutes(router as never, { topic: { stats: () => ({}) }, defaultTopicId: 'ai-policy', getGithubBackend: () => githubBackend, serverRecorder: { buffer: { count: 0, retained: 0, capacity: 10 } }, serverVersion: 'test', serverStartTime: '2026-01-01T00:00:00Z' } as unknown as ServerCtx);
  return handlers['GET /health'];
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

const STATS = { configured: true as const, reads: 7, cacheHits: 3, fallbacksToLegacy: 2, failures: 1, circuitOpen: false, rateLimitRemaining: 4900 };
const reader = { readCanonical: async () => null, recordFallback: () => {}, stats: () => STATS };

describe('GET /health: sourcesRepo (t/2038)', () => {
  beforeEach(() => { mockIsAdmin.mockReturnValue(false); configureSourcesReader(null); });

  it('is { configured: false } when no sources reader is configured', async () => {
    const res = fakeRes();
    await healthHandler()({} as IncomingMessage, res);
    expect(res._body.sourcesRepo).toEqual({ configured: false });
  });

  it('is the reader counts and flags once configured, for an unauthenticated caller', async () => {
    configureSourcesReader(reader);
    const res = fakeRes();
    await healthHandler()({} as IncomingMessage, res);
    expect(res._body.sourcesRepo).toEqual(STATS);
  });

  it('is also on the admin body (a source-level pin: the admin body reads many more gauges than a unit test should fake)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'meta.ts'), 'utf8');
    expect(src).toContain('base.sourcesRepo = sourcesRepoHealth();');
  });
});
