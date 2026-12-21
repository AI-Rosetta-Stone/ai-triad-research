// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1652 (t/1650): the web bridge's live-events WebSocket (/ws/events), extracted from web-bridge.ts (at its max-lines ceiling) and made
// session-aware. The server's upgrade accepts a signed-in principal or the guest cookie and refuses a visitor with neither (401, which Easy
// Auth turns into a 500 on prod), and a WebSocket upgrade has no 401-then-mint-then-retry recovery like fetchWithSessionRecovery. So:
//   1. nothing connects until a session exists (`ensureSession` resolves true: a signed-in user, or the guest mint done);
//   2. a handshake that fails before it ever opened re-mints the guest session ONCE and reconnects ONCE, then stops quietly (the page works
//      without live events), and logs a WARN, never an error storm;
//   3. a socket that did open and later drops keeps the existing backoff reconnect, up to its cap.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { isTabActive, onTabActiveChange } from '../lib/pollGate';
import { SITE_WIDE_TOPIC } from '@lib/topic/browser'; // t/2177 S3-2: `topic: "*"` marks an event for EVERY topic; defined once by Shared Lib (#7780), a string no topic id can equal

const WS_HANDSHAKE_TIMEOUT_MS = 10_000;
const WS_RECONNECT_BASE_MS = 2_000;
const WS_RECONNECT_MAX_MS = 60_000;
const WS_MAX_RECONNECT_ATTEMPTS = 10;
/** t/2659: a tab the poll gate calls hidden or idle for this long closes its /ws/events socket (an open socket keeps the hosted replica from scaling to zero). */
export const SOCKET_IDLE_GRACE_MS = 5 * 60_000;

/** t/2659: the quiet-tab gate for the socket: hidden or idle, for EVERY viewer (the poll gate is on only for anonymous ones by default; an open socket keeps the replica up whoever holds it). */
export const socketGate = { allowed: () => isTabActive(), onChange: (listener: (allowed: boolean) => void) => onTabActiveChange(listener) };

/** t/2661 (TL p/156#153): the one event replayed after an idle close. A missed `reload-taxonomy` leaves the taxonomy stale; the others are transient (a toast) or tied to the user being there (focus-node), so they are NOT replayed. */
const CATCH_UP_EVENT = 'reload-taxonomy';

export type EventCallback = (data: unknown) => void;

export interface EventSocketLike {
  readyState: number;
  onopen: ((ev: Event) => unknown) | null;
  onclose: ((ev: CloseEvent) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  close(): void;
}

export interface EventBusDeps {
  /** True once a session exists (signed in, or the guest session minted). False: do not connect. Never throws is not assumed. */
  ensureSession: () => Promise<boolean>;
  /** Re-mint the guest session after a handshake that never opened. True when it minted. */
  remintSession: () => Promise<boolean>;
  open: () => EventSocketLike;
  setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (t: ReturnType<typeof setTimeout>) => void;
  /** WebSocket.OPEN and WebSocket.CONNECTING (1 and 0), injected so tests need no global WebSocket. */
  OPEN: number;
  CONNECTING: number;
  /** t/2177 S3-1 (PA p/494#43): the topic this page belongs to (null: the unprefixed address). A message that names ANOTHER topic is dropped with one WARN; a message with no topic is delivered (tolerant until the server tags every message, K5 t/2164#11). */
  pageTopic?: () => string | null;
  /** t/2659: the quiet-tab gate (pollGate): `allowed()` is false while the tab is hidden or idle; `onChange` calls back when that flips and returns its unsubscribe. Absent: the socket stays open for the page's life (Electron, tests). */
  gate?: { allowed: () => boolean; onChange: (listener: (allowed: boolean) => void) => () => void };
  /** How long the gate must stay closed before the socket is closed. Default {@link SOCKET_IDLE_GRACE_MS}. */
  idleGraceMs?: number;
}

/** The recorder entry for a bridge event; the record() call itself stays literal at each catch (ADR-003). */
function entry(level: 'debug' | 'warn' | 'error', message: string, err?: unknown) {
  return {
    type: 'system.error' as const, component: 'web-bridge', level, message,
    ...(err ? { error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } } : {}),
  };
}

