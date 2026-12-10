// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1440: GET /api/documents/:docId/evidence for an ANONYMOUS caller, over real HTTP: the allowlist entry is the switch, the limits
// (address, uncached budget, quota guard), the size cap, includeRejected ignored, a signed-in caller unchanged, and the proof that the
// address limit keys on the REAL client address behind the proxy (the rightmost X-Forwarded-For entry), not on any header a caller sets.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

const h = vi.hoisted(() => ({ anon: false, entryOpen: false, remaining: null as number | null, fresh: new Set<string>() }));
vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }, getRequestId: () => 'r' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../security/userContext.js', () => ({ isHostedAnonymousRequest: () => h.anon }));
vi.mock('../security/anonGetAllowlist.js', async (orig) => ({
  ...(await orig<typeof import('../security/anonGetAllowlist.js')>()),
  isAnonGetAllowlisted: () => ({ allowed: h.entryOpen, pattern: '/api/documents/:docId/evidence' }),
}));
import { registerDocumentEvidenceRoutes } from '../routes/documentEvidence.js';
import { clearEvidenceCache } from '../../../../lib/claims/documentEvidence.js';
import { resetAnonEvidenceLimitsForTest } from '../routes/anonEvidenceLimits.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void;
const handlers: { re: RegExp; h: Handler }[] = [];
const router = { get: (p: string, fn: Handler) => handlers.push({ re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h: fn }), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() };

let files: Record<string, string> = {};
let reads = 0;
const reader: EvidenceReader = { async readText(rel) { reads++; return Object.prototype.hasOwnProperty.call(files, rel) ? files[rel] : null; } };

let server: http.Server;
let base: string;
beforeAll(async () => {
  const ctx = { getGithubBackend: () => (h.remaining === null ? null : { getRateLimitRemaining: () => h.remaining }) } as unknown as ServerCtx;
  registerDocumentEvidenceRoutes(router as never, ctx, { reader: () => reader, pointerFresh: (id) => h.fresh.has(id) });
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
beforeEach(() => { files = {}; reads = 0; h.anon = true; h.entryOpen = true; h.remaining = null; h.fresh.clear(); resetAnonEvidenceLimitsForTest(); clearEvidenceCache(); });

// The test server's socket peer is 127.0.0.1 (a private/loopback proxy), exactly like the hosted app behind ACA ingress + Easy Auth,
// so getClientIp trusts the rightmost X-Forwarded-For entry.
async function get(path: string, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { headers });
  const text = await res.text();
  let body: any = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, headers: res.headers, text };
}
const from = (addr: string, extra: Record<string, string> = {}) => ({ 'x-forwarded-for': addr, ...extra });

const DOC = 'doc-anon';
const longText = 'v'.repeat(500);
const summary = (n = 1) => ({
  doc_id: DOC, taxonomy_version: 'tv1', generated_at: '2026-01-01T00:00:00Z',
  pov_summaries: { accelerationist: { key_points: Array.from({ length: n }, (_, i) => ({ point: `kp ${i}`, verbatim: longText, stance: 'asserts', category: 'Desires' })) } },
  factual_claims: [],
});

