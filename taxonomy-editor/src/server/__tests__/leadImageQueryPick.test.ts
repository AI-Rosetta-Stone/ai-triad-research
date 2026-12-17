// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2364 (PI D-188, Second Opinion p/355#35 condition 1): the spend gate in front of the lead image phrase call. Fakes stand in for the budget, the model and
// Debate Engine's pick; what is tested is the ORDER (admit and reserve before the call can run), the refusals (generate unreachable) and the settlement.
import { describe, it, expect, vi } from 'vitest';
import { pickWithPhraseBudget, actualPhraseMicroUsd, type PhraseBudgetDeps, type PhraseQueryPlan, type PhraseTokens } from '../ai/leadImageQueryPick.js';
import type { PickWithPhrasesOutcome } from '../../../../lib/debate/leadImagePickWithPhrases.js';
import type { PhraseCallDeps } from '../../../../lib/debate/leadImagePickWithPhrases.js';

const PLAN: PhraseQueryPlan = { model: 'gemini-flash-lite', pricing: { inputPer1M: 0.3, outputPer1M: 2.5 }, maxTokens: 256, estimateMicroUsd: 900 };
const RES = { day: '2026-12-16', adminKey: 'k', estimateMicroUsd: 900 };
const ADMITTED = { admitted: true as const, reservation: RES, countToday: 1 };
const NO_MATCH = { attempt: { at: 't', outcome: 'no-match' as const, query: 'q' }, searches: 3 } as unknown as PickWithPhrasesOutcome;
const withCall = (phraseCall: Record<string, unknown>): PickWithPhrasesOutcome => ({ ...NO_MATCH, phraseCall: { phrases: [], ...phraseCall } } as unknown as PickWithPhrasesOutcome);
const INPUT = { debateId: 'd1', title: 'Should AI be paused?' };

function rig(over: Partial<PhraseBudgetDeps> = {}) {
  const order: string[] = [];
  const generate = vi.fn(async () => ({ text: '{}', model: 'm' }));
  const admit = vi.fn(async () => { order.push('admit'); return ADMITTED as never; });
  const settle = vi.fn(async () => { order.push('settle'); });
  const warns: string[] = [];
  const pickWith = vi.fn(async (_d: unknown, _i: unknown, phrasing?: PhraseCallDeps) => { order.push(phrasing ? 'pick+phrasing' : 'pick'); return NO_MATCH; });
  const buildPhrasing = vi.fn((plan: PhraseQueryPlan, tokens: PhraseTokens): PhraseCallDeps => ({
    model: plan.model, pricing: plan.pricing, maxTokens: plan.maxTokens, warn: vi.fn(),
    generate: async (p: string) => { tokens.inputTokens += 100; tokens.outputTokens += 20; return generate(p as never) as never; },
  }));
  const deps: PhraseBudgetDeps = {
    userId: () => 'alice', limits: () => ({ perUserPerDay: 20, dailyUsdCap: 0.5 }), plan: () => PLAN,
    admit: admit as never, settle: settle as never, buildPhrasing, pickWith: pickWith as never, now: () => new Date('2026-12-16T10:00:00Z'),
    warn: (m) => warns.push(m), ...over,
  };
  return { deps, order, generate, admit, settle, pickWith, buildPhrasing, warns };
}
const run = (r: ReturnType<typeof rig>) => pickWithPhraseBudget(r.deps, { fetch: vi.fn() as never, store: { write: vi.fn() } as never }, INPUT);

