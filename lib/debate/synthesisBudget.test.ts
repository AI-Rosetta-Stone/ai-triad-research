// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895 (TL ruling): 24,576 output tokens per synthesis phase; a reply cut off at the limit is asked again once at twice the budget, capped by the
// model's ceiling; still cut means the phase fails visibly.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { synthesisBudgetFor, callWithTruncationRetry, resetNoLimitWarnings, SYNTHESIS_OUTPUT_TOKENS } from './synthesisBudget.js';
import type { ModelRegistry } from '../ai-client/registry.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';
import { ActionableError } from './errors.js';

/** A registry with a backend default and one model override: the budget reads maxOutputTokens from here (t/1899, t/1902). */
const reg = (): ModelRegistry => ({
  models: [
    { id: 'gem-a', backend: 'gemini' }, { id: 'gem-b', backend: 'gemini' }, { id: 'small-one', backend: 'gemini' },
    { id: 'claude-a', backend: 'claude' }, { id: 'nolimit-a', backend: 'groq' },
  ],
  capabilityDefaults: {
    gemini: { supportsTools: true, supportsVision: true, supportsStreaming: true, maxContextTokens: 1_000_000, maxOutputTokens: 65_536 },
    claude: { supportsTools: true, supportsVision: true, supportsStreaming: true, maxContextTokens: 200_000, maxOutputTokens: 128_000 },
    groq: { supportsTools: true, supportsVision: false, supportsStreaming: true, maxContextTokens: 131_072 },
  },
  modelCapabilities: { 'small-one': { maxOutputTokens: 30_000 } },
} as unknown as ModelRegistry);

describe('synthesisBudgetFor (reads the registry, t/1902)', () => {
  beforeEach(() => resetNoLimitWarnings());

  it('gives a 65,536-limit model 24,576 then twice that (49,152)', () => {
    expect(SYNTHESIS_OUTPUT_TOKENS).toBe(24_576);
    expect(synthesisBudgetFor('gem-a', reg())).toEqual({ first: 24_576, retry: 49_152 });
  });
  it('a model with a larger limit also retries at twice the first budget (no hidden family cap)', () => {
    expect(synthesisBudgetFor('claude-a', reg())).toEqual({ first: 24_576, retry: 49_152 });
  });
  it('a model override beats the backend default: a 30,000 limit caps the retry at 30,000', () => {
    expect(synthesisBudgetFor('small-one', reg())).toEqual({ first: 24_576, retry: 30_000 });
  });
  it('a limit below the first budget lowers the first budget and leaves no retry room', () => {
    const r = reg();
    (r as unknown as { modelCapabilities: Record<string, unknown> }).modelCapabilities = { 'gem-b': { maxOutputTokens: 8_192 } };
    expect(synthesisBudgetFor('gem-b', r)).toEqual({ first: 8_192, retry: 8_192 });
  });
  it('returns null for a model with no limit, for no model and for no registry', () => {
    expect(synthesisBudgetFor('nolimit-a', reg())).toBeNull();
    expect(synthesisBudgetFor(undefined, reg())).toBeNull();
    expect(synthesisBudgetFor('gem-a')).toBeNull();
  });
  it('WARNs once per model when the limit is unset, naming the model and the missing registry', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      synthesisBudgetFor('nolimit-a', reg()); synthesisBudgetFor('nolimit-a', reg());
      synthesisBudgetFor('gem-a'); synthesisBudgetFor('gem-a');
      const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
      expect(warns).toHaveLength(2);
      expect(warns[0].message).toContain("'nolimit-a' has no maxOutputTokens");
      expect(warns[0].message).not.toContain('no registry');
      expect(warns[1].message).toContain("'gem-a'");
      expect(warns[1].message).toContain('no registry was supplied');
    } finally { clearGlobalRecorder(); }
  });
  it('a limit that is not a positive number counts as unset', () => {
    const r = reg();
    (r as unknown as { modelCapabilities: Record<string, unknown> }).modelCapabilities = { 'gem-a': { maxOutputTokens: 0 }, 'gem-b': { maxOutputTokens: 'lots' } };
    expect(synthesisBudgetFor('gem-a', r)).toBeNull();
    expect(synthesisBudgetFor('gem-b', r)).toBeNull();
  });
  it('pin 3: a string or NaN maxOutputTokens counts as unset (null budget), not as a number', () => {
    const r = reg();
    (r as unknown as { modelCapabilities: Record<string, unknown> }).modelCapabilities = { 'gem-a': { maxOutputTokens: '5' }, 'gem-b': { maxOutputTokens: Number.NaN } };
    expect(synthesisBudgetFor('gem-a', r)).toBeNull();
    expect(synthesisBudgetFor('gem-b', r)).toBeNull();
  });
  it("the shipped ai-models.json gives today's synthesis models a limit (no WARN, no silent null)", () => {
    const real = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ai-models.json'), 'utf8')) as ModelRegistry;
    expect(synthesisBudgetFor('gemini-3.6-flash', real)).toEqual({ first: 24_576, retry: 49_152 });
    expect(synthesisBudgetFor('claude-sonnet-5-5', real)).toEqual({ first: 24_576, retry: 49_152 });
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
    await expect(callWithTruncationRetry(cut, 'p', 'Phase 1', null)).rejects.toMatchObject({ problem: expect.stringMatching(/^The reply from the model was cut off at its output limit/) });
    expect(cut).toHaveBeenCalledTimes(1);
  });

  it('a call that throws is not retried here (the caller owns that)', async () => {
    const call = vi.fn(async () => { throw new Error('429'); });
    await expect(callWithTruncationRetry(call, 'p', 'Phase 1', budget)).rejects.toThrow('429');
    expect(call).toHaveBeenCalledTimes(1);
  });
});
