// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2038 (D-146 C) after Shared Lib's resolver (t/2037): GET /api/documents/:docId/evidence reads canonical.txt from the sources repo first through the one
// resolver (lib/claims/canonicalPath.ts), the data copy only on a real 404, and a sources outage is a 503, never a read of the public copy. The route, the read
// layer and the resolver are the real ones; the sources reader is a fake and the data reader an in-memory map.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'net';

const { warnMock } = vi.hoisted(() => ({ warnMock: vi.fn() }));
vi.mock('../logger.js', () => ({ log: { api: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }, getRequestId: () => 'r' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../security/userContext.js', () => ({ isHostedAnonymousRequest: () => false }));
import { registerDocumentEvidenceRoutes } from '../routes/documentEvidence.js';
import { clearEvidenceCache } from '../../../../lib/claims/documentEvidence.js';
import { resetCanonicalFallbackWarnings } from '../../../../lib/claims/canonicalPath.js';
import { createSourcesEvidenceReader } from '../sourcesEvidenceReader.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import type { SourcesRepoReader } from '../storage/sourcesRepoReader.js';
import type { ServerCtx } from '../routes/context.js';
import { configureSourcesReader } from '../storage/hostedEvidenceReader.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: { re: RegExp; h: Handler }[] = [];
const router = { get: (p: string, h: Handler) => handlers.push({ re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h }), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() };

const sha = (x: string): string => createHash('sha256').update(x, 'utf8').digest('hex');
const CANON = 'Alpha beta gamma. Delta epsilon.';
let DOC = 'doc-0';
let seq = 0; // a fresh document id per test: the route remembers an unknown document for a while

// A NEW reader object per request, as in production: the read layer caches its canonical hash check per reader object.
let dataFiles: Record<string, string> = {};
const dataReads: string[] = [];
const dataReader: EvidenceReader = { async readText(rel) { dataReads.push(rel); return Object.prototype.hasOwnProperty.call(dataFiles, rel) ? dataFiles[rel] : null; } };

function v2(doc: string, canonicalInData: string | null): Record<string, string> {
  const dir = `claims/v2/${doc}/runs/run-1`;
  const claim = { claim_id: `${doc}@0-17#0`, proposition: 'A proposition.', type: 'empirical', speech_act: 'assertion', attribution: 'document', status: 'accepted', evidence: [{ segment_id: 's1', start: 0, end: 17, text_sha256: 'h1' }] };
  const files: Record<string, string> = {
    [`claims/v2/${doc}/current.json`]: JSON.stringify({ run_id: 'run-1' }),
    [`${dir}/manifest.json`]: JSON.stringify({ run_id: 'run-1', canonical_sha256: sha(CANON), finished_at: '2026-12-06T12:00:00Z', aborted: null, checks: { passed: true }, enrich_current: {}, stance_shipped: false, judge_rate: 0.1, audit: { passed: true } }),
    [`${dir}/claims.jsonl`]: JSON.stringify(claim) + '\n',
  };
  if (canonicalInData !== null) files[`${dir}/canonical.txt`] = canonicalInData;
  return files;
}

interface FakeSources extends SourcesRepoReader { calls: [string, string][]; fallbacks: string[]; mode: { value: 'text' | 'null' | 'transient' | 'tampered' } }
function fakeSources(): FakeSources {
  const f: FakeSources = {
    calls: [], fallbacks: [], mode: { value: 'text' },
    async readCanonical(docId, runId) {
      f.calls.push([docId, runId]);
      if (f.mode.value === 'null') return null;
      if (f.mode.value === 'transient') throw Object.assign(new Error('sources degraded'), { kind: 'transient' as const });
      return f.mode.value === 'tampered' ? 'tampered text' : CANON;
    },
    recordFallback(docId) { f.fallbacks.push(docId); },
    stats: () => ({ configured: true, reads: 0, cacheHits: 0, fallbacksToLegacy: f.fallbacks.length, failures: 0, circuitOpen: false, rateLimitRemaining: null }),
  };
  return f;
}

let sources: FakeSources;
let configured = true;
let server: http.Server;
let base: string;
beforeAll(async () => {
  registerDocumentEvidenceRoutes(router as never, {} as ServerCtx, { reader: () => ({ readText: dataReader.readText }), sources: () => (configured ? sources : null) });
  server = http.createServer((req, res) => {
    const m = handlers.find((x) => x.re.test(new URL(req.url!, 'http://x').pathname));
    if (!m) { res.writeHead(404); res.end(); return; }
    void Promise.resolve(m.h(req, res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { DOC = `doc-${++seq}`; dataFiles = {}; dataReads.length = 0; sources = fakeSources(); configured = true; warnMock.mockClear(); clearEvidenceCache(); resetCanonicalFallbackWarnings(); });

async function get(path: string) {
  const res = await fetch(base + path);
  const text = await res.text();
  let body: any = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, headers: res.headers };
}
const canonicalReadsFromData = () => dataReads.filter((p) => p.endsWith('/canonical.txt'));

describe('the sources reader through the evidence route (t/2038)', () => {
  it('serves canonical.txt from the sources repo: the data copy is wrong and is never read', async () => {
    dataFiles = v2(DOC, 'WRONG TEXT THAT WOULD FAIL THE HASH');
    const r = await get(`/api/documents/${DOC}/evidence`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ docId: DOC, format: 'claims', runId: 'run-1' });
    expect(r.body.items[0].spans[0].text).toBe('Alpha beta gamma.');
    expect(sources.calls).toEqual([[DOC, 'run-1']]);
    expect(canonicalReadsFromData()).toEqual([]);
    expect(sources.fallbacks).toEqual([]);
  });

  it('a real 404 in the sources repo reads the data copy, counts one fallback for the document and WARNs once', async () => {
    dataFiles = v2(DOC, CANON);
    sources.mode.value = 'null';
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((l: unknown) => { lines.push(String(l)); });
    try {
      const r = await get(`/api/documents/${DOC}/evidence`);
      expect(r.status).toBe(200);
      expect(r.body.format).toBe('claims');
    } finally { spy.mockRestore(); }
    expect(canonicalReadsFromData()).toEqual([`claims/v2/${DOC}/runs/run-1/canonical.txt`]);
    expect(sources.fallbacks).toEqual([DOC]);
    expect(lines.filter((l) => /no canonical\.txt in the sources layout/.test(l))).toHaveLength(1);
  });

  it('a sources OUTAGE is 503 EVIDENCE_UNAVAILABLE and the data copy of canonical.txt is never read', async () => {
    dataFiles = v2(DOC, CANON);
    sources.mode.value = 'transient';
    const r = await get(`/api/documents/${DOC}/evidence`);
    expect(r.status).toBe(503);
    expect(r.headers.get('retry-after')).toBe('10');
    expect(r.body).toMatchObject({ code: 'EVIDENCE_UNAVAILABLE' });
    expect(canonicalReadsFromData()).toEqual([]);
    expect(sources.fallbacks).toEqual([]);
  });

  it('tampered text from the sources repo is not served as claims (the manifest hash still decides)', async () => {
    dataFiles = v2(DOC, CANON);
    sources.mode.value = 'tampered';
    const r = await get(`/api/documents/${DOC}/evidence`);
    expect(r.body?.format).not.toBe('claims');
    expect(JSON.stringify(r.body)).not.toContain('tampered text');
    expect(canonicalReadsFromData()).toEqual([]); // a hash mismatch is not a missing file: no second read of the data copy
  });

  it('with SOURCES_* unset (no reader) the data copy is read and the sources reader is never asked', async () => {
    dataFiles = v2(DOC, CANON);
    configured = false;
    const r = await get(`/api/documents/${DOC}/evidence`);
    expect(r.status).toBe(200);
    expect(r.body.format).toBe('claims');
    expect(sources.calls).toEqual([]);
    expect(canonicalReadsFromData()).toHaveLength(1);
  });
});

describe('createSourcesEvidenceReader (t/2038)', () => {
  it('maps <doc>/derived/<run>/canonical.txt to readCanonical(doc, run) and returns the text without counting a fallback', async () => {
    const s = fakeSources();
    expect(await createSourcesEvidenceReader(s).readText('my.doc-1/derived/run_2/canonical.txt')).toBe(CANON);
    expect(s.calls).toEqual([['my.doc-1', 'run_2']]);
    expect(s.fallbacks).toEqual([]);
  });

  it('a null (404) is returned as null and counted once against the document', async () => {
    const s = fakeSources(); s.mode.value = 'null';
    expect(await createSourcesEvidenceReader(s).readText('d/derived/r/canonical.txt')).toBeNull();
    expect(s.fallbacks).toEqual(['d']);
  });

  it('a transient failure propagates untouched and is not counted as a fallback', async () => {
    const s = fakeSources(); s.mode.value = 'transient';
    await expect(createSourcesEvidenceReader(s).readText('d/derived/r/canonical.txt')).rejects.toMatchObject({ kind: 'transient' });
    expect(s.fallbacks).toEqual([]);
  });

  it.each([
    'claims/v2/d/runs/r/canonical.txt', 'd/runs/r/canonical.txt', '../derived/r/canonical.txt', '..'+'/derived/r/canonical.txt', 'd/derived/r/claims.jsonl', 'd/derived/r/canonical.txt/x', '../d/derived/r/canonical.txt', 'd/derived/../canonical.txt',
    '/d/derived/r/canonical.txt', 'd//derived/r/canonical.txt', 'd/derived/r/canonical.TXT', '', 'd/derived/r', 'a/b/derived/r/canonical.txt', './derived/r/canonical.txt', 'd/derived/./canonical.txt',
  ])('refuses the path %j and never asks the sources reader', async (rel) => {
    const s = fakeSources();
    await expect(createSourcesEvidenceReader(s).readText(rel)).rejects.toThrow(/Not a sources canonical path/);
    expect(s.calls).toEqual([]);
  });
});

describe('the route default: the boot-configured sources reader (t/2038)', () => {
  it('without an injected sources dep the route reads the reader set by configureSourcesReader per request, and none when it is null', async () => {
    const own: { re: RegExp; h: Handler }[] = [];
    registerDocumentEvidenceRoutes({ get: (p: string, h: Handler) => own.push({ re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h }), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() } as never, {} as ServerCtx, { reader: () => ({ readText: dataReader.readText }) });
    const srv = http.createServer((req, res) => { void Promise.resolve(own[0].h(req, res)); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/documents/${DOC}/evidence`;
    try {
      dataFiles = v2(DOC, 'WRONG TEXT THAT WOULD FAIL THE HASH');
      configureSourcesReader(sources);
      expect((await fetch(url)).status).toBe(200); // served from the configured sources reader, not the wrong data copy
      expect(sources.calls).toEqual([[DOC, 'run-1']]);
      configureSourcesReader(null);
      clearEvidenceCache();
      const unset = await fetch(url);
      expect(unset.status).not.toBe(200); // the wrong data copy now fails its hash: sources are no longer consulted
      expect(sources.calls).toHaveLength(1);
    } finally { configureSourcesReader(null); await new Promise<void>((r) => srv.close(() => r())); }
  });
});
