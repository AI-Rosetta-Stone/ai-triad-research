// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2845 (TL ruling, Security conditions): the three source-document routes over the sources-repo reader (t/2846).
//   - a degraded read throws {kind:'transient'}: the answer is a retryable 503 with Retry-After, never {available:false} (an outage is not an absent document);
//   - the raw file is never cached by a shared cache: Cache-Control private, no-store, for the default topic too.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ err: null as unknown, pdf: Buffer.from('%PDF-1.4 x') }));
vi.mock('../storage/fileIO.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/fileIO.js')>()),
  loadSourceCard: vi.fn(async () => { if (h.err) throw h.err; return { id: 'd', title: 'T' }; }),
  resolveSourceDocument: vi.fn(async () => { if (h.err) throw h.err; return { available: true, type: 'markdown', content: 'c' }; }),
  readSourceDocumentPdf: vi.fn(async () => { if (h.err) throw h.err; return h.pdf; }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { createRouter, type Handler } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';
import { registerSourcesRoutes } from '../routes/sources.js';

type Res = { status: number; headers: Record<string, string>; raw: string };
async function call(routePath: string, url: string, params: Record<string, string>): Promise<Res> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerSourcesRoutes(createRouter(routes), { defaultTopicId: 'ai-triad', topic: { forRequest: async () => ({ id: 'ai-triad' }) } } as unknown as ServerCtx);
  const route = routes.find(r => r.method === 'GET' && r.path === routePath)!;
  const out: Res = { status: 200, headers: {}, raw: '' };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(n: string, v: string) { out.headers[n.toLowerCase()] = String(v); }, getHeader() { return undefined; },
    writeHead(s: number, hd?: Record<string, unknown>) { out.status = s; for (const [k, v] of Object.entries(hd ?? {})) out.headers[k.toLowerCase()] = String(v); this.headersSent = true; return this; },
    end(b?: Buffer | string) { out.raw = b === undefined ? '' : String(b); this.writableEnded = true; },
  } as unknown as ServerResponse;
  await route.handler({ url, method: 'GET', headers: {}, params, socket: {} } as unknown as IncomingMessage, res, undefined);
  return out;
}

const ROUTES = [
  ['/api/source-card/:docId', '/api/source-card/doc-1', { docId: 'doc-1' }],
  ['/api/source-documents/:docId', '/api/source-documents/doc-1', { docId: 'doc-1' }],
  ['/api/source-documents/:docId/file', '/api/source-documents/doc-1/file', { docId: 'doc-1' }],
] as const;

beforeEach(() => { h.err = null; });

describe('transient sources-repo reads (t/2845)', () => {
  it.each(ROUTES)('%s: a transient failure is a 503 with the repo Retry-After, not an absent document', async (p, url, params) => {
    h.err = Object.assign(new Error('rate limited'), { kind: 'transient', retryAfterSeconds: 30 });
    const r = await call(p, url, params);
    expect(r.status).toBe(503);
    expect(r.headers['retry-after']).toBe('30');
    expect(JSON.parse(r.raw)).not.toHaveProperty('available');
  });

  it.each(ROUTES)('%s: with no retryAfterSeconds the Retry-After is 10', async (p, url, params) => {
    h.err = Object.assign(new Error('boom'), { kind: 'transient' });
    expect((await call(p, url, params)).headers['retry-after']).toBe('10');
  });

  it('a non-transient failure keeps the old answers: {available:false} for the resolution and the card', async () => {
    h.err = new Error('backend down');
    for (const [p, url, params] of ROUTES.slice(0, 2)) {
      const r = await call(p, url, params);
      expect(r.status).toBe(200);
      expect(JSON.parse(r.raw)).toMatchObject({ available: false });
    }
  });
});

describe('the raw file response (t/2845, Security)', () => {
  it('is application/pdf and private, no-store for the default topic', async () => {
    const r = await call('/api/source-documents/:docId/file', '/api/source-documents/doc-1/file', { docId: 'doc-1' });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['cache-control']).toBe('private, no-store');
  });
});
