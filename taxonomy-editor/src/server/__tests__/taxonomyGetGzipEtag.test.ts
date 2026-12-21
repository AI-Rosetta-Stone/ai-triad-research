// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2023 (t/1981, t/1999#11): GET /api/taxonomy/:pov is gzipped when the caller accepts it, answers If-None-Match with a 304, keeps the
// content-version ETag a save echoes back, and is `private, no-cache` (the body is per caller). Real handlers over the real fileIO and
// an in-memory backend, as taxonomySupersededRoundTrip.test.ts does.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import type { IncomingMessage, ServerResponse } from 'http';
import type { StorageBackend } from '../storage/storageBackend.js';

const Z = vi.hoisted(() => ({ gzipCalls: 0, failNext: false }));
vi.mock('node:zlib', async (orig) => {
  const real = await orig<typeof import('node:zlib')>();
  return { ...real, gzip: (...a: Parameters<typeof real.gzip>) => { Z.gzipCalls++; if (Z.failNext) { Z.failNext = false; const cb = a[a.length - 1] as (e: Error | null, r?: Buffer) => void; return void queueMicrotask(() => cb(new Error('zlib failed'))); } return real.gzip(...a); } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../featureFlags.js', () => ({ getFlag: () => false }));
vi.mock('../groundingReconcileHook.js', () => ({ enqueueGroundingReconcile: vi.fn() }));
vi.mock('../security/userContext.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/userContext.js')>()),
  isAnonymousUser: () => false,
  getCurrentUserId: () => 'tester',
}));

import * as fileIO from '../storage/fileIO.js';
import { registerTaxonomyRoutes, __resetTaxonomyGetCacheForTest, __getTaxonomyGzipBufferForTest } from '../routes/taxonomy.js';
import { sendTaxonomyBuffer } from '../routes/taxonomyConditional.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

class MemoryBackend implements StorageBackend {
  readonly backendName = 'memory';
  files = new Map<string, string>();
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  private version(c: string) { return crypto.createHash('sha1').update(c).digest('hex'); }
  async readFile(p: string) { return this.files.get(this.norm(p)) ?? null; }
  async readFileWithVersion(p: string) {
    const content = this.files.get(this.norm(p));
    return content === undefined ? null : { content, version: this.version(content) };
  }
  async writeFile(p: string, content: string) { this.files.set(this.norm(p), content); return { version: this.version(content) }; }
  async listDirectory() { return []; }
  async deleteFile() { /* unused */ }
  async fileExists(p: string) { return this.files.has(this.norm(p)); }
  async readBinaryFile() { return null; }
  async writeBinaryFile() { /* unused */ }
}

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
interface Out { status: number; headers: Record<string, string>; bytes: Buffer }
function fakeRes(): ServerResponse & { out: Out } {
  const out: Out = { status: 0, headers: {}, bytes: Buffer.alloc(0) };
  const set: Record<string, string> = {};
  const res = {
    out, writableEnded: false, headersSent: false,
    getHeader: (k: string) => set[k.toLowerCase()],
    setHeader(k: string, v: string) { set[k.toLowerCase()] = String(v); },
    writeHead(code: number, h?: Record<string, string>) {
      out.status = code; res.headersSent = true;
      for (const [k, v] of Object.entries({ ...Object.fromEntries(Object.entries(set)), ...(h ?? {}) })) out.headers[k.toLowerCase()] = String(v);
    },
    end(b?: string | Buffer) { out.bytes = b === undefined ? Buffer.alloc(0) : Buffer.from(b); res.writableEnded = true; },
  };
  return res as unknown as ServerResponse & { out: Out };
}

let dataRoot: string;
let mem: MemoryBackend;
let filePath: string;
let handlers: Record<string, Handler>;
const bigNodes = (n: number, tag = 'x') => Array.from({ length: n }, (_, i) => ({ id: `acc-beliefs-${String(i).padStart(3, '0')}`, label: `${tag} node ${i}`, description: 'a description that repeats '.repeat(8) }));
const seed = (nodes: unknown[]) => JSON.stringify({ nodes }, null, 2) + '\n';

async function get(headers: Record<string, string> = {}) {
  const res = fakeRes();
  await handlers['GET /api/taxonomy/:pov']({ url: '/api/taxonomy/accelerationist', headers } as unknown as IncomingMessage, res);
  return res.out;
}

