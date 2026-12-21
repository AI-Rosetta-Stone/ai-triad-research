// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2659: the live-events socket is closed for a tab the poll gate calls hidden or idle past the grace, makes no reconnect while quiet, and reopens ONCE when the tab is active again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const rec = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: rec.record }) }));

import { createEventBus, SOCKET_IDLE_GRACE_MS, type EventSocketLike } from './eventSocket';

class FakeSocket implements EventSocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  onopen: ((ev: Event) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  closed = false;
  constructor() { FakeSocket.instances.push(this); }
  close() { this.closed = true; this.readyState = 3; this.onclose?.({} as CloseEvent); }
  open() { this.readyState = 1; this.onopen?.({} as Event); }
  /** The server or network drops it (not our close). */
  drop() { this.readyState = 3; this.onclose?.({} as CloseEvent); }
}

function makeGate(initial = true) {
  let allowed = initial;
  const listeners = new Set<(a: boolean) => void>();
  return {
    gate: { allowed: () => allowed, onChange: (l: (a: boolean) => void) => { listeners.add(l); return () => listeners.delete(l); } },
    set(next: boolean) { allowed = next; for (const l of [...listeners]) l(next); },
  };
}

function makeBus(g: ReturnType<typeof makeGate>) {
  const bus = createEventBus({
    ensureSession: async () => true, remintSession: async () => true, open: () => new FakeSocket(),
    setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (t) => clearTimeout(t), OPEN: 1, CONNECTING: 0, gate: g.gate,
  });
  return bus;
}
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };
const openFirst = async (bus: ReturnType<typeof makeBus>) => { bus.addEventListener('reload-taxonomy', () => {}); await flush(); FakeSocket.instances[0].open(); };

beforeEach(() => { FakeSocket.instances = []; rec.record.mockClear(); vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

describe('the event socket in a quiet tab (t/2659)', () => {
  it('stays open for a tab that is hidden for less than the grace', async () => {
    const g = makeGate(); const bus = makeBus(g); await openFirst(bus);
    g.set(false);
    await vi.advanceTimersByTimeAsync(SOCKET_IDLE_GRACE_MS - 1000);
    expect(FakeSocket.instances[0].closed).toBe(false);
    g.set(true);                                             // back before the grace: nothing closes, nothing reopens
    await vi.advanceTimersByTimeAsync(SOCKET_IDLE_GRACE_MS * 2);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0].closed).toBe(false);
  });

  it('closes after the grace and makes no reconnect while the tab stays quiet', async () => {
    const g = makeGate(); const bus = makeBus(g); await openFirst(bus);
    g.set(false);
    await vi.advanceTimersByTimeAsync(SOCKET_IDLE_GRACE_MS + 1);
    expect(FakeSocket.instances[0].closed).toBe(true);
    expect(bus.suspended()).toBe(true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);          // an hour-scale quiet: no backoff timer may reopen it
    expect(FakeSocket.instances).toHaveLength(1);
    bus.ensureEventSocket(); await flush();                  // even an explicit ensure (a new listener) does not reopen it while quiet
    bus.addEventListener('focus-node', () => {}); await flush();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('reopens exactly once when the tab is active again, with a fresh backoff', async () => {
    const g = makeGate(); const bus = makeBus(g); await openFirst(bus);
    g.set(false);
    await vi.advanceTimersByTimeAsync(SOCKET_IDLE_GRACE_MS + 1);
    g.set(true); await flush();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(bus.suspended()).toBe(false);
    FakeSocket.instances[1].open();
    g.set(true); g.set(true); await flush();                 // repeated visible events do not open more sockets
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a pending reconnect backoff does not outlive the suspension', async () => {
    const g = makeGate(); const bus = makeBus(g); await openFirst(bus);
    FakeSocket.instances[0].drop();                          // a drop: a 2 s reconnect timer is now pending
    g.set(false);
    await vi.advanceTimersByTimeAsync(SOCKET_IDLE_GRACE_MS + 1);
    expect(bus.suspended()).toBe(true);
    const before = FakeSocket.instances.length;             // it may have retried inside the grace; from here on it must not
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(FakeSocket.instances).toHaveLength(before);
    expect(FakeSocket.instances.every((s) => s.readyState === 3)).toBe(true); // nothing is left open or connecting
  });

  it('a tab that starts quiet opens its socket at the first listener and closes it after the grace', async () => {
    const g = makeGate(false); const bus = makeBus(g);
    bus.addEventListener('reload-taxonomy', () => {}); await flush();
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.instances[0].open();
    await vi.advanceTimersByTimeAsync(SOCKET_IDLE_GRACE_MS + 1);
    expect(FakeSocket.instances[0].closed).toBe(true);
  });

  it('without a gate nothing changes: the socket stays open however long the page runs', async () => {
    const bus = createEventBus({ ensureSession: async () => true, remintSession: async () => true, open: () => new FakeSocket(), setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (t) => clearTimeout(t), OPEN: 1, CONNECTING: 0 });
    bus.addEventListener('x', () => {}); await flush(); FakeSocket.instances[0].open();
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    expect(FakeSocket.instances[0].closed).toBe(false);
  });
});
