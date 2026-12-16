// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1562 (Quality's sweep p/8#376, TL t/1524#34): the edges of the glossary draft budget, each pinned on its own so a ">=" turned
// into ">", a dropped floor, or a lost give-back fails a test. Real counter/spend logic over in-memory doc stores.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';

vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } } }));

import { admitGlossaryDraft, settleGlossaryDraft, setGlossaryDraftStores } from '../ai/glossaryDraftBudget.js';
import { InMemoryJsonDocStore, type JsonDocStore } from '../storage/jsonDocStore.js';
import { log } from '../logger.js';

const NOW = new Date('2026-12-08T10:00:00Z');
const DAY = '2026-12-08';
const ADMIN = 'github:admin-1';
const counterName = (admin = ADMIN) => `glossary-draft-counter/${DAY}/${createHash('sha256').update(admin.toLowerCase()).digest('hex')}.json`;
const spendName = `glossary-draft-spend/${DAY}.json`;

let counter: InMemoryJsonDocStore;
let spend: InMemoryJsonDocStore;
const spendNow = async (): Promise<number> => (await spend.read<{ microUsd: number }>(spendName))?.doc.microUsd ?? 0;
const countNow = async (admin = ADMIN): Promise<number> => (await counter.read<{ count: number }>(counterName(admin)))?.doc.count ?? 0;
const limits = (over: Partial<{ perAdminPerDay: number; dailyCapMicroUsd: number; estimateMicroUsd: number }> = {}) =>
  ({ perAdminPerDay: 20, dailyCapMicroUsd: 1_000, estimateMicroUsd: 100, ...over });

beforeEach(() => {
  counter = new InMemoryJsonDocStore({ prefix: 'glossary-draft-counter', maxCasRetries: 25 });
  spend = new InMemoryJsonDocStore({ prefix: 'glossary-draft-spend', maxCasRetries: 25 });
  setGlossaryDraftStores({ counter, spend });
});

describe('admission edges', () => {
  it('a reservation that lands EXACTLY on the daily cap is admitted; one micro-dollar more is refused', async () => {
    const l = limits({ dailyCapMicroUsd: 300, estimateMicroUsd: 100 });
    for (let i = 0; i < 3; i++) expect((await admitGlossaryDraft(`a${i}`, l, NOW)).admitted).toBe(true); // 100, 200, 300 = the cap
    expect(await spendNow()).toBe(300);
    const over = await admitGlossaryDraft('a3', l, NOW);
    expect(over).toMatchObject({ admitted: false, reason: 'server_budget', limit: 300 });
    expect(await spendNow()).toBe(300);
  });

  it('the per-admin limit refuses the call AFTER the limit, not the last permitted one', async () => {
    const l = limits({ perAdminPerDay: 2 });
    expect((await admitGlossaryDraft(ADMIN, l, NOW)).admitted).toBe(true);
    expect((await admitGlossaryDraft(ADMIN, l, NOW)).admitted).toBe(true); // the 2nd of 2
    expect(await admitGlossaryDraft(ADMIN, l, NOW)).toMatchObject({ admitted: false, reason: 'admin_daily', limit: 2 });
    expect(await countNow()).toBe(2);
  });

  it('a refusal by the per-admin limit reserves no spend', async () => {
    const l = limits({ perAdminPerDay: 1 });
    await admitGlossaryDraft(ADMIN, l, NOW);
    await admitGlossaryDraft(ADMIN, l, NOW);
    expect(await spendNow()).toBe(100);
  });

  it('a refusal by the server budget gives the admin count back', async () => {
    const l = limits({ dailyCapMicroUsd: 100, estimateMicroUsd: 100 });
    await admitGlossaryDraft('a1', l, NOW);
    expect((await admitGlossaryDraft('a2', l, NOW)).admitted).toBe(false);
    expect(await countNow('a2')).toBe(0);
  });

  it('when the spend reservation THROWS, the admin count is given back and the error is rethrown', async () => {
    setGlossaryDraftStores({ counter, spend: { rmw: async () => { throw new Error('blob down'); } } as unknown as JsonDocStore });
    await expect(admitGlossaryDraft(ADMIN, limits(), NOW)).rejects.toThrow('blob down');
    expect(await countNow()).toBe(0);
  });
});

