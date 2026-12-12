// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1982 (t/1985): the analytics flush timer joins the poll gate; a hidden tab flushes once by beacon; only a SUCCESSFUL /api/auth/me marks the viewer anonymous.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./clientConfig', () => ({
  getClientConfig: () => ({ pollGate: { enabled: false }, analytics: { bufferRequeueLimit: 100 } }),
  onClientConfigRefresh: () => () => undefined,
}));
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { subscribe: () => () => undefined } }));

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisible = (v: boolean) => { visibility = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };

const fetchMock = vi.fn();
const beacon = vi.fn(() => true);

type Me = { ok: boolean; anonymous?: boolean; throws?: boolean };
function wireFetch(me: Me) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === '/api/user/profile') return { ok: true, json: async () => ({ isAnonymous: true }) };
    if (url === '/api/auth/me') {
      if (me.throws) throw new Error('network');
      return { ok: me.ok, json: async () => ({ user: 'anon-1', anonymous: me.anonymous }) };
    }
    return { ok: true, json: async () => ({}) };
  });
}
const eventPosts = () => fetchMock.mock.calls.filter(c => c[0] === '/api/analytics/event').length;

async function load(me: Me) {
  vi.resetModules();
  vi.stubEnv('VITE_TARGET', 'web');
  wireFetch(me);
  const gate = await import('./pollGate');
  const emitter = await import('./analyticsEmitter');
  gate.__resetPollGateForTests(Date.now());
  await emitter.initAnalytics();
  return { gate, emitter };
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  fetchMock.mockReset();
  beacon.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('analytics emitter and the poll gate (t/1982)', () => {
  it('a visible anonymous tab still flushes its buffer every 30 s by fetch', async () => {
    const { emitter } = await load({ ok: true, anonymous: true });
    emitter.trackTabSwitch('debate');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(eventPosts()).toBe(1);
    emitter.trackTabSwitch('chat');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(eventPosts()).toBe(2);
  });

  it('a hidden anonymous tab beacons the buffer once and empties it; the timer does not fire', async () => {
    const { emitter } = await load({ ok: true, anonymous: true });
    emitter.trackTabSwitch('debate');
    setVisible(false);
    expect(beacon).toHaveBeenCalledTimes(1);
    const body = await (beacon.mock.calls[0] as unknown as [string, Blob])[1].text();
    expect(JSON.parse(body).events.map((e: { event_type: string }) => e.event_type)).toEqual(['session.start', 'tab.switch']);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(eventPosts()).toBe(0);
    expect(beacon).toHaveBeenCalledTimes(1); // the buffer was emptied, so nothing more to send
  });

  it('a successful /api/auth/me with anonymous:true marks the viewer anonymous', async () => {
    const { gate } = await load({ ok: true, anonymous: true });
    expect(gate.isViewerAnonymous()).toBe(true);
    expect(gate.pollGateEnabled()).toBe(true);
  });

  it('a signed-in answer does not mark the viewer anonymous', async () => {
    const { gate } = await load({ ok: true, anonymous: false });
    expect(gate.isViewerAnonymous()).toBe(false);
  });

  it('a failed /api/auth/me (not ok) does NOT mark the viewer anonymous', async () => {
    const { gate } = await load({ ok: false });
    expect(gate.isViewerAnonymous()).toBe(false);
    expect(gate.pollGateEnabled()).toBe(false);
  });

  it('a /api/auth/me that throws does NOT mark the viewer anonymous', async () => {
    const { gate } = await load({ ok: true, throws: true });
    expect(gate.isViewerAnonymous()).toBe(false);
  });

  it('a hidden anonymous tab makes 0 requests in an hour across analytics, sync polling and a gatedInterval', async () => {
    const { gate, emitter } = await load({ ok: true, anonymous: true });
    const syncPoll = vi.fn();
    const other = vi.fn();
    // the same shapes the app uses: useSyncStatus's callback guards on isViewerAnonymous(); any other poller is a plain gatedInterval
    const stopSync = gate.gatedInterval(() => { if (!gate.isViewerAnonymous()) syncPoll(); }, 45_000);
    const stopOther = gate.gatedInterval(other, 30_000);
    setVisible(false);
    fetchMock.mockClear(); syncPoll.mockClear(); other.mockClear();
    emitter.trackTabSwitch('after-hide'); // buffered, never timer-flushed while hidden
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(eventPosts()).toBe(0);
    expect(syncPoll).toHaveBeenCalledTimes(0);
    expect(other).toHaveBeenCalledTimes(0);
    stopSync(); stopOther();
  });
});
