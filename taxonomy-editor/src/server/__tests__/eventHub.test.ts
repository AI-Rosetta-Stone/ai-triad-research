// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2164 K5, t/2177 S3-2: events are routed per topic and every message says which topic it is for. Two fixture topics, a and b.

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createEventHub, SITE_WIDE, type EventSocket } from '../eventHub.js';

function sock(open = true): EventSocket & { sent: string[] } {
  const s = { sent: [] as string[], readyState: open ? 1 : 3, send: vi.fn((d: string) => { s.sent.push(d); }), close: vi.fn() };
  return s;
}
const msgs = (s: { sent: string[] }): unknown[] => s.sent.map(m => JSON.parse(m));

describe('broadcast', () => {
  it('an event of topic a reaches an a-socket and not a b-socket, and says its topic', () => {
    const hub = createEventHub<ReturnType<typeof sock>>();
    const a = sock(), b = sock();
    hub.add(a, 'a', null); hub.add(b, 'b', null);
    hub.broadcast('a', 'taxonomy-updated', { nodeCount: 2 });
    expect(msgs(a)).toEqual([{ type: 'taxonomy-updated', data: { nodeCount: 2 }, topic: 'a' }]);
    expect(b.sent).toEqual([]);
  });

  it('a site-wide event reaches both topics and is tagged with the explicit marker', () => {
    const hub = createEventHub<ReturnType<typeof sock>>();
    const a = sock(), b = sock();
    hub.add(a, 'a', null); hub.add(b, 'b', null);
    hub.broadcast(SITE_WIDE, 'maintenance', { soon: true });
    expect(msgs(a)).toEqual([{ type: 'maintenance', data: { soon: true }, topic: '*' }]);
    expect(msgs(b)).toEqual([{ type: 'maintenance', data: { soon: true }, topic: '*' }]);
  });

  it('the marker is not a topic id, and every message carries a topic', () => {
    expect(SITE_WIDE).toBe('*');
    expect(/^[a-z0-9-]+$/.test(SITE_WIDE)).toBe(false);
    const hub = createEventHub<ReturnType<typeof sock>>();
    const a = sock(); hub.add(a, 'a', null);
    hub.broadcast('a', 'x', 1); hub.broadcast(SITE_WIDE, 'y', 2);
    for (const m of msgs(a) as { topic?: unknown }[]) expect(typeof m.topic).toBe('string');
  });

  it('an event for a topic nobody listens to sends nothing, and a closed socket is skipped', () => {
    const hub = createEventHub<ReturnType<typeof sock>>();
    const open = sock(), closed = sock(false);
    hub.add(open, 'a', null); hub.add(closed, 'a', null);
    hub.broadcast('c', 'x', 1);
    hub.broadcast('a', 'x', 1);
    expect(open.sent).toHaveLength(1);
    expect(closed.send).not.toHaveBeenCalled();
  });
});

describe('emitToUser', () => {
  it('reaches only that user\'s sockets of the event\'s topic', () => {
    const hub = createEventHub<ReturnType<typeof sock>>();
    const aliceA = sock(), aliceB = sock(), bobA = sock();
    hub.add(aliceA, 'a', 'alice'); hub.add(aliceB, 'b', 'alice'); hub.add(bobA, 'a', 'bob');
    hub.emitToUser('a', 'alice', 'generate-text-progress', { attempt: 1 });
    expect(msgs(aliceA)).toEqual([{ type: 'generate-text-progress', data: { attempt: 1 }, topic: 'a' }]);
    expect(aliceB.sent).toEqual([]);
    expect(bobA.sent).toEqual([]);
  });

  it('a site-wide user event reaches all of that user\'s sockets, and an unknown user is a silent no-op', () => {
    const hub = createEventHub<ReturnType<typeof sock>>();
    const aliceA = sock(), aliceB = sock();
    hub.add(aliceA, 'a', 'alice'); hub.add(aliceB, 'b', 'alice');
    hub.emitToUser(SITE_WIDE, 'alice', 'note', 1);
    expect(aliceA.sent).toHaveLength(1);
    expect(aliceB.sent).toHaveLength(1);
    expect(() => hub.emitToUser('a', 'nobody', 'note', 1)).not.toThrow();
    expect(() => hub.emitToUser('a', '', 'note', 1)).not.toThrow();
  });
});

describe('membership', () => {
  it('the remover takes a socket out of both its topic and its user, twice is harmless, and an emptied set is forgotten', () => {
    const hub = createEventHub<ReturnType<typeof sock>>();
    const a = sock();
    const remove = hub.add(a, 'a', 'alice');
    expect(hub.size()).toBe(1);
    remove(); remove();
    expect(hub.size()).toBe(0);
    hub.broadcast('a', 'x', 1); hub.emitToUser('a', 'alice', 'x', 1);
    expect(a.sent).toEqual([]);
  });

  it('closeAll closes every socket of every topic, survives one that throws, and empties the hub', () => {
    const hub = createEventHub<ReturnType<typeof sock>>();
    const a = sock(), b = sock(), bad = sock();
    bad.close = vi.fn(() => { throw new Error('boom'); });
    hub.add(a, 'a', null); hub.add(bad, 'a', null); hub.add(b, 'b', 'u');
    hub.closeAll(1001, 'Server shutting down');
    expect(a.close).toHaveBeenCalledWith(1001, 'Server shutting down');
    expect(b.close).toHaveBeenCalledWith(1001, 'Server shutting down');
    expect(hub.size()).toBe(0);
  });
});

describe('server.ts uses the hub (a pin: the wiring is not run here)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf-8');
  it('the events upgrade joins the topic the upgrade resolved to, and no flat socket set is left', () => {
    expect(src).toMatch(/eventHub\.add\(ws, topicIdForRequest\(wsPrefix, topicRegistry\.defaultId\)/);
    expect(src).not.toMatch(/\beventClients\b|\buserEventClients\b/);
  });
  it('broadcastEvent and emitToUser take the topic from the request, in the dispatch, and drop (WARN) an event with no topic', () => {
    expect(src).toMatch(/eventHub\.broadcast\(topicId, type, data\)/);
    expect(src).toMatch(/eventHub\.emitToUser\(topicId, userId, type, data\)/);
    expect(src).toMatch(/Event dropped: no topic for the request that raised it/);
  });
});
