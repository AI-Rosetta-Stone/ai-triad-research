// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/677 item 1 (t/574 §3): /healthz is public, so its body carries no absolute data path and no raw failure reason.
// Readiness semantics are unchanged (200 healthy, 503 with state 'warming' | 'failed'); the reason goes to the log.
// Through the real registerMetaRoutes handler; only the data-availability probe and the logger are stubbed.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ available: true, throws: false, errorSpy: vi.fn(), warnSpy: vi.fn() }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getDataRootPath: () => '/srv/secret/data-root',
  isDataAvailable: async () => { if (h.throws) throw new Error('default_topic_layout_unset at /srv/secret/data-root'); return h.available; },
}));
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { ...real, log: { ...real.log, server: { ...l(), error: h.errorSpy, warn: h.warnSpy } } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerMetaRoutes } from '../routes/meta.js';

const failingBackend = { getDataLoadStatus: () => ({ status: 'failed', error: 'ECONNRESET at /srv/secret/data-root' }), getCircuitState: () => 'closed' };
const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerMetaRoutes(createRouter(routes), { getGithubBackend: () => failingBackend } as never);
const healthz = routes.find(r => r.method === 'GET' && r.path === '/healthz')!.handler;

async function call(): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const out: { status?: number; text?: string } = {};
  const res = {
    writeHead: (s: number) => { out.status = s; }, end: (t?: string) => { out.text = t; },
    setHeader: () => {}, writableEnded: false, headersSent: false,
  } as unknown as ServerResponse;
  await healthz({ url: '/healthz', headers: {}, method: 'GET' } as unknown as IncomingMessage, res, null);
  return { status: out.status ?? 200, body: JSON.parse(out.text ?? '{}'), text: out.text ?? '' };
}

beforeEach(() => { h.available = true; h.throws = false; h.errorSpy.mockClear(); h.warnSpy.mockClear(); });

describe('t/677 item 1: /healthz is public and leaks no paths or causes', () => {
  it('healthy: 200 with only the status', async () => {
    const r = await call();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'healthy' });
    expect(r.text).not.toContain('/srv/secret');
  });

  it("failed: 503 with status and state only; the cause and data root go to the server log", async () => {
    h.available = false;
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ status: 'unhealthy', state: 'failed' });
    expect(r.text).not.toContain('ECONNRESET');
    expect(r.text).not.toContain('/srv/secret');
    expect(JSON.stringify(h.errorSpy.mock.calls)).toContain('ECONNRESET'); // still diagnosable from the log
  });

  // t/2931 (DeployAzure t/2875#31): with the default topic manifest never read, the data check throws; the probe answers 503 unhealthy, never a 500.
  it('a data check that throws is a 503 unhealthy with no cause in the body', async () => {
    h.throws = true;
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ status: 'unhealthy', state: 'failed' });
    expect(r.text).not.toContain('layout_unset');
    expect(r.text).not.toContain('/srv/secret');
  });

  it('a data check that keeps throwing WARNs once, without the path, and again only after a recovery (t/2875)', async () => {
    await call(); // healthy: clears the once-flag left by the test above
    h.throws = true;
    await call(); await call(); await call();
    expect(h.warnSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.warnSpy.mock.calls)).not.toContain('/srv/secret');
    h.throws = false; await call();
    h.throws = true; await call();
    expect(h.warnSpy).toHaveBeenCalledTimes(2);
  });
});
