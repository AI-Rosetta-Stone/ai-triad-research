// @vitest-environment node
// t/1427 (t/1423): GET /api/documents/:docId/evidence. The read layer (lib/claims/documentEvidence.ts, t/1424) is the real
// one, run over an in-memory EvidenceReader holding a v2 fixture and a legacy fixture; the route is the real handler over
// real HTTP, so the status mapping (400, 404, 503), the includeRejected pass-through and the anonymous rule are exercised
// end to end. The hosted reader (t/1428) has its own tests; here the reader is injected.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

const { warnMock, anonFlag } = vi.hoisted(() => ({ warnMock: vi.fn(), anonFlag: { on: false } }));
vi.mock('../logger.js', () => ({ log: { api: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }, getRequestId: () => 'r' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../security/userContext.js', () => ({ isHostedAnonymousRequest: () => anonFlag.on }));

import { registerDocumentEvidenceRoutes } from '../routes/documentEvidence.js';
import { ANON_GET_ROUTES } from '../security/anonGetAllowlist.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: { re: RegExp; h: Handler }[] = [];
const router = { get: (p: string, h: Handler) => handlers.push({ re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h }), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() };

/** What the reader returns: path (relative to the data root) -> text; a path in `throwOn` throws instead. */
let files: Record<string, string> = {};
let throwOn: { path: string; err: Error } | null = null;
const reader: EvidenceReader = {
  async readText(rel) {
    if (throwOn && rel === throwOn.path) throw throwOn.err;
    return Object.prototype.hasOwnProperty.call(files, rel) ? files[rel] : null;
  },
};

let server: http.Server;
let base: string;
beforeAll(async () => {
  registerDocumentEvidenceRoutes(router as never, {} as ServerCtx, { reader: () => reader });
  server = http.createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    const m = handlers.find((x) => x.re.test(path));
    if (!m) { res.writeHead(404); res.end(); return; }
    void Promise.resolve(m.h(req, res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { files = {}; throwOn = null; anonFlag.on = false; warnMock.mockClear(); });

async function get(path: string) {
  const res = await fetch(base + path);
  const text = await res.text();
  let body: any = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, headers: res.headers, text };
}

const LEGACY_DOC = 'legacy-doc-2025';
const legacySummary = {
  doc_id: LEGACY_DOC, taxonomy_version: 'tv1', generated_at: '2026-01-01T00:00:00Z',
  pov_summaries: { accelerationist: { key_points: [{ text: 'A key point', verbatim: 'verbatim text', stance: 'asserts', category: 'Desires' }] } },
  factual_claims: [{ claim: 'A factual claim', claim_label: 'C1' }],
};

describe('GET /api/documents/:docId/evidence (t/1427)', () => {
  it('a legacy document answers 200 with format legacy and items', async () => {
    files[`summaries/${LEGACY_DOC}.json`] = JSON.stringify(legacySummary);
    const r = await get(`/api/documents/${LEGACY_DOC}/evidence`);
    expect(r.status).toBe(200);
    expect(r.body.docId).toBe(LEGACY_DOC);
    expect(r.body.format).toBe('legacy');
    expect(Array.isArray(r.body.items)).toBe(true);
    expect(r.body.fallback?.reason).not.toBe('no_evidence');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('a document with no v2 run and no summary is 404 (the read layer says no_evidence)', async () => {
    const r = await get('/api/documents/nothing-here/evidence');
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ error: 'Document not found' });
  });

  it.each(['bad id', 'a%20b', '..%2Fx', 'x%2Fy', 'a%5Cb', '%E0%A4%A', 'x;y'])('a bad document id %s is 400 and the reader is never called', async (id) => {
    const spy = vi.spyOn(reader, 'readText');
    const r = await get(`/api/documents/${id}/evidence`);
    expect(r.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('a document id over 200 characters is 400', async () => {
    expect((await get(`/api/documents/${'a'.repeat(201)}/evidence`)).status).toBe(400);
  });

  it('a transient storage read error is 503 with Retry-After, never 404', async () => {
    const err = Object.assign(new Error('degraded'), { kind: 'transient' as const });
    throwOn = { path: 'claims/v2/some-doc/current.json', err };
    const r = await get('/api/documents/some-doc/evidence');
    expect(r.status).toBe(503);
    expect(r.headers.get('retry-after')).toBe('10');
    expect(r.body).toMatchObject({ code: 'EVIDENCE_UNAVAILABLE' });
  });

  it('includeRejected=1 is passed through for a signed-in caller and ignored for a hosted anonymous one', async () => {
    // Observable through which files the read layer opens is read-layer specific; the route's own decision is asserted
    // by spying on the layer.
    const lib = await import('../../../../lib/claims/documentEvidence.js');
    const spy = vi.spyOn(lib, 'getDocumentEvidence');
    files[`summaries/${LEGACY_DOC}.json`] = JSON.stringify(legacySummary);
    await get(`/api/documents/${LEGACY_DOC}/evidence?includeRejected=1`);
    expect(spy.mock.calls.at(-1)?.[2]).toMatchObject({ includeRejected: true });
    await get(`/api/documents/${LEGACY_DOC}/evidence`);
    expect(spy.mock.calls.at(-1)?.[2]).toMatchObject({ includeRejected: false });
    anonFlag.on = true;
    await get(`/api/documents/${LEGACY_DOC}/evidence?includeRejected=1`);
    expect(spy.mock.calls.at(-1)?.[2]).toMatchObject({ includeRejected: false });
    spy.mockRestore();
  });

  it('the route is classified in the anonymous GET allowlist', () => {
    expect(ANON_GET_ROUTES['/api/documents/:docId/evidence']).toMatchObject({ class: 'shared' });
  });
});