describe('give-back and settle floors', () => {
  it('giving back a count that is already 0 leaves it at 0 (never negative)', async () => {
    const l = limits({ dailyCapMicroUsd: 100, estimateMicroUsd: 100 });
    await admitGlossaryDraft('a1', l, NOW);
    await admitGlossaryDraft('a2', l, NOW); // refused: a2 counted then gave back
    const reservation = { day: DAY, adminKey: createHash('sha256').update('a2').digest('hex'), estimateMicroUsd: 100 };
    await settleGlossaryDraft(reservation, 0, true); // a second give-back for the same admin
    expect(await countNow('a2')).toBe(0);
  });

  it('settling a failed call releases the whole reservation and the admin count', async () => {
    const admitted = await admitGlossaryDraft(ADMIN, limits(), NOW);
    if (!admitted.admitted) throw new Error('expected admission');
    await settleGlossaryDraft(admitted.reservation, 12345, true);
    expect(await spendNow()).toBe(0);
    expect(await countNow()).toBe(0);
  });

  it('settling replaces the estimate with the actual cost: lower, higher and equal', async () => {
    const admitted = await admitGlossaryDraft(ADMIN, limits(), NOW);
    if (!admitted.admitted) throw new Error('expected admission');
    await settleGlossaryDraft(admitted.reservation, 40);
    expect(await spendNow()).toBe(40);
    const second = await admitGlossaryDraft('b', limits(), NOW);
    if (!second.admitted) throw new Error('expected admission');
    await settleGlossaryDraft(second.reservation, 250); // costs more than the estimate of 100
    expect(await spendNow()).toBe(40 + 250);
  });

  it('the settle floor: the day total never goes below 0, a negative actual counts as 0, and a non-finite actual keeps the estimate', async () => {
    const first = await admitGlossaryDraft('seed', limits({ estimateMicroUsd: 30 }), NOW); // the day total is now 30
    if (!first.admitted) throw new Error('expected admission');
    const reservation = { day: DAY, adminKey: createHash('sha256').update(ADMIN).digest('hex'), estimateMicroUsd: 100 };
    await settleGlossaryDraft(reservation, -500); // 30 - 100 + 0 would be -70
    expect(await spendNow()).toBe(0);
    await settleGlossaryDraft(reservation, Number.NaN); // 0 - 100 + estimate(100) = 0
    expect(await spendNow()).toBe(0);
    const admitted = await admitGlossaryDraft('c', limits(), NOW);
    if (!admitted.admitted) throw new Error('expected admission');
    await settleGlossaryDraft(admitted.reservation, Number.POSITIVE_INFINITY); // not finite: the reservation stands as the charge
    expect(await spendNow()).toBe(100);
  });

  it('a negative actual cost is charged as 0, not as a refund of other drafts', async () => {
    const big = limits({ dailyCapMicroUsd: 10_000, estimateMicroUsd: 1_000 });
    await admitGlossaryDraft('x', big, NOW);
    const second = await admitGlossaryDraft('y', big, NOW); // the day total is 2000
    if (!second.admitted) throw new Error('expected admission');
    await settleGlossaryDraft(second.reservation, -500);
    expect(await spendNow()).toBe(1_000); // 2000 - 1000 + 0, not 2000 - 1000 - 500
  });

  it('settle never throws: a store failure is logged and swallowed', async () => {
    setGlossaryDraftStores({ counter, spend: { rmw: async () => { throw new Error('blob down'); } } as unknown as JsonDocStore });
    await expect(settleGlossaryDraft({ day: DAY, adminKey: 'k', estimateMicroUsd: 1 }, 5)).resolves.toBeUndefined();
  });
});

