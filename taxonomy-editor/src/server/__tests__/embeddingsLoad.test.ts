// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2904 — embedding-load instrumentation. Unit tests for the in-flight counter
// and the load snapshot. The counter is the same one the t/2905 concurrency cap
// will read, so its increment/decrement/floor invariants are load-bearing.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
  beginEmbeddingCompute,
  endEmbeddingCompute,
  inFlightEmbeddingComputes,
  embeddingLoadSnapshot,
  embeddingLoadShedMode,
  evaluateEmbeddingLoadShed,
  decideLoadShed,
  readRecentLoopDelayMaxMs,
  createStallWindow,
  SHED_WINDOW_SAMPLE_MS,
  isEmbeddingModelWarm,
  markEmbeddingModelWarm,
  resetEmbeddingModelWarm,
} from '../embeddingsLoad.js';

describe('embeddingsLoad (t/2904)', () => {
  it('in-flight counter increments and decrements relative to its base', () => {
    const base = inFlightEmbeddingComputes();
    beginEmbeddingCompute();
    beginEmbeddingCompute();
    expect(inFlightEmbeddingComputes()).toBe(base + 2);
    endEmbeddingCompute();
    expect(inFlightEmbeddingComputes()).toBe(base + 1);
    endEmbeddingCompute();
    expect(inFlightEmbeddingComputes()).toBe(base);
  });

  it('endEmbeddingCompute never drops the counter below zero', () => {
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
    endEmbeddingCompute();
    endEmbeddingCompute();
    expect(inFlightEmbeddingComputes()).toBe(0);
  });

  it('snapshot returns a finite, non-negative number for every field', () => {
    const snap = embeddingLoadSnapshot();
    for (const [key, value] of Object.entries(snap)) {
      expect(Number.isFinite(value), `${key} must be finite`).toBe(true);
      expect(value, `${key} must be >= 0`).toBeGreaterThanOrEqual(0);
    }
    // heap_size_limit is always a positive V8 constant.
    expect(snap.heap_limit_mb).toBeGreaterThan(0);
  });

  it('snapshot reflects the current in-flight count', () => {
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
    beginEmbeddingCompute();
    try {
      expect(embeddingLoadSnapshot().in_flight_embedding_computes).toBe(1);
    } finally {
      endEmbeddingCompute();
    }
  });
});

describe('embeddingsLoad load-shed (t/2905)', () => {
  const ENV_KEYS = ['EMBEDDINGS_LOAD_SHED_MODE', 'EMBEDDINGS_MAX_CONCURRENT', 'EMBEDDINGS_LOOP_SHED_MS', 'EMBEDDINGS_RETRY_AFTER_MS'];

  afterEach(() => {
    for (const k of ENV_KEYS) delete process.env[k];
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
  });

  it('t/3078 Gate Promotion: mode defaults to block (kill switch: set to warn)', () => {
    expect(embeddingLoadShedMode()).toBe('block');
  });

  it('t/3078 kill switch: EMBEDDINGS_LOAD_SHED_MODE=warn reverts default block→warn instantly', () => {
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'warn';
    expect(embeddingLoadShedMode()).toBe('warn');
  });

  it('mode reads EMBEDDINGS_LOAD_SHED_MODE (warn|off|block, case-insensitive), else block', () => {
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'warn';     expect(embeddingLoadShedMode()).toBe('warn');
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'block';    expect(embeddingLoadShedMode()).toBe('block');
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'OFF';      expect(embeddingLoadShedMode()).toBe('off');
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'nonsense'; expect(embeddingLoadShedMode()).toBe('block');
  });

  it('BLOCK arm: at the concurrency cap → shed, mode=block, reason=concurrency', () => {
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'block';
    process.env.EMBEDDINGS_MAX_CONCURRENT = '2';
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
    beginEmbeddingCompute();
    beginEmbeddingCompute(); // in-flight = 2 = cap
    const d = evaluateEmbeddingLoadShed();
    expect(d.shed).toBe(true);
    expect(d.mode).toBe('block');
    expect(d.reason).toBe('concurrency');
    expect(d.retryAfterMs).toBeGreaterThan(0);
  });

  it('t/3078 both-arms A — default (no env var): shed → mode=block (gate promoted)', () => {
    // mode defaults to block; in-flight at cap → 503 path
    process.env.EMBEDDINGS_MAX_CONCURRENT = '2';
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
    beginEmbeddingCompute();
    beginEmbeddingCompute();
    const d = evaluateEmbeddingLoadShed();
    expect(d.shed).toBe(true);
    expect(d.mode).toBe('block');
  });

  it('t/3078 both-arms B — kill switch (LOAD_SHED_MODE=warn): shed → mode=warn, proceeds', () => {
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'warn';
    process.env.EMBEDDINGS_MAX_CONCURRENT = '2';
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
    beginEmbeddingCompute();
    beginEmbeddingCompute();
    const d = evaluateEmbeddingLoadShed();
    expect(d.shed).toBe(true);
    expect(d.mode).toBe('warn');
  });

  it('PASS arm: under the cap (loop signal disabled) → no shed, no reason', () => {
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'block';
    process.env.EMBEDDINGS_MAX_CONCURRENT = '3';
    process.env.EMBEDDINGS_LOOP_SHED_MS = '100000'; // rule out an incidental loop-delay trip
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
    beginEmbeddingCompute(); // in-flight = 1 < cap 3
    const d = evaluateEmbeddingLoadShed();
    expect(d.shed).toBe(false);
    expect(d.reason).toBeUndefined();
  });

  it('OFF mode never sheds even over the cap', () => {
    process.env.EMBEDDINGS_LOAD_SHED_MODE = 'off';
    process.env.EMBEDDINGS_MAX_CONCURRENT = '1';
    while (inFlightEmbeddingComputes() > 0) endEmbeddingCompute();
    beginEmbeddingCompute();
    beginEmbeddingCompute(); // in-flight = 2 > cap 1
    expect(evaluateEmbeddingLoadShed().shed).toBe(false);
  });
});

