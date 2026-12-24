// @vitest-environment node

/**
 * t/2559 — route-layer contract for GET /api/analytics/engagement (spec §7):
 * param validation (safe-ID class, t/2526), admin gating of the session/subject/
 * sessions extensions (TL p/333#89), and response shaping. The aggregation math
 * lives in community/analytics.ts and is covered by analytics.engagement.test.ts;
 * here the analytics module is mocked so we assert *only* the route's behavior.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

// Admin identity is a single flag both isAdmin() and requireAdmin() read, mirroring
// how the real requireAdmin derives admin state from the request context.
let adminState = false;
vi.mock('../community/community.js', () => ({ isAdmin: () => adminState }));
vi.mock('../community/admin/reviewRegistry.js', () => ({
  requireAdmin: (res: ServerResponse & { _status?: number; _body?: string }) => {
    if (adminState) return true;
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Forbidden' }));
    return false;
  },
}));

const queryEngagement = vi.fn();
const querySubjectBreakdown = vi.fn();
vi.mock('../community/analytics.js', () => ({
  queryEngagement: (...a: unknown[]) => queryEngagement(...a),
  querySubjectBreakdown: (...a: unknown[]) => querySubjectBreakdown(...a),
}));

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { registerSessionRoutes } from '../routes/session.js';
import { engagementCampSet } from '../topicCamps.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

/** The camp set the route builds from the topic: the AI topic prefixes plus cc. */
const CAMPS = engagementCampSet(BUILTIN_AI_CONTEXT);
import { runWithUser } from '../security/userContext.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void> | void;

