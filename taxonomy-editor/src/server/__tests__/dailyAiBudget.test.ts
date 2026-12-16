// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293 (TL p/16#1147): the daily AI budget is a factory, and the glossary draft and the round titles are two instances of it. Each has its own
// counters and its own dollar cap; neither drains the other. (The glossary's own edges stay pinned, unedited, by glossaryDraftBudget.test.ts.)
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { api: { warn, info: vi.fn(), error: vi.fn() } } }));
const createdPrefixes = vi.hoisted(() => [] as string[]);
vi.mock('../storage/jsonDocStore.js', async (orig) => {
  const actual = await orig<typeof import('../storage/jsonDocStore.js')>();
  return { ...actual, createJsonDocStore: (o: { prefix: string; maxCasRetries?: number }) => { createdPrefixes.push(o.prefix); return { store: new actual.InMemoryJsonDocStore(o) }; } };
});

import { admitGlossaryDraft, setGlossaryDraftStores, GLOSSARY_BUDGET_INVALID_INPUT, GLOSSARY_BUDGET_RECORD_INVALID } from '../ai/glossaryDraftBudget.js';
import { roundTitlesBudget, ROUND_TITLES_BUDGET_INVALID_INPUT, ROUND_TITLES_BUDGET_RECORD_INVALID } from '../ai/roundTitlesBudget.js';
import { InMemoryJsonDocStore, type JsonDocStore } from '../storage/jsonDocStore.js';

const NOW = new Date('2026-12-16T10:00:00Z');
const DAY = '2026-12-16';
const USER = 'github:author-1';
const keyOf = (id: string) => createHash('sha256').update(id.toLowerCase()).digest('hex');

let gCounter: InMemoryJsonDocStore; let gSpend: InMemoryJsonDocStore;
let rCounter: InMemoryJsonDocStore; let rSpend: InMemoryJsonDocStore;
const rt = (over: Partial<{ perCallerPerDay: number; dailyCapMicroUsd: number; estimateMicroUsd: number }> = {}) => ({ perCallerPerDay: 20, dailyCapMicroUsd: 1_000_000, estimateMicroUsd: 5_000, ...over });
const gl = (over: Partial<{ perAdminPerDay: number; dailyCapMicroUsd: number; estimateMicroUsd: number }> = {}) => ({ perAdminPerDay: 20, dailyCapMicroUsd: 1_000_000, estimateMicroUsd: 5_000, ...over });

beforeEach(() => {
  warn.mockClear();
  gCounter = new InMemoryJsonDocStore({ prefix: 'glossary-draft-counter', maxCasRetries: 25 });
  gSpend = new InMemoryJsonDocStore({ prefix: 'glossary-draft-spend', maxCasRetries: 25 });
  rCounter = new InMemoryJsonDocStore({ prefix: 'round-titles-counter', maxCasRetries: 25 });
  rSpend = new InMemoryJsonDocStore({ prefix: 'round-titles-spend', maxCasRetries: 25 });
  setGlossaryDraftStores({ counter: gCounter, spend: gSpend });
  roundTitlesBudget.setStores({ counter: rCounter, spend: rSpend });
});

