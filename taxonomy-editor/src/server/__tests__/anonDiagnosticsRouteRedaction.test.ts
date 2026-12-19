// @vitest-environment node
// t/1331 (Quality, p/17#146): the REAL PUT and PATCH /api/debates handlers redact provider-key patterns in the kept
// diagnostics before the write. Deleting either call in routes/debates.ts must fail a test here (the unit and dispatcher
// tests call the redaction themselves and cannot see the route).

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import type { AddressInfo } from 'net';

const COMMUNITY_ID = 'deb-community-1';
const communityStore = new Map<string, unknown>();
const communityMutations: string[] = [];
const ownStore = new Map<string, Map<string, Record<string, unknown>>>();
let lastDelta: unknown = null;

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
    applyDebateDeltaToStorage: async (d: { debateId: string }) => { lastDelta = d; mine().set(d.debateId, { patched: true }); return { newVersion: 1 }; },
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


const KEY = 'AIza' + 'Z'.repeat(35);
const DEBATERS = ['accelerationist', 'safetyist', 'skeptic'];
const entry = (type: string, speaker: string) => ({ id: crypto.randomUUID(), type, speaker, content: 'x', taxonomy_refs: [] });
const quick = (id: string, over: Record<string, unknown> = {}) => ({
  id, protocol_id: 'structured', active_povers: DEBATERS, _saveVersion: 1,
  adaptive_staging: { enabled: true, step_mode: false, phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 } },
  transcript: DEBATERS.map(d => entry('opening', d)), ...over,
});

beforeEach(() => {
  for (const n of ENV) { saved[n] = process.env[n]; delete process.env[n]; }
  process.env.AUTH_OPTIONAL = '1';
  communityStore.clear(); communityMutations.length = 0; ownStore.clear(); lastDelta = null;
});
afterEach(() => { for (const n of ENV) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; } });

async function anon(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
}

describe('the real debates routes redact provider keys in kept diagnostics (t/1331)', () => {
  it('PUT /api/debates: a key in diagnostics, stage_diagnostics and dialectical_diagnostics is stored as [redacted]', async () => {
    const body = quick('q1', {
      diagnostics: { entries: { e1: { raw_prompt: `before ${KEY} after` } } },
      dialectical_diagnostics: [{ r: KEY }],
      turn_validations: { e1: { attempts: [{ stage_diagnostics: { prompt: KEY } }] } },
    });
    const r = await anon('PUT', '/api/debates', body);
    expect(r.status).toBe(200);
    const stored = JSON.stringify([...ownStore.values()].flatMap(m => [...m.values()]));
    expect(stored).not.toContain(KEY);
    expect(stored).toContain('before [redacted] after');
    expect(stored.match(/\[redacted\]/g)?.length).toBe(3);
  });
  it('PATCH /api/debates/:id: a key in meta and changedFields diagnostics reaches storage as [redacted]', async () => {
    expect((await anon('PUT', '/api/debates', quick('q2'))).status).toBe(200);
    const delta = { debateId: 'q2', baseVersion: 1, newTranscriptEntries: [], changedNodes: [], changedEdges: [], newMutations: [],
      meta: { title: 'T', diagnostics: { a: KEY } }, changedFields: { diagnostics: { b: `x ${KEY}` } } };
    const r = await anon('PATCH', '/api/debates/q2', delta);
    expect(r.status).toBe(200);
    expect(lastDelta).not.toBeNull();
    expect(JSON.stringify(lastDelta)).not.toContain(KEY);
    expect(JSON.stringify(lastDelta)).toContain('[redacted]');
  });
});
