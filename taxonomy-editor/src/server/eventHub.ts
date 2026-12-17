// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2164 K5, t/2177 S3-2 (Platform Architect, t/2164#11): the /ws/events sockets, kept per TOPIC.
 *
 * An events socket joins the set of the topic its upgrade resolved to (the /t/<id>/ prefix, or the site's default topic when there is none). An event
 * is sent to the sockets of ITS topic only, and every message carries that topic: `{ type, data, topic }`. A site-wide event (one that is for every
 * topic) says so with the explicit value `SITE_WIDE` and reaches every socket. The server never sends a message without a `topic`.
 *
 * Pure: the sockets are anything with `send`, `close` and `readyState`, so the routing is tested with fakes and no server.
 */

import { SITE_WIDE_TOPIC } from '../../../lib/topic/topicId.js';

/** The `topic` of an event that is for every topic: the ONE definition, Shared Lib's (t/2177 S3-2, #7780). It can never be a topic id, and it is a value, not an absence. */
export const SITE_WIDE = SITE_WIDE_TOPIC;

const OPEN = 1; // WebSocket.OPEN

export interface EventSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface EventHub<S extends EventSocket> {
  /** Register a socket under its topic (and its user, when it has one). Returns the function that removes it; calling it twice is harmless. */
  add(ws: S, topicId: string, userId: string | null): () => void;
  /** Send to every open socket of `topicId`; `SITE_WIDE` sends to every open socket. */
  broadcast(topicId: string, type: string, data: unknown): void;
  /** Send to one user's open sockets of `topicId`; `SITE_WIDE` sends to all of that user's sockets. An unknown or empty user is a silent no-op. */
  emitToUser(topicId: string, userId: string, type: string, data: unknown): void;
  /** Close every socket and forget them (shutdown). */
  closeAll(code: number, reason: string): void;
  /** Sockets held now, for tests and the readiness detail. */
  size(): number;
}

interface Entry<S> { ws: S; topicId: string }

export function createEventHub<S extends EventSocket>(): EventHub<S> {
  const byTopic = new Map<string, Set<S>>();
  const byUser = new Map<string, Set<Entry<S>>>();

  const send = (ws: S, msg: string): void => { if (ws.readyState === OPEN) ws.send(msg); };

  return {
    add(ws, topicId, userId) {
      const set = byTopic.get(topicId) ?? new Set<S>();
      byTopic.set(topicId, set);
      set.add(ws);
      const entry: Entry<S> = { ws, topicId };
      if (userId) { const u = byUser.get(userId) ?? new Set<Entry<S>>(); byUser.set(userId, u); u.add(entry); }
      return () => {
        const s = byTopic.get(topicId);
        if (s) { s.delete(ws); if (!s.size) byTopic.delete(topicId); }
        if (userId) { const u = byUser.get(userId); if (u) { u.delete(entry); if (!u.size) byUser.delete(userId); } }
      };
    },
    broadcast(topicId, type, data) {
      const msg = JSON.stringify({ type, data, topic: topicId });
      if (topicId === SITE_WIDE) { for (const set of byTopic.values()) for (const ws of set) send(ws, msg); return; }
      for (const ws of byTopic.get(topicId) ?? []) send(ws, msg);
    },
    emitToUser(topicId, userId, type, data) {
      const msg = JSON.stringify({ type, data, topic: topicId });
      for (const e of byUser.get(userId) ?? []) if (topicId === SITE_WIDE || e.topicId === topicId) send(e.ws, msg);
    },
    closeAll(code, reason) {
      for (const set of byTopic.values()) for (const ws of set) { try { ws.close(code, reason); } catch { /* telemetry — silent by design: a socket that cannot close is dropped below */ } }
      byTopic.clear();
      byUser.clear();
    },
    size() { let n = 0; for (const set of byTopic.values()) n += set.size; return n; },
  };
}
