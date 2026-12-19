// @vitest-environment node
// t/1232 (parent t/1231; TL p/16#746): under auth_mode=optional (prod's mode) an ANONYMOUS caller cannot change a
// community debate. Staging blocks anonymous callers on these routes, so the prod path was only read, never run.
// This runs it: the real gates (enforceAuthGate, enforceAnonRouteGuard), the real anonymous identity and user
// context, and the REAL registered handlers of routes/debates.ts and routes/community.ts, over real HTTP. The
// community module is a recording fake over one community debate, and the caller's own store is an in-memory map, so
// "the community copy is byte-identical" is checked on the stored JSON and "no community mutation was attempted" on
// the recorded calls. If any arm fails, it is an incident: ping the TL.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import type { AddressInfo } from 'net';

const COMMUNITY_ID = 'deb-community-1';
const communityStore = new Map<string, unknown>();
const communityMutations: string[] = [];
const ownStore = new Map<string, Map<string, Record<string, unknown>>>();

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r', getRequestContext: () => undefined };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../community/community.js', () => ({
  isAdmin: () => false,
  loadCommunityItem: async (_t: string, id: string) => communityStore.get(id) ?? null,
  removeCommunityItem: async (...a: unknown[]) => { communityMutations.push(`remove ${a.join(' ')}`); },
  renameCommunityItem: async (...a: unknown[]) => { communityMutations.push(`rename ${a.join(' ')}`); },
}));
vi.mock('../community/communityOpedShares.js', () => ({ revokeCommunityOpedShare: vi.fn(), getCommunityOpedShareEntry: vi.fn() }));
vi.mock('../storage/communityOpedShareStore.js', () => ({ deletePublicCommunityOpEd: vi.fn() }));
vi.mock('../storage/fileIO.js', async () => {
  const { getStorageUserId } = await import('../security/userContext.js');
  const mine = () => { const u = getStorageUserId(); if (!ownStore.has(u)) ownStore.set(u, new Map()); return ownStore.get(u)!; };
  return {
    getUserContentBackend: () => ({}),
    saveDebateSession: async (b: { id: string }) => { mine().set(b.id, b as unknown as Record<string, unknown>); },
    loadDebateSession: async (id: string) => mine().get(id) ?? null,
    applyDebateDeltaToStorage: async (d: { debateId: string }) => { mine().set(d.debateId, { patched: true }); return { newVersion: 1 }; },
    deleteDebateSession: async (id: string) => { mine().delete(id); },
  };
});

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { registerDebatesRoutes } from '../routes/debates.js';
import { registerCommunityRoutes } from '../routes/community.js';
import type { ServerCtx } from '../routes/context.js';
import { enforceAuthGate, enforceAnonRouteGuard, type AuthGateCtx, type AuthGateDeps } from '../authGates.js';
import { normalizedRequestPath } from '../httpKit.js';
import { computeIsPublicPath } from '../publicPaths.js';
import { anonRequestIdentity } from '../anonRequestIdentity.js';
import { runWithUser } from '../security/userContext.js';
import { setAnonSessionSecret, signAnonSessionId } from '../security/anonSessionSigning.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: { method: string; re: RegExp; h: Handler }[] = [];
const reg = (method: string) => (pattern: string, h: Handler) => {
  handlers.push({ method, re: new RegExp(`^${pattern.replace(/:[^/]+/g, '[^/]+')}$`), h });
};
const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: reg('PATCH'), del: reg('DELETE') };

const DEPS: AuthGateDeps = { getAuthorizedUsers: () => null, isUserAuthorized: () => true };
const ENV = ['AUTH_OPTIONAL', 'AUTH_DISABLED', 'FREE_TIER_GEMINI_KEY'];
const saved: Record<string, string | undefined> = {};
let server: http.Server;
let base: string;
let cookie: string;

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : undefined;
}

