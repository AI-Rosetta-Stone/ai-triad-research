// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2835: a source keyed by a URL reaches the server with its %2F decoded and its // merged (the edge), so the id was several path segments and the route 404'd.
// The pure step puts the query form and the collapsed path form back into the one-segment route shape. The pipeline test below runs the REAL registered source
// routes with a URL id in every wire form and shows the handler is given the same id.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/fileIO.js')>()),
  loadSourceCard: vi.fn(async (id: string) => { h.calls.push(id); return { id, title: 'T' }; }),
}));
// t/2840: a URL id is mapped to its document id by the node source index before the card is read; here the index maps the test's URL to one document.
vi.mock('../storage/nodeSourceIndex.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/nodeSourceIndex.js')>()),
  findDocIdsByUrl: vi.fn(async () => ['mapped-doc']),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { createRouter, type Handler } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import { normalizeUrlIdUrl, repairUrlIdPath, restoreCollapsedScheme } from '../urlIdPath.js';

const ID = 'https://www.youtube.com/watch?v=D03EJhztsHQ&t=5';
const ENC = encodeURIComponent(ID);

describe('normalizeUrlIdUrl (t/2835)', () => {
  it('the query form becomes the one-segment path form, other query parameters kept', () => {
    expect(normalizeUrlIdUrl(`/api/source-card?id=${ENC}`)).toEqual({ url: `/api/source-card/${ENC}`, rewritten: 'query' });
    expect(normalizeUrlIdUrl(`/api/documents/evidence?id=${ENC}&includeRejected=1`)).toEqual({ url: `/api/documents/${ENC}/evidence?includeRejected=1`, rewritten: 'query' });
    expect(normalizeUrlIdUrl(`/api/source-documents/file?id=${ENC}`).url).toBe(`/api/source-documents/${ENC}/file`);
  });

  it('a collapsed path (the edge decoded %2F and merged //) is joined into one segment with the scheme restored', () => {
    const wire = '/api/source-card/https:/arxiv.org/abs/2602.21012v1';
    expect(normalizeUrlIdUrl(wire)).toEqual({ url: `/api/source-card/${encodeURIComponent('https://arxiv.org/abs/2602.21012v1')}`, rewritten: 'collapsed' });
    // %3F stayed encoded by the edge (t/2835 prod log): the id keeps its ?
    const yt = normalizeUrlIdUrl('/api/source-card/https:/www.youtube.com/watch%3Fv=D03EJhztsHQ');
    expect(yt.url).toBe(`/api/source-card/${encodeURIComponent('https://www.youtube.com/watch?v=D03EJhztsHQ')}`);
  });

  it('every listed route is repaired, with its suffix kept', () => {
    for (const [wire, want] of [
      ['/api/summaries/https:/a.org/x', `/api/summaries/${encodeURIComponent('https://a.org/x')}`],
      ['/api/snapshots/http:/a.org/x', `/api/snapshots/${encodeURIComponent('http://a.org/x')}`],
      ['/api/source-documents/https:/a.org/x', `/api/source-documents/${encodeURIComponent('https://a.org/x')}`],
      ['/api/source-documents/https:/a.org/x/file', `/api/source-documents/${encodeURIComponent('https://a.org/x')}/file`],
      ['/api/documents/https:/a.org/x/evidence?includeRejected=1', `/api/documents/${encodeURIComponent('https://a.org/x')}/evidence?includeRejected=1`],
    ]) expect(normalizeUrlIdUrl(wire).url).toBe(want);
  });

  it('an ordinary id, an already-encoded id, other routes and a bad escape pass through byte for byte', () => {
    for (const u of ['/api/source-card/doc-123', `/api/source-card/${ENC}`, '/api/source-documents/doc-1/file', '/api/documents/doc-1/evidence', '/api/documents/extract',
      '/api/nodes/https:/a.org/x', '/api/source-card', `/api/source-card?id=`, '/api/source-card/https:/a.org/%E0%A4%A']) {
      expect(normalizeUrlIdUrl(u)).toEqual({ url: u, rewritten: null });
    }
  });

  it('restoreCollapsedScheme only touches a single-slash scheme', () => {
    expect(restoreCollapsedScheme('https:/a.org/x')).toBe('https://a.org/x');
    expect(restoreCollapsedScheme('https://a.org/x')).toBe('https://a.org/x');
    expect(restoreCollapsedScheme('doc-1')).toBe('doc-1');
  });
});

