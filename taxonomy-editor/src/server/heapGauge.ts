// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1715 part B: a heap gauge. Prod died at 13:47:30Z with "JavaScript heap out of memory" at 1527 of 1545 MB, and nothing
// warned before it: the only memory numbers were RSS on the admin /health and a flight-recorder context. This is the used-heap
// share of V8's old-space cap (v8 heap_size_limit, which --max-old-space-size moves), read on /health and checked on the
// event-loop monitor's 5 s tick, with a WARN once it crosses 80 %.
import v8 from 'v8';

export const HEAP_WARN_RATIO = 0.8;
/** Re-warn at most this often while the heap stays above the threshold, so a climb shows as a series without flooding. */
export const HEAP_WARN_REPEAT_MS = 60_000;

const MB = 1024 * 1024;

export interface HeapGauge {
  usedMb: number;
  limitMb: number;
  /** used_heap_size / heap_size_limit, 0..1, rounded to 3 places. */
  ratio: number;
}

export function readHeapGauge(stats: Pick<v8.HeapInfo, 'used_heap_size' | 'heap_size_limit'> = v8.getHeapStatistics()): HeapGauge {
  const ratio = stats.heap_size_limit > 0 ? stats.used_heap_size / stats.heap_size_limit : 0;
  return {
    usedMb: Math.round(stats.used_heap_size / MB),
    limitMb: Math.round(stats.heap_size_limit / MB),
    ratio: Math.round(ratio * 1000) / 1000,
  };
}

/** Pure: should this reading WARN? Yes at or above the threshold, and again only after HEAP_WARN_REPEAT_MS. */
export function shouldWarnHeap(g: HeapGauge, now: number, lastWarnAt: number | null): boolean {
  if (g.ratio < HEAP_WARN_RATIO) return false;
  return lastWarnAt === null || now - lastWarnAt >= HEAP_WARN_REPEAT_MS;
}

export function heapWarnMessage(g: HeapGauge): string {
  return `heap at ${(g.ratio * 100).toFixed(0)}% of the V8 cap (${g.usedMb} of ${g.limitMb} MB); an out-of-memory exit follows if it keeps growing`;
}

let lastWarnAt: number | null = null;

/** One monitor tick: read the gauge and, when due, return the WARN message (null otherwise). Keeps the repeat state. */
export function heapGaugeTick(now: number = Date.now(), g: HeapGauge = readHeapGauge()): { gauge: HeapGauge; warn: string | null } {
  if (!shouldWarnHeap(g, now, lastWarnAt)) {
    if (g.ratio < HEAP_WARN_RATIO) lastWarnAt = null; // back under: the next crossing warns at once
    return { gauge: g, warn: null };
  }
  lastWarnAt = now;
  return { gauge: g, warn: heapWarnMessage(g) };
}

/** Test isolation only. */
export function resetHeapGaugeForTest(): void { lastWarnAt = null; }
