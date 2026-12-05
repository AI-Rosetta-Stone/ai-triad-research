// @vitest-environment node
// t/1217: GET /api/corpus/source-count: shape, anonymous readability (allowlist classification), caching.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { countMock } = vi.hoisted(() => ({ countMock: vi.fn() }));
vi.mock('../sourceDocumentCount.js', () => ({ countSourceDocuments: countMock }));

import { createRouter } from '../httpKit.js';
import { registerCorpusCountRoutes } from '../routes/corpusCount.js';
import { ANON_GET_ROUTES } from '../security/anonGetAllowlist.js';

function handler() {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => unknown }> = [];
  registerCorpusCountRoutes(createRouter(routes as never) as never, {} as never);
  return routes.find(r => r.method === 'GET' && r.path === '/api/corpus/source-count')!.handler;
}
function call(h: ReturnType<typeof handler>) {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 0, body: '', writableEnded: false, headersSent: false,
    writeHead(c: number) { res.statusCode = c; return res; }, setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; },
    write() { return true; }, end(b?: string) { res.body = b ?? ''; res.writableEnded = true; return res; }, on() { return res; },
  };
  return Promise.resolve(h({ headers: {}, url: '/api/corpus/source-count' }, res, undefined)).then(() => ({ body: JSON.parse(res.body), headers }));
}

beforeEach(() => { countMock.mockReset(); });

describe('GET /api/corpus/source-count (t/1217)', () => {
  it('returns { count } and a public Cache-Control', async () => {
    countMock.mockResolvedValue({ count: 874 });
    const { body, headers } = await call(handler());
    expect(body).toEqual({ count: 874 });
    expect(headers['cache-control']).toMatch(/public/);
  });
  it('returns { unavailable: true } as is (never rewritten to 0)', async () => {
    countMock.mockResolvedValue({ unavailable: true });
    expect((await call(handler())).body).toEqual({ unavailable: true });
  });
  it('an unavailable answer gets a short Cache-Control (30 s), a count 300 s', async () => {
    countMock.mockResolvedValue({ unavailable: true });
    expect((await call(handler())).headers['cache-control']).toBe('public, max-age=30');
    countMock.mockResolvedValue({ count: 9 });
    expect((await call(handler())).headers['cache-control']).toBe('public, max-age=300');
  });
  it('single-flight: a burst of simultaneous requests at expiry makes ONE recount', async () => {
    let release!: (v: { count: number }) => void;
    countMock.mockReturnValue(new Promise(r => { release = r; }));
    const h = handler();
    const burst = Promise.all([call(h), call(h), call(h), call(h)]);
    release({ count: 7 });
    const all = await burst;
    expect(countMock).toHaveBeenCalledTimes(1);
    expect(all.every(a => a.body.count === 7)).toBe(true);
  });
  it('caches a count: two calls, one recount', async () => {
    countMock.mockResolvedValue({ count: 5 });
    const h = handler();
    await call(h); await call(h);
    expect(countMock).toHaveBeenCalledTimes(1);
  });
  it('is classified shared (anonymous-readable): one public number, no document text', () => {
    expect(ANON_GET_ROUTES['/api/corpus/source-count']?.class).toBe('shared');
  });
});
