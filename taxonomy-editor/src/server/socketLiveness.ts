// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2659: a /ws/events socket whose client vanished without a FIN (a laptop lid, a phone off Wi-Fi, a dropped NAT mapping) stayed registered until TCP gave up,
// and an open upgraded connection is what keeps a Container Apps replica from scaling to zero. This is the standard liveness check: ping every interval; a socket
// that has not answered the previous ping with a pong is terminated, which fires its own `close`, so the event hub removes it. Per socket and no module state
// (ADR-0004 rule 6); the timer is unref'd so it never holds the process up.

import { log } from './logger.js';

/** What the check needs of a socket (the `ws` WebSocket has all of it). */
export interface LiveSocket {
  ping(): void;
  terminate(): void;
  on(event: 'pong' | 'close' | 'error', listener: () => void): unknown;
}

export interface LivenessTimers {
  setInterval: (fn: () => void, ms: number) => { unref?: () => void };
  clearInterval: (t: { unref?: () => void }) => void;
}

const realTimers: LivenessTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms) as unknown as { unref?: () => void },
  clearInterval: (t) => clearInterval(t as unknown as NodeJS.Timeout),
};

/** The ping interval: a vanished client is dropped within two intervals (one to ping, one to see no pong). */
export const SOCKET_PING_INTERVAL_MS = 30_000;

/** Watch one socket. Returns a function that stops the watch (also run when the socket closes or errors). */
export function watchSocketLiveness(ws: LiveSocket, opts: { intervalMs?: number; timers?: LivenessTimers; path?: string; now?: () => number; closeReason?: () => string | undefined } = {}): () => void {
  const timers = opts.timers ?? realTimers;
  const now = opts.now ?? Date.now;
  const openedAt = now();
  const path = opts.path ?? '/ws/events';
  // The app logged no upgrade or close before this (DeployAzure t/2659#3: 0 status-101 lines), so an open socket could not be counted or timed from the logs.
  // One line at open and one at close, with the path and how long it was open; no client id, no address.
  log.server.info({ component: 'socket-liveness', event: 'ws_open', path }, 'websocket opened');
  let alive = true;
  let why = 'closed';
  ws.on('pong', () => { alive = true; });
  const timer = timers.setInterval(() => {
    if (!alive) { why = 'missed_pong'; stop(); ws.terminate(); return; }
    alive = false;
    try { ws.ping(); } catch (err) {
      log.server.warn({ component: 'socket-liveness', err: (err as Error).name }, 'ws ping failed; terminating the socket (t/2659)');
      why = 'ping_failed'; stop(); ws.terminate();
    }
  }, opts.intervalMs ?? SOCKET_PING_INTERVAL_MS);
  timer.unref?.();
  function stop(): void { timers.clearInterval(timer); }
  ws.on('close', () => { stop(); log.server.info({ component: 'socket-liveness', event: 'ws_close', path, reason: opts.closeReason?.() ?? why, open_ms: now() - openedAt }, 'websocket closed'); });
  ws.on('error', stop);
  return stop;
}