// t/2914 item 1 — the `event_loop_delay` shed branch is unreachable through
// evaluateEmbeddingLoadShed() in a test env (real loop delay ≈ 0). decideLoadShed
// takes the already-read signals, so that branch is exercised deterministically.
describe('decideLoadShed — deterministic shed logic (t/2914 item 1)', () => {
  const base = { cap: 2, loopShedMs: 250, retryAfterMs: 2000 };

  it('event_loop_delay branch: recent-window max over threshold → shed, reason=event_loop_delay', () => {
    const d = decideLoadShed({ ...base, mode: 'block', inFlight: 0, loopMaxMs: 300 });
    expect(d.shed).toBe(true);
    expect(d.reason).toBe('event_loop_delay');
    expect(d.event_loop_delay_max_ms).toBe(300);
  });

  it('event_loop_delay branch fires in warn mode too (shed=true, mode=warn)', () => {
    const d = decideLoadShed({ ...base, mode: 'warn', inFlight: 0, loopMaxMs: 251 });
    expect(d.shed).toBe(true);
    expect(d.mode).toBe('warn');
    expect(d.reason).toBe('event_loop_delay');
  });

  it('concurrency takes precedence over loop delay when both trip', () => {
    const d = decideLoadShed({ ...base, mode: 'block', inFlight: 5, loopMaxMs: 9999 });
    expect(d.shed).toBe(true);
    expect(d.reason).toBe('concurrency');
  });

  it('exactly at the loop-delay threshold does NOT shed (strict >)', () => {
    const d = decideLoadShed({ ...base, mode: 'block', inFlight: 0, loopMaxMs: 250 });
    expect(d.shed).toBe(false);
    expect(d.reason).toBeUndefined();
  });

  it('under both thresholds → no shed', () => {
    expect(decideLoadShed({ ...base, mode: 'block', inFlight: 1, loopMaxMs: 10 }).shed).toBe(false);
  });

  it('off mode never sheds even with a huge loop delay', () => {
    const d = decideLoadShed({ ...base, mode: 'off', inFlight: 99, loopMaxMs: 9999 });
    expect(d.shed).toBe(false);
    expect(d.reason).toBeUndefined();
  });

  it('rounds the reported max to 0.1 ms', () => {
    expect(decideLoadShed({ ...base, mode: 'warn', inFlight: 0, loopMaxMs: 12.345 }).event_loop_delay_max_ms).toBe(12.3);
  });
});

describe('readRecentLoopDelayMaxMs — recent-window signal (t/2914 item 1)', () => {
  it('returns a finite, non-negative number', () => {
    const v = readRecentLoopDelayMaxMs();
    expect(Number.isFinite(v)).toBe(true);
    expect(v).toBeGreaterThanOrEqual(0);
  });
});