describe('the glossary keeps its ORIGINAL log texts and error location (t/2339: the t/2293 refactor had changed them; a log query may depend on them)', () => {
  const lastWarn = (): string => String(vi.mocked(log.api.warn).mock.calls.at(-1)?.[1]);
  it('reserve failed: the admin count text, component glossary-draft-budget', async () => {
    vi.mocked(log.api.warn).mockClear();
    setGlossaryDraftStores({ counter, spend: { rmw: async () => { throw new Error('blob down'); } } as unknown as JsonDocStore });
    await expect(admitGlossaryDraft(ADMIN, limits(), NOW)).rejects.toThrow('blob down');
    expect(vi.mocked(log.api.warn).mock.calls.some(([o, m]) => (o as { component?: string }).component === 'glossary-draft-budget' && m === 'Glossary draft: the spend reservation failed; giving the admin count back')).toBe(true);
  });
  it('settle failed: the original sentence', async () => {
    vi.mocked(log.api.warn).mockClear();
    setGlossaryDraftStores({ counter, spend: { rmw: async () => { throw new Error('blob down'); } } as unknown as JsonDocStore });
    await settleGlossaryDraft({ day: DAY, adminKey: 'k', estimateMicroUsd: 1 }, 5);
    expect(lastWarn()).toBe('Glossary draft: could not settle the spend reservation (the estimate stays counted until the day ends)');
  });
  it('count rollback failed: the original sentence names the admin and the draft, and the WARN really fires', async () => {
    vi.mocked(log.api.warn).mockClear();
    let calls = 0;
    const flaky = { read: counter.read.bind(counter), rmw: (...a: Parameters<typeof counter.rmw>) => { calls += 1; if (calls > 1) throw new Error('counter down'); return counter.rmw(...a); } } as unknown as JsonDocStore;
    setGlossaryDraftStores({ counter: flaky, spend });
    // the site budget refuses (estimate over the cap), so the admin count taken first must be given back; that give-back fails
    const out = await admitGlossaryDraft(ADMIN, limits({ dailyCapMicroUsd: 10, estimateMicroUsd: 100 }), NOW);
    expect(out.admitted).toBe(false);
    expect(calls).toBeGreaterThan(1);
    expect(vi.mocked(log.api.warn).mock.calls.some(([o, m]) => (o as { reason?: string }).reason === 'count_rollback_failed'
      && m === "Glossary draft: could not give an admin's count back after a refusal (the admin's count stays until the day ends)")).toBe(true);
  });
  it('the three warn lines carry the store error SCRUBBED: a credentialed URL and a path in the error text reach no log line (TL p/16#1201)', async () => {
    const CANARY = 'https://u:ghs_CANARY0123456789abcdef0123456789abcdef@host/o/r.git?sig=SECRETSIG C:\\Users\\x\\data';
    const down = { rmw: async () => { throw new Error(CANARY); }, read: async () => null } as unknown as JsonDocStore;
    vi.mocked(log.api.warn).mockClear();
    setGlossaryDraftStores({ counter, spend: down });
    await admitGlossaryDraft(ADMIN, limits(), NOW).catch(() => undefined); // reserve failed
    await settleGlossaryDraft({ day: DAY, adminKey: 'k', estimateMicroUsd: 1 }, 5); // settle failed
    let calls = 0;
    const flaky = { read: counter.read.bind(counter), rmw: (...a: Parameters<typeof counter.rmw>) => { calls += 1; if (calls > 1) throw new Error(CANARY); return counter.rmw(...a); } } as unknown as JsonDocStore;
    setGlossaryDraftStores({ counter: flaky, spend });
    await admitGlossaryDraft(ADMIN, limits({ dailyCapMicroUsd: 10, estimateMicroUsd: 100 }), NOW); // rollback failed
    const seen = JSON.stringify(vi.mocked(log.api.warn).mock.calls);
    for (const reason of ['reserve_failed', 'settle_failed', 'count_rollback_failed']) expect(seen).toContain(reason);
    expect(seen).not.toMatch(/CANARY|SECRETSIG|u:ghs|Users/);
  });
  it('an invalid input is an ActionableError located at glossaryDraftBudget', async () => {
    await expect(admitGlossaryDraft('', limits(), NOW)).rejects.toMatchObject({ location: 'glossaryDraftBudget' });
  });
});