beforeAll(() => { dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tax-gzip-')); process.env.AI_TRIAD_DATA_ROOT = dataRoot; });
afterAll(() => { fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });
beforeEach(async () => {
  mem = new MemoryBackend();
  fileIO.setBackend(mem);
  __resetTaxonomyGetCacheForTest();
  Z.gzipCalls = 0; Z.failNext = false;
  filePath = (await fileIO.resolveTaxonomyFilePath('accelerationist')).replace(/\\/g, '/');
  mem.files.set(filePath, seed(bigNodes(60)));
  const reg: Record<string, Handler> = {};
  const add = (m: string) => (p: string, h: Handler) => { reg[`${m} ${p}`] = h; };
  registerTaxonomyRoutes({ get: add('GET'), put: add('PUT'), post: add('POST'), patch: add('PATCH'), del: add('DELETE') } as never, { ensureSessionBranch: vi.fn(async () => undefined), defaultTopicId: BUILTIN_AI_CONTEXT.id, topic: { forRequest: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
  handlers = reg;
});

describe('t/2023: GET /api/taxonomy/:pov without Accept-Encoding (unchanged body)', () => {
  it('sends the plain JSON, the strong content-version ETag, private no-cache, Vary Accept-Encoding, a Content-Length and no Content-Encoding', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    const version = crypto.createHash('sha1').update(mem.files.get(filePath)!).digest('hex');
    expect(r.headers['etag']).toBe(`"${version}"`);
    expect(r.headers['cache-control']).toBe('private, no-cache');
    expect(r.headers['vary']).toMatch(/Accept-Encoding/i);
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.headers['content-length']).toBe(String(r.bytes.length));
    expect(JSON.parse(r.bytes.toString()).nodes).toHaveLength(60);
    expect(Z.gzipCalls).toBe(0);
  });
  it('a body under 1 KB is sent plain even when gzip is accepted', async () => {
    mem.files.set(filePath, JSON.stringify({ nodes: [{ id: 'acc-beliefs-001', label: 'a' }] }));
    const r = await get({ 'accept-encoding': 'gzip' });
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(r.bytes.toString()).nodes).toHaveLength(1);
  });
});

describe('t/2023: gzip when the caller accepts it', () => {
  it('Accept-Encoding gzip: a gzip body that decompresses to the plain body, a weak ETag of the same version, smaller than the plain body', async () => {
    const plain = await get();
    const z = await get({ 'accept-encoding': 'gzip, deflate, br' });
    expect(z.status).toBe(200);
    expect(z.headers['content-encoding']).toBe('gzip');
    expect(z.headers['etag']).toBe(`W/${plain.headers['etag']}`);
    expect(z.headers['content-length']).toBe(String(z.bytes.length));
    expect(z.bytes.length).toBeLessThan(plain.bytes.length / 2);
    expect(zlib.gunzipSync(z.bytes).equals(plain.bytes)).toBe(true);
    expect(z.headers['cache-control']).toBe('private, no-cache');
    expect(z.headers['vary']).toMatch(/Accept-Encoding/i);
  });
  it.each(['gzip;q=0', 'identity', 'br'])('Accept-Encoding "%s" gets the plain body', async (enc) => {
    const r = await get({ 'accept-encoding': enc });
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(r.bytes.toString()).nodes).toHaveLength(60);
  });
  it('compresses once per content version: three gzip requests, one compression; a changed file compresses again and is not served stale', async () => {
    const a = await get({ 'accept-encoding': 'gzip' });
    await get({ 'accept-encoding': 'gzip' });
    await get({ 'accept-encoding': 'gzip' });
    expect(Z.gzipCalls).toBe(1);
    mem.files.set(filePath, seed(bigNodes(61, 'changed')));
    const b = await get({ 'accept-encoding': 'gzip' });
    expect(Z.gzipCalls).toBe(2);
    expect(b.headers['etag']).not.toBe(a.headers['etag']);
    expect(JSON.parse(zlib.gunzipSync(b.bytes).toString()).nodes).toHaveLength(61);
  });
});

describe('t/2023: a gzip is only stored under the content version it was built from', () => {
  it('a caller holding an OLDER version gets its own bytes compressed and leaves the cached entry untouched', async () => {
    const current = await get({ 'accept-encoding': 'gzip' });
    const version = (current.headers['etag'] ?? '').replace(/^W\//, '').replace(/"/g, '');
    const stale = Buffer.from(JSON.stringify({ nodes: [{ id: 'old-1' }] }));
    const zipped = await __getTaxonomyGzipBufferForTest('accelerationist', 'default', 'an-older-version', stale);
    expect(zlib.gunzipSync(zipped).equals(stale)).toBe(true);
    const again = await get({ 'accept-encoding': 'gzip' });
    expect(again.headers['etag']).toBe(`W/"${version}"`);
    expect(JSON.parse(zlib.gunzipSync(again.bytes).toString()).nodes).toHaveLength(60);
  });
});

describe('t/2023: If-None-Match answers 304 with no body', () => {
  it('the strong tag, the weak tag from a gzip answer, and a list that contains it all give 304, with the validator, private no-cache and Vary', async () => {
    const plain = await get();
    const strong = plain.headers['etag'];
    for (const inm of [strong, `W/${strong}`, `"other", ${strong}`, '*']) {
      const r = await get({ 'if-none-match': inm });
      expect(r.status, inm).toBe(304);
      expect(r.bytes.length).toBe(0);
      expect(r.headers['etag']).toBe(strong);
      expect(r.headers['cache-control']).toBe('private, no-cache');
      expect(r.headers['vary']).toMatch(/Accept-Encoding/i);
    }
  });
  it('a 304 is also the answer when gzip is accepted, and costs no compression', async () => {
    const strong = (await get()).headers['etag'];
    const r = await get({ 'if-none-match': strong, 'accept-encoding': 'gzip' });
    expect(r.status).toBe(304);
    expect(Z.gzipCalls).toBe(0);
  });
  it('a tag of another version is a 200 with the new content', async () => {
    const old = (await get()).headers['etag'];
    mem.files.set(filePath, seed(bigNodes(62, 'new')));
    const r = await get({ 'if-none-match': old });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.bytes.toString()).nodes).toHaveLength(62);
    expect(r.headers['etag']).not.toBe(old);
  });
});

