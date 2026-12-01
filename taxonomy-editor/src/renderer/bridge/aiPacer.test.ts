// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/972: the pacer holds a Quick Take (about 100 calls) under the per-user RPM instead of bursting into 429s.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AiPacer, MAX_IN_FLIGHT, START_PER_MIN, WINDOW_MS, rateLimitOf } from './aiPacer';

const err429 = (over: Record<string, unknown> = {}) => Object.assign(new Error('rate limited'), { httpStatus: 429, ...over });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => { vi.useRealTimers(); });

/** Runs n calls that each take `holdMs`; returns every call's start time. */
async function runCalls(p: AiPacer, n: number, holdMs: number, totalMs: number): Promise<{ starts: number[]; maxInFlight: number }> {
  const starts: number[] = [];
  let inFlight = 0; let maxInFlight = 0;
  const all = Array.from({ length: n }, () => p.run(async () => {
    starts.push(Date.now());
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(r => setTimeout(r, holdMs));
    inFlight--;
  }));
  await vi.advanceTimersByTimeAsync(totalMs);
  await Promise.all(all);
  return { starts, maxInFlight };
}

/** The most calls that started inside any rolling 60 s window. */
function peakPerWindow(starts: number[]): number {
  let peak = 0;
  for (const s of starts) peak = Math.max(peak, starts.filter(t => t >= s && t < s + WINDOW_MS).length);
  return peak;
}

describe('AiPacer concurrency', () => {
  it(`never has more than ${MAX_IN_FLIGHT} calls in flight`, async () => {
    const p = new AiPacer();
    p.noteLimit(600); // rate is not the constraint here
    const { maxInFlight } = await runCalls(p, 20, 1_000, 60_000);
    expect(maxInFlight).toBe(MAX_IN_FLIGHT);
  });
});

describe('AiPacer rate', () => {
  it(`starts at ${START_PER_MIN} a minute until a limit is known`, async () => {
    const p = new AiPacer();
    expect(p.allowedPerWindow).toBe(START_PER_MIN);
    const { starts } = await runCalls(p, START_PER_MIN + 5, 10, 3 * WINDOW_MS);
    expect(starts.filter(t => t < WINDOW_MS).length).toBe(START_PER_MIN);
    expect(peakPerWindow(starts)).toBeLessThanOrEqual(START_PER_MIN);
  });

  it('at a per-process limit of 15 (prod) it paces at 12 a minute and a 100-call run never exceeds the limit', async () => {
    const p = new AiPacer();
    p.noteLimit(15);
    expect(p.allowedPerWindow).toBe(12);
    const { starts } = await runCalls(p, 100, 500, 10 * WINDOW_MS);
    expect(starts.length).toBe(100);
    expect(peakPerWindow(starts)).toBeLessThanOrEqual(12);
    expect(peakPerWindow(starts)).toBeGreaterThan(9); // it uses the allowance, it is not just slow
  });

  it('at a per-process limit of 6 (staging) it paces at 4 a minute, under the limit', async () => {
    const p = new AiPacer();
    p.noteLimit(6);
    expect(p.allowedPerWindow).toBe(4);
    const { starts } = await runCalls(p, 20, 500, 10 * WINDOW_MS);
    expect(starts.length).toBe(20);
    expect(peakPerWindow(starts)).toBeLessThanOrEqual(4);
  });

  it('reads the per-process share from the response headers: fleet limit / replicas', () => {
    const h = (limit?: string, replicas?: string) => ({ get: (n: string) => (n === 'X-AI-Rpm-Limit' ? limit ?? null : n === 'X-AI-Rpm-Replicas' ? replicas ?? null : null) });
    const prod = new AiPacer(); prod.noteHeaders(h('30', '2'));  // 15 per process
    expect(prod.allowedPerWindow).toBe(12);
    const staging = new AiPacer(); staging.noteHeaders(h('12', '2')); // 6 per process
    expect(staging.allowedPerWindow).toBe(4);
    const noReplicas = new AiPacer(); noReplicas.noteHeaders(h('30'));
    expect(noReplicas.allowedPerWindow).toBe(24);
    const none = new AiPacer(); none.noteHeaders(h());              // admin (exempt) or an older build
    expect(none.allowedPerWindow).toBe(START_PER_MIN);
    const junk = new AiPacer(); junk.noteHeaders(h('abc', '2'));
    expect(junk.allowedPerWindow).toBe(START_PER_MIN);
  });

  it('headers win over the start rate, and a later 429 body limit updates it', async () => {
    const p = new AiPacer();
    p.noteHeaders({ get: (n: string) => (n === 'X-AI-Rpm-Limit' ? '30' : n === 'X-AI-Rpm-Replicas' ? '2' : null) });
    let n = 0;
    await p.run(async () => { if (++n === 1) throw err429({ limit: 6, retryAfterS: 0 }); return 'ok'; });
    expect(p.allowedPerWindow).toBe(4);
  });

  it('ignores a nonsense limit', () => {
    const p = new AiPacer();
    p.noteLimit(0); p.noteLimit(NaN); p.noteLimit(-5);
    expect(p.allowedPerWindow).toBe(START_PER_MIN);
  });
});

