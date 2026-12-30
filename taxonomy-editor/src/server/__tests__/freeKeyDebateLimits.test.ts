// @vitest-environment node
// t/3697 (D-320): a signed-in user without a Gemini key gets the visitors' debate limits on the free keys. The real counter
// (in-memory store), the real tiers and the real user context; only the stored keys, the allowlist, the geo check, the pool
// snapshot and the debate topic are stubbed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import crypto from 'crypto';

const S = vi.hoisted(() => ({ keys: {} as Record<string, string[]>, allowlisted: false, paid: null as string | null, geo: true, pool: 'not-enforced' as unknown }));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../config.js', async (orig) => ({
  ...(await orig<typeof import('../config.js')>()),
  getStoredUserKeysBeforeFreePool: async (backend: string) => S.keys[backend] ?? [],
  getPaidGeminiFallbackKey: async () => S.paid,
}));
vi.mock('../storage/allowlistStore.js', () => ({ isAllowlisted: async () => S.allowlisted }));
vi.mock('../ai/freePoolGeoGuard.js', () => ({ checkFreePoolGeo: async () => ({ allowed: S.geo, country: 'ZZ', reason: 'test' }) }));
vi.mock('../ai/freePoolBudgetGate.js', () => ({ getFreePoolHeadroomSnapshot: async () => S.pool }));

import { setAnonDebateCounterStore } from '../storage/anonDebateCounter.js';
import { InMemoryJsonDocStore } from '../storage/jsonDocStore.js';
import { getConfig } from '../runtimeConfig.js';
import { runWithUser } from '../security/userContext.js';
import * as proxyTiers from '../ai/proxyTiers.js';
import { limitFreeKeyUser, freeKeyTierAnswer } from '../routes/freeKeyUser.js';
import { refuseFreeKeyDebateCall, _resetAnonDebateShapeCacheForTest } from '../routes/anonDebateLimits.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

const DEBATERS = ['accelerationist', 'safetyist', 'skeptic'];
const entry = (speaker: string) => ({ id: crypto.randomUUID(), type: 'opening', speaker, content: 'x', taxonomy_refs: [] });
const quickTake = (over: Record<string, unknown> = {}) => ({
  id: 'q', protocol_id: 'structured', active_povers: DEBATERS, debate_model: getConfig().tiers.free.pinnedModel,
  adaptive_staging: { enabled: true, step_mode: false, phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 } },
  transcript: DEBATERS.map(entry), ...over,
});
const store = new Map<string, unknown>();
const loadOwn = async (id: string) => store.get(id) ?? null;
const topic = async () => BUILTIN_AI_CONTEXT;

const asUser = <T>(fn: () => Promise<T>, id = 'user-1'): Promise<T> =>
  runWithUser({ principalName: id, idp: 'aad', storageUserId: id, isAnonymous: false } as never, fn) as Promise<T>;

function reply() {
  const r = { status: 0, body: {} as Record<string, unknown> };
  const res = {
    setHeader: vi.fn(), writeHead: (s: number) => { r.status = s; return res; },
    end: (b?: string) => { r.body = b ? JSON.parse(b) as Record<string, unknown> : {}; },
  } as unknown as ServerResponse;
  return { r, res };
}

/** One debate AI call by a signed-in user on the free keys; the reply when refused, null when it may run. */
async function call(debateId: string | undefined, opts: { hasOtherKey?: boolean; user?: string; ip?: string } = {}) {
  const { r, res } = reply();
  const refused = await asUser(() => refuseFreeKeyDebateCall(res, debateId, loadOwn, topic, { hasOtherKey: opts.hasOtherKey ?? false }, opts.ip ?? '203.0.113.9'), opts.user);
  return refused ? r : null;
}

const req = { headers: {}, socket: { remoteAddress: '203.0.113.9' } } as unknown as IncomingMessage;
const tierAnswer = () => asUser(() => freeKeyTierAnswer(req, proxyTiers.resolveTier('user-1', 'aad')));
const generation = () => ({ tier: proxyTiers.resolveTier('user-1', 'aad'), isFree: false, limitKey: 'user-1', effectiveModel: 'gemini-3.5-flash', backend: 'gemini' as const });