/** The router's own matching rule (server.ts matchRoute): equal segment counts, literal segments equal. */
function match(routes: { method: string; path: string; handler: Handler }[], pathname: string): { path: string; handler: Handler } | null {
  for (const r of routes) {
    if (r.method !== 'GET') continue;
    const rp = r.path.split('/'); const up = pathname.split('/');
    if (rp.length !== up.length) continue;
    if (rp.every((seg, i) => seg.startsWith(':') || seg === up[i])) return r;
  }
  return null;
}

async function request(rawUrl: string): Promise<{ status: number; matched: boolean }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerSourcesRoutes(createRouter(routes), {} as ServerCtx);
  const url = repairUrlIdPath(rawUrl);
  const route = match(routes, url.split('?')[0]);
  if (!route) return { status: 404, matched: false };
  const out = { status: 200 };
  const res = { writableEnded: false, headersSent: false, setHeader() { /* n/a */ }, getHeader() { return undefined; }, writeHead(s: number) { out.status = s; return this; }, end() { this.writableEnded = true; } } as unknown as ServerResponse;
  await route.handler({ url, headers: {}, method: 'GET' } as unknown as IncomingMessage, res, {});
  return { status: out.status, matched: true };
}

describe('the real source-card route with a URL id (t/2835)', () => {
  beforeEach(() => { h.calls.length = 0; });

  it.each([
    ['escaped path (what the client sends)', `/api/source-card/${ENC}`],
    ['collapsed path (what prod received)', '/api/source-card/https:/www.youtube.com/watch%3Fv=D03EJhztsHQ&t=5'],
    ['query form', `/api/source-card?id=${ENC}`],
  ])('%s: the route matches and the handler is given the same id', async (_n, wire) => {
    const r = await request(wire);
    expect(r).toEqual({ status: 200, matched: true });
    expect(h.calls).toEqual(['mapped-doc']); // every wire form reaches the same handler with the same URL id, which is then mapped to its one document
  });

  it('WITHOUT the step the collapsed path is a 404 (the t/2835 bug)', () => {
    const routes: { method: string; path: string; handler: Handler }[] = [];
    registerSourcesRoutes(createRouter(routes), {} as ServerCtx);
    expect(match(routes, '/api/source-card/https:/arxiv.org/abs/2602.21012v1')).toBeNull();
  });
});

describe('wiring (a source pin: a fake context would not see it)', () => {
  it('handleRequest repairs the URL right after the topic prefix, before the path is read', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf-8');
    expect(src).toMatch(/req\.url = prefix\.url;\s*\n\s*req\.url = repairUrlIdPath\(req\.url \?\? '\/'\);/);
  });
});

// t/2836: the exact strings the renderer sends (pinned in renderer/bridge/urlIdRequestPath.test.ts) come back as the whole id.
describe('the renderer wire form (t/2836)', () => {
  const URL_ID = 'https://arxiv.org//abs/2602.21012v1?x=1&y=2#frag';
  const ENC = 'https%3A%2F%2Farxiv.org%2F%2Fabs%2F2602.21012v1%3Fx%3D1%26y%3D2%23frag';

  it.each([
    ['/api/source-card', ''], ['/api/summaries', ''], ['/api/snapshots', ''], ['/api/source-documents', ''], ['/api/documents', '/evidence'],
  ])('%s%s: ?id= with // and ? reaches the route intact', (base, suffix) => {
    const seen = normalizeUrlIdUrl(`${base}${suffix}?id=${ENC}`).url;
    expect(seen).toBe(`${base}/${ENC}${suffix}`);
    expect(decodeURIComponent(seen.slice(base.length + 1, seen.length - suffix.length))).toBe(URL_ID);
  });

  it('keeps an extra query parameter', () => {
    expect(normalizeUrlIdUrl(`/api/documents/evidence?id=${ENC}&includeRejected=1`).url).toBe(`/api/documents/${ENC}/evidence?includeRejected=1`);
  });
});
