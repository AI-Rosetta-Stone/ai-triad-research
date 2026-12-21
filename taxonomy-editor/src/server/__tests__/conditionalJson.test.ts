// @vitest-environment node
// t/1833 (t/1832 A): the conditional, compressed JSON answer, and the community debate GET that uses it. Real HTTP; the
// community store is mocked to hold one projected debate.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'net';

const loadItem = vi.hoisted(() => vi.fn());
vi.mock('../community/community.js', () => ({ loadCommunityItem: loadItem, listCommunityDebates: vi.fn() }));
vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
import { registerCommunityRoutes } from '../routes/community.js';
import { mergeVary, weakEtag, ifNoneMatchHits, acceptsGzip, COMPRESS_MIN_BYTES, PUBLIC_CACHE_CONTROL } from '../routes/conditionalJson.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: { re: RegExp; h: Handler }[] = [];
const router = { get: (p: string, h: Handler) => handlers.push({ re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h }), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() };

let server: http.Server;
let base: string;
const BIG = { id: 'd1', title: 'T', transcript: Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, content: 'x'.repeat(40) })) };
const SMALL = { id: 'd2', title: 'tiny' };

beforeAll(async () => {
  registerCommunityRoutes(router as never, { topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
  server = http.createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    const m = handlers.find((x) => x.re.test(path));
    if (!m) { res.writeHead(404); res.end(); return; }
    res.setHeader('Vary', 'Origin'); // as server.ts does when ALLOWED_ORIGINS is set
    void Promise.resolve(m.h(req, res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  loadItem.mockImplementation(async (_t: string, id: string) => (id === 'big' ? BIG : id === 'small' ? SMALL : null));
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

// node's fetch would decompress for us; a raw request shows the headers and bytes the wire carries.
function raw(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.get(base + path, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

describe('GET /api/community/debates/:id (t/1833)', () => {
  it('gzips when asked: Content-Encoding gzip, a smaller body that decompresses to the same JSON, Vary and Cache-Control set', async () => {
    const plain = await raw('/api/community/debates/big');
    const zipped = await raw('/api/community/debates/big', { 'accept-encoding': 'gzip' });
    expect(zipped.status).toBe(200);
    expect(zipped.headers['content-encoding']).toBe('gzip');
    expect(zipped.headers['vary']).toBe('Origin, Accept-Encoding'); // a Vary: Origin set earlier survives (Security p/93#350)
    expect(zipped.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL);
    expect(zipped.body.length).toBeLessThan(plain.body.length / 4);
    expect(JSON.parse(zlib.gunzipSync(zipped.body).toString('utf8'))).toEqual(BIG);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(plain.body.toString('utf8'))).toEqual(BIG);
  });

  it('a repeat with If-None-Match is 304 with no body and the same ETag, plain or gzip', async () => {
    const first = await raw('/api/community/debates/big', { 'accept-encoding': 'gzip' });
    const etag = first.headers['etag'] as string;
    expect(etag).toMatch(/^W\//);
    for (const enc of ['gzip', 'identity']) {
      const again = await raw('/api/community/debates/big', { 'if-none-match': etag, 'accept-encoding': enc });
      expect(again.status).toBe(304);
      expect(again.body.length).toBe(0);
      expect(again.headers['etag']).toBe(etag);
      expect(again.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL);
      expect(again.headers['vary']).toBe('Origin, Accept-Encoding');
    }
    const stale = await raw('/api/community/debates/big', { 'if-none-match': 'W/"not-the-tag"' });
    expect(stale.status).toBe(200);
  });

  it('a small body is not compressed, and an unknown id keeps its { found: false } answer without a cacheable ETag lie', async () => {
    const small = await raw('/api/community/debates/small', { 'accept-encoding': 'gzip' });
    expect(Buffer.byteLength(JSON.stringify(SMALL))).toBeLessThan(COMPRESS_MIN_BYTES);
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(small.headers['etag']).toBeDefined();
    const missing = await raw('/api/community/debates/nope', { 'accept-encoding': 'gzip' });
    expect(missing.status).toBe(200);
    expect(JSON.parse(missing.body.toString('utf8'))).toEqual({ found: false });
    expect(missing.headers['etag']).toBeUndefined();
    expect(missing.headers['cache-control']).toBeUndefined();
  });

  it('a stack key is never served (same rule as json())', async () => {
    loadItem.mockResolvedValueOnce({ id: 'x', nested: { stack: 'secret trace', ok: 1 } });
    const r = await raw('/api/community/debates/any');
    expect(r.body.toString('utf8')).not.toContain('secret trace');
  });
});

describe('header parsing (t/1833)', () => {
  it('mergeVary keeps existing tokens, adds Accept-Encoding once, and leaves * alone', () => {
    expect(mergeVary(undefined)).toBe('Accept-Encoding');
    expect(mergeVary('Origin')).toBe('Origin, Accept-Encoding');
    expect(mergeVary(['Origin', 'Cookie'])).toBe('Origin, Cookie, Accept-Encoding');
    expect(mergeVary('origin, accept-encoding')).toBe('origin, accept-encoding');
    expect(mergeVary('*')).toBe('*');
  });
  it('weakEtag is stable per body and changes with it', () => {
    expect(weakEtag('a')).toBe(weakEtag('a'));
    expect(weakEtag('a')).not.toBe(weakEtag('b'));
  });
  it('If-None-Match: weak compare, a list, and *; empty or absent never hits', () => {
    const t = weakEtag('a');
    expect(ifNoneMatchHits(t, t)).toBe(true);
    expect(ifNoneMatchHits(t.replace('W/', ''), t)).toBe(true);
    expect(ifNoneMatchHits(`W/"zz", ${t}`, t)).toBe(true);
    expect(ifNoneMatchHits('*', t)).toBe(true);
    expect(ifNoneMatchHits(undefined, t)).toBe(false);
    expect(ifNoneMatchHits('W/"zz"', t)).toBe(false);
  });
  it('Accept-Encoding: gzip or * with q above 0; q=0, identity and absent do not', () => {
    expect(acceptsGzip('gzip, deflate, br')).toBe(true);
    expect(acceptsGzip('br;q=1.0, gzip;q=0.8')).toBe(true);
    expect(acceptsGzip('*')).toBe(true);
    expect(acceptsGzip('gzip;q=0')).toBe(false);
    expect(acceptsGzip('identity')).toBe(false);
    expect(acceptsGzip(undefined)).toBe(false);
    expect(acceptsGzip('gzip;q=0, *')).toBe(false);
  });
});
