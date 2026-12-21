// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2415 (Security, t/2411): POST /api/community/submit on a HOSTED site refuses a caller whose storage id is `_local` (no session) with 401 no_session,
// before the GitHub pre-flight and before the rate bucket is charged. A caller with an anonymous cookie, and the local AUTH_DISABLED server, still reach it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({
  userId: 'anon-1', authDisabled: false,
  submitToCommunity: vi.fn(), checkRate: vi.fn(), calls: [] as string[],
}));
vi.mock('../community/community.js', () => ({ submitToCommunity: h.submitToCommunity, isAdmin: () => false }));
vi.mock('../logger.js', () => ({ log: { server: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } } }));
vi.mock('../security/userContext.js', () => ({
  getStorageUserId: () => h.userId, isAnonymousUser: () => false, getStableId: () => undefined, isAuthDisabledMode: () => h.authDisabled,
}));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: (...a: unknown[]) => h.checkRate(...a) }));
vi.mock('../security/rateLimitResponse.js', () => ({ rateLimitResponseBody: () => ({}) }));
vi.mock('../storage/fileIO.js', () => ({ getUserContentBackend: vi.fn() }));
vi.mock('../community/communityOpedShares.js', () => ({ revokeCommunityOpedShare: vi.fn(), getCommunityOpedShareEntry: vi.fn() }));
vi.mock('../storage/communityOpedShareStore.js', () => ({ deletePublicCommunityOpEd: vi.fn() }));

import { registerCommunityRoutes } from '../routes/community.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void> | void;
let githubChecked = false;
function submitHandler(): Handler {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
  registerCommunityRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never,
    { getGithubBackend: () => { githubChecked = true; return null; }, topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
  return handlers['POST /api/community/submit'];
}
function fakeRes() {
  const out = { status: 0, body: '', headers: {} as Record<string, string> };
  const res = {
    writeHead: vi.fn((s: number) => { out.status = s; }), setHeader: (n: string, v: string) => { out.headers[n.toLowerCase()] = v; },
    end: vi.fn((b?: string) => { out.body = b ?? ''; }), headersSent: false, writableEnded: false,
  } as unknown as ServerResponse;
  return { res, out };
}
const BODY = { type: 'chat', data: { id: 'c1', title: 'T' } };

beforeEach(() => {
  h.userId = 'anon-1'; h.authDisabled = false; githubChecked = false;
  h.submitToCommunity.mockReset().mockResolvedValue({ submissionId: 'sub-1' });
  h.checkRate.mockReset().mockReturnValue({ allowed: true });
});

describe('POST /api/community/submit with no session (t/2415)', () => {
  it('a hosted request whose storage id is _local gets 401 no_session, and nothing is charged or called', async () => {
    h.userId = '_local';
    const { res, out } = fakeRes();
    await submitHandler()({} as IncomingMessage, res, BODY);
    expect(out.status).toBe(401);
    expect(JSON.parse(out.body)).toEqual({ error: 'Anonymous session required', reason: 'no_session' });
    expect(out.headers['x-auth-reason']).toBe('no_session');
    expect(h.checkRate).not.toHaveBeenCalled(); // no rate slot consumed
    expect(githubChecked).toBe(false);          // before the GitHub pre-flight
    expect(h.submitToCommunity).not.toHaveBeenCalled();
  });

  it('a caller with an anonymous cookie (its own storage id) still reaches submitToCommunity, charged to its own bucket', async () => {
    const { res, out } = fakeRes();
    await submitHandler()({} as IncomingMessage, res, BODY);
    expect(out.status).not.toBe(401);
    expect(h.checkRate).toHaveBeenCalledWith('community-submit:anon-1', 5, 3_600_000);
    expect(h.submitToCommunity).toHaveBeenCalledTimes(1);
  });

  it('the local AUTH_DISABLED server (every request is _local by design) still reaches submitToCommunity', async () => {
    h.userId = '_local'; h.authDisabled = true;
    const { res, out } = fakeRes();
    await submitHandler()({} as IncomingMessage, res, BODY);
    expect(out.status).not.toBe(401);
    expect(h.checkRate).toHaveBeenCalledWith('community-submit:_local', 5, 3_600_000);
    expect(h.submitToCommunity).toHaveBeenCalledTimes(1);
  });
});