describe('admit and reserve BEFORE the call can run', () => {
  it('the budget admits first, with the plan\'s estimate and the config limits ($0.50 a day), and only then does the pick get a phrasing', async () => {
    const r = rig(); await run(r);
    expect(r.order.slice(0, 2)).toEqual(['admit', 'pick+phrasing']);
    expect(r.admit).toHaveBeenCalledWith('alice', { perCallerPerDay: 20, dailyCapMicroUsd: 500_000, estimateMicroUsd: 900 }, new Date('2026-12-16T10:00:00Z'));
    expect(r.buildPhrasing).toHaveBeenCalledTimes(1);
  });
  it('a REFUSED admission passes phrasing undefined: the pick runs the title cascade alone, generate is unreachable, nothing is settled, one warn', async () => {
    const r = rig(); r.admit.mockResolvedValue({ admitted: false, reason: 'server_budget', limit: 500_000, resetsAt: 't' } as never);
    const out = await run(r);
    expect(out).toBe(NO_MATCH);
    expect(r.pickWith.mock.calls[0][2]).toBeUndefined();
    expect(r.buildPhrasing).not.toHaveBeenCalled();
    expect(r.generate).not.toHaveBeenCalled();
    expect(r.settle).not.toHaveBeenCalled();
    expect(r.warns).toHaveLength(1);
  });
  it('a budget that THROWS fails closed: no phrasing, no error, one warn that carries no error text', async () => {
    const r = rig(); r.admit.mockRejectedValue(new Error('blob down https://u:tok@host/x'));
    const out = await run(r);
    expect(out).toBe(NO_MATCH);
    expect(r.pickWith.mock.calls[0][2]).toBeUndefined();
    expect(r.generate).not.toHaveBeenCalled();
    expect(r.warns.join(' ')).not.toContain('tok@');
  });
  it.each([['null', null], ['NaN', Number.NaN], ['negative', -5], ['zero', 0], ['Infinity', Number.POSITIVE_INFINITY]])(
    'a priced model with a %s estimate is NOT admitted: nothing reserved, no phrasing', async (_n, estimateMicroUsd) => {
      const r = rig({ plan: () => ({ ...PLAN, estimateMicroUsd }) });
      await run(r);
      expect(r.admit).not.toHaveBeenCalled();
      expect(r.pickWith.mock.calls[0][2]).toBeUndefined();
      expect(r.generate).not.toHaveBeenCalled();
    });
  it.each([['no model', { ...PLAN, model: undefined }], ['no price', { ...PLAN, pricing: undefined }]])('%s: nothing is reserved and no phrasing is built', async (_n, plan) => {
    const r = rig({ plan: () => plan as PhraseQueryPlan });
    await run(r);
    expect(r.admit).not.toHaveBeenCalled();
    expect(r.pickWith.mock.calls[0][2]).toBeUndefined();
  });
});

describe('settlement', () => {
  it('the phrase path was not reached (the title cascade found a picture): the reservation is RELEASED', async () => {
    const r = rig(); r.pickWith.mockResolvedValue({ attempt: { at: 't', outcome: 'stored' }, searches: 1 } as never);
    await run(r);
    expect(r.settle).toHaveBeenCalledWith(RES, 0, true);
  });
  it('a call that ran and reported tokens settles at the real cost (USD per 1M tokens times tokens)', async () => {
    const r = rig();
    r.pickWith.mockImplementation(async (_d, _i, phrasing) => { await phrasing!.generate('p'); return withCall({ outcome: 'ok', phrases: ['a b'] }); });
    await run(r);
    expect(r.settle).toHaveBeenCalledWith(RES, Math.round(100 * 0.3 + 20 * 2.5), false);
  });
  it.each([['disabled'], ['skipped']])('a call that was refused before it ran (%s) is released', async (outcome) => {
    const r = rig(); r.pickWith.mockResolvedValue(withCall({ outcome }));
    await run(r);
    expect(r.settle).toHaveBeenCalledWith(RES, 0, true);
  });
  it('a call that failed with no tokens reported keeps the estimate (it was made)', async () => {
    const r = rig(); r.pickWith.mockResolvedValue(withCall({ outcome: 'failed', reason: 'timeout' }));
    await run(r);
    expect(r.settle).toHaveBeenCalledWith(RES, 900, false);
  });
  it('a pick that throws (it should not) releases the reservation and the error still reaches the caller', async () => {
    const r = rig(); r.pickWith.mockRejectedValue(new Error('boom'));
    await expect(run(r)).rejects.toThrow('boom');
    expect(r.settle).toHaveBeenCalledWith(RES, 0, true);
  });
  it('a settle that throws loses nothing: the pick outcome is returned and one warn is written', async () => {
    const r = rig(); r.settle.mockRejectedValue(new Error('blob down'));
    r.pickWith.mockResolvedValue({ attempt: { at: 't', outcome: 'stored' }, searches: 1 } as never);
    const out = await run(r);
    expect(out.attempt.outcome).toBe('stored');
    expect(r.warns.some((w) => w.includes('could not be settled'))).toBe(true);
  });
});

describe('actualPhraseMicroUsd', () => {
  it('is the price times the tokens, null with no tokens or no price', () => {
    expect(actualPhraseMicroUsd(PLAN, { inputTokens: 1000, outputTokens: 100 })).toBe(Math.round(1000 * 0.3 + 100 * 2.5));
    expect(actualPhraseMicroUsd(PLAN, { inputTokens: 0, outputTokens: 0 })).toBeNull();
    expect(actualPhraseMicroUsd({ ...PLAN, pricing: undefined }, { inputTokens: 5, outputTokens: 5 })).toBeNull();
  });
});
