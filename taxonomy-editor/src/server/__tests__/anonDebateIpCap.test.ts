// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1496 (t/1494, guest debates back on): the two throttled-mode items the t/3230 seed comment asked for.
//   1. A per-ADDRESS daily debate cap (sessions.anonDebatesPerIpPerDay, default 6): a guest cookie is free to mint, so the
//      per-cookie limit (2) alone lets one address start many debates. Counter unit tests, then the real gate.
//   2. No grounded web search on the free pool (the fact-check step), refused 403 before any key or provider call.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createHash } from 'crypto';
import type { ServerResponse } from 'http';

const record = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({
  tryWarmup: vi.fn(async () => false), warmup: vi.fn(async () => false),
  computeEmbedding: vi.fn(async () => []), computeEmbeddings: vi.fn(async () => []),
}));

import { runWithUser } from '../security/userContext.js';
import { refuseAnonDebateCall } from '../routes/anonDebateLimits.js';
import { enforceFreePoolSearchBlock } from '../routes/freePoolSearchBlock.js';
import {
  admitAnonIpDebate, setAnonDebateCounterStore, setAnonDebateIpCounterStore,
  ANON_DEBATE_COUNTER_INVALID_INPUT, ANON_DEBATE_COUNTER_RECORD_INVALID,
} from '../storage/anonDebateCounter.js';
import { InMemoryJsonDocStore } from '../storage/jsonDocStore.js';
import { getDefaults } from '../runtimeConfig.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Res = ServerResponse & { status: number; body: string; headers: Record<string, string> };
function fakeRes(): Res {
  const r = { status: 200, body: '', headers: {} as Record<string, string>, headersSent: false, writableEnded: false,
    writeHead(s: number, h?: Record<string, string>) { r.status = s; r.headers = h ?? {}; return r; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; } };
  return r as unknown as Res;
}

const DAY1 = new Date('2026-12-07T10:00:00Z');
const DAY2 = new Date('2026-12-08T00:00:01Z');
const hashName = (ip: string, day = '2026-12-07') => `anon-debate-ip-counter/${day}/${createHash('sha256').update(ip.toLowerCase()).digest('hex')}.json`;

let ipStore: InMemoryJsonDocStore;
let cookieStore: InMemoryJsonDocStore;
beforeEach(() => {
  ipStore = new InMemoryJsonDocStore({ prefix: 'anon-debate-ip-counter', maxCasRetries: 25 });
  cookieStore = new InMemoryJsonDocStore({ prefix: 'anon-debate-counter', maxCasRetries: 25 });
  setAnonDebateIpCounterStore(ipStore);
  setAnonDebateCounterStore(cookieStore);
  record.mockClear();
});
afterAll(() => { setAnonDebateIpCounterStore(null); setAnonDebateCounterStore(null); });

describe('the default (t/1496)', () => {
  it('sessions.anonDebatesPerIpPerDay defaults to 6', () => {
    expect(getDefaults().sessions.anonDebatesPerIpPerDay).toBe(6);
  });
});