let saved: { calls: number; perDay: number; perIp: number };
const env = process.env.FREE_TIER_GEMINI_KEY;
beforeEach(() => {
  process.env.FREE_TIER_GEMINI_KEY = 'AIzaFAKE-NOT-A-KEY';
  S.keys = {}; S.allowlisted = false; S.paid = null; S.geo = true; S.pool = 'not-enforced';
  store.clear(); store.set('q', quickTake());
  _resetAnonDebateShapeCacheForTest();
  setAnonDebateCounterStore(new InMemoryJsonDocStore({ prefix: 'anon-debate-counter' }));
  const s = getConfig().sessions;
  saved = { calls: s.anonDebateCallCeiling, perDay: s.anonDebatesPerDay, perIp: s.anonDebatesPerIpPerDay };
});
afterEach(() => {
  const s = getConfig().sessions;
  s.anonDebateCallCeiling = saved.calls; s.anonDebatesPerDay = saved.perDay; s.anonDebatesPerIpPerDay = saved.perIp;
  setAnonDebateCounterStore(null);
  if (env === undefined) delete process.env.FREE_TIER_GEMINI_KEY; else process.env.FREE_TIER_GEMINI_KEY = env;
});

describe('limitFreeKeyUser', () => {
  it('a user with no key: the free model, the free daily tokens, no other key', async () => {
    const g = await asUser(() => limitFreeKeyUser(generation()));
    expect(g.effectiveModel).toBe(getConfig().tiers.free.pinnedModel);
    expect(g.tier.limits.tokensPerDay).toBe(getConfig().tiers.free.tokensPerDay);
    expect(g.freeKey).toEqual({ hasOtherKey: false });
  });

  it('a Claude-key user: the same model and tokens, marked as having another key', async () => {
    S.keys = { claude: ['sk-test'] };
    const g = await asUser(() => limitFreeKeyUser(generation()));
    expect(g.effectiveModel).toBe(getConfig().tiers.free.pinnedModel);
    expect(g.freeKey).toEqual({ hasOtherKey: true });
  });

  it('a Gemini-key user: nothing changes', async () => {
    S.keys = { gemini: ['AIza-own'] };
    const g = await asUser(() => limitFreeKeyUser(generation()));
    expect(g).toEqual({ ...generation(), freeKey: null });
  });
});

describe('refuseFreeKeyDebateCall, a user with no key', () => {
  it('lets a Quick take run inside the limits', async () => {
    expect(await call('q')).toBeNull();
  });

  it('does not check a call that names no debate', async () => {
    expect(await call(undefined)).toBeNull();
  });

  it.each([
    ['a Deep dive', quickTake({ protocol_id: 'deliberation' }), 'anon_debate_kind', 'Add your own key to run Deep dive and Socratic debates.'],
    ['a debate past the free length', quickTake({ transcript: Array.from({ length: 60 }, () => entry('skeptic')) }), 'anon_debate_turns',
      'This debate has reached the length limit for free debates. Add your own Gemini key to continue it.'],
  ])('refuses %s, telling the user to add a key, not to sign in', async (_name, debate, code, message) => {
    store.set('q', debate);
    const r = await call('q');
    expect(r?.status).toBe(403);
    expect(r?.body).toMatchObject({ reason: 'anon_limit', code, error: message, signInRequired: false, retryable: false });
  });

  it('refuses a debate that is not saved (fails closed)', async () => {
    expect((await call('nope'))?.body).toMatchObject({ code: 'anon_debate_unsaved', signInRequired: false });
  });

  it('refuses the call over the per-debate ceiling', async () => {
    getConfig().sessions.anonDebateCallCeiling = 2;
    expect(await call('q')).toBeNull();
    expect(await call('q')).toBeNull();
    expect((await call('q'))?.body).toMatchObject({ code: 'anon_debate_budget' });
  });

  it('refuses a new debate over the daily number', async () => {
    getConfig().sessions.anonDebatesPerDay = 1;
    store.set('r', quickTake({ id: 'r' }));
    expect(await call('q')).toBeNull();
    expect((await call('r'))?.body).toMatchObject({ code: 'anon_debate_daily', error: 'No free debates left for today. Add your own key, or try again tomorrow.' });
  });

  it('refuses a new debate over the number for one address, whoever is signed in', async () => {
    getConfig().sessions.anonDebatesPerIpPerDay = 1;
    store.set('r', quickTake({ id: 'r' }));
    expect(await call('q')).toBeNull();
    expect((await call('r', { user: 'user-2' }))?.body).toMatchObject({ code: 'anon_debate_daily' });
  });
});

