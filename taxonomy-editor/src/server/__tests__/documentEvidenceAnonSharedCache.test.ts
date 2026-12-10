// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1440: with no injected pointerFresh the route asks the process-wide pointer cache the hosted reader fills (t/1774): a document whose
// current.json is cached costs no uncached budget, one that is not does. Keyed exactly as the reader keys it: claims/v2/<doc>/current.json.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

const h = vi.hoisted(() => ({ anon: true }));
vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }, getRequestId: () => 'r' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../security/userContext.js', () => ({ isHostedAnonymousRequest: () => h.anon }));
vi.mock('../security/anonGetAllowlist.js', async (orig) => ({ ...(await orig<typeof import('../security/anonGetAllowlist.js')>()), isAnonGetAllowlisted: () => ({ allowed: true, pattern: 'p' }) }));
import { registerDocumentEvidenceRoutes } from '../routes/documentEvidence.js';
import { sharedPointerCache } from '../storage/pointerCache.js';
import { clearEvidenceCache } from '../../../../lib/claims/documentEvidence.js';
import { resetAnonEvidenceLimitsForTest } from '../routes/anonEvidenceLimits.js';
import type { EvidenceReader } from '../../../../lib/claims/documentEvidenceTypes.js';
import type { ServerCtx } from '../routes/context.js';

const handlers: { re: RegExp; fn: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void }[] = [];
const router = { get: (p: string, fn: never) => handlers.push({ re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), fn }), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() };
const reader: EvidenceReader = { async readText(rel) { return rel === 'summaries/doc-a.json' ? JSON.stringify({ doc_id: 'doc-a', pov_summaries: {}, factual_claims: [{ claim: 'c' }] }) : null; } };

let server: http.Server;
let base: string;
beforeAll(async () => {
  registerDocumentEvidenceRoutes(router as never, { getGithubBackend: () => null } as unknown as ServerCtx, { reader: () => reader }); // NO pointerFresh: the default
  server = http.createServer((req, res) => { const m = handlers.find((x) => x.re.test(new URL(req.url!, 'http://x').pathname)); if (!m) { res.writeHead(404); res.end(); return; } void Promise.resolve(m.fn(req, res)); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { sharedPointerCache.clear(); resetAnonEvidenceLimitsForTest(); clearEvidenceCache(); });

const status = async (n: number) => (await fetch(`${base}/api/documents/doc-a/evidence`, { headers: { 'x-forwarded-for': `4.4.4.${n}` } })).status;

describe('the default pointerFresh is the shared pointer cache (t/1440 with t/1774)', () => {
  it('not cached: the 16th uncached anonymous read in a minute is 429', async () => {
    for (let i = 0; i < 15; i++) expect(await status(i)).toBe(200);
    expect(await status(100)).toBe(429);
  });
  it('cached under claims/v2/<doc>/current.json: all 40 reads from 40 addresses pass, none spends the budget', async () => {
    await sharedPointerCache.getOrLoad('claims/v2/doc-a/current.json', async () => '{"run":"r1"}');
    for (let i = 0; i < 40; i++) expect(await status(i)).toBe(200);
  });
  it('a different key is not the document: priming another doc does not exempt this one', async () => {
    await sharedPointerCache.getOrLoad('claims/v2/other-doc/current.json', async () => '{}');
    for (let i = 0; i < 15; i++) expect(await status(i)).toBe(200);
    expect(await status(100)).toBe(429);
  });
});
