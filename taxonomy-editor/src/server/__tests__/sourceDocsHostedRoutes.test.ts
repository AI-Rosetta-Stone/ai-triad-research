// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2845 (TL ruling, Security conditions): the three source-document routes over the sources-repo reader (t/2846).
//   - a degraded read throws {kind:'transient'}: the answer is a retryable 503 with Retry-After, never {available:false} (an outage is not an absent document);
//   - the raw file is never cached by a shared cache: Cache-Control private, no-store, for the default topic too.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ err: null as unknown, pdf: Buffer.from('%PDF-1.4 x'), anon: false, cardCalls: 0, summary: { ok: true } as unknown }));
vi.mock('../security/userContext.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/userContext.js')>()),
  isHostedAnonymousRequest: () => h.anon,
}));
vi.mock('../storage/fileIO.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/fileIO.js')>()),
  loadSourceCard: vi.fn(async () => { h.cardCalls++; if (h.err) throw h.err; return { id: 'd', title: 'T' }; }),
  loadSummary: vi.fn(async () => { if (h.err) throw h.err; return h.summary; }),
  loadSnapshot: vi.fn(async () => { if (h.err) throw h.err; return '# s'; }),
  resolveSourceDocument: vi.fn(async () => { if (h.err) throw h.err; return { available: true, type: 'markdown', content: 'c' }; }),
  readSourceDocumentPdf: vi.fn(async () => { if (h.err) throw h.err; return h.pdf; }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { createRouter, type Handler } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import { resetAnonSourceLimitsForTest, ANON_SOURCE_PER_ADDRESS_PER_MINUTE, SIGNED_IN_SOURCE_PER_USER_PER_MINUTE } from '../routes/anonSourceLimits.js';
import { runWithUser, type UserContext } from '../security/userContext.js';

type Res = { status: number; headers: Record<string, string>; raw: string };
async function call(routePath: string, url: string, params: Record<string, string>, ip = '203.0.113.9'): Promise<Res> {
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
  await route.handler({ url, method: 'GET', headers: {}, params, socket: { remoteAddress: ip } } as unknown as IncomingMessage, res, undefined);
  return out;
}

const ROUTES = [
  ['/api/source-card/:docId', '/api/source-card/doc-1', { docId: 'doc-1' }],
  ['/api/source-documents/:docId', '/api/source-documents/doc-1', { docId: 'doc-1' }],
  ['/api/source-documents/:docId/file', '/api/source-documents/doc-1/file', { docId: 'doc-1' }],
] as const;

beforeEach(() => { h.summary = { ok: true }; h.err = null; h.anon = false; h.cardCalls = 0; resetAnonSourceLimitsForTest(); });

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

describe('the anonymous per-address limit (t/2845, Security p/93#672)', () => {
  const card = ROUTES[0];
  it('an anonymous caller past the per-address limit gets 429 with Retry-After, and nothing more is read', async () => {
    h.anon = true;
    for (let i = 0; i < ANON_SOURCE_PER_ADDRESS_PER_MINUTE; i++) expect((await call(card[0], card[1], card[2])).status).toBe(200);
    const over = await call(card[0], card[1], card[2]);
    expect(over.status).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect(h.cardCalls).toBe(ANON_SOURCE_PER_ADDRESS_PER_MINUTE);
  });

  it('the limit is shared by the card and the resolution, and per address: another address is not affected', async () => {
    h.anon = true;
    for (let i = 0; i < ANON_SOURCE_PER_ADDRESS_PER_MINUTE; i++) await call(i % 2 ? ROUTES[1][0] : card[0], i % 2 ? ROUTES[1][1] : card[1], { docId: 'doc-1' });
    expect((await call(ROUTES[1][0], ROUTES[1][1], ROUTES[1][2])).status).toBe(429);
    expect((await call(card[0], card[1], card[2], '198.51.100.7')).status).toBe(200);
  });

  it('summaries share the same per-address counter for an anonymous caller (Security p/93#674)', async () => {
    h.anon = true;
    for (let i = 0; i < ANON_SOURCE_PER_ADDRESS_PER_MINUTE; i++) await call(card[0], card[1], card[2]);
    const over = await call('/api/summaries/:docId', '/api/summaries/doc-1', { docId: 'doc-1' });
    expect(over.status).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('a signed-in caller is never limited here', async () => {
    h.anon = false;
    for (let i = 0; i < ANON_SOURCE_PER_ADDRESS_PER_MINUTE + 5; i++) expect((await call(card[0], card[1], card[2])).status).toBe(200);
  });
});

describe('summaries and snapshots on a transient read (t/2845, Second Opinion)', () => {
  it.each([
    ['/api/summaries/:docId', '/api/summaries/doc-1', { docId: 'doc-1' }],
    ['/api/snapshots/:sourceId', '/api/snapshots/doc-1', { sourceId: 'doc-1' }],
  ] as const)('%s: a transient failure is a 503 with Retry-After, not a 500', async (p, url, params) => {
    h.err = Object.assign(new Error('rate limited'), { kind: 'transient', retryAfterSeconds: 20 });
    const r = await call(p, url, params);
    expect(r.status).toBe(503);
    expect(r.headers['retry-after']).toBe('20');
  });
});

// t/2858 item 1: a signed-in caller has a per-user ceiling of its own (the viewer bucket is process-wide, 30 a minute).
const asUser = <T,>(id: string, fn: () => T): T => runWithUser({ principalName: id, idp: 'github', storageUserId: id, stableId: `github:${id}`, isAnonymous: false } as UserContext, fn);

describe('the signed-in per-user limit (t/2858)', () => {
  it('one signed-in user past the ceiling gets 429 with Retry-After on the card, the resolution, the summary and the file together; another user is not affected', async () => {
    const card = ROUTES[0];
    for (let i = 0; i < SIGNED_IN_SOURCE_PER_USER_PER_MINUTE; i++) expect((await asUser('alice', () => call(card[0], card[1], card[2]))).status).toBe(200);
    for (const [p, url, params] of [...ROUTES, ['/api/summaries/:docId', '/api/summaries/doc-1', { docId: 'doc-1' }] as const]) {
      const over = await asUser('alice', () => call(p, url, params));
      expect(over.status).toBe(429);
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    }
    expect((await asUser('bob', () => call(card[0], card[1], card[2]))).status).toBe(200);
  });

  it('a signed-in user is not counted by address, and a request with no user (a local operator) is never limited', async () => {
    const card = ROUTES[0];
    for (let i = 0; i < SIGNED_IN_SOURCE_PER_USER_PER_MINUTE + 5; i++) expect((await call(card[0], card[1], card[2])).status).toBe(200);
  });
});

describe('GET /api/summaries/:docId and removed sentences (t/3967)', () => {
  const get = async () => JSON.parse((await call('/api/summaries/:docId', '/api/summaries/doc-1', { docId: 'doc-1' })).raw);
  const points = { skeptic: { key_points: [{ point: 'kept', shortened: 'r1' }] } };

  it('leaves fidelity.removed out and keeps the rest of the block and the shortened marks', async () => {
    h.summary = { doc_id: 'doc-1', pov_summaries: points, fidelity: { status: 'checked', model: 'm', sentences: 3, note: 'n', removed: [{ id: 'r1', sentences: [{ text: 'REMOVED-TEXT' }] }] } };
    const body = await get();
    expect(JSON.stringify(body)).not.toContain('REMOVED-TEXT');
    expect(body).toEqual({ doc_id: 'doc-1', pov_summaries: points, fidelity: { status: 'checked', model: 'm', sentences: 3, note: 'n' } });
  });

  it.each([
    ['no fidelity block', { doc_id: 'doc-1', pov_summaries: points }],
    ['a block with nothing removed', { doc_id: 'doc-1', fidelity: { status: 'not_run' } }],
    ['a null block', { doc_id: 'doc-1', fidelity: null }],
  ])('answers a summary with %s unchanged', async (_name, summary) => {
    h.summary = summary;
    expect(await get()).toEqual(summary);
  });
});
