// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1715 part B: name the request behind a heap burst. The 2026-12-09 OOM was ONE request (in flight about 22 s, never finished),
// and the only request log line is written when a response finishes, so the culprit left no trace. This keeps a registry of
// requests in flight (method, path without query, start time, heap at start); the heap WARN logs its oldest entries, and a request
// that ran past SLOW_REQUEST_MS logs its heap delta when it finishes. Paths only: no query, no user id, no body.

const MB = 1024 * 1024;

/** A request that ran this long logs its heap delta when it finishes. */
export const SLOW_REQUEST_MS = 5000;

interface Entry { method: string; path: string; startedAt: number; heapAtStartMb: number }
const inflight = new Map<string, Entry>();

export interface InflightInfo { method: string; path: string; ageMs: number; heapAtStartMb: number }

export function trackRequest(id: string, method: string, path: string, heapUsedBytes: number, now: number = Date.now()): void {
  inflight.set(id, { method, path, startedAt: now, heapAtStartMb: Math.round(heapUsedBytes / MB) });
}

/** Idempotent: 'finish' and 'close' may both fire. Returns the entry that was removed, or null. */
export function endRequest(id: string): { path: string; startedAt: number; heapAtStartMb: number } | null {
  const e = inflight.get(id);
  if (!e) return null;
  inflight.delete(id);
  return e;
}

/** The `limit` oldest requests still in flight, oldest first. */
export function inflightSnapshot(limit = 10, now: number = Date.now()): InflightInfo[] {
  return [...inflight.values()]
    .sort((a, b) => a.startedAt - b.startedAt)
    .slice(0, limit)
    .map((e) => ({ method: e.method, path: e.path, ageMs: now - e.startedAt, heapAtStartMb: e.heapAtStartMb }));
}

/** Pure: the heap delta of a finished request, or null when it was not slow enough to be worth a line. */
export function slowRequestHeap(durationMs: number, heapAtStartMb: number, heapAtEndBytes: number): { heapAtStartMb: number; heapAtEndMb: number; deltaMb: number } | null {
  if (durationMs < SLOW_REQUEST_MS) return null;
  const heapAtEndMb = Math.round(heapAtEndBytes / MB);
  return { heapAtStartMb, heapAtEndMb, deltaMb: heapAtEndMb - heapAtStartMb };
}

export function inflightCount(): number { return inflight.size; }

/** Test isolation only. */
export function resetInflightForTest(): void { inflight.clear(); }
