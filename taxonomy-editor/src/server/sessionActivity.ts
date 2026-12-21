// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2670 (under the t/2659 incident, PI request): an OLD-client tab answers pings and reconnects for ever, and an open /ws/events socket keeps a Container Apps replica from
// scaling to zero. The server therefore tracks when each SESSION last made a real request, closes the sockets of a session idle for SESSION_IDLE_MS (close code 4000, reason
// `idle`), and refuses a new upgrade from such a session (409) until the session is active again. A session is the storage user id the request resolved to (a signed-in user, or an
// anonymous visitor's verified cookie); it is a map key only and never reaches a log line.
//
// What counts as activity: any request that is not a background poll and not the socket itself. The poll endpoints (the t/1982 pollGate list) are listed in ONE constant below,
// because a signed-in old-client tab polls on a timer and would otherwise never go idle.
//
// Pure with an injected clock; the one instance and its timer live at the app edge (server.ts). The state is a bounded map (oldest session evicted first), so a flood of distinct
// anonymous sessions cannot grow it without limit.

import { log } from './logger.js';

/** A session with no real request for this long is idle (the PI's 30 minutes). */
export const SESSION_IDLE_MS = 30 * 60_000;
/** How often the sweep looks for sockets of idle sessions. */
export const SESSION_SWEEP_MS = 60_000;
/** The most sessions tracked at once; past it the longest-quiet session is forgotten (and so counted as unknown, which is admitted). */
export const SESSION_MAX_TRACKED = 20_000;
/** The WebSocket close code and reason of an idle close. */
export const IDLE_CLOSE_CODE = 4000;
export const IDLE_CLOSE_REASON = 'idle';

/** Background polls: the renderer's pollGate pollers and beacons (t/1982, t/1986). A session making only these requests is idle. Exact paths, no query. */
export const POLL_PATHS: ReadonlySet<string> = new Set([
  '/health', '/healthz', '/readyz',
  '/api/config/client', '/api/auth/me', '/api/user/profile',
  '/api/sync/status', '/api/sync/node-conflicts',
  '/api/admin/review/stats', '/api/admin/review/queue', '/api/admin/errors/summary',
  '/sw.js', // the service worker's update check (UpdatePrompt, hourly)
  '/api/proxy/tier', '/api/proxy/usage',
  '/api/analytics/event',
]);

/** True for a request that is NOT real activity: a poll, or the event socket's own path. */
export function isBackgroundPath(pathname: string): boolean {
  return POLL_PATHS.has(pathname) || pathname.startsWith('/ws/');
}

/** t/2672: an anonymous visitor whose cookie does not verify resolves to this one shared storage id, so it names no session: it is never tracked, refused or closed. */
const SHARED_SESSION_KEY = '_local';

/** What the sweep needs of a socket. */
export interface IdleCloseable {
  close(code?: number, reason?: string): void;
}

export interface SessionActivity {
  /** A request from this session: counts as activity unless its path is a background poll or a socket. */
  recordRequest(sessionKey: string, pathname: string): void;
  /** True when the session is KNOWN and its last real request is older than the idle window. An unknown session is not idle. */
  isIdle(sessionKey: string): boolean;
  /** A session first seen at an upgrade starts its clock there; a known session is left as it is (the upgrade is not activity). */
  noteUpgrade(sessionKey: string): void;
  /** Track a socket for the sweep. Returns the function that stops tracking it. `wasIdleClosed()` tells the close log why. */
  track(sessionKey: string, ws: IdleCloseable): { untrack: () => void; wasIdleClosed: () => boolean };
  /** Close every tracked socket whose session is idle. Returns how many. */
  sweep(): number;
  /** Sessions tracked, for the tests and the eviction bound. */
  size(): number;
}

export function createSessionActivity(opts: { now?: () => number; idleMs?: number; maxTracked?: number } = {}): SessionActivity {
  const now = opts.now ?? Date.now;
  const idleMs = opts.idleMs ?? SESSION_IDLE_MS;
  const maxTracked = opts.maxTracked ?? SESSION_MAX_TRACKED;
  const lastActiveAt = new Map<string, number>();
  const sockets = new Map<string, Set<{ ws: IdleCloseable; idleClosed: boolean }>>();

  const stamp = (key: string): void => {
    lastActiveAt.delete(key); // re-insert so the Map's order is the quietest-first order the eviction relies on
    lastActiveAt.set(key, now());
    while (lastActiveAt.size > maxTracked) {
      const oldest = lastActiveAt.keys().next().value as string;
      lastActiveAt.delete(oldest);
    }
  };
  const idle = (key: string): boolean => {
    const at = lastActiveAt.get(key);
    return at !== undefined && now() - at >= idleMs;
  };

  return {
    recordRequest(key, pathname) { if (key !== SHARED_SESSION_KEY && !isBackgroundPath(pathname)) stamp(key); },
    isIdle: (key) => key !== SHARED_SESSION_KEY && idle(key),
    noteUpgrade(key) { if (key !== SHARED_SESSION_KEY && !lastActiveAt.has(key)) stamp(key); },
    track(key, ws) {
      if (key === SHARED_SESSION_KEY) return { untrack: () => undefined, wasIdleClosed: () => false };
      const entry = { ws, idleClosed: false };
      let set = sockets.get(key);
      if (!set) { set = new Set(); sockets.set(key, set); }
      set.add(entry);
      return {
        untrack: () => { const s = sockets.get(key); if (!s) return; s.delete(entry); if (s.size === 0) sockets.delete(key); },
        wasIdleClosed: () => entry.idleClosed,
      };
    },
    sweep() {
      let closed = 0;
      for (const [key, set] of [...sockets]) {
        if (!idle(key)) continue;
        for (const entry of [...set]) {
          entry.idleClosed = true;
          try { entry.ws.close(IDLE_CLOSE_CODE, IDLE_CLOSE_REASON); closed++; } catch (err) {
            log.server.warn({ component: 'session-activity', err: (err as Error).name }, 'idle close of a websocket failed (t/2670)');
          }
        }
      }
      return closed;
    },
    size: () => lastActiveAt.size,
  };
}
