// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3812 (PI D-336): POST /api/community/submit refuses a Test my draft debate before anything is stored or charged, and logs none of it.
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
import { log } from '../logger.js';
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
const submit = async (data: unknown) => {
  const { res, out } = fakeRes();
  await submitHandler()({} as IncomingMessage, res, { type: 'debate', data });
  return out;
};

beforeEach(() => {
  vi.clearAllMocks();
  h.submitToCommunity.mockResolvedValue({ submissionId: 'sub-1' });
  h.checkRate.mockReturnValue({ allowed: true });
});

describe('POST /api/community/submit with a Test my draft debate (t/3812)', () => {
  it('is refused with 422: nothing submitted, no rate slot spent, no debate text in the answer or the logs', async () => {
    const out = await submit({ id: 'd1', title: 'SECRET-TITLE', use: 'test_draft' });

    expect(out.status).toBe(422);
    expect(JSON.parse(out.body).code).toBe('test_draft_not_shareable');
    expect(h.submitToCommunity).not.toHaveBeenCalled();
    expect(h.checkRate).not.toHaveBeenCalled();
    expect(out.body + JSON.stringify([log.server.info, log.server.warn, log.server.error].map((f) => vi.mocked(f).mock.calls))).not.toContain('SECRET');
  });

  it.each([undefined, 'explore'])('an ordinary debate (use %s) is still accepted', async (use) => {
    const out = await submit({ id: 'd1', title: 'T', use });

    expect(out.status).not.toBe(422);
    expect(h.submitToCommunity).toHaveBeenCalledTimes(1);
  });
});
