// @vitest-environment node
// t/1832 route side: the X-Projection-Degraded header on the community debate GET, and publicProjectionLookupFailures on /health.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import type { IncomingMessage, ServerResponse } from 'http';

const loadItem = vi.hoisted(() => vi.fn());
vi.mock('../community/community.js', () => ({ loadCommunityItem: loadItem, listCommunityDebates: vi.fn(), isAdmin: vi.fn(() => false), getAdminUsers: vi.fn(() => []) }));
vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../eventLoopMonitor.js', () => ({ getLastEventLoopSample: vi.fn(() => null) }));
vi.mock('../config.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../config.js')>()), hasApiKey: vi.fn(async () => true) }));
vi.mock('../ai/proxyTiers.js', () => ({ parseFreeTierKeys: vi.fn(() => ['k1']), freeTierKeyCount: vi.fn(() => 1) }));
import { registerCommunityRoutes } from '../routes/community.js';
import { registerMetaRoutes } from '../routes/meta.js';
import { projectionDegradedHeader, PROJECTION_DEGRADED_HEADER } from '../routes/publicProjectionHeader.js';
import { notePublicProjectionDegraded, resetPublicProjectionDegradedForTest } from '../community/debatePublicAdditions.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: reg('PATCH'), del: reg('DELETE') };

let server: http.Server;
let base: string;
beforeAll(async () => {
  registerCommunityRoutes(router as never, { topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
  registerMetaRoutes(router as never, { getGithubBackend: () => null, topic: { stats: () => ({}) }, defaultTopicId: 'ai-policy' } as unknown as ServerCtx);
  server = http.createServer((req, res) => {
    const m = new RegExp('^/api/community/debates/[^/]+$').test(new URL(req.url!, 'http://x').pathname) ? handlers['GET /api/community/debates/:id'] : undefined;
    if (!m) { res.writeHead(404); res.end(); return; }
    void Promise.resolve(m(req, res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { resetPublicProjectionDegradedForTest(); loadItem.mockReset(); });

const get = (headers: Record<string, string> = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
  http.get(`${base}/api/community/debates/x`, { headers }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers })); }).on('error', reject);
});

describe('projectionDegradedHeader (t/1832)', () => {
  it('names a read-time omission and a stored marker with fixed tokens, nothing else', () => {
    expect(projectionDegradedHeader({ projection_degraded: ['injection_manifest'] })).toBe('read:injection_manifest');
    expect(projectionDegradedHeader({ public_additions_degraded: { manifest: 'taxonomy_lookup_unavailable', trace_refs: 'x', at: '2026-01-01' } })).toBe('stored:manifest, stored:trace_refs');
    expect(projectionDegradedHeader({ projection_degraded: ['injection_manifest'], public_additions_degraded: { manifest: 'x' } })).toBe('read:injection_manifest, stored:manifest');
  });
  it('is undefined for a clean item, junk, and tokens it does not know (no item text can reach a header)', () => {
    expect(projectionDegradedHeader({ title: 'x' })).toBeUndefined();
    expect(projectionDegradedHeader(null)).toBeUndefined();
    expect(projectionDegradedHeader({ projection_degraded: ['evil\r\nSet-Cookie: a=b', 7] })).toBeUndefined();
    expect(projectionDegradedHeader({ public_additions_degraded: { 'x\r\ny': 1 } })).toBeUndefined();
    expect(projectionDegradedHeader({ public_additions_degraded: ['manifest'] })).toBeUndefined();
  });
});

describe('GET /api/community/debates/:id header (t/1832)', () => {
  it('carries X-Projection-Degraded on the 200 and on the 304 when the item was served degraded, and omits it otherwise', async () => {
    loadItem.mockResolvedValue({ id: 'x', projection_degraded: ['injection_manifest'] });
    const a = await get();
    expect(a.headers[PROJECTION_DEGRADED_HEADER.toLowerCase()]).toBe('read:injection_manifest');
    const b = await get({ 'if-none-match': a.headers['etag'] as string });
    expect(b.status).toBe(304);
    expect(b.headers[PROJECTION_DEGRADED_HEADER.toLowerCase()]).toBe('read:injection_manifest');
    loadItem.mockResolvedValue({ id: 'x' });
    expect((await get()).headers[PROJECTION_DEGRADED_HEADER.toLowerCase()]).toBeUndefined();
  });
});

describe('GET /api/community/debates/:id never serves where the lead image is stored (t/2247)', () => {
  const li = (debateId: string, over: Record<string, unknown> = {}) => ({
    source: 'openverse', openverse_id: 'abc-123', license: 'cc0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', landing_url: 'https://example.org/p/1',
    query: 'ai governance', matched_terms: ['ai'], alt: 'A workshop', content_type: 'image/jpeg', bytes: 100, width: 1600, height: 900, sha256: 'a'.repeat(64),
    blob_key: `debate-${debateId}.lead.jpg`, stored_at: '2026-12-16T01:00:00.000Z', ...over,
  });
  const getBody = () => new Promise<Record<string, unknown>>((resolve, reject) => {
    http.get(`${base}/api/community/debates/x`, (res) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString()))); }).on('error', reject);
  });

  it('the public read carries the lead_image record without blob_key', async () => {
    loadItem.mockResolvedValue({ id: 'x', title: 'T', lead_image: li('x') });
    const body = await getBody();
    expect(body.title).toBe('T');
    expect(body.lead_image).toMatchObject({ sha256: 'a'.repeat(64), content_type: 'image/jpeg' });
    expect(body.lead_image).not.toHaveProperty('blob_key');
  });

  it('a lead_image that does not validate for this debate is left out of the read altogether', async () => {
    loadItem.mockResolvedValue({ id: 'x', lead_image: li('x', { blob_key: 'debate-other.lead.jpg' }) });
    expect(await getBody()).not.toHaveProperty('lead_image');
  });
});

describe('GET /health publicProjectionLookupFailures (t/1832)', () => {
  function fakeRes() {
    const res: Record<string, unknown> = {
      writableEnded: false, headersSent: false, _body: undefined,
      writeHead: vi.fn(() => { res.headersSent = true; }),
      end: vi.fn((b?: string) => { res._body = b !== undefined ? JSON.parse(b) : undefined; res.writableEnded = true; }),
      setHeader: vi.fn(),
    };
    return res as unknown as ServerResponse & { _body: Record<string, unknown> };
  }
  it('is 0, then counts each failed lookup', async () => {
    const r1 = fakeRes(); await handlers['GET /health']({} as IncomingMessage, r1);
    expect(r1._body.publicProjectionLookupFailures).toBe(0);
    notePublicProjectionDegraded('a'); notePublicProjectionDegraded('b');
    const r2 = fakeRes(); await handlers['GET /health']({} as IncomingMessage, r2);
    expect(r2._body.publicProjectionLookupFailures).toBe(2);
  });
});
