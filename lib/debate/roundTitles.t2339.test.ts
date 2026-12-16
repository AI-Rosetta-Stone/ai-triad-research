// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2339 (Security + SO on #7644): a provider's error text is scrubbed before it reaches the logger, and a cost estimate that is not a usable number makes no call.
import { describe, expect, it, vi } from 'vitest';
import { runRoundTitles, type RoundTitleEntry, type RoundTitlesInput } from './roundTitles.js';

const TRANSCRIPT: RoundTitleEntry[] = [
  { id: 'o1', type: 'opening', speaker: 'A', content: 'Opening.' },
  { id: 's1', type: 'statement', speaker: 'A', content: 'Licensing slows labs.' },
  { id: 's2', type: 'statement', speaker: 'B', content: 'A licence is the only early lever.' },
];
function input(over: Partial<RoundTitlesInput> = {}): RoundTitlesInput {
  return { topic: 'T', transcript: TRANSCRIPT, model: 'gemini-3.5-flash-lite', pricing: { inputPer1M: 0.3, outputPer1M: 2.5 }, maxTokens: 1024, generate: async () => '{}', warn: vi.fn(), now: () => new Date('2026-12-16T01:02:03.000Z'), ...over };
}
const KEY = 'AIzaSyA1234567890abcdefghijklmnopqrstuvw';

describe('the provider error is scrubbed before the logger sees it', () => {
  it('a Gemini key, a bearer token and a long token in the message are redacted; the rest stays', async () => {
    const warn = vi.fn();
    const generate = async () => { throw new Error(`400 API key not valid: ${KEY}; Authorization: Bearer abc.def-ghi; token abcdefghijklmnopqrstuvwxyz0123456789ABCD`); };
    const r = await runRoundTitles(input({ generate, warn }));
    expect(r.round_titles_attempt.outcome).toBe('failed');
    const [, err] = warn.mock.calls[0] as [string, Error, string];
    expect(err.message).not.toContain(KEY);
    expect(err.message).not.toContain('abc.def-ghi');
    expect(err.message).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789ABCD');
    expect(err.message).toContain('API key not valid');
    expect(err.message).toContain('[REDACTED]');
  });
  it('a thrown string is handled, and the error name is kept', async () => {
    const warn = vi.fn();
    class ProviderError extends Error { constructor(m: string) { super(m); this.name = 'ProviderError'; } }
    await runRoundTitles(input({ generate: async () => { throw new ProviderError('quota'); }, warn }));
    await runRoundTitles(input({ generate: async () => { throw 'plain string failure'; }, warn }));
    expect((warn.mock.calls[0] as [string, Error])[1]).toMatchObject({ name: 'ProviderError', message: 'quota' });
    expect((warn.mock.calls[1] as [string, Error])[1].message).toBe('plain string failure');
  });
});

describe('a cost estimate that is not a usable number makes no call', () => {
  it.each([
    ['NaN', { inputPer1M: Number.NaN, outputPer1M: 2.5 }],
    ['negative', { inputPer1M: -1, outputPer1M: -1 }],
    ['infinite', { inputPer1M: Number.POSITIVE_INFINITY, outputPer1M: 2.5 }],
  ])('%s price: skipped, generate never called', async (_n, pricing) => {
    const generate = vi.fn(async () => '{}');
    const warn = vi.fn();
    const r = await runRoundTitles(input({ pricing, generate, warn }));
    expect(generate).not.toHaveBeenCalled();
    expect(r.round_titles_attempt).toMatchObject({ outcome: 'skipped', reason: 'no-price' });
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it('no price at all still never calls', async () => {
    const generate = vi.fn(async () => '{}');
    await runRoundTitles(input({ pricing: undefined, generate }));
    expect(generate).not.toHaveBeenCalled();
  });
});
