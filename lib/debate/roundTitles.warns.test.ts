// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2252 (RefactorerComplex mutation gate at d3ff09f87, p/396#79): every WARN pinned by label, error text and recovery text, the attempt record's exact keys,
// the timeout text and its timer, a plain-string reply, the title length boundaries and the speaker fallback. Tests only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROUND_TITLE_MAX_CHARS, cleanRoundTitle, roundDigests, runRoundTitles, type RoundTitleEntry, type RoundTitlesInput } from './roundTitles.js';

const PRICE = { inputPer1M: 0.3, outputPer1M: 2.5 };
const NOW = new Date('2026-12-16T01:02:03.000Z');
const TRANSCRIPT: RoundTitleEntry[] = [
  { id: 'o1', type: 'opening', speaker: 'A', content: 'Opening.' },
  { id: 's1', type: 'statement', speaker: 'A', content: 'Licensing slows labs.' },
  { id: 's2', type: 'statement', speaker: 'B', content: 'A licence is the only early lever.' },
];
const GOOD = JSON.stringify({ titles: [{ round: 1, title: 'Early lever or lost lead' }] });

function input(over: Partial<RoundTitlesInput> = {}): RoundTitlesInput {
  return { topic: 'T', transcript: TRANSCRIPT, model: 'gemini-3.5-flash-lite', pricing: PRICE, maxTokens: 1024, generate: async () => GOOD, warn: vi.fn(), now: () => NOW, ...over };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('every WARN: label, error text and recovery text', () => {
  it('no model: disabled', async () => {
    const warn = vi.fn();
    await runRoundTitles(input({ model: undefined, warn }));
    expect(warn).toHaveBeenCalledTimes(1);
    const [op, err, recovery] = warn.mock.calls[0] as [string, Error, string];
    expect([op, err.message, recovery]).toEqual(['Round titles', 'the debate.round-titles usage did not resolve to a model', 'disabled: no other model is used']);
  });
  it('no price: skipped, naming the model', async () => {
    const warn = vi.fn();
    await runRoundTitles(input({ pricing: undefined, warn }));
    const [op, err, recovery] = warn.mock.calls[0] as [string, Error, string];
    expect([op, err.message, recovery]).toEqual(['Round titles', 'no price for gemini-3.5-flash-lite', 'skipped: the cost cannot be checked']);
  });
  it('over the cap: skipped, with the estimate and the cap', async () => {
    const warn = vi.fn();
    await runRoundTitles(input({ maxTokens: 8000, warn }));
    const [op, err, recovery] = warn.mock.calls[0] as [string, Error, string];
    expect(op).toBe('Round titles');
    expect(err.message).toMatch(/^estimated cost \$0\.02\d\d is over the \$0\.01 cap$/);
    expect(recovery).toBe('skipped: no call made');
  });
  it('a failed call: the call\'s own error and the failed recovery', async () => {
    const warn = vi.fn(); const boom = new Error('429');
    await runRoundTitles(input({ generate: async () => { throw boom; }, warn }));
    expect(warn).toHaveBeenCalledWith('Round titles', boom, 'failed: the debate keeps its plain round headings');
  });
  it('a reply with no usable title: the reply head (200 characters) and the failed recovery', async () => {
    const warn = vi.fn(); const text = 'x'.repeat(300);
    await runRoundTitles(input({ generate: async () => text, warn }));
    expect(warn).toHaveBeenCalledTimes(1);
    const [op, err, recovery] = warn.mock.calls[0] as [string, Error, string];
    expect([op, err.message, recovery]).toEqual(['Round titles', `no usable title in the reply (head: ${'x'.repeat(200)})`, 'failed: the debate keeps its plain round headings']);
  });
  it('a stored result and a no-rounds result make no WARN at all', async () => {
    const warn = vi.fn();
    await runRoundTitles(input({ warn }));
    await runRoundTitles(input({ transcript: [], warn }));
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the attempt record', () => {
  it('has a reason key only when there is a reason', async () => {
    const stored = await runRoundTitles(input());
    expect(Object.keys(stored.round_titles_attempt).sort()).toEqual(['at', 'outcome']);
    const noRounds = await runRoundTitles(input({ transcript: [] }));
    expect(Object.keys(noRounds.round_titles_attempt).sort()).toEqual(['at', 'outcome']);
    const disabled = await runRoundTitles(input({ model: undefined }));
    expect(Object.keys(disabled.round_titles_attempt).sort()).toEqual(['at', 'outcome', 'reason']);
  });
});

describe('the call limit', () => {
  it('a call past its limit warns with the limit in the text, and the timer is cleared on every path', async () => {
    const warn = vi.fn();
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    await runRoundTitles(input({ timeoutMs: 20, generate: () => new Promise<string>(() => undefined), warn }));
    expect((warn.mock.calls[0][1] as Error).message).toBe('round titles call timed out after 20 ms');
    expect(clear).toHaveBeenCalledTimes(1);
    clear.mockClear();
    await runRoundTitles(input());
    expect(clear).toHaveBeenCalledTimes(1);
  });
  it('the default limit is 30 seconds', async () => {
    const seen: number[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => { seen.push(ms ?? 0); return real(fn, 0); }) as typeof setTimeout);
    await runRoundTitles(input({ generate: async () => GOOD }));
    expect(seen).toContain(30_000);
  });
});

describe('replies and titles', () => {
  it('a plain-text reply (no serving model) is stored under the model named for the call', async () => {
    const r = await runRoundTitles(input({ generate: async () => GOOD }));
    expect(r.round_titles?.model).toBe('gemini-3.5-flash-lite');
    const withModel = await runRoundTitles(input({ generate: async () => ({ text: GOOD, model: 'served' }) }));
    expect(withModel.round_titles?.model).toBe('served');
    const withoutModel = await runRoundTitles(input({ generate: async () => ({ text: GOOD }) }));
    expect(withoutModel.round_titles?.model).toBe('gemini-3.5-flash-lite');
  });
  it('a title of exactly the maximum length is kept whole; one more character is cut to a whole phrase', () => {
    const exact = 'abcd efgh '.repeat(6).trim().slice(0, ROUND_TITLE_MAX_CHARS - 1) + 'z';
    expect(exact.length).toBe(ROUND_TITLE_MAX_CHARS);
    expect(cleanRoundTitle(exact)).toBe(exact);
    const longer = `${exact} more`;
    const cut = cleanRoundTitle(longer);
    expect(cut === null || cut.length < longer.length).toBe(true);
  });
  it('a title of exactly 3 characters is kept; 2 is not', () => {
    expect(cleanRoundTitle('abc')).toBe('abc');
    expect(cleanRoundTitle('ab')).toBeNull();
  });
  it('an entry with no speaker is labelled "Speaker" in the digest, and a missing entry body is empty text', () => {
    const { digests } = roundDigests([{ id: 'x', type: 'statement', content: 'Words here.' }, { id: 'y', type: 'statement', speaker: 'B' }]);
    expect(digests.flatMap(d => d.lines)).toEqual(['Speaker: Words here.', 'B: ']);
  });
  it('the order of the refusals: no model beats an empty transcript (disabled), and an empty transcript beats no price (no-rounds)', async () => {
    expect((await runRoundTitles(input({ model: undefined, transcript: [] }))).round_titles_attempt.outcome).toBe('disabled');
    expect((await runRoundTitles(input({ pricing: undefined, transcript: [] }))).round_titles_attempt.outcome).toBe('no-rounds');
  });
});