export function createEventBus(deps: EventBusDeps) {
  const listeners = new Map<string, Set<EventCallback>>();
  const droppedTopics = new Set<string>(); // one WARN per foreign topic, not one per message
  let ws: EventSocketLike | null = null;
  let starting = false;
  let reconnectAttempts = 0;
  let reminted = false; // one re-mint + retry per run of pre-open failures; reset by a socket that opens
  let resumed = false; // t/2661: the socket was reopened after an idle close: its first open delivers one catch-up reload
  let suspended = false; // t/2659: the tab was quiet past the grace: no socket, no reconnect, until the gate opens again
  let graceTimer: ReturnType<typeof setTimeout> | null = null;

  const live = () => ws && (ws.readyState === deps.OPEN || ws.readyState === deps.CONNECTING);

  function connect(): void {
    if (live() || suspended) return;
    const socket = deps.open();
    ws = socket;
    startGate();
    let opened = false;
    const handshakeTimer = deps.setTimer(() => {
      if (socket.readyState === deps.CONNECTING) {
        getGlobalRecorder()?.record(entry('warn', `WebSocket /ws/events handshake timed out after ${WS_HANDSHAKE_TIMEOUT_MS / 1000}s`));
        socket.close();
      }
    }, WS_HANDSHAKE_TIMEOUT_MS);

    socket.onopen = () => {
      opened = true;
      if (resumed) {
        resumed = false;
        // One catch-up reload for what the closed socket missed; the browser revalidates the taxonomy files by ETag (a 304 when nothing changed).
        try { for (const cb of listeners.get(CATCH_UP_EVENT) ?? []) cb(undefined); } catch (err) {
          getGlobalRecorder()?.record(entry('warn', 'The catch-up reload after an idle close threw', err));
        }
      }
      reminted = false;
      reconnectAttempts = 0;
      deps.clearTimer(handshakeTimer);
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { type: string; data: unknown; topic?: unknown };
        const mine = deps.pageTopic?.() ?? null;
        if (mine !== null && typeof msg.topic === 'string' && msg.topic !== SITE_WIDE_TOPIC && msg.topic !== mine) {
          if (!droppedTopics.has(msg.topic)) { droppedTopics.add(msg.topic); getGlobalRecorder()?.record(entry('warn', `Dropped a ${msg.type} event of topic ${msg.topic.slice(0, 40)} on a page of topic ${mine}`)); }
          return;
        }
        const set = listeners.get(msg.type);
        if (set) for (const cb of set) cb(msg.data);
      } catch (err) {
        getGlobalRecorder()?.record(entry('debug', 'Failed to parse WebSocket event message', err));
      }
    };

    socket.onclose = () => {
      deps.clearTimer(handshakeTimer);
      if (ws === socket) ws = null;
      if (!opened) { retryAfterPreOpenFailure(); return; }
      if (reconnectAttempts >= WS_MAX_RECONNECT_ATTEMPTS) {
        getGlobalRecorder()?.record(entry('error', `WebSocket /ws/events reconnect limit reached (${WS_MAX_RECONNECT_ATTEMPTS} attempts), giving up`));
        return;
      }
      const delay = Math.min(WS_RECONNECT_BASE_MS * Math.pow(2, reconnectAttempts), WS_RECONNECT_MAX_MS);
      reconnectAttempts++;
      deps.setTimer(ensureEventSocket, delay);
    };
  }

  function retryAfterPreOpenFailure(): void {
    if (reminted) {
      getGlobalRecorder()?.record(entry('warn', 'WebSocket /ws/events handshake failed again after a session re-mint; live events are off (the page works without them)'));
      return;
    }
    reminted = true;
    deps.remintSession().then((ok) => {
      if (ok) connect();
      else getGlobalRecorder()?.record(entry('warn', 'WebSocket /ws/events handshake failed and the guest session could not be re-minted; live events are off'));
    }).catch((err) => { getGlobalRecorder()?.record(entry('warn', 'WebSocket /ws/events re-mint threw; live events are off', err)); });
  }

  function ensureEventSocket(): void {
    if (live() || starting || suspended) return;
    starting = true;
    deps.ensureSession().then((ok) => {
      starting = false;
      if (!ok) { getGlobalRecorder()?.record(entry('warn', 'WebSocket /ws/events not opened: no session exists yet; live events are off')); return; }
      connect();
    }).catch((err) => {
      starting = false;
      getGlobalRecorder()?.record(entry('warn', 'WebSocket /ws/events not opened: the session check failed; live events are off', err));
    });
  }

  /** t/2659: close the socket for a quiet tab; no reconnect timer survives (onclose and every connect path check `suspended`). */
  function suspend(): void {
    suspended = true;
    const socket = ws;
    ws = null;
    if (socket) { socket.onclose = null; socket.onmessage = null; socket.close(); }
  }

  function onGateChange(allowed: boolean): void {
    if (!allowed) {
      if (graceTimer === null && !suspended) graceTimer = deps.setTimer(() => { graceTimer = null; suspend(); }, deps.idleGraceMs ?? SOCKET_IDLE_GRACE_MS);
      return;
    }
    if (graceTimer !== null) { deps.clearTimer(graceTimer); graceTimer = null; }
    if (suspended) {
      suspended = false;
      resumed = true;
      reconnectAttempts = 0; // a fresh start, not the tail of the old backoff: one reopen, no storm
      reminted = false;
      if (listeners.size > 0) ensureEventSocket();
    }
  }
  // Subscribed at the first connection, not when the bus is created: the gate installs page listeners (pollGate), and a page that never opens a socket needs none.
  let gateStarted = false;
  function startGate(): void {
    if (gateStarted || !deps.gate) return;
    gateStarted = true;
    deps.gate.onChange(onGateChange);
    if (!deps.gate.allowed()) onGateChange(false);
  }

  function addEventListener(type: string, callback: EventCallback): () => void {
    ensureEventSocket();
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(callback);
    return () => { listeners.get(type)?.delete(callback); };
  }

  return { addEventListener, ensureEventSocket, socket: () => ws, suspended: () => suspended };
}
