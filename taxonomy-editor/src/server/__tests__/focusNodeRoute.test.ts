// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2618 (Security p/93#559): POST /api/focus-node reaches only the caller's own sockets; the bare desktop /focus-node still broadcasts.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { registerSessionRoutes, isFocusNodeId } from '../routes/session.js';
import { runWithUser } from '../security/userContext.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
const broadcastEvent = vi.fn();
const emitToUser = vi.fn();

function fakeRes(): ServerResponse & { _status?: number; _body?: string } {
  const res = {
    writeHead: vi.fn((s: number) => { res._status = s; }),
    end: vi.fn((b?: string) => { res._body = b; }),
    setHeader: vi.fn(),
  } as unknown as ServerResponse & { _status?: number; _body?: string };
  return res;
}
const req = { url: '/api/focus-node', method: 'POST', headers: {} } as unknown as IncomingMessage;
const user = (name: string) => ({ principalName: name, idp: 'google', storageUserId: name, isAnonymous: false });

beforeEach(() => {
  broadcastEvent.mockReset(); emitToUser.mockReset();
  registerSessionRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, { broadcastEvent, emitToUser } as never);
});

describe('POST /api/focus-node', () => {
  it('emits to the caller only: the caller id gets the event, no broadcast, so a second user is never moved', async () => {
    const res = fakeRes();
    await runWithUser(user('alice@example.com') as never, async () => handlers['POST /api/focus-node'](req, res, { nodeId: 'acc-beliefs-001' }));
    expect(res._status).toBe(200);
    expect(emitToUser).toHaveBeenCalledTimes(1);
    expect(emitToUser).toHaveBeenCalledWith('alice@example.com', 'focus-node', { nodeId: 'acc-beliefs-001' });
    expect(broadcastEvent).not.toHaveBeenCalled();
  });

  it('a different caller is addressed as themselves, never as the first', async () => {
    await runWithUser(user('bob@example.com') as never, async () => handlers['POST /api/focus-node'](req, fakeRes(), { nodeId: 'saf-beliefs-002' }));
    expect(emitToUser.mock.calls.map(c => c[0])).toEqual(['bob@example.com']);
  });

  it.each([
    ['a missing nodeId', {}],
    ['a number', { nodeId: 7 }],
    ['an object', { nodeId: { a: 1 } }],
    ['a path', { nodeId: '../x' }],
    ['a space', { nodeId: 'a b' }],
    ['an empty string', { nodeId: '' }],
    ['129 characters', { nodeId: 'a'.repeat(129) }],
  ])('400s %s and emits nothing', async (_name, body) => {
    const res = fakeRes();
    await handlers['POST /api/focus-node'](req, res, body);
    expect(res._status).toBe(400);
    expect(emitToUser).not.toHaveBeenCalled();
    expect(broadcastEvent).not.toHaveBeenCalled();
  });

  it('accepts exactly 128 characters', () => {
    expect(isFocusNodeId('a'.repeat(128))).toBe(true);
    expect(isFocusNodeId('a'.repeat(129))).toBe(false);
  });

  it('a null body is a 400, not a throw', async () => {
    const res = fakeRes();
    await handlers['POST /api/focus-node'](req, res, null);
    expect(res._status).toBe(400);
  });
});

describe('POST /focus-node (the desktop path)', () => {
  it('still broadcasts to the topic and never emits to one user', async () => {
    const res = fakeRes();
    await handlers['POST /focus-node']({ ...req, url: '/focus-node' } as IncomingMessage, res, { nodeId: 'acc-beliefs-001' });
    expect(res._status).toBe(200);
    expect(broadcastEvent).toHaveBeenCalledWith('focus-node', { nodeId: 'acc-beliefs-001' });
    expect(emitToUser).not.toHaveBeenCalled();
  });
});
