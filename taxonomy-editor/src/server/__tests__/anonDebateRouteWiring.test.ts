// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/723 (Quality p/17#98, TL p/16#584): the WIRING of the anonymous debate limits into the REAL route handlers.
// anonDebateLimits.test.ts covers the checks and anonDebateLimitsHttp.test.ts replays their order against a stub; this
// file drives the real POST /api/ai/generate (registerAiRoutes) and PUT /api/debates (registerDebatesRoutes), with the
// real checks, the real shape cache and the real per-visitor counter (in-memory store), and counts provider calls.
// Only the provider, the saved-session store and the rate limiter are stubbed. Each of the three wiring faults named by
// Quality must fail a test here or in byokRpmGenerateRoute.test.ts (listed in the PR):
//   1. refuseAnonDebateCall's condition in routes/ai.ts forced false          -> the refusal tests below
//   2. `await tierForRateLimit(...)` dropped from the generate rate-limit line -> byokRpmGenerateRoute.test.ts (the 30 vs 120 figure)
//   3. invalidateAnonDebateShape dropped from the PUT in routes/debates.ts      -> the "first save" test below

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ free: false, providerCalls: 0, sessions: new Map<string, Map<string, Record<string, unknown>>>() }));

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r', getRequestContext: () => null };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-flash' }));
vi.mock('../routes/dailyTokenGate.js', () => ({
  reserveDailyTokens: vi.fn(async () => ({ ok: true, hold: { id: 'h', docName: 'd', keyTag: 't', reserved: 0, limit: 0, inMemory: false } })),
  refuseDailyReserve: vi.fn(), settleDailyTokens: vi.fn(async () => undefined), assumedOutputCapTokens: () => 65_536,
  estimateUsage: () => ({ inputTokens: 0, outputTokens: 0 }), getDailyTokenBudget: vi.fn(), bookDailyTokens: vi.fn(async () => undefined),
  reservePaidFallback: vi.fn(async () => ({ proceed: true, hold: null })), estimateCallTokens: () => 2_000,
  dailyTokenBudgetHealth: () => ({ store: 'unused', durable: false }),
}));
vi.mock('../ai/aiBackends.js', () => ({
  generateTextByUsage: vi.fn(async () => { h.providerCalls++; return { text: 'ok', tokenUsage: null, servedModel: 'gemini-flash' }; }),
  generateTextWithSearchByUsage: vi.fn(), generateText: vi.fn(), resolveBackend: vi.fn(() => 'gemini'),
  is429Error: vi.fn(() => false), isContextTooLongError: vi.fn(() => false), retryAfterMs: vi.fn(() => 0),
}));
vi.mock('../ai/proxyTiers.js', () => ({
  resolveTier: vi.fn(() => ({ level: 'platform', allowedBackends: ['gemini'], limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false })),
  isBackendAllowed: vi.fn(() => true), parseFreeTierKeys: vi.fn(() => []), byokGeminiFallbackApplies: vi.fn(() => false),
}));
vi.mock('../routes/generationContext.js', () => ({
  resolveGenerationContext: () => ({
    tier: { level: 'platform', allowedBackends: ['gemini'], limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 } },
    get isFree() { return h.free; }, limitKey: 'k', effectiveModel: 'gemini-flash', backend: 'gemini',
  }),
  enforceBackendAllowed: () => false,
  enforceAnonDebateGate: () => false,
}));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: vi.fn(() => ({ allowed: true, limit: 100, current: 0, retryAfterMs: 0 })),
  checkRequestRate: vi.fn(() => ({ allowed: true, limit: 100, current: 0, retryAfterMs: 0 })),
  checkTokenLimit: vi.fn(() => ({ allowed: true, limit: 1_000_000, current: 0 })),
  recordTokenUsage: vi.fn(() => null), nextDailyResetUtc: vi.fn(() => ''),
}));
vi.mock('../security/accessControl.js', () => ({
  callerTierIdentity: vi.fn(() => ({ principalName: '', idp: '' })), missingApiKeyError: vi.fn(() => null),
  expiredAuthCookies: vi.fn(() => []), clientSafeMessage: vi.fn((m: string) => m),
}));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), hasApiKey: vi.fn(async () => true), getPaidGeminiFallbackKey: vi.fn(async () => null) }));
vi.mock('../storage/allowlistStore.js', () => ({ isAllowlisted: vi.fn(() => false) }));
vi.mock('../storage/fileIO.js', async () => {
  const { getStorageUserId } = await import('../security/userContext.js');
  return {
    loadDebateSession: vi.fn(async (id: string) => h.sessions.get(getStorageUserId())?.get(id) ?? null),
    saveDebateSession: vi.fn(async (body: { id: string }) => {
      const mine = h.sessions.get(getStorageUserId()) ?? new Map();
      mine.set(body.id, body);
      h.sessions.set(getStorageUserId(), mine);
    }),
    applyDebateDeltaToStorage: vi.fn(async () => ({ newVersion: 2 })),
    deleteDebateSession: vi.fn(async (id: string) => { h.sessions.get(getStorageUserId())?.delete(id); }),
  };
});

