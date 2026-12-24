// @vitest-environment node
// t/1563 (t/1524 H follow-up): PUT /api/community/debates/:id/glossary over real HTTP. The admin write of a community debate's
// glossary layer: admin only, handler-level anonymous refusal, the debate must be published in the community, the shared validator
// names the bad field, entity refs must be approved, a stale baseVersion is a 409, who/when are stamped by the server (never taken
// from the body), and a storage failure answers a generic 500.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

const h = vi.hoisted(() => ({ anon: false, admin: true, stable: 'github:admin-1' as string | undefined, failWrites: false, loads: 0 }));
const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');
const recordMock = vi.hoisted(() => vi.fn());
const cfg = vi.hoisted(() => ({ linkKinds: false })); // what getConfig().glossary.linkKinds answers (t/1649)

vi.mock('../runtimeConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtimeConfig.js')>();
  return { ...actual, getConfig: () => { const c = actual.getConfig(); return { ...c, glossary: { ...c.glossary, linkKinds: cfg.linkKinds } }; } };
});
vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }, getRequestId: () => 'r' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));
vi.mock('../security/userContext.js', () => ({
  isHostedAnonymousRequest: () => h.anon, isAuthDisabledMode: () => false, getStableId: () => h.stable, getStorageUserId: () => 'u1', isAnonymousUser: () => false,
}));
vi.mock('../routes/adminGate.js', () => ({
  requireAdminOrOperator: (res: http.ServerResponse) => {
    if (h.admin) return true;
    res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Forbidden' })); return false;
  },
}));
const COMMUNITY_DIR = '/data/community/debates';
const published = new Set<string>();
vi.mock('../community/community.js', () => ({
  loadCommunityItem: async (_type: string, id: string) => (++h.loads, published.has(id) ? { id, transcript: new Array(10).fill({}) } : null),
  communityDirAndPrefix: () => ({ dir: COMMUNITY_DIR, prefix: 'debate-' }),
}));
vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: async (p: string) => files.get(normalize(p)) ?? null,
    writeFile: async (p: string, content: string) => { if (h.failWrites) throw new Error('secret-internal-detail: blob write failed'); files.set(normalize(p), content); },
    listDirectory: async () => [],
  }),
  assertSafeId: (id: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe id: ${id}`); },
  readEntityRegistry: async () => new Map([['ent-1', { status: 'approved' }], ['ent-2', { status: 'proposed' }]]),
}));

import { registerCommunityGlossaryRoutes, type CommunityGlossaryPutDeps } from '../routes/communityGlossary.js';
import { _resetLinkRegistryCacheForTest } from '../ai/linkRegistries.js';
import type { ServerCtx } from '../routes/context.js';
import { configureCommunityTopicStores } from '../community/communityTopicStore.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: { method: string; re: RegExp; h: Handler }[] = [];
const reg = (method: string) => (p: string, fn: Handler) => handlers.push({ method, re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h: fn });
const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: vi.fn(), del: vi.fn() };

let requestTopic = BUILTIN_AI_CONTEXT; // the request's topic; a test sets another
const putDeps: CommunityGlossaryPutDeps = {}; // read per request, so a test sets the readers and the flag here
let server: http.Server;
let base: string;
beforeAll(async () => {
  registerCommunityGlossaryRoutes(router as never, { topic: { current: async () => requestTopic } } as unknown as ServerCtx, putDeps);
  server = http.createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    const m = handlers.find((x) => x.method === req.method && x.re.test(path));
    if (!m) { res.writeHead(404); res.end(); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      Promise.resolve(m.h(req, res, raw ? JSON.parse(raw) : undefined)).catch(() => { res.writeHead(500); res.end(); });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.close(() => r()); }));
beforeEach(() => { cfg.linkKinds = false; _resetLinkRegistryCacheForTest(); delete putDeps.readers; delete putDeps.linkKindsEnabled; files.clear(); published.clear(); published.add('deb-1'); h.anon = false; h.admin = true; h.stable = 'github:admin-1'; h.failWrites = false; h.loads = 0; requestTopic = BUILTIN_AI_CONTEXT; recordMock.mockClear(); });

const ENTRY = { id: 'g-ladder', term: 'ladder', aliases: [], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'admin', source_turns: [1], updated_at: '2026-12-07T00:00:00Z' };
const put = (id: string, body: unknown) => fetch(`${base}/api/community/debates/${id}/glossary`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const fileFor = (id: string) => files.get(`${COMMUNITY_DIR}/debate-${id}-glossary.json`);

describe('PUT /api/community/debates/:id/glossary (t/1563)', () => {
  it('under another topic the admin file is written to that topic\'s own community-glossary store, never the default one (t/3070)', async () => {
    const writes: string[] = [];
    const own = new Map<string, string>();
    configureCommunityTopicStores({ defaultTopicId: BUILTIN_AI_CONTEXT.id, blobs: { get: (topicId, kind) => ({
      readFile: async (p: string) => own.get(normalize(p)) ?? null,
      writeFile: async (p: string, content: string) => { writes.push(`${topicId}:${kind}:${normalize(p)}`); own.set(normalize(p), content); },
      listDirectory: async () => [],
    }) as unknown as StorageBackend } });
    requestTopic = { ...BUILTIN_AI_CONTEXT, id: 'energy-policy' };
    try {
      expect((await put('deb-1', { baseVersion: null, entries: [ENTRY] })).status).toBe(200);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatch(/^energy-policy:community-glossary:.*energy-policy.*debate-deb-1-glossary\.json$/);
      expect(files.size).toBe(0);
    } finally {
      configureCommunityTopicStores(null);
    }
  });

  it('an admin save writes the community glossary file, stamps who/when server-side and returns the new version', async () => {
    const res = await put('deb-1', { baseVersion: null, entries: [{ ...ENTRY, approved_by: 'forged-admin', updated_at: '1999-01-01T00:00:00Z' }] });
    expect(res.status).toBe(200);
    const out = await res.json() as { ok: boolean; version: string };
    expect(out).toMatchObject({ ok: true, version: '1' });
    const stored = JSON.parse(fileFor('deb-1')!) as { _saveVersion: number; entries: { approved_by: string; updated_at: string }[] };
    expect(stored._saveVersion).toBe(1);
    expect(stored.entries[0].approved_by).toBe('github:admin-1'); // never the body's value
    expect(stored.entries[0].updated_at).not.toBe('1999-01-01T00:00:00Z');
  });

  it('a stale baseVersion is a 409 and writes nothing', async () => {
    expect((await put('deb-1', { baseVersion: null, entries: [ENTRY] })).status).toBe(200);
    const before = fileFor('deb-1');
    const res = await put('deb-1', { baseVersion: null, entries: [{ ...ENTRY, definition: 'Changed.' }] });
    expect(res.status).toBe(409);
    expect((await res.json() as { code: string }).code).toBe('version_conflict');
    expect(fileFor('deb-1')).toBe(before);
    expect((await put('deb-1', { baseVersion: '1', entries: [{ ...ENTRY, definition: 'Changed.' }] })).status).toBe(200);
  });

  it('refuses a non-admin and writes nothing', async () => {
    h.admin = false;
    expect((await put('deb-1', { baseVersion: null, entries: [ENTRY] })).status).toBe(403);
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('refuses an anonymous caller in the handler, with the anon_route_blocked reason', async () => {
    h.anon = true;
    const res = await put('deb-1', { baseVersion: null, entries: [ENTRY] });
    expect(res.status).toBe(403);
    expect(res.headers.get('x-auth-reason')).toBe('anon_route_blocked');
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('404s a debate that is not published in the community', async () => {
    expect((await put('deb-unknown', { baseVersion: null, entries: [ENTRY] })).status).toBe(404);
    expect(fileFor('deb-unknown')).toBeUndefined();
  });

  it('a definition with a link is a 400 that names the field, and nothing is written', async () => {
    const res = await put('deb-1', { baseVersion: null, entries: [{ ...ENTRY, definition: 'See https://spam.example/x' }] });
    expect(res.status).toBe(400);
    expect((await res.json() as { field: string }).field).toBe('entries[0].definition');
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('an entity entry must name an approved registry entity', async () => {
    const entity = { id: 'g-acme', term: 'acme', aliases: [], kind: 'entity', entity_ref: 'ent-2', origin: 'admin', source_turns: [], updated_at: '2026-12-07T00:00:00Z' };
    const res = await put('deb-1', { baseVersion: null, entries: [entity] });
    expect(res.status).toBe(400);
    expect((await res.json() as { field: string }).field).toBe('entries[0].entity_ref');
    expect((await put('deb-1', { baseVersion: null, entries: [{ ...entity, entity_ref: 'ent-1' }] })).status).toBe(200);
  });

  it('a storage failure answers a generic 500 that leaks no detail, and records it', async () => {
    h.failWrites = true;
    const res = await put('deb-1', { baseVersion: null, entries: [ENTRY] });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret-internal-detail');
    expect(recordMock).toHaveBeenCalled();
  });
});

describe('PUT: the shared link rules (TaxonomyServer checkGlossaryLinks, t/1624)', () => {
  const ORG_LINK = { id: 'g-nist', term: 'nist', aliases: [], kind: 'entity', link: { kind: 'organization', id: 'org-014' }, origin: 'admin', source_turns: [], updated_at: '2026-12-07T00:00:00Z' };
  const readers = (over: Record<string, () => Promise<unknown>> = {}) => ({
    entities: async () => new Map(),
    organizations: async () => [{ id: 'org-014', name: 'NIST', status: 'active' }],
    terms: async () => [],
    lineage: async () => ({ mapping: {} }),
    ...over,
  }) as never;

  it('refuses a non-entity link while GLOSSARY_LINK_KINDS is off, with code link_kinds_disabled, and writes nothing', async () => {
    putDeps.readers = readers(); putDeps.linkKindsEnabled = false;
    const res = await put('deb-1', { baseVersion: null, entries: [ORG_LINK] });
    expect(res.status).toBe(400);
    expect((await res.json() as { code: string }).code).toBe('link_kinds_disabled');
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('with the flag on, a link to an existing organization is saved', async () => {
    putDeps.readers = readers(); putDeps.linkKindsEnabled = true;
    const res = await put('deb-1', { baseVersion: null, entries: [ORG_LINK] });
    expect(res.status).toBe(200);
    expect(JSON.parse(fileFor('deb-1')!).entries[0].link).toEqual({ kind: 'organization', id: 'org-014' });
  });

  it('with the flag on, a link to an organization that is not in the registry is a 400 naming the link, and nothing is written', async () => {
    putDeps.readers = readers(); putDeps.linkKindsEnabled = true;
    const res = await put('deb-1', { baseVersion: null, entries: [{ ...ORG_LINK, link: { kind: 'organization', id: 'org-999' } }] });
    expect(res.status).toBe(400);
    expect((await res.json() as { field: string }).field).toMatch(/entries\[0\]/);
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('fails CLOSED: a registry that will not load is a 503 with Retry-After, never "does not exist", and nothing is written', async () => {
    putDeps.readers = readers({ organizations: async () => { throw new Error('registry down'); } }); putDeps.linkKindsEnabled = true;
    const res = await put('deb-1', { baseVersion: null, entries: [ORG_LINK] });
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(await res.text()).not.toContain('registry down');
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('a plain text entry needs no registry at all (the readers are never touched)', async () => {
    putDeps.readers = readers({ organizations: async () => { throw new Error('must not be called'); } }); putDeps.linkKindsEnabled = false;
    expect((await put('deb-1', { baseVersion: null, entries: [ENTRY] })).status).toBe(200);
  });
});

describe('PUT: the link flag comes from runtime config, not a constant (t/1649, Quality #6368)', () => {
  const ORG = { id: 'g-nist', term: 'nist', aliases: [], kind: 'entity', link: { kind: 'organization', id: 'org-014' }, origin: 'admin', source_turns: [], updated_at: '2026-12-07T00:00:00Z' };
  const orgReaders = () => ({
    entities: async () => new Map(), organizations: async () => [{ id: 'org-014', name: 'NIST', status: 'active' }],
    terms: async () => [], lineage: async () => ({ mapping: {} }),
  }) as never;

  it('with glossary.linkKinds ON in runtime config (no per-call override), an organization link is saved through the real store', async () => {
    cfg.linkKinds = true; putDeps.readers = orgReaders();
    const res = await put('deb-1', { baseVersion: null, entries: [ORG] });
    expect(res.status).toBe(200);
    expect(JSON.parse(fileFor('deb-1')!).entries[0].link).toEqual({ kind: 'organization', id: 'org-014' });
  });

  it('with glossary.linkKinds OFF in runtime config, the same save is refused with link_kinds_disabled and nothing is written', async () => {
    cfg.linkKinds = false; putDeps.readers = orgReaders();
    const res = await put('deb-1', { baseVersion: null, entries: [ORG] });
    expect(res.status).toBe(400);
    expect((await res.json() as { code: string }).code).toBe('link_kinds_disabled');
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('the value is read per request: flipping the config between two saves changes the answer', async () => {
    putDeps.readers = orgReaders();
    cfg.linkKinds = false;
    expect((await put('deb-1', { baseVersion: null, entries: [ORG] })).status).toBe(400);
    cfg.linkKinds = true;
    expect((await put('deb-1', { baseVersion: null, entries: [ORG] })).status).toBe(200);
  });
});

describe("PUT: the stored-entries rule for added_to_registry (t/1649, Quality #6368)", () => {
  const MARKED = { id: 'g-nist', term: 'nist', aliases: [], kind: 'entity', link: { kind: 'organization', id: 'org-014' }, added_to_registry: 'organization', origin: 'admin', source_turns: [], updated_at: '2026-12-07T00:00:00Z' };
  const orgReaders = () => ({
    entities: async () => new Map(), organizations: async () => [{ id: 'org-014', name: 'NIST', status: 'active' }],
    terms: async () => [], lineage: async () => ({ mapping: {} }),
  }) as never;
  const seedStored = (entries: unknown[]) => files.set(`${COMMUNITY_DIR}/debate-deb-1-glossary.json`, JSON.stringify({ schema_version: 1, debate_id: 'deb-1', _saveVersion: 1, entries }));
  const addedOf = (id: string) => (JSON.parse(fileFor('deb-1')!).entries as { id: string; added_to_registry?: string }[]).find(e => e.id === id)?.added_to_registry;

  it('a client cannot CLAIM added_to_registry for an entry the stored glossary does not carry it on: 400 naming the field, nothing written', async () => {
    cfg.linkKinds = true; putDeps.readers = orgReaders();
    const res = await put('deb-1', { baseVersion: null, entries: [MARKED] });
    expect(res.status).toBe(400);
    expect((await res.json() as { field: string }).field).toBe('entries[0].added_to_registry');
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('an entry that carries it UNCHANGED from the stored entry is saved, and the marker is kept (the PUT passes the stored entries as `previous`)', async () => {
    cfg.linkKinds = true; putDeps.readers = orgReaders();
    seedStored([{ ...MARKED, approved_by: 'github:admin-1' }]);
    const res = await put('deb-1', { baseVersion: '1', entries: [MARKED] });
    expect(res.status).toBe(200);
    expect(addedOf('g-nist')).toBe('organization');
  });

  it('the rule is keyed by entry id: a NEW entry cannot borrow the marker another stored entry carries', async () => {
    cfg.linkKinds = true; putDeps.readers = orgReaders();
    seedStored([{ ...MARKED, approved_by: 'github:admin-1' }]);
    const res = await put('deb-1', { baseVersion: '1', entries: [MARKED, { ...MARKED, id: 'g-other', term: 'other' }] });
    expect(res.status).toBe(400);
    expect((await res.json() as { field: string }).field).toBe('entries[1].added_to_registry');
    expect(addedOf('g-nist')).toBe('organization'); // the stored file is untouched
  });

  it('a stored entry that has the link but NOT the marker cannot gain it: the rule checks the stored entry, not just that the id exists (Quality p/17#174)', async () => {
    cfg.linkKinds = true; putDeps.readers = orgReaders();
    const { added_to_registry: _none, ...unmarked } = MARKED;
    seedStored([{ ...unmarked, approved_by: 'github:admin-1' }]);
    const res = await put('deb-1', { baseVersion: '1', entries: [MARKED] });
    expect(res.status).toBe(400);
    expect((await res.json() as { field: string }).field).toBe('entries[0].added_to_registry');
    expect(addedOf('g-nist')).toBeUndefined(); // the stored file is untouched
  });

  it('dropping the marker on save is allowed (the rule only blocks a claim the server did not make)', async () => {
    cfg.linkKinds = true; putDeps.readers = orgReaders();
    seedStored([{ ...MARKED, approved_by: 'github:admin-1' }]);
    const { added_to_registry: _gone, ...unmarked } = MARKED;
    expect((await put('deb-1', { baseVersion: '1', entries: [unmarked] })).status).toBe(200);
    expect(addedOf('g-nist')).toBeUndefined();
  });
});

// t/1566 step 1: characterization of the pre-write rules this PUT shares with the debate glossary PUT in routes/glossary.ts
// (anonymous refusal, body check, id check). Pins CURRENT behaviour before the shared helper is extracted; the same table sits in
// glossaryRoutes.test.ts for the other route.
describe('PUT: pre-write rules shared with the debate glossary PUT (t/1566 characterization)', () => {
  const json = async (res: Response) => JSON.parse(await res.text()) as Record<string, unknown>;

  it('anonymous refusal: 403 with the fixed body and the anon_route_blocked header, and it comes BEFORE the admin check', async () => {
    h.anon = true; h.admin = false;
    const res = await put('deb-1', { baseVersion: null, entries: [ENTRY] });
    expect(res.status).toBe(403);
    expect(res.headers.get('x-auth-reason')).toBe('anon_route_blocked');
    expect(await json(res)).toEqual({ error: 'Sign in required', reason: 'anon_route_blocked', detail: 'The debate glossary editor is for signed-in administrators.' });
  });

  it('a body that is not an object is a 400 naming the field body', async () => {
    for (const bad of [null, 'text', 7]) {
      const res = await put('deb-1', bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((await json(res)).field).toBe('body');
    }
  });

  it('a body over the size cap is a 413 naming the field body, and nothing is written', async () => {
    const res = await put('deb-1', { baseVersion: null, entries: [], pad: 'x'.repeat(300 * 1024) });
    expect(res.status).toBe(413);
    expect((await json(res)).field).toBe('body');
    expect(fileFor('deb-1')).toBeUndefined();
  });

  it('baseVersion must be a string or null: a number, a boolean, an object or a missing key is a 400 naming baseVersion', async () => {
    for (const bad of [5, true, {}]) {
      const res = await put('deb-1', { baseVersion: bad, entries: [ENTRY] });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((await json(res)).field).toBe('baseVersion');
    }
    const missing = await put('deb-1', { entries: [ENTRY] });
    expect(missing.status).toBe(400);
    expect((await json(missing)).field).toBe('baseVersion');
  });

  it('community only: a string baseVersion that is not a whole number is a 400 naming baseVersion', async () => {
    for (const bad of ['abc', '-1', '1.5']) {
      const res = await put('deb-1', { baseVersion: bad, entries: [ENTRY] });
      expect(res.status, bad).toBe(400);
      expect((await json(res)).field).toBe('baseVersion');
    }
  });

  it('a refused body stops the handler: no debate lookup, no write, and exactly one JSON answer follows (Quality p/17#187)', async () => {
    const refused: unknown[] = [null, 'text', { entries: [ENTRY] }, { baseVersion: 'abc', entries: [ENTRY] }, { baseVersion: null, entries: [], pad: 'x'.repeat(300 * 1024) }];
    for (const bad of refused) {
      h.loads = 0;
      const res = await put('deb-1', bad);
      expect([400, 413]).toContain(res.status);
      expect(JSON.parse(await res.text())).toHaveProperty('error');
      expect(h.loads).toBe(0);
      expect(fileFor('deb-1')).toBeUndefined();
    }
  });

  it('a debate id with characters outside [A-Za-z0-9_-] or a malformed percent escape is a 400 Invalid debate id, before any body check', async () => {
    for (const id of ['bad!id', 'a.b', '%E0%A4%A', 'x'.repeat(129)]) {
      const res = await fetch(`${base}/api/community/debates/${id}/glossary`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify('not an object') });
      expect(res.status, id).toBe(400);
      expect(await json(res)).toMatchObject({ error: 'Invalid debate id' });
    }
  });
});
