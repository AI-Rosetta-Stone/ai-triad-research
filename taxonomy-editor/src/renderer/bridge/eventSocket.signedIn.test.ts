// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2659 (TL p/156#144): the idle close applies to EVERY viewer. A SIGNED-IN viewer's poll gate is off by default (pollGate.enabled false, t/4258), yet a hidden tab of theirs
// must still close its /ws/events socket after the grace and reopen it when the tab is visible again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const rec = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: rec.record }) }));
vi.mock('../lib/clientConfig', () => ({
  getClientConfig: () => ({ pollGate: { enabled: false } }), // the default: the poll gate is OFF for a signed-in viewer
  onClientConfigRefresh: () => () => undefined,
}));

const { createEventBus, socketGate, SOCKET_IDLE_GRACE_MS } = await import('./eventSocket');
const { isPollAllowed, __resetPollGateForTests } = await import('../lib/pollGate');

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0; closed = false;
  onopen: ((ev: Event) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  constructor() { FakeSocket.instances.push(this); }
  close() { this.closed = true; this.readyState = 3; this.onclose?.({} as CloseEvent); }
  open() { this.readyState = 1; this.onopen?.({} as Event); }
}

let vis: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
const hide = () => { vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };
const show = () => { vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); };
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };

beforeEach(() => { FakeSocket.instances = []; vi.useFakeTimers(); vis = 'visible'; __resetPollGateForTests(Date.now()); });
afterEach(() => vi.useRealTimers());

function signedInBus() {
  return createEventBus({ ensureSession: async () => true, remintSession: async () => true, open: () => new FakeSocket() as never, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (t) => clearTimeout(t), OPEN: 1, CONNECTING: 0, gate: socketGate });
}

describe('a signed-in viewer (poll gate off) and the event socket (t/2659)', () => {
  it('the poll gate really is off here: it would call a hidden tab allowed', () => {
    hide();
    expect(isPollAllowed()).toBe(true);
    expect(socketGate.allowed()).toBe(false);               // the socket gate does not depend on it
  });

  it('a hidden tab closes its socket after the grace and reopens once when visible again', async () => {
    const bus = signedInBus();
    bus.addEventListener('reload-taxonomy', () => {}); await flush();
    FakeSocket.instances[0].open();
    hide();
    await vi.advanceTimersByTimeAsync(SOCKET_IDLE_GRACE_MS - 1000);
    expect(FakeSocket.instances[0].closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSocket.instances[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);           // no reconnect while hidden
    show(); await flush();
    expect(FakeSocket.instances).toHaveLength(1);           // visible but no input for the idle window yet: the same rule every poller follows (pollGate)
    window.dispatchEvent(new Event('pointerdown')); await flush();
    expect(FakeSocket.instances).toHaveLength(2);           // the first input reopens it: one reopen
  });

  it('a visible tab with no input for the idle window also closes its socket, and input reopens it', async () => {
    const bus = signedInBus();
    bus.addEventListener('reload-taxonomy', () => {}); await flush();
    FakeSocket.instances[0].open();
    await vi.advanceTimersByTimeAsync(10 * 60_000 + SOCKET_IDLE_GRACE_MS + 5000); // idle window (10 min) + grace
    expect(FakeSocket.instances[0].closed).toBe(true);
    window.dispatchEvent(new Event('pointerdown')); await flush();
    expect(FakeSocket.instances).toHaveLength(2);
  });
});