function makeRouter() {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
  return {
    router: { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') },
    handlers,
  };
}

function fakeReq(query = ''): IncomingMessage {
  return { url: `/api/analytics/engagement${query}`, method: 'GET', headers: {} } as unknown as IncomingMessage;
}

function fakeRes(): ServerResponse & { _status?: number; _body?: string } {
  const res = {
    writeHead: vi.fn((s: number) => { res._status = s; }),
    end: vi.fn((b?: string) => { res._body = b; }),
    setHeader: vi.fn(),
  } as unknown as ServerResponse & { _status?: number; _body?: string };
  return res;
}

const ENGAGE_RESULT = {
  aggregate: { tool: { visits: 1 }, camps: {}, tabs: {} },
  daily: [],
  users: [{ user: 'alice' }],
  sessions: [{ session: 's1', startTime: '2026-08-10T09:00:00Z', engagedMs: 100, nodeCount: 1 }],
};

describe('GET /api/analytics/engagement — route layer (t/2559)', () => {
  let engagement: Handler;
  beforeEach(() => {
    adminState = false;
    queryEngagement.mockReset().mockResolvedValue(ENGAGE_RESULT);
    querySubjectBreakdown.mockReset().mockResolvedValue({ rows: [{ user: 'alice', engagedMs: 100, visits: 2 }] });
    const { router, handlers } = makeRouter();
    // ctx only needs broadcastEvent for /focus-node; engagement handler ignores it.
    registerSessionRoutes(router as never, { broadcastEvent: vi.fn(), topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
    engagement = handlers['GET /api/analytics/engagement'];
  });

  // ── ?topic= (t/3094): the topic gate never saw it, so it is admin only ──
  it('403s a signed-in non-admin who names a topic, even with their own user id, and queries nothing', async () => {
    const res = fakeRes();
    await runWithUser({ principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false }, () => Promise.resolve(engagement(fakeReq('?user=alice&topic=energy'), res, undefined)));
    expect(res._status).toBe(403);
    expect(queryEngagement).not.toHaveBeenCalled();
  });

  it('the same caller without a topic is answered, and an admin may name one', async () => {
    const own = fakeRes();
    await runWithUser({ principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false }, () => Promise.resolve(engagement(fakeReq('?user=alice'), own, undefined)));
    expect(own._status).toBe(200);
    adminState = true;
    const named = fakeRes();
    await engagement(fakeReq('?topic=energy'), named, undefined);
    expect(named._status).toBe(200);
    expect(JSON.stringify(queryEngagement.mock.calls.at(-1))).toContain('"topic":"energy"');
  });

  // ── Safe-ID validation (t/2526), before any auth or query ──
  it('400s a non-safe-ID session param', async () => {
    const res = fakeRes();
    await engagement(fakeReq('?session=bad%2Fid'), res, undefined);
    expect(res._status).toBe(400);
    expect(queryEngagement).not.toHaveBeenCalled();
  });

  it('400s a non-safe-ID subject param', async () => {
    const res = fakeRes();
    await engagement(fakeReq('?subject=bad%2Fid&groupBy=user'), res, undefined);
    expect(res._status).toBe(400);
    expect(querySubjectBreakdown).not.toHaveBeenCalled();
  });

  // ── Subject WHO breakdown (§7.3) — admin-only, groupBy required ──
  it('403s a non-admin subject breakdown', async () => {
    const res = fakeRes();
    await engagement(fakeReq('?subject=acc-bel-001&groupBy=user'), res, undefined);
    expect(res._status).toBe(403);
    expect(querySubjectBreakdown).not.toHaveBeenCalled();
  });

  it('400s subject breakdown with a missing/invalid groupBy (admin)', async () => {
    adminState = true;
    const res = fakeRes();
    await engagement(fakeReq('?subject=acc-bel-001&groupBy=teams'), res, undefined);
    expect(res._status).toBe(400);
    expect(querySubjectBreakdown).not.toHaveBeenCalled();
  });

  it('serves subject breakdown for an admin and threads the optional user filter (TL addendum)', async () => {
    adminState = true;
    const res = fakeRes();
    await engagement(fakeReq('?subject=acc-bel-001&groupBy=session&user=alice'), res, undefined);
    expect(res._status ?? 200).toBe(200);
    // t/4962: the 6th arg is the analytics exclusion options (none requested here).
    expect(querySubjectBreakdown).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'acc-bel-001', 'session', 'alice', {});
    expect(JSON.parse(res._body!)).toEqual({ rows: [{ user: 'alice', engagedMs: 100, visits: 2 }] });
    expect(queryEngagement).not.toHaveBeenCalled();
  });

  // ── Session scope (§7.1) — admin-only ──
  it('403s a non-admin ?session= request', async () => {
    const res = fakeRes();
    await engagement(fakeReq('?session=s1'), res, undefined);
    expect(res._status).toBe(403);
    expect(queryEngagement).not.toHaveBeenCalled();
  });

  it('serves a session-scoped tree for an admin and passes session through', async () => {
    adminState = true;
    const res = fakeRes();
    await engagement(fakeReq('?session=s1'), res, undefined);
    expect(res._status ?? 200).toBe(200);
    expect(queryEngagement).toHaveBeenCalledWith(expect.any(String), expect.any(String), CAMPS, { user: undefined, session: 's1', includeSessions: true });
  });

  // ── Response shaping / gating of users + sessions (§7.2) ──
  it('t/592: refuses a non-admin base request (the site aggregate is admin-only), with no query', async () => {
    const res = fakeRes();
    await engagement(fakeReq(''), res, undefined);
    expect(res._status).toBe(403);
    expect(queryEngagement).not.toHaveBeenCalled();
  });

  it('includes users and sessions for an admin base request', async () => {
    adminState = true;
    const res = fakeRes();
    await engagement(fakeReq(''), res, undefined);
    expect(queryEngagement).toHaveBeenCalledWith(expect.any(String), expect.any(String), CAMPS, { user: undefined, session: undefined, includeSessions: true });
    const body = JSON.parse(res._body!);
    expect(body.users).toEqual(ENGAGE_RESULT.users);
    expect(body.sessions).toEqual(ENGAGE_RESULT.sessions);
  });

  it('403s a non-admin querying another user (existing gating unchanged)', async () => {
    const res = fakeRes();
    await engagement(fakeReq('?user=someone-else'), res, undefined);
    expect(res._status).toBe(403);
    expect(queryEngagement).not.toHaveBeenCalled();
  });

  // t/593: the caller id is the request context's storage id (a staging X-Test-Persona run is that persona),
  // not a re-derivation from the Easy Auth headers.
  const persona = { principalName: 'persona-ana@test', idp: 'test', storageUserId: 'persona-ana', isAnonymous: false };

  it('t/593: a signed-in non-admin (e.g. a staging persona) reads their own activity, keyed by the context id', async () => {
    const res = fakeRes();
    await runWithUser(persona, () => engagement(fakeReq('?user=persona-ana'), res, undefined));
    expect(res._status).toBe(200);
    expect(queryEngagement).toHaveBeenCalledWith(expect.any(String), expect.any(String), CAMPS, expect.objectContaining({ user: 'persona-ana', includeSessions: false }));
    const body = JSON.parse(res._body!);
    expect(body.users).toBeUndefined();
  });

  it('t/593: the same persona is refused for another user', async () => {
    const res = fakeRes();
    await runWithUser(persona, () => engagement(fakeReq('?user=persona-bob'), res, undefined));
    expect(res._status).toBe(403);
    expect(queryEngagement).not.toHaveBeenCalled();
  });

  it("t/593: an anonymous context is refused even when it names its own storage id; outside any context the id is '_local' and refused", async () => {
    const anon = { principalName: '', idp: '', storageUserId: 'anon-1234', isAnonymous: true };
    const res1 = fakeRes();
    await runWithUser(anon, () => engagement(fakeReq('?user=anon-1234'), res1, undefined));
    expect(res1._status).toBe(403);
    const res2 = fakeRes();
    await engagement(fakeReq('?user=_local'), res2, undefined);
    expect(res2._status).toBe(403);
    expect(queryEngagement).not.toHaveBeenCalled();
  });
});

describe('GET /api/analytics/engagement under a non-AI topic (t/1969 S5)', () => {
  it('builds the camp set from the request topic, not the AI list', async () => {
    adminState = true;
    queryEngagement.mockReset().mockResolvedValue(ENGAGE_RESULT);
    const { router, handlers } = makeRouter();
    registerSessionRoutes(router as never, { broadcastEvent: vi.fn(), topic: { current: async () => nonAiTopicContext() } } as never);
    await handlers['GET /api/analytics/engagement'](fakeReq(''), fakeRes(), undefined);
    const camps = queryEngagement.mock.calls[0][2] as ReadonlySet<string>;
    expect([...camps].sort()).toEqual(['cc', 'reg', 'utl']);
    expect(camps.has('acc')).toBe(false);
  });
});
