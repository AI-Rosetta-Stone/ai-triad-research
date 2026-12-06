// @vitest-environment node
// t/1427 (t/1423): GET /api/documents/:docId/evidence. The read layer (lib/claims/documentEvidence.ts, t/1424) is the real
// one, run over an in-memory EvidenceReader holding a v2 fixture and a legacy fixture; the route is the real handler over
// real HTTP, so the status mapping (400, 404, 503), the includeRejected pass-through and the anonymous rule are exercised
// end to end. The hosted reader (t/1428) has its own tests; here the reader is injected.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'net';

const { warnMock, anonFlag } = vi.hoisted(() => ({ warnMock: vi.fn(), anonFlag: { on: false } }));
vi.mock('../logger.js', () => ({ log: { api: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }, getRequestId: () => 'r' }));
const recordMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));
vi.mock('../security/userContext.js', () => ({ isHostedAnonymousRequest: () => anonFlag.on }));
const rateState = vi.hoisted(() => ({ allowed: true, calls: [] as string[] }));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: (key: string) => { rateState.calls.push(key); return rateState.allowed ? { allowed: true, current: 1, limit: 60 } : { allowed: false, current: 60, limit: 60, retryAfterMs: 12_000 }; } }));

import { registerDocumentEvidenceRoutes, capSpanText, isValidDocId, ANON_SPAN_TEXT_MAX_CHARS, ANON_EVIDENCE_PER_IP_PER_MINUTE, NEGATIVE_CACHE_TTL_MS, NEGATIVE_CACHE_MAX } from '../routes/documentEvidence.js';
import { clearEvidenceCache } from '../../../../lib/claims/documentEvidence.js';
import { ANON_GET_ROUTES, isAnonGetAllowlisted } from '../security/anonGetAllowlist.js';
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
beforeEach(() => { files = {}; throwOn = null; anonFlag.on = false; rateState.allowed = true; rateState.calls = []; warnMock.mockClear(); recordMock.mockClear(); vi.useRealTimers(); clearEvidenceCache(); });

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

  it('the route is class deny in the anonymous GET allowlist: anonymous access is refused (TL ruling t/1423; phase 3)', () => {
    expect(ANON_GET_ROUTES['/api/documents/:docId/evidence'].class).toBe('deny');
    expect(isAnonGetAllowlisted('/api/documents/doc-1/evidence').allowed).toBe(false);
  });
});

// ── a v2 fixture through the route (the read layer's own tests cover parsing; this proves the route serves it) ──
const sha = (x: string): string => createHash('sha256').update(x, 'utf8').digest('hex');
function v2Doc(doc: string, canon: string, span: [number, number]): Record<string, string> {
  const dir = `claims/v2/${doc}/runs/run-1`;
  const claim = { claim_id: `${doc}@${span[0]}-${span[1]}#0`, proposition: 'A proposition.', type: 'empirical', speech_act: 'assertion', attribution: 'document', status: 'accepted', evidence: [{ segment_id: 's1', start: span[0], end: span[1], text_sha256: 'h1' }] };
  return {
    [`claims/v2/${doc}/current.json`]: JSON.stringify({ run_id: 'run-1' }),
    [`${dir}/manifest.json`]: JSON.stringify({ run_id: 'run-1', canonical_sha256: sha(canon), finished_at: '2026-12-06T12:00:00Z', aborted: null, checks: { passed: true }, enrich_current: {}, stance_shipped: false, judge_rate: 0.1, audit: { passed: true } }),
    [`${dir}/canonical.txt`]: canon,
    [`${dir}/claims.jsonl`]: JSON.stringify(claim) + '\n',
  };
}

describe('a v2 document through the route (t/1427)', () => {
  it('answers 200 with format claims, the run id and the span passage', async () => {
    const canon = 'Alpha beta gamma. Delta epsilon.';
    Object.assign(files, v2Doc('v2-doc', canon, [0, 17]));
    const r = await get('/api/documents/v2-doc/evidence');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ docId: 'v2-doc', format: 'claims', runId: 'run-1' });
    expect(r.body.items[0].spans[0]).toMatchObject({ start: 0, end: 17, text: 'Alpha beta gamma.' });
    expect(r.body.items[0].spans[0].truncated).toBeUndefined();
  });

  it('a hosted anonymous caller gets the same passage when it is short, and a capped one with truncated:true when long', async () => {
    const long = 'x'.repeat(ANON_SPAN_TEXT_MAX_CHARS + 500);
    Object.assign(files, v2Doc('long-doc', long, [0, long.length]));
    anonFlag.on = true;
    const anon = await get('/api/documents/long-doc/evidence');
    expect(anon.status).toBe(200);
    const sp = anon.body.items[0].spans[0];
    expect(sp.text.length).toBe(ANON_SPAN_TEXT_MAX_CHARS);
    expect(sp).toMatchObject({ truncated: true, start: 0, end: long.length });
    anonFlag.on = false;
    const signedIn = await get('/api/documents/long-doc/evidence');
    expect(signedIn.body.items[0].spans[0].text.length).toBe(long.length);
    expect(signedIn.body.items[0].spans[0].truncated).toBeUndefined();
  });
});

