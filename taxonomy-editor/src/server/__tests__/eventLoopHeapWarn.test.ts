// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1715: the heap WARN on the event-loop monitor's tick names the requests still in flight (the headline of the heap work: the OOM
// request never finished, so no completion line named it), and a tick with no warning logs and records nothing for the heap.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  tick: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  record: vi.fn(),
}));

vi.mock('../heapGauge.js', () => ({ heapGaugeTick: () => h.tick() }));
vi.mock('../logger.js', () => ({ log: { server: { warn: h.warn, info: h.info } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));

import { startEventLoopMonitor, stopEventLoopMonitor } from '../eventLoopMonitor.js';
import { trackRequest, resetInflightForTest } from '../inflightRequests.js';

const GAUGE = { usedMb: 1300, limitMb: 1545, ratio: 0.842 };
const heapWarnCalls = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.filter((c) => (c[0] as { component?: string }).component === 'heap');

beforeEach(() => {
  vi.useFakeTimers();
  resetInflightForTest();
  h.tick.mockReset(); h.warn.mockReset(); h.info.mockReset(); h.record.mockReset();
});
afterEach(() => {
  stopEventLoopMonitor();
  vi.useRealTimers();
});

describe('event-loop tick heap WARN (t/1715)', () => {
  it('a due warning logs and records once, carrying the gauge and the oldest in-flight requests', () => {
    h.tick.mockReturnValue({ gauge: GAUGE, warn: 'heap at 84% of the V8 cap (1300 of 1545 MB)' });
    const now = Date.now();
    trackRequest('r2', 'POST', '/api/taxonomy/relevant-nodes', 600 * 1048576, now - 2000);
    trackRequest('r1', 'GET', '/api/edges', 500 * 1048576, now - 9000);
    startEventLoopMonitor(1000);
    vi.advanceTimersByTime(1000);

    const logged = heapWarnCalls(h.warn);
    expect(logged).toHaveLength(1);
    const [fields, message] = logged[0] as [Record<string, unknown>, string];
    expect(message).toBe('heap at 84% of the V8 cap (1300 of 1545 MB)');
    expect(fields).toMatchObject({ usedMb: 1300, limitMb: 1545, ratio: 0.842 });
    const inflight = fields.inflight as Array<{ method: string; path: string; heapAtStartMb: number }>;
    expect(inflight.map((e) => e.path)).toEqual(['/api/edges', '/api/taxonomy/relevant-nodes']); // oldest first
    expect(inflight[0]).toMatchObject({ method: 'GET', heapAtStartMb: 500 });

    expect(h.record).toHaveBeenCalledTimes(1);
    const rec = h.record.mock.calls[0][0] as { component: string; level: string; message: string; data: { usedMb: number; inflight: unknown[] } };
    expect(rec).toMatchObject({ type: 'system.error', component: 'heap', level: 'warn', message: 'heap at 84% of the V8 cap (1300 of 1545 MB)' });
    expect(rec.data.usedMb).toBe(1300);
    expect(rec.data.inflight).toHaveLength(2);
  });

  it('a tick with no warning writes no heap WARN and no heap record', () => {
    h.tick.mockReturnValue({ gauge: { usedMb: 200, limitMb: 1545, ratio: 0.129 }, warn: null });
    trackRequest('r1', 'GET', '/api/edges', 1048576);
    startEventLoopMonitor(1000);
    vi.advanceTimersByTime(3000);
    expect(h.tick).toHaveBeenCalledTimes(3);
    expect(heapWarnCalls(h.warn)).toHaveLength(0);
    expect(h.record.mock.calls.filter((c) => (c[0] as { component?: string }).component === 'heap')).toHaveLength(0);
  });
});
