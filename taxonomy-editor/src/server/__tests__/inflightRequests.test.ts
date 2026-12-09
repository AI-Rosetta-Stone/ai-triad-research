// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1715: the in-flight request table behind the heap WARN, and the slow-request heap delta.
import { describe, it, expect, beforeEach } from 'vitest';
import { trackRequest, endRequest, inflightSnapshot, slowRequestHeap, inflightCount, resetInflightForTest, SLOW_REQUEST_MS } from '../inflightRequests.js';

const MB = 1024 * 1024;
beforeEach(() => resetInflightForTest());

describe('in-flight table', () => {
  it('lists requests oldest first with their age and heap at start', () => {
    trackRequest('b', 'POST', '/api/taxonomy/relevant-nodes', 300 * MB, 2000);
    trackRequest('a', 'GET', '/api/edges', 250 * MB, 1000);
    trackRequest('c', 'PATCH', '/api/debates/x', 400 * MB, 3000);
    expect(inflightSnapshot(10, 5000)).toEqual([
      { method: 'GET', path: '/api/edges', ageMs: 4000, heapAtStartMb: 250 },
      { method: 'POST', path: '/api/taxonomy/relevant-nodes', ageMs: 3000, heapAtStartMb: 300 },
      { method: 'PATCH', path: '/api/debates/x', ageMs: 2000, heapAtStartMb: 400 },
    ]);
  });

  it('caps the snapshot at the limit, keeping the oldest', () => {
    for (let i = 0; i < 15; i++) trackRequest(`r${i}`, 'GET', `/p${i}`, MB, 1000 + i);
    const snap = inflightSnapshot(10, 5000);
    expect(snap).toHaveLength(10);
    expect(snap[0].path).toBe('/p0');
    expect(snap[9].path).toBe('/p9');
  });

  it('endRequest removes the entry once; a second call (finish then close) returns null', () => {
    trackRequest('a', 'GET', '/x', 10 * MB, 1000);
    expect(endRequest('a')).toMatchObject({ path: '/x', startedAt: 1000, heapAtStartMb: 10 });
    expect(endRequest('a')).toBeNull();
    expect(inflightCount()).toBe(0);
  });
});

describe('slowRequestHeap', () => {
  it('is null under the threshold and a delta at or above it', () => {
    expect(SLOW_REQUEST_MS).toBe(5000);
    expect(slowRequestHeap(4999, 100, 900 * MB)).toBeNull();
    expect(slowRequestHeap(5000, 100, 900 * MB)).toEqual({ heapAtStartMb: 100, heapAtEndMb: 900, deltaMb: 800 });
  });
  it('the delta can be negative (a GC ran during the request)', () => {
    expect(slowRequestHeap(9000, 500, 200 * MB)?.deltaMb).toBe(-300);
  });
});

describe('inflightSnapshot default limit (t/1715)', () => {
  it('with no limit argument it returns the 10 oldest of 12, oldest first (the heap WARN calls it that way)', () => {
    for (let i = 0; i < 12; i++) trackRequest(`r${i}`, 'GET', `/p${i}`, MB, 1000 + i);
    const snap = inflightSnapshot();
    expect(snap).toHaveLength(10);
    expect(snap.map((e) => e.path)).toEqual(Array.from({ length: 10 }, (_, i) => `/p${i}`));
  });
});