describe('capSpanText (t/1427)', () => {
  it('caps only over-long spans, keeps offsets and hash, and does not mutate its input', () => {
    const ev = { docId: 'd', format: 'claims', stanceShipped: false, items: [{ id: 'i', kind: 'claim', text: 't', status: 'accepted', nodeLink: null, otherNodeLinks: [],
      spans: [{ segmentId: 'a', start: 0, end: 10, text: 'short', textSha256: 'h' }, { segmentId: 'b', start: 0, end: 50, text: 'y'.repeat(50), textSha256: 'h2' }] }] } as never;
    const out = capSpanText(ev, 20) as any;
    expect(out.items[0].spans[0]).toEqual({ segmentId: 'a', start: 0, end: 10, text: 'short', textSha256: 'h' });
    expect(out.items[0].spans[1]).toMatchObject({ text: 'y'.repeat(20), truncated: true, end: 50, textSha256: 'h2' });
    expect((ev as any).items[0].spans[1].text.length).toBe(50);
  });
});

describe('anonymous per-address limit and the unknown-document memory (t/1427, Security)', () => {
  it('a hosted anonymous caller over the limit gets 429 with Retry-After and the reader is not touched', async () => {
    anonFlag.on = true; rateState.allowed = false;
    const spy = vi.spyOn(reader, 'readText');
    const r = await get('/api/documents/any-doc/evidence');
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('12');
    expect(spy).not.toHaveBeenCalled();
    expect(rateState.calls[0]).toMatch(/^doc-evidence:/);
    spy.mockRestore();
  });

  it('a signed-in caller is not rate limited by this route', async () => {
    rateState.allowed = false;
    expect((await get('/api/documents/nothing-here-2/evidence')).status).toBe(404);
    expect(rateState.calls).toEqual([]);
  });

  it('an unknown document asks storage once; a repeat inside the window is 404 without a read', async () => {
    const spy = vi.spyOn(reader, 'readText');
    expect((await get('/api/documents/never-seen/evidence')).status).toBe(404);
    const afterFirst = spy.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    expect((await get('/api/documents/never-seen/evidence')).status).toBe(404);
    expect(spy.mock.calls.length).toBe(afterFirst);
    spy.mockRestore();
  });

  it('a degraded read is never remembered as unknown: the next call asks again', async () => {
    const err = Object.assign(new Error('degraded'), { kind: 'transient' as const });
    throwOn = { path: 'claims/v2/flaky/current.json', err };
    expect((await get('/api/documents/flaky/evidence')).status).toBe(503);
    throwOn = null;
    Object.assign(files, v2Doc('flaky', 'Alpha beta gamma.', [0, 17]));
    expect((await get('/api/documents/flaky/evidence')).status).toBe(200);
  });
});

describe('document id rules and the 500 path (t/1427, Quality p/17#151)', () => {
  it('isValidDocId: the pattern, the 200-character boundary, and no dot segments', () => {
    expect(isValidDocId('a'.repeat(200))).toBe(true);
    expect(isValidDocId('a'.repeat(201))).toBe(false);
    expect(isValidDocId('.')).toBe(false);
    expect(isValidDocId('..')).toBe(false);
    expect(isValidDocId('...')).toBe(true); // three dots is an ordinary name, not a dot segment
    expect(isValidDocId('a.b-c_d')).toBe(true);
    expect(isValidDocId('')).toBe(false);
    expect(isValidDocId('a/b')).toBe(false);
  });

  it('a raw request path with dot segments never reaches the handler or the reader (the router normalises them away)', async () => {
    const spy = vi.spyOn(reader, 'readText');
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(base);
      const req = http.request({ host: u.hostname, port: u.port, path: '/api/documents/%2e%2e/evidence', method: 'GET' }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject); req.end();
    });
    expect(status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('a non-transient reader error is a 500 with a generic message (no internals), and is not remembered as unknown', async () => {
    throwOn = { path: 'claims/v2/boom-doc/current.json', err: new Error('disk exploded at /secret/path') };
    const r = await get('/api/documents/boom-doc/evidence');
    expect(r.status).toBe(500);
    expect(r.text).not.toContain('/secret/path');
    throwOn = null;
    Object.assign(files, v2Doc('boom-doc', 'Alpha beta gamma.', [0, 17]));
    expect((await get('/api/documents/boom-doc/evidence')).status).toBe(200);
  });

  it('an ActionableError with httpStatus keeps its status and code on the 500 path', async () => {
    const { ActionableError } = await import('../../../../lib/debate/errors.js');
    const err = new ActionableError({ goal: 'g', problem: 'p', location: 'l', nextSteps: ['n'], code: 'SOME_CODE' } as never);
    err.httpStatus = 409;
    throwOn = { path: 'claims/v2/coded-doc/current.json', err };
    const r = await get('/api/documents/coded-doc/evidence');
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'SOME_CODE' });
  });
});