describe('the round titles budget on its own', () => {
  it('admits up to the per-user limit, then refuses with caller_daily and the reset time', async () => {
    const l = rt({ perCallerPerDay: 2 });
    expect((await roundTitlesBudget.admit(USER, l, NOW)).admitted).toBe(true);
    expect((await roundTitlesBudget.admit(USER, l, NOW)).admitted).toBe(true);
    expect(await roundTitlesBudget.admit(USER, l, NOW)).toMatchObject({ admitted: false, reason: 'caller_daily', limit: 2, resetsAt: '2026-12-17T00:00:00.000Z' });
    expect((await roundTitlesBudget.admit('github:someone-else', l, NOW)).admitted).toBe(true); // the limit is per user
  });

  it('a reservation that lands exactly on the daily cap is admitted, one micro-dollar more is refused, and the refused user is not charged', async () => {
    const l = rt({ dailyCapMicroUsd: 10_000, estimateMicroUsd: 5_000 });
    expect((await roundTitlesBudget.admit('u1', l, NOW)).admitted).toBe(true);
    expect((await roundTitlesBudget.admit('u2', l, NOW)).admitted).toBe(true); // 10,000 = the cap
    expect(await roundTitlesBudget.admit('u3', l, NOW)).toMatchObject({ admitted: false, reason: 'server_budget', limit: 10_000 });
    expect((await rCounter.read<{ count: number }>(`round-titles-counter/${DAY}/${keyOf('u3')}.json`))?.doc.count).toBe(0); // given back
  });

  it('settle replaces the estimate with the real cost; a failed run releases the reservation and the count', async () => {
    const l = rt({ dailyCapMicroUsd: 10_000, estimateMicroUsd: 5_000 });
    const a = await roundTitlesBudget.admit(USER, l, NOW);
    if (!a.admitted) throw new Error('refused');
    await roundTitlesBudget.settle(a.reservation, 800);
    expect((await rSpend.read<{ microUsd: number }>(`round-titles-spend/${DAY}.json`))?.doc.microUsd).toBe(800);
    const b = await roundTitlesBudget.admit(USER, l, NOW);
    if (!b.admitted) throw new Error('refused');
    await roundTitlesBudget.settle(b.reservation, 0, true);
    expect((await rSpend.read<{ microUsd: number }>(`round-titles-spend/${DAY}.json`))?.doc.microUsd).toBe(800);
    expect((await rCounter.read<{ count: number }>(`round-titles-counter/${DAY}/${keyOf(USER)}.json`))?.doc.count).toBe(1);
  });

  it('keeps its records under its own prefixes, with a hashed user id and counts only', async () => {
    await roundTitlesBudget.admit(USER, rt(), NOW);
    expect(await rCounter.read(`round-titles-counter/${DAY}/${keyOf(USER)}.json`)).not.toBeNull();
    expect(await rSpend.read(`round-titles-spend/${DAY}.json`)).not.toBeNull();
    expect(JSON.stringify((await rCounter.read(`round-titles-counter/${DAY}/${keyOf(USER)}.json`))?.doc)).not.toContain('author');
  });

  it('bad input is refused with ITS OWN code, and a corrupt record is refused with ITS OWN code', async () => {
    await expect(roundTitlesBudget.admit('', rt(), NOW)).rejects.toMatchObject({ code: ROUND_TITLES_BUDGET_INVALID_INPUT });
    await expect(roundTitlesBudget.admit(USER, rt({ perCallerPerDay: 0 }), NOW)).rejects.toMatchObject({ code: ROUND_TITLES_BUDGET_INVALID_INPUT });
    await rCounter.rmw(`round-titles-counter/${DAY}/${keyOf(USER)}.json`, () => ({ count: 'x' }), () => ({ result: true })); // seeds a corrupt record
    await expect(roundTitlesBudget.admit(USER, rt(), NOW)).rejects.toMatchObject({ code: ROUND_TITLES_BUDGET_RECORD_INVALID });
  });

  it('a storage failure throws (the caller skips the run), and the count taken is given back', async () => {
    roundTitlesBudget.setStores({ counter: rCounter, spend: { rmw: async () => { throw new Error('blob down'); } } as unknown as JsonDocStore });
    await expect(roundTitlesBudget.admit(USER, rt(), NOW)).rejects.toThrow('blob down');
    expect((await rCounter.read<{ count: number }>(`round-titles-counter/${DAY}/${keyOf(USER)}.json`))?.doc.count).toBe(0);
    expect(warn.mock.calls.some(c => (c[0] as { component?: string }).component === 'round-titles-budget')).toBe(true);
  });
});

