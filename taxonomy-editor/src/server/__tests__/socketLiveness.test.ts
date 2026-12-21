// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2659: a socket that stops answering pings is terminated, so a vanished client no longer holds the replica up.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const logs = vi.hoisted(() => ({ info: [] as Array<Record<string, unknown>> }));
vi.mock('../logger.js', () => ({ log: { server: { info: (o: Record<string, unknown>) => { logs.info.push(o); }, warn: vi.fn(), error: vi.fn() } } }));
import fs from 'fs';
import path from 'path';
import { watchSocketLiveness, SOCKET_PING_INTERVAL_MS, type LiveSocket, type LivenessTimers } from '../socketLiveness.js';

function fakeSocket() {
  const handlers = new Map<string, () => void>();
  const ws = {
    ping: vi.fn(), terminate: vi.fn(),
    on: (e: string, fn: () => void) => { handlers.set(e, fn); return ws; },
  };
  return { ws: ws as unknown as LiveSocket & typeof ws, fire: (e: string) => handlers.get(e)?.() };
}
function fakeTimers() {
  let tick: (() => void) | null = null;
  let cleared = 0;
  let ms = 0;
  const timers: LivenessTimers = {
    setInterval: (fn, m) => { tick = fn; ms = m; return { unref: () => undefined }; },
    clearInterval: () => { cleared++; tick = null; },
  };
  return { timers, tick: () => tick?.(), cleared: () => cleared, ms: () => ms, armed: () => tick !== null };
}

describe('watchSocketLiveness (t/2659)', () => {
  let s: ReturnType<typeof fakeSocket>;
  let t: ReturnType<typeof fakeTimers>;
  beforeEach(() => { s = fakeSocket(); t = fakeTimers(); logs.info.length = 0; });

  it('pings on each interval and keeps a socket that answers', () => {
    watchSocketLiveness(s.ws, { timers: t.timers });
    t.tick(); expect(s.ws.ping).toHaveBeenCalledTimes(1);
    s.fire('pong');
    t.tick(); expect(s.ws.ping).toHaveBeenCalledTimes(2);
    s.fire('pong');
    t.tick(); expect(s.ws.ping).toHaveBeenCalledTimes(3);
    expect(s.ws.terminate).not.toHaveBeenCalled();
  });

  it('terminates a socket that missed the pong for the previous ping, and stops its timer', () => {
    watchSocketLiveness(s.ws, { timers: t.timers });
    t.tick(); // ping 1, no pong
    expect(s.ws.terminate).not.toHaveBeenCalled();
    t.tick(); // still no pong: dead
    expect(s.ws.terminate).toHaveBeenCalledTimes(1);
    expect(s.ws.ping).toHaveBeenCalledTimes(1);
    expect(t.armed()).toBe(false);
  });

  it('a pong that arrives late but before the next tick keeps the socket', () => {
    watchSocketLiveness(s.ws, { timers: t.timers });
    t.tick(); s.fire('pong'); t.tick();
    expect(s.ws.terminate).not.toHaveBeenCalled();
  });

  it('the timer stops when the socket closes or errors', () => {
    watchSocketLiveness(s.ws, { timers: t.timers });
    s.fire('close');
    expect(t.cleared()).toBe(1);
    const s2 = fakeSocket(); const t2 = fakeTimers();
    watchSocketLiveness(s2.ws, { timers: t2.timers });
    s2.fire('error');
    expect(t2.cleared()).toBe(1);
  });

  it('a ping that throws terminates the socket', () => {
    s.ws.ping.mockImplementation(() => { throw new Error('socket not open'); });
    watchSocketLiveness(s.ws, { timers: t.timers });
    t.tick();
    expect(s.ws.terminate).toHaveBeenCalledTimes(1);
  });

  it('the default interval is 30 seconds and a custom one is honoured', () => {
    watchSocketLiveness(s.ws, { timers: t.timers });
    expect(t.ms()).toBe(SOCKET_PING_INTERVAL_MS);
    expect(SOCKET_PING_INTERVAL_MS).toBe(30_000);
    const t2 = fakeTimers();
    watchSocketLiveness(fakeSocket().ws, { timers: t2.timers, intervalMs: 5 });
    expect(t2.ms()).toBe(5);
  });

  it('logs one line at open and one at close with the path and how long it was open, and says why a dead socket closed', () => {
    let clock = 1000;
    watchSocketLiveness(s.ws, { timers: t.timers, now: () => clock, path: '/ws/events' });
    expect(logs.info).toEqual([{ component: 'socket-liveness', event: 'ws_open', path: '/ws/events' }]);
    t.tick(); t.tick(); // no pong: terminated
    clock = 91_000;
    s.fire('close');
    expect(logs.info[1]).toEqual({ component: 'socket-liveness', event: 'ws_close', path: '/ws/events', reason: 'missed_pong', open_ms: 90_000 });
    expect(JSON.stringify(logs.info)).not.toMatch(/ip|address|user|id"/i);
  });

  it('a socket the client closed itself is logged as closed', () => {
    watchSocketLiveness(s.ws, { timers: t.timers });
    s.fire('close');
    expect(logs.info[1]).toMatchObject({ event: 'ws_close', reason: 'closed' });
  });

  it('the /ws/events upgrade in server.ts watches every socket it accepts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf-8');
    const block = src.slice(src.indexOf("url.pathname === '/ws/events'"), src.indexOf('// ── Terminal WebSocket handler'));
    expect(block).toContain('watchSocketLiveness(ws, ');
  });
});