describe('the numbers and edges Quality pinned (t/1427, p/17#152)', () => {
  const ev = (text: string) => ({ docId: 'd', format: 'claims', stanceShipped: false, items: [{ id: 'i', kind: 'claim', text: 't', status: 'accepted', nodeLink: null, otherNodeLinks: [],
    spans: [{ segmentId: 'a', start: 0, end: text.length, text, textSha256: 'h' }] }] } as never);
  const first = (o: any) => o.items[0].spans[0];

  it('the shipped numbers: 2000 chars, 60 per minute, 60 s memory, 2000 entries', () => {
    expect(ANON_SPAN_TEXT_MAX_CHARS).toBe(2000);
    expect(ANON_EVIDENCE_PER_IP_PER_MINUTE).toBe(60);
    expect(NEGATIVE_CACHE_TTL_MS).toBe(60_000);
    expect(NEGATIVE_CACHE_MAX).toBe(2000);
  });

  it('the cap boundary: exactly max chars is untouched and has no flag; max+1 is cut with truncated === true', () => {
    const atMax = first(capSpanText(ev('z'.repeat(2000)))); // default cap
    expect(atMax.text.length).toBe(2000);
    expect(atMax).not.toHaveProperty('truncated');
    const over = first(capSpanText(ev('z'.repeat(2001))));
    expect(over.text.length).toBe(2000);
    expect(over.truncated).toBe(true);
  });

  it('the cut never leaves half of a surrogate pair', () => {
    const text = 'a'.repeat(19) + '\u{1F600}' + 'b'.repeat(10); // the emoji occupies units 19 and 20
    const out = first(capSpanText(ev(text), 20));
    expect(out.text).toBe('a'.repeat(19));
    expect(out.truncated).toBe(true);
    const clean = first(capSpanText(ev('a'.repeat(18) + '\u{1F600}' + 'b'.repeat(10)), 20));
    expect(clean.text).toBe('a'.repeat(18) + '\u{1F600}');
  });

  it('the 429 body carries code RATE_LIMITED and retryAfter', async () => {
    anonFlag.on = true; rateState.allowed = false;
    const r = await get('/api/documents/any-doc/evidence');
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ code: 'RATE_LIMITED', retryAfter: 12 });
  });

  it('a transient failure is recorded at warn level and any other failure at error level', async () => {
    throwOn = { path: 'claims/v2/lvl-a/current.json', err: Object.assign(new Error('x'), { kind: 'transient' as const }) };
    await get('/api/documents/lvl-a/evidence');
    expect(recordMock.mock.calls.at(-1)?.[0]).toMatchObject({ level: 'warn' });
    throwOn = { path: 'claims/v2/lvl-b/current.json', err: new Error('y') };
    await get('/api/documents/lvl-b/evidence');
    expect(recordMock.mock.calls.at(-1)?.[0]).toMatchObject({ level: 'error' });
  });

  it('the unknown-document memory expires after 60 s: a document created after a not-found is served', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
    expect((await get('/api/documents/late-doc/evidence')).status).toBe(404);
    Object.assign(files, v2Doc('late-doc', 'Alpha beta gamma.', [0, 17]));
    vi.setSystemTime(new Date(Date.now() + NEGATIVE_CACHE_TTL_MS - 1));
    expect((await get('/api/documents/late-doc/evidence')).status).toBe(404); // still remembered
    vi.setSystemTime(new Date(Date.now() + 2));
    expect((await get('/api/documents/late-doc/evidence')).status).toBe(200); // expired, asks again
  });

  it('the unknown-document memory is bounded: the oldest entry is forgotten once 2000 are held', async () => {
    const spy = vi.spyOn(reader, 'readText');
    await get('/api/documents/oldest-unknown/evidence');
    for (let i = 0; i < NEGATIVE_CACHE_MAX; i++) await get(`/api/documents/filler-${i}/evidence`);
    spy.mockClear();
    await get('/api/documents/oldest-unknown/evidence');
    expect(spy.mock.calls.length).toBeGreaterThan(0); // evicted, so storage is asked again
    spy.mockClear();
    await get(`/api/documents/filler-${NEGATIVE_CACHE_MAX - 1}/evidence`);
    expect(spy.mock.calls.length).toBe(0); // the newest is still remembered
    spy.mockRestore();
  }, 60_000);
});