describe('what the factory pins that the glossary tests cannot see', () => {
  it('the caller id is case-insensitive: the same person in another case is one count', async () => {
    const l = rt({ perCallerPerDay: 1 });
    expect((await roundTitlesBudget.admit('GitHub:Author-1', l, NOW)).admitted).toBe(true);
    expect((await roundTitlesBudget.admit('github:author-1', l, NOW)).admitted).toBe(false);
  });

  it('without injected stores each budget creates its stores under ITS OWN prefixes (counter, then spend)', async () => {
    roundTitlesBudget.setStores({ counter: null, spend: null });
    setGlossaryDraftStores({ counter: null, spend: null });
    createdPrefixes.length = 0;
    await roundTitlesBudget.admit(USER, rt(), NOW);
    await admitGlossaryDraft(USER, gl(), NOW);
    expect(createdPrefixes).toEqual(['round-titles-counter', 'round-titles-spend', 'glossary-draft-counter', 'glossary-draft-spend']);
  });

  it('the glossary wrapper reports how many drafts the admin has made today', async () => {
    const first = await admitGlossaryDraft(USER, gl(), NOW);
    const second = await admitGlossaryDraft(USER, gl(), NOW);
    expect(first).toMatchObject({ admitted: true, draftsToday: 1 });
    expect(second).toMatchObject({ admitted: true, draftsToday: 2 });
  });
});

describe('the two budgets never drain each other', () => {
  it('the same person at the per-day limit of one is still admitted by the other', async () => {
    expect((await roundTitlesBudget.admit(USER, rt({ perCallerPerDay: 1 }), NOW)).admitted).toBe(true);
    expect((await roundTitlesBudget.admit(USER, rt({ perCallerPerDay: 1 }), NOW)).admitted).toBe(false);
    expect((await admitGlossaryDraft(USER, gl({ perAdminPerDay: 1 }), NOW)).admitted).toBe(true); // the glossary count is untouched
    expect((await admitGlossaryDraft(USER, gl({ perAdminPerDay: 1 }), NOW)).admitted).toBe(false);
    expect((await roundTitlesBudget.admit('github:other', rt({ perCallerPerDay: 1 }), NOW)).admitted).toBe(true);
  });

  it('an exhausted site cap of one does not stop the other, and each spent only its own dollars', async () => {
    expect((await roundTitlesBudget.admit('a', rt({ dailyCapMicroUsd: 5_000, estimateMicroUsd: 5_000 }), NOW)).admitted).toBe(true);
    expect((await roundTitlesBudget.admit('b', rt({ dailyCapMicroUsd: 5_000, estimateMicroUsd: 5_000 }), NOW)).admitted).toBe(false); // the round titles cap is spent
    expect((await admitGlossaryDraft('b', gl({ dailyCapMicroUsd: 5_000, estimateMicroUsd: 5_000 }), NOW)).admitted).toBe(true); // the glossary's is not
    expect((await admitGlossaryDraft('c', gl({ dailyCapMicroUsd: 5_000, estimateMicroUsd: 5_000 }), NOW)).admitted).toBe(false);
    expect((await roundTitlesBudget.admit('c', rt({ dailyCapMicroUsd: 10_000, estimateMicroUsd: 5_000 }), NOW)).admitted).toBe(true); // a higher cap sees only the 5,000 round titles spent
    expect((await rSpend.read<{ microUsd: number }>(`round-titles-spend/${DAY}.json`))?.doc.microUsd).toBe(10_000);
    expect((await gSpend.read<{ microUsd: number }>(`glossary-draft-spend/${DAY}.json`))?.doc.microUsd).toBe(5_000);
  });

  it('the two have different error codes and log components', () => {
    expect(new Set([GLOSSARY_BUDGET_INVALID_INPUT, GLOSSARY_BUDGET_RECORD_INVALID, ROUND_TITLES_BUDGET_INVALID_INPUT, ROUND_TITLES_BUDGET_RECORD_INVALID]).size).toBe(4);
  });
});
