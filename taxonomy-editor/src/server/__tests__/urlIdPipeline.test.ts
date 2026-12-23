// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2835: a URL-keyed source id through the WHOLE request path: URL repair, the path the router matches on, route match, the routing-layer param gate (invalidRouteParam), then the real handler.
// The earlier tests called handlers directly, so a gate in between answered 400 on staging while they passed.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ read: [] as string[], warn: vi.fn() }));
vi.mock('../storage/fileIO.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/fileIO.js')>()),
  loadSourceCard: vi.fn(async (id: string) => { h.read.push(id); return { id, title: 'T' }; }),
  loadSummary: vi.fn(async (id: string) => { h.read.push(id); return { id }; }),
  loadSnapshot: vi.fn(async (id: string) => { h.read.push(id); return '# s'; }),
  resolveSourceDocument: vi.fn(async (id: string) => { h.read.push(id); return { available: true, type: 'markdown', content: 'c' }; }),
  readSourceDocumentPdf: vi.fn(async (id: string) => { h.read.push(id); return Buffer.from('%PDF'); }),
}));
vi.mock('../storage/nodeSourceIndex.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/nodeSourceIndex.js')>()),
  findDocIdsByUrl: vi.fn(async () => ['mapped-doc']),
}));
vi.mock('../logger.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, api: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() } } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { createRouter, normalizedRequestPath, type Handler } from '../httpKit.js';
import { invalidRouteParam } from '../security/accessControl.js';
import { repairUrlIdPath } from '../urlIdPath.js';
import type { ServerCtx } from '../routes/context.js';
import { registerSourcesRoutes } from '../routes/sources.js';

const routes: { method: string; path: string; handler: Handler }[] = [];
registerSourcesRoutes(createRouter(routes), { defaultTopicId: 'ai-triad', topic: { forRequest: async () => ({ id: 'ai-triad' }), registry: { defaultId: 'ai-triad', has: () => true } } } as unknown as ServerCtx);

/** server.ts in order: repair the URL, take the router's path, match, gate the params, run the handler. */
async function request(rawUrl: string): Promise<{ status: number; body: string }> {
  const url = repairUrlIdPath(rawUrl);
  const req = { url, method: 'GET', headers: {}, socket: {} } as unknown as IncomingMessage;
  const reqPath = normalizedRequestPath(req);
  const parts = reqPath.split('/');
  const route = routes.find((r) => r.method === 'GET' && r.path.split('/').length === parts.length && r.path.split('/').every((s, i) => s.startsWith(':') || s === parts[i]));
  if (!route) return { status: 404, body: 'no route' };
  const bad = invalidRouteParam(route.path, reqPath);
  if (bad) return { status: 400, body: `Invalid path parameter: ${bad}` };
  const out = { status: 200, body: '' };
  const res = { writableEnded: false, headersSent: false, setHeader() { /* n/a */ }, getHeader() { return undefined; }, writeHead(s: number) { out.status = s; return this; }, end(b?: Buffer | string) { out.body = b === undefined ? '' : String(b); this.writableEnded = true; } } as unknown as ServerResponse;
  await route.handler(req, res, undefined);
  return out;
}

const ENC = encodeURIComponent('https://arxiv.org/abs/2602.21012v1');
beforeEach(() => { h.read.length = 0; });

describe('a URL source id through the request pipeline (t/2835)', () => {
  it.each([
    ['card, query form', `/api/source-card?id=${ENC}`],
    ['card, escaped path', `/api/source-card/${ENC}`],
    ['card, collapsed path', '/api/source-card/https:/arxiv.org/abs/2602.21012v1'],
    ['resolution', `/api/source-documents?id=${ENC}`],
    ['file, query form', `/api/source-documents/file?id=${ENC}`],
    ['file, collapsed path', '/api/source-documents/https:/arxiv.org/abs/2602.21012v1/file'],
    ['summary', `/api/summaries?id=${ENC}`],
    ['snapshot', `/api/snapshots?id=${ENC}`],
  ])('%s reaches the handler and reads the MAPPED id', async (_name, url) => {
    const r = await request(url);
    expect(r.status, r.body).toBe(200);
    expect(h.read).toEqual(['mapped-doc']);
  });

  it('an id that is neither safe nor an http(s) URL is still refused at the gate', async () => {
    for (const url of ['/api/source-card/..%2F..%2Fetc', '/api/source-card/file%3A%2F%2Fx', `/api/source-card/${encodeURIComponent('https://x.org/a\\b')}`]) {
      expect((await request(url)).status, url).not.toBe(200);
    }
    expect(h.read).toEqual([]);
  });

  it('a URL is logged as its length only when the handler fails before mapping it', async () => {
    const failing: typeof routes = [];
    registerSourcesRoutes(createRouter(failing), { defaultTopicId: 'ai-triad', topic: { forRequest: async () => { throw new Error('topic down'); }, registry: { defaultId: 'ai-triad', has: () => true } } } as unknown as ServerCtx);
    for (const path of ['/api/source-documents/:docId', '/api/source-documents/:docId/file']) {
      h.warn.mockClear();
      const req = { url: path.replace(':docId', ENC), method: 'GET', headers: {}, socket: {} } as unknown as IncomingMessage;
      const res = { writableEnded: false, headersSent: false, setHeader() { /* n/a */ }, getHeader() { return undefined; }, writeHead() { return this; }, end() { /* n/a */ } } as unknown as ServerResponse;
      await failing.find((r) => r.method === 'GET' && r.path === path)!.handler(req, res, undefined);
      const logged = JSON.stringify(h.warn.mock.calls);
      expect(logged, path).toContain('(url, ');
      expect(logged, path).not.toContain('arxiv');
    }
  });

  it('server.ts logs the route pattern, not the request path, when the gate refuses a param', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf-8');
    expect(src).toContain("Blocked invalid path parameter '${badParam}': ${req.method} ${route.routePath}`");
  });

  it('server.ts still runs the steps this test composes, in this order', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf-8');
    const at = (s: string): number => { const i = src.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
    expect(at("req.url = repairUrlIdPath(")).toBeLessThan(at('const reqPath = normalizedRequestPath(req);'));
    expect(src).toContain('invalidRouteParam(route.routePath, reqPath)');
  });
});
