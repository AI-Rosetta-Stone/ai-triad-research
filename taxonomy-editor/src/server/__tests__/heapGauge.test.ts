// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1715 part B: the heap gauge (used heap / V8 cap) and its 80 % WARN with a 60 s repeat.
import { describe, it, expect, beforeEach } from 'vitest';
import { readHeapGauge, shouldWarnHeap, heapGaugeTick, heapWarnMessage, resetHeapGaugeForTest, HEAP_WARN_RATIO, HEAP_WARN_REPEAT_MS } from '../heapGauge.js';

const MB = 1024 * 1024;
const g = (usedMb: number, limitMb = 1000) => readHeapGauge({ used_heap_size: usedMb * MB, heap_size_limit: limitMb * MB });

beforeEach(() => resetHeapGaugeForTest());

describe('readHeapGauge', () => {
  it('reports used and limit in MB and the used share of the limit', () => {
    expect(g(1527, 1545)).toEqual({ usedMb: 1527, limitMb: 1545, ratio: 0.988 });
    expect(g(250, 1000)).toEqual({ usedMb: 250, limitMb: 1000, ratio: 0.25 });
  });
  it('a zero limit gives ratio 0, never NaN or Infinity', () => {
    expect(readHeapGauge({ used_heap_size: 5 * MB, heap_size_limit: 0 }).ratio).toBe(0);
  });
  it('the live reading is sane: 0 < ratio < 1 and a positive limit', () => {
    const live = readHeapGauge();
    expect(live.limitMb).toBeGreaterThan(0);
    expect(live.ratio).toBeGreaterThan(0);
    expect(live.ratio).toBeLessThan(1);
  });
});

describe('shouldWarnHeap', () => {
  it('threshold is 80 %: 79.9 % is quiet, 80 % warns', () => {
    expect(HEAP_WARN_RATIO).toBe(0.8);
    expect(shouldWarnHeap(g(799), 0, null)).toBe(false);
    expect(shouldWarnHeap(g(800), 0, null)).toBe(true);
  });
  it('repeats only after the repeat interval', () => {
    expect(shouldWarnHeap(g(900), 1000 + HEAP_WARN_REPEAT_MS - 1, 1000)).toBe(false);
    expect(shouldWarnHeap(g(900), 1000 + HEAP_WARN_REPEAT_MS, 1000)).toBe(true);
  });
});

describe('heapGaugeTick', () => {
  it('warns on the first crossing, stays quiet inside the interval, repeats after it', () => {
    expect(heapGaugeTick(0, g(850)).warn).toBe(heapWarnMessage(g(850)));
    expect(heapGaugeTick(5000, g(860)).warn).toBeNull();
    expect(heapGaugeTick(HEAP_WARN_REPEAT_MS, g(870))?.warn).toContain('87%');
  });
  it('dropping under the threshold re-arms: the next crossing warns at once', () => {
    expect(heapGaugeTick(0, g(850)).warn).not.toBeNull();
    expect(heapGaugeTick(1000, g(400)).warn).toBeNull();
    expect(heapGaugeTick(2000, g(850)).warn).not.toBeNull();
  });
  it('the message names the percentage and the MB', () => {
    expect(heapWarnMessage(g(1527, 1545))).toContain('99% of the V8 cap (1527 of 1545 MB)');
  });
});
