// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2400: GET /api/source-card/:docId, through the real route. Public card fields only; unknown or unsafe ids are { available: false }, never an error.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ card: null as unknown, throws: null as unknown, calls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/fileIO.js')>()),
  loadSourceCard: vi.fn(async (id: string) => {
    h.calls.push(id);
    if (h.throws) throw h.throws;
    return h.card;
  }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { createRouter, type Handler } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import { ANON_GET_ROUTES, isAnonGetAllowlisted } from '../security/anonGetAllowlist.js';

const PATH = '/api/source-card/:docId';
const CARD = { id: 'canon-doc', title: 'A Title', authors: ['A. One', 'B. Two'], date_published: '2025-03-01', url: 'https://example.org/p', source_type: 'paper', one_liner: 'One line.' };

async function get(docId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerSourcesRoutes(createRouter(routes), {} as ServerCtx);
  const route = routes.find(r => r.method === 'GET' && r.path === PATH)!;
  const out = { status: 200, raw: '' };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader() { /* not asserted */ }, getHeader() { return undefined; },
    writeHead(s: number) { out.status = s; this.headersSent = true; return this; },
    end(b?: Buffer | string) { out.raw = b === undefined ? '' : String(b); this.writableEnded = true; },
  } as unknown as ServerResponse;
  await route.handler({ url: `/api/source-card/${docId}`, headers: {}, method: 'GET' } as unknown as IncomingMessage, res, { docId });
  return { status: out.status, body: JSON.parse(out.raw) as Record<string, unknown> };
}

beforeEach(() => { h.card = CARD; h.throws = null; h.calls.length = 0; });

describe('GET /api/source-card/:docId (t/2400)', () => {
  it('answers the card fields, with the canonical id, and nothing else', async () => {
    const r = await get('copy-doc');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ available: true, ...CARD });
    expect(h.calls).toEqual(['copy-doc']);
  });

  it('an unknown document is { available: false } with a 200', async () => {
    h.card = null;
    const r = await get('nope');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ available: false });
  });

  it('a path-shaped id (the safe-id check throws 400) is { available: false }, not an error', async () => {
    h.throws = Object.assign(new Error('Invalid document id'), { statusCode: 400 });
    const r = await get('..%2Fetc');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ available: false });
  });

  it('a storage failure is { available: false } too, never a 500', async () => {
    h.throws = new Error('backend down');
    const r = await get('doc-1');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ available: false });
  });

  it('the answer carries no path, text or tag even if the loader returned more', async () => {
    h.card = { ...CARD };
    const keys = Object.keys((await get('doc-1')).body).sort();
    expect(keys).toEqual(['authors', 'available', 'date_published', 'id', 'one_liner', 'source_type', 'title', 'url']);
  });
});

describe('the anonymous allowlist for the source card (t/2400)', () => {
  it('is a classified, anonymous-readable route (public metadata, PI t/574#13), while snapshots and files stay sign-in only', () => {
    expect(ANON_GET_ROUTES[PATH].class).toBe('shared');
    expect(isAnonGetAllowlisted('/api/source-card/doc-1').allowed).toBe(true);
    expect(isAnonGetAllowlisted('/api/snapshots/doc-1').allowed).toBe(false);
  });
});