import { registerAiRoutes } from '../routes/ai.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { registerDebatesRoutes } from '../routes/debates.js';
import { runWithUser } from '../security/userContext.js';
import { setAnonDebateCounterStore, setAnonDebateIpCounterStore } from '../storage/anonDebateCounter.js';
import { InMemoryJsonDocStore } from '../storage/jsonDocStore.js';
import { _resetAnonDebateShapeCacheForTest } from '../routes/anonDebateLimits.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
const router = { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never;
const ctx = { emitToUser: vi.fn(), broadcastEvent: vi.fn(), getGithubBackend: () => null, getSessionManager: () => null, leadImage: { after: () => undefined, inFlight: () => 0 }, topic: { current: async () => BUILTIN_AI_CONTEXT } } as never;
registerAiRoutes(router, ctx);
registerDebatesRoutes(router, ctx);
const generate = handlers['POST /api/ai/generate'];
const putDebate = handlers['PUT /api/debates'];
const patchDebate = handlers['PATCH /api/debates/:id'];
const deleteDebate = handlers['DELETE /api/debates/:id'];

const DEBATERS = ['accelerationist', 'safetyist', 'skeptic'];
const entry = (type: string, speaker: string) => ({ id: `${type}-${speaker}`, type, speaker, content: 'x', taxonomy_refs: [] });
function quickTake(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, protocol_id: 'structured', active_povers: DEBATERS, user_is_pover: false, _saveVersion: 1,
    adaptive_staging: { enabled: true, pacing: 'moderate', step_mode: false, phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 } },
    transcript: [...DEBATERS.map(d => entry('opening', d)), entry('system', 'system')],
    ...over,
  };
}

const ANON = { principalName: '', idp: '', userId: 'anonymous', storageUserId: 'anon-0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', isAnonymous: true, anonymousSessionId: '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11' };
const UNKEYED = { principalName: '', idp: '', userId: 'anonymous', storageUserId: '_local', isAnonymous: true };
const SIGNED_IN = { principalName: 'alice@example.com', idp: 'github', userId: 'github:1', storageUserId: 'github-1', isAnonymous: false };

function makeRes() {
  const out = { status: 0, body: '' as string, writableEnded: false, headersSent: false };
  const res = {
    get writableEnded() { return out.writableEnded; }, get headersSent() { return out.headersSent; },
    writeHead(s: number) { out.status = s; out.headersSent = true; },
    end(b?: string) { out.body = b ?? ''; out.writableEnded = true; },
    setHeader: vi.fn(), on: vi.fn(), write: vi.fn(() => true),
  } as unknown as ServerResponse;
  return { res, out };
}
async function callGenerate(who: object, debateId: string | undefined, extra: Record<string, unknown> = {}): Promise<{ status: number; code?: string; reason?: string }> {
  const { res, out } = makeRes();
  const req = { url: '/api/ai/generate', method: 'POST', headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn() } as unknown as IncomingMessage;
  await runWithUser(who as never, () => generate(req, res, { prompt: 'hello', model: 'gemini-flash', ...(debateId ? { debateId } : {}), ...extra }));
  const body = out.body ? JSON.parse(out.body) as { code?: string; reason?: string } : {};
  return { status: out.status, code: body.code, reason: body.reason };
}
async function callPut(who: object, body: Record<string, unknown>): Promise<number> {
  const { res, out } = makeRes();
  const req = { url: '/api/debates', method: 'PUT', headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn() } as unknown as IncomingMessage;
  await runWithUser(who as never, () => putDebate(req, res, body));
  return out.status;
}
const saveFor = (who: { storageUserId: string }, session: Record<string, unknown>) => {
  const mine = h.sessions.get(who.storageUserId) ?? new Map();
  mine.set(session.id as string, session);
  h.sessions.set(who.storageUserId, mine);
};

const savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const n of ['AUTH_DISABLED', 'AUTH_OPTIONAL']) { savedEnv[n] = process.env[n]; delete process.env[n]; }
  process.env.AUTH_OPTIONAL = '1'; // hosted: sign-in optional, so a visitor with no principal is a hosted anonymous request
  h.providerCalls = 0; h.free = false; h.sessions.clear();
  _resetAnonDebateShapeCacheForTest();
  setAnonDebateCounterStore(new InMemoryJsonDocStore({ prefix: 'anon-debate-counter' }));
  setAnonDebateIpCounterStore(new InMemoryJsonDocStore({ prefix: 'anon-debate-ip-counter' }));
});
afterEach(() => { for (const [n, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; } });

describe('t/723 wiring: POST /api/ai/generate refuses what an anonymous visitor may not do, before any provider call', () => {
  it('an unsaved debate id is refused 403 anon_debate_unsaved, with zero provider calls', async () => {
    const r = await callGenerate(ANON, 'never-saved');
    expect(r).toMatchObject({ status: 403, reason: 'anon_limit', code: 'anon_debate_unsaved' });
    expect(h.providerCalls).toBe(0);
  });

  it('a saved Deep dive (deliberation protocol) is refused 403 anon_debate_kind, with zero provider calls', async () => {
    saveFor(ANON, quickTake('deep', { protocol_id: 'deliberation' }));
    const r = await callGenerate(ANON, 'deep');
    expect(r).toMatchObject({ status: 403, code: 'anon_debate_kind' });
    expect(h.providerCalls).toBe(0);
  });

  it('a saved Socratic debate is refused 403 anon_debate_kind, with zero provider calls', async () => {
    saveFor(ANON, quickTake('socratic', { protocol_id: 'socratic' }));
    const r = await callGenerate(ANON, 'socratic');
    expect(r).toMatchObject({ status: 403, code: 'anon_debate_kind' });
    expect(h.providerCalls).toBe(0);
  });

  it('a visitor with no valid anonymous session (the shared _local store) is refused 401, with zero provider calls', async () => {
    const r = await callGenerate(UNKEYED, 'anything');
    expect(r).toMatchObject({ status: 401, reason: 'no_session' });
    expect(h.providerCalls).toBe(0);
  });

  it('a saved Quick Take is admitted: one provider call', async () => {
    saveFor(ANON, quickTake('qt'));
    const r = await callGenerate(ANON, 'qt');
    expect(r.status).toBe(200);
    expect(h.providerCalls).toBe(1);
  });

  it('a signed-in caller with an unsaved debate id is not touched by these limits', async () => {
    const r = await callGenerate(SIGNED_IN, 'never-saved');
    expect(r.status).toBe(200);
    expect(h.providerCalls).toBe(1);
  });

  it('a call with no debate id is not a debate call: the limits do not apply to it', async () => {
    const r = await callGenerate(ANON, undefined);
    expect(r.status).toBe(200);
    expect(h.providerCalls).toBe(1);
  });
});

describe('t/1496 wiring: the per-address debate cap and the free-pool search block, in the real POST /api/ai/generate', () => {
  const guestN = (n: number) => { const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; return { ...ANON, storageUserId: `anon-${id}`, anonymousSessionId: id }; };

  it('guests sharing one address: the 7th new debate is refused 403 anon_debate_daily with zero provider calls (the real handler passes the address key)', async () => {
    for (let g = 1; g <= 3; g++) for (let d = 1; d <= 2; d++) { saveFor(guestN(g), quickTake(`g${g}d${d}`)); expect((await callGenerate(guestN(g), `g${g}d${d}`)).status).toBe(200); }
    expect(h.providerCalls).toBe(6);
    saveFor(guestN(4), quickTake('g4d1'));
    const r = await callGenerate(guestN(4), 'g4d1');
    expect(r).toMatchObject({ status: 403, reason: 'anon_limit', code: 'anon_debate_daily' });
    expect(h.providerCalls).toBe(6);
  });

  it('a free-pool debate call with search:true is refused 403 free_pool_search_blocked with zero provider calls; the same debate without search passes', async () => {
    h.free = true;
    saveFor(ANON, quickTake('qt'));
    expect(await callGenerate(ANON, 'qt', { search: true })).toMatchObject({ status: 403, reason: 'free_pool_search_blocked' });
    expect(h.providerCalls).toBe(0);
    expect((await callGenerate(ANON, 'qt')).status).toBe(200);
    expect(h.providerCalls).toBe(1);
  });

  it('a search call without a debate id is not a debate call: the block does not apply', async () => {
    h.free = true;
    // (The harness stubs only the plain provider call, so the search path itself answers 500 here; the point is that the block did not answer.)
    expect((await callGenerate(ANON, undefined, { search: true })).reason).not.toBe('free_pool_search_blocked');
  });
});

describe('t/723 wiring: PUT /api/debates invalidates the shape cache, so the first save is not refused for long', () => {
  it('after an "unsaved" refusal, saving the Quick Take through the real PUT lets the very next call through', async () => {
    const first = await callGenerate(ANON, 'fresh'); // caches the negative verdict (2 s)
    expect(first).toMatchObject({ status: 403, code: 'anon_debate_unsaved' });

    expect(await callPut(ANON, quickTake('fresh'))).toBe(200); // the real handler: shape check, save, invalidate

    const second = await callGenerate(ANON, 'fresh'); // inside the 2 s window: only the invalidate lets this through
    expect(second.status).toBe(200);
    expect(h.providerCalls).toBe(1);
  });

  it('a Deep dive shaped save is refused 403 by the real PUT and stores nothing', async () => {
    const status = await callPut(ANON, quickTake('deep-save', { protocol_id: 'socratic' }));
    expect(status).toBe(403);
    expect(h.sessions.get(ANON.storageUserId)?.has('deep-save') ?? false).toBe(false);
  });
});

describe('t/1969 S4 (Quality p/17#401): PATCH and DELETE of /api/debates/:id drop the shape verdict of that debate', () => {
  const titleDelta = (id: string) => ({ debateId: id, baseVersion: 1, meta: { title: 'Renamed' } });
  async function callPatch(who: object, id: string): Promise<number> {
    const { res, out } = makeRes();
    const req = { url: `/api/debates/${id}`, method: 'PATCH', headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn() } as unknown as IncomingMessage;
    await runWithUser(who as never, () => patchDebate(req, res, titleDelta(id)));
    return out.status;
  }
  async function callDelete(who: object, id: string): Promise<number> {
    const { res, out } = makeRes();
    const req = { url: `/api/debates/${id}`, method: 'DELETE', headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn() } as unknown as IncomingMessage;
    await runWithUser(who as never, () => deleteDebate(req, res, undefined));
    return out.status;
  }

  it('after an unsaved refusal, a PATCH of the now saved debate lets the very next call through', async () => {
    expect(await callGenerate(ANON, 'patched')).toMatchObject({ status: 403, code: 'anon_debate_unsaved' }); // caches the negative verdict (2 s)
    saveFor(ANON, quickTake('patched')); // the debate appears in storage by another path
    expect(await callPatch(ANON, 'patched')).toBe(200);
    expect((await callGenerate(ANON, 'patched')).status).toBe(200); // only the invalidate lets this through inside the 2 s window
  });

  it('after a Quick Take was admitted (positive verdict cached), a DELETE makes the next call unsaved again', async () => {
    saveFor(ANON, quickTake('gone'));
    expect((await callGenerate(ANON, 'gone')).status).toBe(200); // caches the positive verdict (60 s)
    expect(await callDelete(ANON, 'gone')).toBe(200);
    expect(await callGenerate(ANON, 'gone')).toMatchObject({ status: 403, code: 'anon_debate_unsaved' });
  });
});