describe('refuseFreeKeyDebateCall, a user with another key', () => {
  it('counts a debate whose own model is Gemini', async () => {
    store.set('q', quickTake({ protocol_id: 'deliberation' }));
    expect((await call('q', { hasOtherKey: true }))?.body).toMatchObject({ code: 'anon_debate_kind' });
  });

  it("does not count a helper step of a debate on the user's own provider", async () => {
    store.set('q', quickTake({ protocol_id: 'deliberation', debate_model: 'claude-sonnet-4-5' }));
    expect(await call('q', { hasOtherKey: true })).toBeNull();
  });
});

describe('freeKeyTierAnswer', () => {
  it('no key: the free tier with the server key, and a free debate available', async () => {
    expect(await tierAnswer()).toMatchObject({
      level: 'free', serverProvidedKey: true,
      freeDebate: { available: true, reason: null, model: getConfig().tiers.free.pinnedModel, quickTakeOnly: true, remaining: getConfig().sessions.anonDebatesPerDay },
    });
  });

  it('another key: stays byok, with the free debate status', async () => {
    S.keys = { claude: ['sk-test'] };
    const answer = await tierAnswer();
    expect(answer).toMatchObject({ level: 'byok', freeDebate: { available: true } });
    expect(answer.serverProvidedKey).not.toBe(true);
  });

  it.each([
    ['a Gemini key', () => { S.keys = { gemini: ['AIza-own'] }; }],
    ['a paid key from an admin', () => { S.allowlisted = true; S.paid = 'AIza-paid'; }],
  ])('%s: byok, unchanged', async (_name, arrange) => {
    arrange();
    const answer = await tierAnswer();
    expect(answer.level).toBe('byok');
    expect(answer).not.toHaveProperty('freeDebate');
  });

  it.each([
    ['region', () => { S.geo = false; }],
    ['pool_exhausted', () => { S.pool = { callsUsed: 10, callsCap: 10 }; }],
    ['daily_limit', () => { getConfig().sessions.anonDebatesPerDay = 1; }],
    ['address_limit', () => { getConfig().sessions.anonDebatesPerIpPerDay = 1; }],
  ])('says why when a free debate may not start: %s', async (reason, arrange) => {
    arrange();
    await call('q', reason === 'address_limit' ? { user: 'user-2' } : {});
    expect((await tierAnswer()).freeDebate).toMatchObject({ available: false, reason, remaining: 0 });
  });

  it('free keys off: byok, and says off', async () => {
    delete process.env.FREE_TIER_GEMINI_KEY;
    expect(await tierAnswer()).toMatchObject({ level: 'byok', freeDebate: { available: false, reason: 'off' } });
  });
});

describe('helperStepsUseFreeKey (t/3700)', () => {
  const flag = async () => (await tierAnswer()).helperStepsUseFreeKey;

  it.each([
    ['no key at all', () => {}],
    ['another provider\'s key only', () => { S.keys = { claude: ['sk-test'] }; }],
    ['a paid key from an admin (chat and op-ed still use the free keys)', () => { S.allowlisted = true; S.paid = 'AIza-paid'; }],
  ])('true: %s', async (_name, arrange) => {
    arrange();
    expect(await flag()).toBe(true);
  });

  it.each([
    ['a stored Gemini key', () => { S.keys = { gemini: ['AIza-own'] }; }],
    ['the free key is not available in their country', () => { S.geo = false; }],
    ['the free keys are off', () => { delete process.env.FREE_TIER_GEMINI_KEY; }],
  ])('false: %s', async (_name, arrange) => {
    arrange();
    expect(await flag()).toBe(false);
  });

  it('false for a visitor who is not signed in', async () => {
    const answer = await freeKeyTierAnswer(req, proxyTiers.resolveTier('', ''));
    expect(answer.helperStepsUseFreeKey).toBe(false);
  });
});
