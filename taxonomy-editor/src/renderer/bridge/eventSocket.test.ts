// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1652 (t/1650): the live-events socket connects only once a session exists; a handshake that never opened re-mints once and retries once,
// then stops quietly; a socket that opened and dropped keeps its backoff reconnect.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const rec = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: rec.record }) }));

import { createEventBus, type EventSocketLike } from './eventSocket';

/** The messages recorded so far, by level. */
const logged = (level: string) => rec.record.mock.calls.map((c) => c[0] as { level: string; message: string }).filter((e) => e.level === level).map((e) => e.message);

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
  failHandshake() { this.readyState = 3; this.onclose?.({} as CloseEvent); }
  message(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) } as MessageEvent); }
}

function makeBus(over: { ensureSession?: () => Promise<boolean>; remintSession?: () => Promise<boolean> } = {}) {
  const ensureSession = vi.fn(over.ensureSession ?? (async () => true));
  const remintSession = vi.fn(over.remintSession ?? (async () => true));
  const bus = createEventBus({ ensureSession, remintSession, open: () => new FakeSocket(), setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (t) => clearTimeout(t), OPEN: 1, CONNECTING: 0 });
  return { bus, ensureSession, remintSession };
}
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };

beforeEach(() => { FakeSocket.instances = []; rec.record.mockClear(); vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

describe('event socket session gate', () => {
  it('does not connect before the session exists, and connects once it does', async () => {
    let resolveSession!: (ok: boolean) => void;
    const { bus } = makeBus({ ensureSession: () => new Promise<boolean>((r) => { resolveSession = r; }) });
    bus.addEventListener('x', () => {});
    await flush();
    expect(FakeSocket.instances).toHaveLength(0);
    resolveSession(true);
    await flush();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('a second listener while the session check is in flight does not start a second check or socket', async () => {
    let resolveSession!: (ok: boolean) => void;
    const { bus, ensureSession } = makeBus({ ensureSession: () => new Promise<boolean>((r) => { resolveSession = r; }) });
    bus.addEventListener('a', () => {});
    bus.addEventListener('b', () => {});
    resolveSession(true);
    await flush();
    expect(ensureSession).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('no session (false) or a failing check: no socket, one WARN each, never an error, and a later listener tries again', async () => {
    const { bus, ensureSession } = makeBus({ ensureSession: async () => false });
    bus.addEventListener('x', () => {});
    await flush();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(logged('warn').some(m => m.includes('no session exists yet'))).toBe(true);
    bus.addEventListener('y', () => {});
    await flush();
    expect(ensureSession).toHaveBeenCalledTimes(2);

    const failing = makeBus({ ensureSession: async () => { throw new Error('boom'); } });
    failing.bus.addEventListener('x', () => {});
    await flush();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(logged('warn').some(m => m.includes('session check failed'))).toBe(true);
    expect(logged('error')).toHaveLength(0);
  });
});

describe('a handshake that never opened', () => {
  it('re-mints once, reconnects once, then stops quietly (no backoff storm)', async () => {
    const { bus, remintSession } = makeBus();
    bus.addEventListener('x', () => {});
    await flush();
    FakeSocket.instances[0].failHandshake();
    await flush();
    expect(remintSession).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1].failHandshake();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(remintSession).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(logged('warn').some(m => m.includes('live events are off'))).toBe(true);
    expect(logged('error')).toHaveLength(0);
  });

  it('a failed re-mint stops without a second socket', async () => {
    const { bus } = makeBus({ remintSession: async () => false });
    bus.addEventListener('x', () => {});
    await flush();
    FakeSocket.instances[0].failHandshake();
    await flush();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(logged('warn').some(m => m.includes('could not be re-minted'))).toBe(true);
  });

  it('a handshake timeout (still connecting after 10 s) counts as a pre-open failure', async () => {
    const { bus, remintSession } = makeBus();
    bus.addEventListener('x', () => {});
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logged('warn').some(m => m.includes('handshake timed out'))).toBe(true);
    expect(FakeSocket.instances[0].closed).toBe(true);
    await flush();
    expect(remintSession).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a socket that opens resets the allowance: a later pre-open failure may re-mint once again', async () => {
    const { bus, remintSession } = makeBus();
    bus.addEventListener('x', () => {});
    await flush();
    FakeSocket.instances[0].failHandshake();
    await flush();
    FakeSocket.instances[1].open(); // the re-mint worked
    FakeSocket.instances[1].onclose?.({} as CloseEvent); // later drop: backoff path, not a re-mint
    await vi.advanceTimersByTimeAsync(2_000);
    expect(remintSession).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(3);
    FakeSocket.instances[2].failHandshake(); // pre-open again after having opened once
    await flush();
    expect(remintSession).toHaveBeenCalledTimes(2);
  });
});

describe('a socket that opened', () => {
  it('delivers messages to listeners of that type, and not to others', async () => {
    const { bus } = makeBus();
    const a = vi.fn(); const b = vi.fn();
    bus.addEventListener('a', a); bus.addEventListener('b', b);
    await flush();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].message({ type: 'a', data: { n: 1 } });
    expect(a).toHaveBeenCalledWith({ n: 1 });
    expect(b).not.toHaveBeenCalled();
  });

  it('a drop after it opened reconnects after the 2 s backoff, through the session check again', async () => {
    const { bus, ensureSession, remintSession } = makeBus();
    bus.addEventListener('x', () => {});
    await flush();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].onclose?.({} as CloseEvent);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(ensureSession).toHaveBeenCalledTimes(2);
    expect(remintSession).not.toHaveBeenCalled();
  });

  it('removing a listener stops delivery to it', async () => {
    const { bus } = makeBus();
    const a = vi.fn();
    const off = bus.addEventListener('a', a);
    await flush();
    FakeSocket.instances[0].open();
    off();
    FakeSocket.instances[0].message({ type: 'a', data: 1 });
    expect(a).not.toHaveBeenCalled();
  });

  it('a session check that throws is logged and does not block a later listener from trying again', async () => {
    let calls = 0;
    const { bus, ensureSession } = makeBus({ ensureSession: async () => { calls++; if (calls === 1) throw new Error('boom'); return true; } });
    bus.addEventListener('a', () => {});
    await flush();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(logged('warn').some((m) => m.includes('the session check failed'))).toBe(true);
    bus.addEventListener('b', () => {});
    await flush();
    expect(ensureSession).toHaveBeenCalledTimes(2);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('a session check that says no session yet is logged and a later listener tries again', async () => {
    let calls = 0;
    const { bus, ensureSession } = makeBus({ ensureSession: async () => ++calls > 1 });
    bus.addEventListener('a', () => {});
    await flush();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(logged('warn').some((m) => m.includes('no session exists yet'))).toBe(true);
    bus.addEventListener('b', () => {});
    await flush();
    expect(ensureSession).toHaveBeenCalledTimes(2);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe('event socket topic drop (t/2177 S3-1, PA p/494#43)', () => {
  function topicBus(mine: string | null) {
    const bus = createEventBus({ ensureSession: async () => true, remintSession: async () => true, open: () => new FakeSocket(), setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (t) => clearTimeout(t), OPEN: 1, CONNECTING: 0, pageTopic: () => mine });
    const got: unknown[] = [];
    bus.addEventListener('taxonomy:updated', (d) => got.push(d));
    return { got };
  }
  async function connect(): Promise<FakeSocket> { await flush(); const s = FakeSocket.instances[0]; s.open(); return s; }

  it('delivers a message of this page\'s topic and one with no topic (tolerant until the server tags)', async () => {
    const { got } = topicBus('energy');
    const s = await connect();
    s.message({ type: 'taxonomy:updated', data: 1, topic: 'energy' });
    s.message({ type: 'taxonomy:updated', data: 2 });
    expect(got).toEqual([1, 2]);
  });

  it('drops a message of another topic, with one WARN per foreign topic', async () => {
    const { got } = topicBus('energy');
    const s = await connect();
    s.message({ type: 'taxonomy:updated', data: 1, topic: 'health' });
    s.message({ type: 'taxonomy:updated', data: 2, topic: 'health' });
    s.message({ type: 'taxonomy:updated', data: 3, topic: 'ai' });
    expect(got).toEqual([]);
    expect(logged('warn').filter((m) => m.startsWith('Dropped'))).toHaveLength(2);
  });

  it('delivers a site-wide message (topic "*") on any topic page (TaxonomyServer p/74#123)', async () => {
    const { got } = topicBus('energy');
    const s = await connect();
    s.message({ type: 'taxonomy:updated', data: 1, topic: '*' });
    expect(got).toEqual([1]);
    expect(logged('warn').filter((m) => m.startsWith('Dropped'))).toHaveLength(0);
  });

  it('on an unprefixed page (topic unknown to the client) nothing is dropped', async () => {
    const { got } = topicBus(null);
    const s = await connect();
    s.message({ type: 'taxonomy:updated', data: 1, topic: 'health' });
    expect(got).toEqual([1]);
  });
});
