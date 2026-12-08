// @vitest-environment node
// t/1563 (t/1524 H follow-up): PUT /api/community/debates/:id/glossary over real HTTP. The admin write of a community debate's
// glossary layer: admin only, handler-level anonymous refusal, the debate must be published in the community, the shared validator
// names the bad field, entity refs must be approved, a stale baseVersion is a 409, who/when are stamped by the server (never taken
// from the body), and a storage failure answers a generic 500.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

const h = vi.hoisted(() => ({ anon: false, admin: true, stable: 'github:admin-1' as string | undefined, failWrites: false }));
const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');
const recordMock = vi.hoisted(() => vi.fn());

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
  loadCommunityItem: async (_type: string, id: string) => (published.has(id) ? { id, transcript: new Array(10).fill({}) } : null),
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

import { registerCommunityGlossaryRoutes } from '../routes/communityGlossary.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: { method: string; re: RegExp; h: Handler }[] = [];
const reg = (method: string) => (p: string, fn: Handler) => handlers.push({ method, re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h: fn });
const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: vi.fn(), del: vi.fn() };

let server: http.Server;
let base: string;
beforeAll(async () => {
  registerCommunityGlossaryRoutes(router as never, {} as ServerCtx);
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
beforeEach(() => { files.clear(); published.clear(); published.add('deb-1'); h.anon = false; h.admin = true; h.stable = 'github:admin-1'; h.failWrites = false; recordMock.mockClear(); });

const ENTRY = { id: 'g-ladder', term: 'ladder', aliases: [], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'admin', source_turns: [1], updated_at: '2026-12-07T00:00:00Z' };
const put = (id: string, body: unknown) => fetch(`${base}/api/community/debates/${id}/glossary`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const fileFor = (id: string) => files.get(`${COMMUNITY_DIR}/debate-${id}-glossary.json`);

describe('PUT /api/community/debates/:id/glossary (t/1563)', () => {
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