describe('t/2023: the validator is the hash of the bytes served to THIS caller (main body vs an overlay body)', () => {
  // A session user's backend read returns their overlay file and its own version; main's reader returns main's. Two callers, one URL.
  const OVERLAY = seed(bigNodes(60, 'overlay'));
  async function asCaller(overlay: boolean, headers: Record<string, string>) {
    const real = mem.readFileWithVersion.bind(mem);
    mem.readFileWithVersion = async (p: string) => {
      if (overlay && p.replace(/\\/g, '/') === filePath) return { content: OVERLAY, version: crypto.createHash('sha1').update(OVERLAY).digest('hex') };
      return real(p);
    };
    try { return await get(headers); } finally { mem.readFileWithVersion = real; }
  }
  it("main's tag does not give an overlay caller a 304 (they get their own body and tag), and each caller's own tag gives that caller a 304", async () => {
    const main = await asCaller(false, {});
    const overlay = await asCaller(true, { 'if-none-match': main.headers['etag'] });
    expect(overlay.status).toBe(200);
    expect(overlay.headers['etag']).not.toBe(main.headers['etag']);
    expect(JSON.parse(overlay.bytes.toString()).nodes[0].label).toBe('overlay node 0');
    expect((await asCaller(true, { 'if-none-match': overlay.headers['etag'] })).status).toBe(304);
    expect((await asCaller(false, { 'if-none-match': main.headers['etag'] })).status).toBe(304);
    expect((await asCaller(false, { 'if-none-match': overlay.headers['etag'] })).status).toBe(200); // the overlay's tag does not validate main's body
  });
  it("the gzip an overlay caller gets is their own body, not main's cached gzip", async () => {
    await asCaller(false, { 'accept-encoding': 'gzip' });
    const z = await asCaller(true, { 'accept-encoding': 'gzip' });
    expect(JSON.parse(zlib.gunzipSync(z.bytes).toString()).nodes[0].label).toBe('overlay node 0');
  });
});

describe('t/2023: the ETag a save echoes back still works', () => {
  it('a PUT whose If-Match is the WEAK tag of the gzip answer is accepted (same version)', async () => {
    const z = await get({ 'accept-encoding': 'gzip' });
    const body = JSON.parse(zlib.gunzipSync(z.bytes).toString());
    const res = fakeRes();
    await handlers['PUT /api/taxonomy/:pov']({ url: '/api/taxonomy/accelerationist', headers: { 'if-match': z.headers['etag'] } } as unknown as IncomingMessage, res, body);
    expect(res.out.status, res.out.bytes.toString()).toBe(200);
  });
});

// ── Quality's pins (p/17#219): sendTaxonomyBuffer on its own, so nothing the route sets around it can hide a missing header ──

