// @vitest-environment node
/** t/2150: the backfill's model call. A numeric timeoutMs reaches the provider (the first prod dry run made 0 calls without it),
 *  and a call that throws after the permit is charged its worst case (Security p/52#208). */
import { describe, it, expect, vi } from 'vitest';
import { makeGenerate, BACKFILL_CALL_OPTIONS } from '../storage/debateTitleBackfillCli.js';
import { SpendMeter, estimateInputTokens } from '../storage/debateTitleBackfill.js';

const price = { inputPer1M: 0.1, outputPer1M: 0.4 };
const MAX_OUT = 2000;
const ok = { text: '{"title":"T"}', usage: { promptTokens: 10, completionTokens: 5 }, providerReportedModel: 'gemini-2.5-flash-lite' };

describe('the backfill model call', () => {
  it('sends a numeric, positive timeoutMs to callProvider (a spy on its options)', async () => {
    const call = vi.fn().mockResolvedValue(ok);
    const gen = makeGenerate(new SpendMeter(3, price), () => undefined, call as never, 'test-key');
    await gen('a prompt');
    const opts = call.mock.calls[0][5] as { timeoutMs?: unknown; requestedModelId?: unknown };
    expect(typeof opts.timeoutMs).toBe('number');
    expect(opts.timeoutMs as number).toBeGreaterThanOrEqual(10_000);
    expect(opts.requestedModelId).toBe('gemini-2.5-flash-lite');
    expect(BACKFILL_CALL_OPTIONS.timeoutMs).toBe(opts.timeoutMs);
  });

  it('charges a call that throws after the permit at its worst case, then rethrows', async () => {
    const m = new SpendMeter(3, price);
    const call = vi.fn().mockRejectedValue(new Error('timed out'));
    const gen = makeGenerate(m, () => undefined, call as never, 'test-key');
    const prompt = 'x'.repeat(900);
    await expect(gen(prompt)).rejects.toThrow('timed out');
    expect(m.spent).toBeCloseTo(m.worstCase(estimateInputTokens(prompt.length), MAX_OUT), 12);
    expect(m.spent).toBeGreaterThan(0);
    expect(m.callCount).toBe(1);
  });

  it('a call refused by the cap makes no provider call and charges nothing', async () => {
    const m = new SpendMeter(0.000001, price);
    const call = vi.fn();
    const gen = makeGenerate(m, () => undefined, call as never, 'test-key');
    await expect(gen('x'.repeat(900))).rejects.toThrow(/spend cap/);
    expect(call).not.toHaveBeenCalled();
    expect(m.spent).toBe(0);
  });

  it('refuses to start without a key (the key is never printed)', () => {
    expect(() => makeGenerate(new SpendMeter(3, price), () => undefined, vi.fn() as never, undefined)).toThrow(/GEMINI_API_KEY/);
  });
});