// t/2985: the look-back is a fixed time, whatever the gap between requests. The histogram is a stand-in that holds the largest stall since its last reset; time is vitest's.
describe('createStallWindow — a fixed look-back (t/2985)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const fake = () => {
    const hist = { max: 0, reset() { this.max = 0; } };
    return { hist, stall: (ms: number) => { hist.max = Math.max(hist.max, ms * 1e6); } };
  };
  const shed = (recent: () => number) => decideLoadShed({ mode: 'block', inFlight: 0, loopMaxMs: recent(), cap: 4, loopShedMs: 250, retryAfterMs: 2000 }).shed;

  it('a stall refusal asks for a retry after the window has passed; a concurrency refusal keeps the configured wait', () => {
    const input = { mode: 'block' as const, cap: 4, loopShedMs: 250, retryAfterMs: 2000 };
    const stalled = decideLoadShed({ ...input, inFlight: 0, loopMaxMs: 331 });
    expect(stalled.retryAfterMs).toBeGreaterThan(2 * SHED_WINDOW_SAMPLE_MS);
    expect(stalled.retryAfterMs).toBeLessThanOrEqual(30_000); // the client's cap
    expect(decideLoadShed({ ...input, inFlight: 4, loopMaxMs: 0 }).retryAfterMs).toBe(2000);
    expect(decideLoadShed({ ...input, inFlight: 0, loopMaxMs: 331, retryAfterMs: 20_000 }).retryAfterMs).toBe(20_000);
    const { hist, stall } = fake();
    const recent = createStallWindow(hist);
    stall(331);
    vi.advanceTimersByTime(stalled.retryAfterMs);
    expect(shed(recent)).toBe(false);
  });
  it('a stall 3 s ago sheds; one 11 s ago does not', () => {
    const { hist, stall } = fake();
    const recent = createStallWindow(hist);
    stall(331);
    vi.advanceTimersByTime(3_000);
    expect(shed(recent)).toBe(true);
    vi.advanceTimersByTime(8_000);
    expect(shed(recent)).toBe(false);
  });
  it('a stall just before a sample closes is still seen after it', () => {
    const { hist, stall } = fake();
    const recent = createStallWindow(hist);
    vi.advanceTimersByTime(SHED_WINDOW_SAMPLE_MS - 1);
    stall(300);
    vi.advanceTimersByTime(3_000);
    expect(shed(recent)).toBe(true);
  });
  it('two requests in the same freeze both shed: reading resets nothing', () => {
    const { hist, stall } = fake();
    const recent = createStallWindow(hist);
    stall(400);
    expect(shed(recent)).toBe(true);
    expect(shed(recent)).toBe(true);
  });
  it('a loop frozen for longer than the sample interval still sheds on the first request after it', () => {
    const { hist, stall } = fake();
    const recent = createStallWindow(hist);
    stall(12_000); // the timer could not run during the freeze: it fires once, late, after the stall is recorded
    vi.advanceTimersByTime(SHED_WINDOW_SAMPLE_MS);
    expect(shed(recent)).toBe(true);
  });
  it('an empty histogram reads 0, not NaN', () => {
    expect(createStallWindow({ max: NaN, reset: () => undefined })()).toBe(0);
  });
});

// t/3046 — model-warm flag drives the async-vs-keep-warm architecture decision.
// If the flag is silently wrong, the wrong architecture gets chosen.
describe('embeddingModelWarm flag (t/3046)', () => {
  beforeEach(() => { resetEmbeddingModelWarm(); });

  it('starts cold before any compute', () => {
    // model_cold_start = !isEmbeddingModelWarm() = true for the first request
    expect(isEmbeddingModelWarm()).toBe(false);
  });

  it('first mark → warm; second compute sees model_cold_start: false', () => {
    expect(isEmbeddingModelWarm()).toBe(false); // first compute: model_cold_start = true
    markEmbeddingModelWarm();
    expect(isEmbeddingModelWarm()).toBe(true);  // subsequent: model_cold_start = false
  });

  it('reset restores cold state (test isolation)', () => {
    markEmbeddingModelWarm();
    resetEmbeddingModelWarm();
    expect(isEmbeddingModelWarm()).toBe(false);
  });
});