function direct(vary?: string, ended = false) {
  const out = { status: 0, headers: {} as Record<string, string>, ended: 0, wrote: 0 };
  const res = {
    writableEnded: ended, headersSent: false,
    getHeader: (k: string) => (k.toLowerCase() === 'vary' ? vary : undefined),
    writeHead(code: number, h?: Record<string, string>) { out.status = code; out.wrote++; Object.assign(out.headers, h); res.headersSent = true; },
    end() { out.ended++; res.writableEnded = true; },
  };
  return { res: res as unknown as ServerResponse, out };
}
const reqOf = (headers: Record<string, string> = {}) => ({ headers }) as unknown as IncomingMessage;
const BIG = Buffer.from('x'.repeat(5000));

describe('t/2023 (Quality): sendTaxonomyBuffer by itself', () => {
  it('an uncompressed 200 carries the strong content-version ETag (the 304 flow depends on it), without any header set before the call', async () => {
    for (const [buf, headers] of [[BIG, {}], [BIG, { 'accept-encoding': 'gzip;q=0' }], [Buffer.from('tiny'), { 'accept-encoding': 'gzip' }]] as const) {
      const { res, out } = direct();
      await sendTaxonomyBuffer(reqOf(headers), res, buf, 'abc123', async () => Buffer.from('z'));
      expect(out.status).toBe(200);
      expect(out.headers['ETag']).toBe('"abc123"');
      expect(out.headers['Content-Length']).toBe(String(buf.length));
      expect(out.headers['Content-Encoding']).toBeUndefined();
    }
  });
  it('keeps a Vary value set earlier (the CORS Origin) and appends Accept-Encoding, on the 200, the gzip 200 and the 304', async () => {
    for (const headers of [{}, { 'accept-encoding': 'gzip' }, { 'if-none-match': '"abc123"' }]) {
      const { res, out } = direct('Origin');
      await sendTaxonomyBuffer(reqOf(headers), res, BIG, 'abc123', async () => Buffer.from('z'));
      expect(out.headers['Vary']).toBe('Origin, Accept-Encoding');
    }
  });
  it('an unversioned body (empty version, a backend that cannot version) goes out with no validator, no cache header and no compression, even when gzip is accepted and the body is large', async () => {
    let zipped = 0;
    const { res, out } = direct('Origin');
    await sendTaxonomyBuffer(reqOf({ 'accept-encoding': 'gzip', 'if-none-match': '"abc123"' }), res, BIG, '', async () => { zipped++; return Buffer.from('z'); });
    expect(out.status).toBe(200);
    expect(out.headers['ETag']).toBeUndefined();
    expect(out.headers['Cache-Control']).toBeUndefined();
    expect(out.headers['Content-Encoding']).toBeUndefined();
    expect(zipped).toBe(0);
  });
  it('compresses a body of exactly 1024 bytes and not one of 1023', async () => {
    let zipped = 0;
    const gz = async () => { zipped++; return Buffer.from('z'); };
    const a = direct(); await sendTaxonomyBuffer(reqOf({ 'accept-encoding': 'gzip' }), a.res, Buffer.alloc(1023, 97), 'v', gz);
    expect(a.out.headers['Content-Encoding']).toBeUndefined(); expect(zipped).toBe(0);
    const b = direct(); await sendTaxonomyBuffer(reqOf({ 'accept-encoding': 'gzip' }), b.res, Buffer.alloc(1024, 97), 'v', gz);
    expect(b.out.headers['Content-Encoding']).toBe('gzip'); expect(zipped).toBe(1);
  });
  it('a response that has already ended is not written again', async () => {
    for (const headers of [{}, { 'accept-encoding': 'gzip' }, { 'if-none-match': '"abc123"' }]) {
      const { res, out } = direct(undefined, true);
      await sendTaxonomyBuffer(reqOf(headers), res, BIG, 'abc123', async () => Buffer.from('z'));
      expect(out.wrote).toBe(0);
      expect(out.ended).toBe(0);
    }
  });
});

describe('t/2023 (Quality): a gzip failure is not remembered', () => {
  it('after a rejected compression the next request for the same content version compresses again and succeeds', async () => {
    const plain = await get();
    const version = (plain.headers['etag'] ?? '').replace(/"/g, '');
    Z.gzipCalls = 0; Z.failNext = true;
    await expect(__getTaxonomyGzipBufferForTest('accelerationist', 'default', version, plain.bytes)).rejects.toThrow('zlib failed');
    const again = await __getTaxonomyGzipBufferForTest('accelerationist', 'default', version, plain.bytes);
    expect(zlib.gunzipSync(again).equals(plain.bytes)).toBe(true);
    expect(Z.gzipCalls).toBe(2);
    await __getTaxonomyGzipBufferForTest('accelerationist', 'default', version, plain.bytes);
    expect(Z.gzipCalls).toBe(2); // and a success IS remembered
  });
});
