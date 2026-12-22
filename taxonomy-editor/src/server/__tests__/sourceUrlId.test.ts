// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2840 (TL ruling t/2835#6): a URL-keyed source id is mapped to its document id through the node source index BEFORE any id check; none or several candidates answer "not available" with a
// WARN and no guess; an id that is not a URL passes through untouched.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ byUrl: new Map<string, string[]>(), warns: [] as Array<Record<string, unknown>>, cardCalls: [] as string[], findThrows: false }));
vi.mock('../storage/nodeSourceIndex.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/nodeSourceIndex.js')>()),
  findDocIdsByUrl: vi.fn(async (url: string) => { if (h.findThrows) throw new Error('index down'); return h.byUrl.get(url) ?? []; }),
}));
vi.mock('../storage/fileIO.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/fileIO.js')>()),
  loadSourceCard: vi.fn(async (id: string) => { h.cardCalls.push(id); return { id, title: 'T' }; }),
  readSourceDocumentPdf: vi.fn(async () => Buffer.from('%PDF-1.4 x')),
}));
vi.mock('../logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../logger.js')>();
  const api = { ...actual.log.api, warn: (o: Record<string, unknown>) => { h.warns.push(o); } };
  return { ...actual, log: { ...actual.log, api } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { docIdForUrlId, isUrlId } from '../sourceUrlId.js';
import { createRouter, type Handler } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';
import { registerSourcesRoutes } from '../routes/sources.js';

const URL_A = 'https://arxiv.org/abs/2602.21012v1';
beforeEach(() => { h.byUrl.clear(); h.warns.length = 0; h.cardCalls.length = 0; h.findThrows = false; });

describe('docIdForUrlId (t/2840)', () => {
  it('an id that is not a URL passes through untouched and the index is not asked', async () => {
    h.findThrows = true; // asking would throw
    expect(await docIdForUrlId('thaler-v-vidal-2026-1')).toBe('thaler-v-vidal-2026-1');
    expect(isUrlId('doc-1')).toBe(false); expect(isUrlId('HTTPS://x.org/a')).toBe(true);
  });
  it('a URL with exactly one document is that document id', async () => {
    h.byUrl.set(URL_A, ['arxiv-2602-21012']);
    expect(await docIdForUrlId(URL_A)).toBe('arxiv-2602-21012');
    expect(h.warns).toEqual([]);
  });
  it('a URL with no document, or with several, is null with a WARN that names the outcome and the count, never the URL', async () => {
    expect(await docIdForUrlId(URL_A)).toBeNull();
    h.byUrl.set(URL_A, ['a', 'b']);
    expect(await docIdForUrlId(URL_A)).toBeNull();
    expect(h.warns.map((w) => [w.outcome, w.candidates])).toEqual([['unmapped', 0], ['ambiguous', 2]]);
    expect(JSON.stringify(h.warns)).not.toContain('arxiv.org');
  });
  it('an index that cannot be read is null with a WARN, not an error', async () => {
    h.findThrows = true;
    expect(await docIdForUrlId(URL_A)).toBeNull();
    expect(h.warns[0]?.outcome).toBe('index_unreadable');
  });
});

async function call(routePath: string, url: string, params: Record<string, string>): Promise<{ status: number; body: string }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerSourcesRoutes(createRouter(routes), { defaultTopicId: 'ai-triad', topic: { forRequest: async () => ({ id: 'ai-triad' }), registry: { defaultId: 'ai-triad', has: () => true } } } as unknown as ServerCtx);
  const route = routes.find((r) => r.method === 'GET' && r.path === routePath)!;
  const out = { status: 200, body: '' };
  const res = { writableEnded: false, headersSent: false, setHeader() { /* n/a */ }, getHeader() { return undefined; }, writeHead(s: number) { out.status = s; return this; }, end(b?: Buffer | string) { out.body = b === undefined ? '' : String(b); this.writableEnded = true; } } as unknown as ServerResponse;
  await route.handler({ url, method: 'GET', headers: {}, socket: {} } as unknown as IncomingMessage, res, params);
  return out;
}

describe('the source card route with a URL id (t/2840)', () => {
  const wire = (u: string) => `/api/source-card/${encodeURIComponent(u)}`;
  it('a URL with one document answers that document card, read under ITS id', async () => {
    h.byUrl.set(URL_A, ['arxiv-2602-21012']);
    const r = await call('/api/source-card/:docId', wire(URL_A), { docId: URL_A });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ available: true, id: 'arxiv-2602-21012' });
    expect(h.cardCalls).toEqual(['arxiv-2602-21012']);
  });
  it('an unmapped URL and an ambiguous one answer { available: false } and read nothing', async () => {
    for (const ids of [[], ['a', 'b']]) {
      h.byUrl.set(URL_A, ids); h.cardCalls.length = 0;
      const r = await call('/api/source-card/:docId', wire(URL_A), { docId: URL_A });
      expect(JSON.parse(r.body)).toEqual({ available: false });
      expect(h.cardCalls).toEqual([]);
    }
  });
  it('an ordinary id is read as before', async () => {
    const r = await call('/api/source-card/:docId', '/api/source-card/doc-1', { docId: 'doc-1' });
    expect(JSON.parse(r.body)).toMatchObject({ available: true, id: 'doc-1' });
    expect(h.cardCalls).toEqual(['doc-1']);
  });
  it('the file route answers 404 for an unmapped URL and serves the mapped document otherwise', async () => {
    expect((await call('/api/source-documents/:docId/file', `/api/source-documents/${encodeURIComponent(URL_A)}/file`, { docId: URL_A })).status).toBe(404);
    h.byUrl.set(URL_A, ['arxiv-2602-21012']);
    expect((await call('/api/source-documents/:docId/file', `/api/source-documents/${encodeURIComponent(URL_A)}/file`, { docId: URL_A })).status).toBe(200);
  });
});