describe('admitAnonIpDebate (t/1496)', () => {
  it('admits up to the limit of distinct debates, refuses the next without writing, and re-admits an admitted one', async () => {
    for (let i = 1; i <= 6; i++) expect(await admitAnonIpDebate('203.0.113.9', `d${i}`, 6, DAY1)).toEqual({ admitted: true, debatesToday: i });
    expect(await admitAnonIpDebate('203.0.113.9', 'd7', 6, DAY1)).toEqual({ admitted: false, limit: 6 });
    const stored = await ipStore.read<{ debates: Record<string, number> }>(hashName('203.0.113.9'));
    expect(Object.keys(stored!.doc.debates)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6']); // d7 was not recorded
    expect(await admitAnonIpDebate('203.0.113.9', 'd3', 6, DAY1)).toEqual({ admitted: true, debatesToday: 6 }); // many calls, one slot
  });

  it('an admitted debate is not rewritten (the many calls of one debate cost a read, not a write)', async () => {
    await admitAnonIpDebate('198.51.100.1', 'a', 6, DAY1);
    const before = await ipStore.read(hashName('198.51.100.1'));
    await admitAnonIpDebate('198.51.100.1', 'a', 6, DAY1);
    const after = await ipStore.read(hashName('198.51.100.1'));
    expect(after?.etag).toBe(before?.etag);
  });

  it('addresses are independent, and a new UTC day starts empty', async () => {
    await admitAnonIpDebate('203.0.113.9', 'a', 1, DAY1);
    expect(await admitAnonIpDebate('203.0.113.9', 'b', 1, DAY1)).toMatchObject({ admitted: false });
    expect(await admitAnonIpDebate('203.0.113.10', 'b', 1, DAY1)).toMatchObject({ admitted: true });
    expect(await admitAnonIpDebate('203.0.113.9', 'b', 1, DAY2)).toMatchObject({ admitted: true });
  });

  it('the record name holds a hash of the address, never the address', async () => {
    await admitAnonIpDebate('203.0.113.9', 'a', 6, DAY1);
    expect(await ipStore.read(hashName('203.0.113.9'))).not.toBeNull();
    expect(hashName('203.0.113.9')).not.toContain('203.0.113.9');
  });

  it('fails closed: bad input and a corrupt record THROW, nothing is admitted on error', async () => {
    await expect(admitAnonIpDebate('', 'a', 6, DAY1)).rejects.toMatchObject({ code: ANON_DEBATE_COUNTER_INVALID_INPUT });
    await expect(admitAnonIpDebate('x'.repeat(129), 'a', 6, DAY1)).rejects.toMatchObject({ code: ANON_DEBATE_COUNTER_INVALID_INPUT });
    await expect(admitAnonIpDebate('1.2.3.4', '__proto__', 6, DAY1)).rejects.toMatchObject({ code: ANON_DEBATE_COUNTER_INVALID_INPUT });
    await expect(admitAnonIpDebate('1.2.3.4', 'a', 0, DAY1)).rejects.toMatchObject({ code: ANON_DEBATE_COUNTER_INVALID_INPUT });
    ipStore._setRawForTest(hashName('1.2.3.4'), JSON.stringify({ debates: [1] }));
    await expect(admitAnonIpDebate('1.2.3.4', 'a', 6, DAY1)).rejects.toMatchObject({ code: ANON_DEBATE_COUNTER_RECORD_INVALID });
  });

  it('50 parallel new debates from one address admit exactly the limit', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => admitAnonIpDebate('203.0.113.77', `p${i}`, 6, DAY1)));
    expect(results.filter(r => r.admitted)).toHaveLength(6);
  });
});

// ── the real gate: refuseAnonDebateCall in an anonymous request context ──
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const guest = (n: number) => ({ userId: 'anonymous', storageUserId: `anon-${uuid(n)}`, isAnonymous: true, anonymousSessionId: uuid(n) });
const quick = (id: string) => ({
  id, protocol_id: 'structured', active_povers: ['accelerationist', 'safetyist', 'skeptic'], user_is_pover: false, _saveVersion: 1,
  adaptive_staging: { enabled: true, step_mode: false, phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 } },
  transcript: [{ id: 'o', type: 'opening', speaker: 'safetyist', content: 'x', taxonomy_refs: [] }],
});
async function callAs(n: number, debateId: string, ipKey: string | undefined): Promise<Res> {
  const res = fakeRes();
  await runWithUser(guest(n) as never, () => refuseAnonDebateCall(res, debateId, async (id) => quick(id), BUILTIN_AI_CONTEXT, Date.now() + n * 70_000, ipKey)); // distinct 'now' defeats the shape cache
  return res;
}