beforeAll(async () => {
  setAnonSessionSecret(crypto.randomBytes(32));
  const ctx = { getGithubBackend: () => null, leadImage: { after: () => undefined, inFlight: () => 0 }, topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx;
  registerDebatesRoutes(router as never, ctx);
  registerCommunityRoutes(router as never, ctx);
  const sid = crypto.randomUUID();
  cookie = `auth_anonymous=1; anon_session_id=${signAnonSessionId(sid)}`;
  server = http.createServer((req, res) => {
    const urlPath = normalizedRequestPath(req);
    const gctx: AuthGateCtx = {
      urlPath, isPublicPath: computeIsPublicPath(urlPath),
      authDisabled: false, authOptional: process.env.AUTH_OPTIONAL === '1', principalName: '', idp: '',
    };
    if (enforceAuthGate(req, res, gctx, DEPS)) return;
    if (enforceAnonRouteGuard(req, res, gctx)) return;
    const anon = anonRequestIdentity(req);
    const userCtx = { principalName: '_local', idp: '_local', branchName: undefined, storageUserId: anon.storageUserId, isAnonymous: true, anonymousSessionId: anon.anonymousSessionId, stableId: undefined };
    void runWithUser(userCtx as never, async () => {
      const m = handlers.find((x) => x.method === req.method && x.re.test(urlPath));
      if (!m) { res.writeHead(404); res.end(); return; }
      await m.h(req, res, await readJson(req));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

const COMMUNITY_DEBATE = { id: COMMUNITY_ID, title: 'A community debate', transcript: [{ type: 'statement', text: 'hello' }], community_metadata: { submitted_by_display: 'someone' } };
let communityBefore: string;

beforeEach(() => {
  for (const n of ENV) { saved[n] = process.env[n]; delete process.env[n]; }
  process.env.AUTH_OPTIONAL = '1'; // prod's mode
  communityStore.clear(); communityMutations.length = 0; ownStore.clear();
  communityStore.set(COMMUNITY_ID, structuredClone(COMMUNITY_DEBATE));
  communityBefore = JSON.stringify(communityStore.get(COMMUNITY_ID));
});
afterEach(() => { for (const n of ENV) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; } });

async function anon(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { cookie, 'content-type': 'application/json' },
    body: body === undefined || method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body),
  });
  return { status: res.status, reason: res.headers.get('x-auth-reason'), text: await res.text() };
}
const communityUnchanged = () => {
  expect(JSON.stringify(communityStore.get(COMMUNITY_ID))).toBe(communityBefore);
  expect(communityMutations).toEqual([]);
};

describe('t/1232: anonymous writes against a community debate under auth_mode=optional', () => {
  it('PUT /api/debates carrying the community debate is refused and nothing is stored anywhere', async () => {
    const r = await anon('PUT', '/api/debates', structuredClone(COMMUNITY_DEBATE));
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    communityUnchanged();
    expect([...ownStore.values()].every((m) => m.size === 0)).toBe(true); // not even into the caller's own store
  });

  // These two routes are NOT refused for an anonymous caller: they act on the caller's OWN store (keyed by the anonymous
  // storage id), which is the design the TL's reading of the code found. The pin is that the community copy is untouched.
  it('PATCH /api/debates/<community id> writes only the anonymous callers own store', async () => {
    const r = await anon('PATCH', `/api/debates/${COMMUNITY_ID}`, { debateId: COMMUNITY_ID, baseVersion: 1, patch: { title: 'hijacked' } });
    expect(r.status).toBe(200);
    communityUnchanged();
    expect(ownStore.size).toBe(1); // one store: the anonymous caller's
  });

  it('DELETE /api/debates/<community id> deletes only from the anonymous callers own store', async () => {
    const r = await anon('DELETE', `/api/debates/${COMMUNITY_ID}`);
    expect(r.status).toBe(200);
    communityUnchanged();
  });

  // The TL expected 401; the real gate answers 403 anon_route_blocked first (the handler's own non-admin answer is also 403).
  it('DELETE /api/community/debates/<id> is refused 403 anon_route_blocked and removes nothing', async () => {
    const r = await anon('DELETE', `/api/community/debates/${COMMUNITY_ID}`);
    expect(`${r.status} ${r.reason}`).toBe('403 anon_route_blocked');
    communityUnchanged();
  });

  it('PATCH /api/community/debates/<id> (rename) is refused and renames nothing', async () => {
    const r = await anon('PATCH', `/api/community/debates/${COMMUNITY_ID}`, { title: 'hijacked' });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    communityUnchanged();
  });
});