describe('AiPacer 429 handling', () => {
  it('learns the limit from a 429 and honours a 34 s retry-after before retrying the call', async () => {
    const p = new AiPacer();
    let calls = 0; const startedAt: number[] = [];
    const result = p.run(async () => {
      startedAt.push(Date.now());
      if (++calls === 1) throw err429({ limit: 30, retryAfterS: 34 });
      return 'ok';
    });
    await vi.advanceTimersByTimeAsync(33_000);
    expect(calls).toBe(1); // still waiting out the server's 34 s
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toBe('ok');
    expect(calls).toBe(2);
    expect(startedAt[1] - startedAt[0]).toBeGreaterThanOrEqual(34_000);
    expect(p.allowedPerWindow).toBe(24);
  });

  it('a 429 pauses calls that start after it, not only the refused one', async () => {
    const p = new AiPacer();
    p.noteLimit(30);
    let n = 0; const times: number[] = [];
    const a = p.run(async () => { if (++n === 1) { await new Promise(r => setTimeout(r, 100)); throw err429({ retryAfterS: 20 }); } return 'a'; });
    await vi.advanceTimersByTimeAsync(500); // a has been refused; the pause is on
    const b = p.run(async () => { times.push(Date.now()); return 'b'; });
    await vi.advanceTimersByTimeAsync(25_000);
    await Promise.all([a, b]);
    expect(times[0]).toBeGreaterThanOrEqual(20_000);
  });

  it('a retry-after beyond the cap is shown, not waited out', async () => {
    const p = new AiPacer();
    const fn = vi.fn().mockRejectedValue(err429({ limit: 30, retryAfterS: 120 }));
    await expect(p.run(fn)).rejects.toThrow('rate limited');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after the retry budget', async () => {
    const p = new AiPacer();
    const fn = vi.fn().mockRejectedValue(err429({ retryAfterS: 1 }));
    const r = p.run(fn).catch(e => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await r).message).toBe('rate limited');
    expect(fn).toHaveBeenCalledTimes(3); // the call plus MAX_RETRIES
  });

  it('rethrows any other failure without retrying', async () => {
    const p = new AiPacer();
    const fn = vi.fn().mockRejectedValue(Object.assign(new Error('boom'), { httpStatus: 500 }));
    await expect(p.run(fn)).rejects.toThrow('boom');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a cancelled call stops waiting', async () => {
    const p = new AiPacer();
    p.noteRetryAfter(30_000);
    const ac = new AbortController();
    const r = p.run(async () => 'never', ac.signal).catch(e => e);
    await vi.advanceTimersByTimeAsync(1_000);
    ac.abort();
    await vi.advanceTimersByTimeAsync(10);
    expect((await r).name).toBe('AbortError');
  });
});

describe('rateLimitOf', () => {
  it('reads limit and retry-after from a 429 only', () => {
    expect(rateLimitOf(err429({ limit: 12, retryAfterS: 34 }))).toEqual({ limit: 12, retryAfterS: 34 });
    expect(rateLimitOf(Object.assign(new Error('x'), { httpStatus: 500, limit: 12 }))).toBeNull();
    expect(rateLimitOf('nope')).toBeNull();
  });
});

// Quality (#5792): the wiring, not just the pacer. pacedAi, noteAiRpmHeaders and the web-bridge call sites are pinned here
// and in webBridgeAiPacing*.test.ts.
import { pacedAi, noteAiRpmHeaders, aiPacer } from './aiPacer';

describe('pacedAi (t/972)', () => {
  beforeEach(() => aiPacer.reset());

  it('paces an anonymous visitor: the 11th call in a minute waits for the window', async () => {
    const fn = vi.fn(async () => 'ok');
    const calls = Array.from({ length: START_PER_MIN + 1 }, () => pacedAi(async () => true, fn));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fn).toHaveBeenCalledTimes(START_PER_MIN); // the 11th is held
    await vi.advanceTimersByTimeAsync(WINDOW_MS);
    await Promise.all(calls);
    expect(fn).toHaveBeenCalledTimes(START_PER_MIN + 1);
  });

  it('does not pace a signed-in session: all calls go straight through', async () => {
    const fn = vi.fn(async () => 'ok');
    const calls = Array.from({ length: START_PER_MIN + 5 }, () => pacedAi(async () => false, fn));
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(calls);
    expect(fn).toHaveBeenCalledTimes(START_PER_MIN + 5);
  });

  it('returns the call\'s result and rethrows its failure', async () => {
    await expect(pacedAi(async () => true, async () => 7)).resolves.toBe(7);
    await expect(pacedAi(async () => true, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  });
});

describe('noteAiRpmHeaders (t/972)', () => {
  beforeEach(() => aiPacer.reset());
  const h = { get: (n: string) => (n === 'X-AI-Rpm-Limit' ? '30' : n === 'X-AI-Rpm-Replicas' ? '2' : null) };

  it('sets the per-process share from a generate response: 30 / 2 = 15, so 12 a minute', () => {
    noteAiRpmHeaders('/api/ai/generate', h);
    expect(aiPacer.allowedPerWindow).toBe(12);
  });

  it('ignores every other path', () => {
    noteAiRpmHeaders('/api/debates', h);
    noteAiRpmHeaders('/api/ai/generate/other', h);
    expect(aiPacer.allowedPerWindow).toBe(START_PER_MIN);
  });
});
