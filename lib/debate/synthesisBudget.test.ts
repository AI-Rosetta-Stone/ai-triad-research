// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895 (TL ruling): 24,576 output tokens per synthesis phase; a reply cut off at the limit is asked again once at twice the budget, capped by the
// model's ceiling; still cut means the phase fails visibly.
import { describe, it, expect, vi } from 'vitest';
import { synthesisBudgetFor, callWithTruncationRetry, SYNTHESIS_OUTPUT_TOKENS } from './synthesisBudget.js';
import { ActionableError } from './errors.js';

describe('synthesisBudgetFor', () => {
  it('gives a Gemini model 24,576 then a retry of twice that (49,152, inside its 65,536 ceiling)', () => {
    expect(SYNTHESIS_OUTPUT_TOKENS).toBe(24_576);
    expect(synthesisBudgetFor('gemini-3.6-flash')).toEqual({ first: 24_576, retry: 49_152 });
  });
  it('caps a Claude model at its 32,000 ceiling: the retry is 32,000, not 49,152', () => {
    expect(synthesisBudgetFor('claude-opus-5-5')).toEqual({ first: 24_576, retry: 32_000 });
  });
  it('returns null for a model whose ceiling is not known, and for no model', () => {
    expect(synthesisBudgetFor('groq-openai-gpt-oss-120b')).toBeNull();
    expect(synthesisBudgetFor(undefined)).toBeNull();
  });
});

describe('callWithTruncationRetry', () => {
  const budget = { first: 24_576, retry: 49_152 };

  it('one call when the reply is whole: sends the first budget, records the stop reason', async () => {
    const call = vi.fn(async () => ({ text: 'ok', stopReason: 'stop' }));
    const out = await callWithTruncationRetry(call, 'p', 'Phase 1', budget);
    expect(out).toEqual({ text: 'ok', stopReason: 'stop', attempts: 1, maxTokens: 24_576 });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('p', 'Phase 1', 24_576);
  });

  it('a plain string reply (no stop reason known) is accepted as whole', async () => {
    const out = await callWithTruncationRetry(async () => 'text only', 'p', 'Phase 1', budget);
    expect(out).toMatchObject({ text: 'text only', attempts: 1 });
    expect(out.stopReason).toBeUndefined();
  });

  it('a cut-off reply is asked ONCE more at twice the budget, with a WARN, and the second reply is kept', async () => {
    const call = vi.fn().mockResolvedValueOnce({ text: '{"a":', stopReason: 'max_tokens' }).mockResolvedValueOnce({ text: '{"a":1}', stopReason: 'stop' });
    const warn = vi.fn();
    const out = await callWithTruncationRetry(call, 'p', 'Phase 1', budget, warn);
    expect(out).toEqual({ text: '{"a":1}', stopReason: 'stop', attempts: 2, maxTokens: 49_152 });
    expect(call.mock.calls[0][2]).toBe(24_576);
    expect(call.mock.calls[1][2]).toBe(49_152);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain('24576');
  });

  it('still cut after the retry: the phase FAILS with an ActionableError naming both budgets; there is no third call', async () => {
    const call = vi.fn(async () => ({ text: '{"a":', stopReason: 'max_tokens' }));
    await expect(callWithTruncationRetry(call, 'p', 'Phase 1', budget)).rejects.toThrow(ActionableError);
    await expect(callWithTruncationRetry(call, 'p', 'Phase 1', budget)).rejects.toThrow(/24576 and 49152/);
    expect(call).toHaveBeenCalledTimes(4); // two calls for each of the two runs above
  });

  it('no room above the first budget (retry equals first): a cut-off reply fails at once, with one call', async () => {
    const call = vi.fn(async () => ({ text: 'x', stopReason: 'max_tokens' }));
    await expect(callWithTruncationRetry(call, 'p', 'Phase 1', { first: 32_000, retry: 32_000 })).rejects.toThrow(ActionableError);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('an unknown ceiling (no budget): no maxTokens is sent, and a cut-off reply still fails visibly', async () => {
    const ok = vi.fn(async () => 'fine');
    await callWithTruncationRetry(ok, 'p', 'Phase 1', null);
    expect(ok).toHaveBeenCalledWith('p', 'Phase 1', undefined);
    const cut = vi.fn(async () => ({ text: 'x', stopReason: 'max_tokens' }));
    await expect(callWithTruncationRetry(cut, 'p', 'Phase 1', null)).rejects.toThrow(/no larger budget is known/);
    expect(cut).toHaveBeenCalledTimes(1);
  });

  it('a call that throws is not retried here (the caller owns that)', async () => {
    const call = vi.fn(async () => { throw new Error('429'); });
    await expect(callWithTruncationRetry(call, 'p', 'Phase 1', budget)).rejects.toThrow('429');
    expect(call).toHaveBeenCalledTimes(1);
  });
});