describe('refuseAnonDebateCall with the per-address cap (t/1496)', () => {
  beforeEach(() => { process.env.AUTH_OPTIONAL = '1'; delete process.env.AUTH_DISABLED; });

  it('guests behind one address: 6 debates (3 guests x 2) pass, the 7th new debate is 403 anon_debate_daily with limit 6', async () => {
    const ip = '203.0.113.50';
    for (let g = 1; g <= 3; g++) for (let d = 1; d <= 2; d++) expect((await callAs(100 + g, `g${g}-d${d}`, ip)).status).toBe(200);
    const refused = await callAs(104, 'g4-d1', ip);
    expect(refused.status).toBe(403);
    expect(refused.headers['X-Auth-Reason']).toBe('anon_limit');
    expect(JSON.parse(refused.body)).toMatchObject({ reason: 'anon_limit', code: 'anon_debate_daily', limit: 6, signInRequired: true, retryable: false });
  });

  it('a visitor over their own daily limit is refused WITHOUT spending an address slot (Security p/93#320)', async () => {
    const ip = '203.0.113.55';
    await callAs(600, 'own-1', ip); await callAs(600, 'own-2', ip); // the visitor's 2 per day: 2 address slots
    const addressRecord = async () => (await ipStore.read<{ debates: Record<string, number> }>(hashName(ip, new Date().toISOString().slice(0, 10))))!;
    const before = await addressRecord();
    for (let i = 3; i <= 12; i++) expect((await callAs(600, `own-${i}`, ip)).status).toBe(403); // ten new ids from the same visitor
    const after = await addressRecord();
    expect(after.etag).toBe(before.etag);
    expect(Object.keys(after.doc.debates)).toEqual(['own-1', 'own-2']);
    // so the address still has 4 slots for other guests
    for (let g = 1; g <= 2; g++) for (let d = 1; d <= 2; d++) expect((await callAs(610 + g, `o${g}-${d}`, ip)).status).toBe(200);
    expect((await callAs(620, 'one-more', ip)).status).toBe(403);
  });

  it('a debate the address refuses stays refused on its later calls, and the other address is unaffected', async () => {
    const ip = '203.0.113.51';
    for (let i = 1; i <= 6; i++) await callAs(200 + i, `fill-${i}`, ip);
    expect((await callAs(299, 'late', ip)).status).toBe(403);
    expect((await callAs(299, 'late', ip)).status).toBe(403);
    expect((await callAs(299, 'late', '203.0.113.52')).status).toBe(200);
  });

  it('more calls of an already admitted debate still pass at the cap (one debate is one slot)', async () => {
    const ip = '203.0.113.53';
    for (let i = 1; i <= 6; i++) await callAs(300 + i, `own-${i}`, ip);
    expect((await callAs(301, 'own-1', ip)).status).toBe(200);
    expect((await callAs(301, 'own-1', ip)).status).toBe(200);
  });

  it('an address key of undefined skips the per-address check (only the per-visitor limits apply)', async () => {
    for (let i = 1; i <= 8; i++) expect((await callAs(400 + i, `free-${i}`, undefined)).status).toBe(200);
  });

  it('a per-address counter failure is 503 retryable, never an admission', async () => {
    setAnonDebateIpCounterStore({ rmw: async () => { throw new Error('blob down'); } } as never);
    const res = await callAs(500, 'x1', '203.0.113.54');
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body)).toMatchObject({ retryable: true });
  });
});

// ── no web search on the free pool ──
describe('enforceFreePoolSearchBlock (t/1496)', () => {
  it('free-pool debate + search -> 403 free_pool_search_blocked (handled), non-retryable, one warn record', () => {
    const res = fakeRes();
    expect(enforceFreePoolSearchBlock(res, true, 'deb-1', true)).toBe(true);
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toMatchObject({ reason: 'free_pool_search_blocked', retryable: false });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'ai-generate' });
  });

  it.each([
    ['a debate round (no search)', true, 'deb-1', undefined],
    ['search false', true, 'deb-1', false],
    ['a non-debate free call with search (no debateId)', true, undefined, true],
    ['a signed-in / non-free tier with search', false, 'deb-1', true],
  ])('passes through: %s', (_label, isFree, debateId, search) => {
    const res = fakeRes();
    expect(enforceFreePoolSearchBlock(res, isFree as boolean, debateId as string | undefined, search as boolean | undefined)).toBe(false);
    expect(res.writableEnded).toBe(false);
    expect(record).not.toHaveBeenCalled();
  });
});