describe('anonymous access is switched by the allowlist entry (t/1440)', () => {
  it('entry still deny: a hosted anonymous caller gets the sign-in 403 and storage is never read', async () => {
    h.entryOpen = false;
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    const r = await get(`/api/documents/${DOC}/evidence`, from('9.9.9.1'));
    expect(r.status).toBe(403);
    expect(r.headers.get('x-auth-reason')).toBe('anon_route_blocked');
    expect(reads).toBe(0);
  });

  it('entry open: an anonymous caller gets the evidence, capped (a 500-character passage is cut to 300 and the cut is signalled)', async () => {
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    const r = await get(`/api/documents/${DOC}/evidence`, from('9.9.9.2'));
    expect(r.status).toBe(200);
    expect(r.body.items[0].legacyPassage.verbatim).toHaveLength(300);
    expect(r.headers.get('x-evidence-truncated')).toBe('text');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('a signed-in caller gets the whole text, no cap and no limit, even with the entry open (40 calls)', async () => {
    h.anon = false;
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    for (let i = 0; i < 40; i++) {
      const r = await get(`/api/documents/${DOC}/evidence`, from('9.9.9.3'));
      expect(r.status).toBe(200);
      expect(r.body.items[0].legacyPassage.verbatim).toHaveLength(500);
      expect(r.headers.get('x-evidence-truncated')).toBeNull();
    }
  });

  it('includeRejected=1 is ignored for an anonymous caller and honoured for a signed-in one', async () => {
    const lib = await import('../../../../lib/claims/documentEvidence.js');
    const spy = vi.spyOn(lib, 'getDocumentEvidence');
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    await get(`/api/documents/${DOC}/evidence?includeRejected=1`, from('9.9.9.4'));
    expect(spy.mock.calls.at(-1)?.[2]).toMatchObject({ includeRejected: false });
    h.anon = false;
    await get(`/api/documents/${DOC}/evidence?includeRejected=1`, from('9.9.9.4'));
    expect(spy.mock.calls.at(-1)?.[2]).toMatchObject({ includeRejected: true });
    spy.mockRestore();
  });

  it('a bad document id is still 400 for an anonymous caller, before any read', async () => {
    expect((await get('/api/documents/bad%20id/evidence', from('9.9.9.5'))).status).toBe(400);
    expect(reads).toBe(0);
  });
});

describe('the limits answer 429/503 with Retry-After and a code (t/1440)', () => {
  it('the 31st request in a minute from one address is 429 EVIDENCE_ADDRESS_LIMIT, even for cached documents', async () => {
    h.fresh.add(DOC);
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    for (let i = 0; i < 30; i++) expect((await get(`/api/documents/${DOC}/evidence`, from('9.9.9.6'))).status).toBe(200);
    const r = await get(`/api/documents/${DOC}/evidence`, from('9.9.9.6'));
    expect(r.status).toBe(429);
    expect(r.body.code).toBe('EVIDENCE_ADDRESS_LIMIT');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  it('the 16th uncached read in a minute is 429 EVIDENCE_BUSY whichever address asks; a cached document is still served', async () => {
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    for (let i = 0; i < 15; i++) expect((await get(`/api/documents/${DOC}/evidence`, from(`8.8.8.${i}`))).status).toBe(200);
    const busy = await get(`/api/documents/${DOC}/evidence`, from('8.8.8.200'));
    expect(busy.status).toBe(429);
    expect(busy.body.code).toBe('EVIDENCE_BUSY');
    expect(busy.headers.get('retry-after')).not.toBeNull();
    h.fresh.add(DOC);
    expect((await get(`/api/documents/${DOC}/evidence`, from('8.8.8.201'))).status).toBe(200);
  });

  it('below 1500 GitHub requests remaining an uncached read is 503 EVIDENCE_QUOTA_LOW with Retry-After 60 and storage is not read; a cached one is served', async () => {
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    h.remaining = 1499;
    const low = await get(`/api/documents/${DOC}/evidence`, from('7.7.7.1'));
    expect(low.status).toBe(503);
    expect(low.body.code).toBe('EVIDENCE_QUOTA_LOW');
    expect(low.headers.get('retry-after')).toBe('60');
    expect(reads).toBe(0);
    h.fresh.add(DOC);
    expect((await get(`/api/documents/${DOC}/evidence`, from('7.7.7.2'))).status).toBe(200);
  });

  it('an unknown document just found absent is answered from memory and costs no uncached budget', async () => {
    for (let i = 0; i < 2; i++) expect((await get('/api/documents/ghost/evidence', from('6.6.6.1'))).status).toBe(404);
    // 14 more uncached reads still fit after the first (the second was a memory hit)
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    for (let i = 0; i < 14; i++) expect((await get(`/api/documents/${DOC}/evidence`, from(`6.6.7.${i}`))).status).toBe(200);
  });
});

describe('the address limit keys on the real client address, not on a header (t/1440 condition 3)', () => {
  it('40 requests from ONE real address, each with a different spoofed leading X-Forwarded-For entry and spoofed X-Real-IP / Forwarded, share one bucket: the 31st is 429', async () => {
    h.fresh.add(DOC);
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      // the ingress APPENDS the real address (203.0.113.9); everything before it is what the caller sent
      statuses.push((await get(`/api/documents/${DOC}/evidence`, {
        'x-forwarded-for': `10.20.30.${i}, 198.51.100.${i}, 203.0.113.9`,
        'x-real-ip': `192.0.2.${i}`, forwarded: `for=192.0.2.${i}`, 'cf-connecting-ip': `192.0.2.${i}`,
      })).status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(30).every((s) => s === 429)).toBe(true);
  });

  it('a different real address in the same minute is unaffected by the first one being limited', async () => {
    h.fresh.add(DOC);
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    for (let i = 0; i < 31; i++) await get(`/api/documents/${DOC}/evidence`, from('1.2.3.4'));
    expect((await get(`/api/documents/${DOC}/evidence`, from('1.2.3.4'))).status).toBe(429);
    expect((await get(`/api/documents/${DOC}/evidence`, from('5.6.7.8'))).status).toBe(200);
  });

  it('an unparseable address shares ONE bucket (a garbage header cannot mint a fresh bucket per request)', async () => {
    h.fresh.add(DOC);
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    const statuses: number[] = [];
    for (let i = 0; i < 35; i++) statuses.push((await get(`/api/documents/${DOC}/evidence`, from(`not-an-ip-${i}`))).status);
    expect(statuses.filter((s) => s === 429).length).toBe(5);
  });
});

describe('one address cannot spend the uncached budget (t/1440, Security)', () => {
  it('the 4th uncached read in a minute from ONE address is 429 EVIDENCE_ADDRESS_UNCACHED, while another address is still served', async () => {
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    for (let i = 0; i < 3; i++) expect((await get(`/api/documents/${DOC}/evidence`, from('3.3.3.3'))).status).toBe(200);
    const r = await get(`/api/documents/${DOC}/evidence`, from('3.3.3.3'));
    expect(r.status).toBe(429);
    expect(r.body.code).toBe('EVIDENCE_ADDRESS_UNCACHED');
    expect(r.headers.get('retry-after')).not.toBeNull();
    expect((await get(`/api/documents/${DOC}/evidence`, from('3.3.3.4'))).status).toBe(200);
  });
  it('spoofed leading X-Forwarded-For entries do not mint a fresh share: 6 requests from one real address, 3 are served', async () => {
    files[`summaries/${DOC}.json`] = JSON.stringify(summary());
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await get(`/api/documents/${DOC}/evidence`, { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.50` })).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(3);
  });
});
