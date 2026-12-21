// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1563 (SO p/259#32): the ROUTE-level pin of GET /api/community/debates/:id/glossary's
// `forAdmin = isAuthDisabledMode() || community.isAdmin()` line, with the real loader and an in-memory backend.
// A non-admin or anonymous caller gets the merged public shape: no approved_by, no suppressed term, no no-store header.
// An admin gets the unmerged layers and the admin file as stored, with Cache-Control: no-store. The non-admin tests fail if
// forAdmin were true for them (the response would then carry the suppressed term and approved_by).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ admin: false, authDisabled: false }));
const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');
const COMMUNITY_DIR = '/data/community/debates';

const GENERATED = {
  schema_version: 1, debate_id: 'deb-1',
  entries: [{ id: 'g-ladder', term: 'ladder', aliases: [], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'ai', source_turns: [1], updated_at: '2026-12-07T00:00:00Z' }],
};
const SUPPRESSED = { id: 'g-sup', term: 'ladder', aliases: [], kind: 'text', definition: 'hidden words', origin: 'admin', source_turns: [], suppressed: true, approved_by: 'github:admin-stable-id', updated_at: '2026-12-07T00:00:00Z' };

vi.mock('../community/community.js', () => ({
  isAdmin: () => h.admin,
  loadCommunityItem: async (_t: string, id: string) => (id === 'deb-1' ? { id, glossary: GENERATED } : null),
  communityDirAndPrefix: () => ({ dir: COMMUNITY_DIR, prefix: 'debate-' }),
}));
vi.mock('../community/communityOpedShares.js', () => ({ revokeCommunityOpedShare: vi.fn(), getCommunityOpedShareEntry: vi.fn() }));
vi.mock('../storage/communityOpedShareStore.js', () => ({ deletePublicCommunityOpEd: vi.fn() }));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: vi.fn(() => ({ allowed: true, retryAfterMs: 0 })) }));
vi.mock('../security/userContext.js', () => ({
  getStorageUserId: () => 'user-1', isAnonymousUser: () => false, getStableId: () => 'github:someone', isAuthDisabledMode: () => h.authDisabled,
}));
vi.mock('../security/rateLimitResponse.js', () => ({ rateLimitResponseBody: () => ({ error: 'rate_limited', retryAfter: 1 }) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../logger.js', () => ({
  log: { api: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
  getRequestId: () => 'test-req', getRequestContext: () => undefined,
}));
vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({ readFile: async (p: string) => files.get(normalize(p)) ?? null }),
  assertSafeId: (id: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe id: ${id}`); },
}));

import { registerCommunityRoutes } from '../routes/community.js';
import type { ServerCtx } from '../routes/context.js';

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
function getHandler(): Handler {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
  const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: reg('PATCH'), del: reg('DELETE') };
  registerCommunityRoutes(router as never, { getGithubBackend: () => null, topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
  return handlers['GET /api/community/debates/:id/glossary'];
}
function fakeRes() {
  const headers: Record<string, string> = {};
  const res: Record<string, unknown> = {
    writableEnded: false, headersSent: false, _status: 200, _text: '', _headers: headers,
    writeHead: vi.fn((c: number) => { res._status = c; res.headersSent = true; }),
    end: vi.fn((b?: string) => { res._text = b ?? ''; res.writableEnded = true; }),
    setHeader: vi.fn((k: string, v: string) => { headers[k.toLowerCase()] = v; }),
  };
  return res as unknown as ServerResponse & { _status: number; _text: string; _headers: Record<string, string> };
}
async function get(id = 'deb-1') {
  const res = fakeRes();
  await getHandler()({ url: `/api/community/debates/${id}/glossary`, method: 'GET' } as unknown as IncomingMessage, res);
  return { status: res._status, text: res._text, headers: res._headers, body: res._text ? JSON.parse(res._text) as Record<string, unknown> : undefined };
}

beforeEach(() => {
  files.clear();
  h.admin = false;
  h.authDisabled = false;
  files.set(`${COMMUNITY_DIR}/debate-deb-1-glossary.json`, JSON.stringify({ schema_version: 1, debate_id: 'deb-1', _saveVersion: 3, entries: [SUPPRESSED] }));
});

describe('GET /api/community/debates/:id/glossary: the forAdmin line (t/1563)', () => {
  it('a non-admin (or anonymous) caller gets the merged public shape: the suppressed term, its text and approved_by never appear, and no no-store header', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ found: true, generated: [], admin: [{ id: 'g-sup', suppressed: true }] });
    expect(r.text).not.toMatch(/ladder|hidden words|approved_by|admin-stable-id/i);
    expect(r.headers['cache-control']).toBeUndefined();
  });

  it('an admin gets the unmerged layers and the admin file as stored, with Cache-Control: no-store', async () => {
    h.admin = true;
    const r = await get();
    expect(r.status).toBe(200);
    expect((r.body!.generated as { id: string }[]).map(e => e.id)).toEqual(['g-ladder']);
    expect(r.body!.admin).toEqual([SUPPRESSED]);
    expect(r.body!.version).toBe(3);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('auth-disabled (local operator) mode counts as admin, with no-store', async () => {
    h.authDisabled = true;
    const r = await get();
    expect(r.body!.admin).toEqual([SUPPRESSED]);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('an unknown debate is { found: false } for an admin too, and nothing is leaked', async () => {
    h.admin = true;
    const r = await get('deb-unknown');
    expect(r.body).toEqual({ found: false });
  });
});
