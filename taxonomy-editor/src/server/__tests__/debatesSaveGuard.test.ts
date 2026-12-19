// @vitest-environment node

/**
 * t/927 (t/925): PUT /api/debates, through the real handler.
 *  - a body with `community_metadata` and no `copied_from_community` is refused: 409, one WARN carrying the debate id,
 *    nothing written;
 *  - an intentional copy (copied_from_community) and a plain personal debate are saved;
 *  - an anonymous save logs one `Debate session saved` line with debate id, bytes and backend, and no identity.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const saveDebateSession = vi.fn(async () => undefined);
vi.mock('../storage/fileIO.js', () => ({ loadDebateSession: async () => { throw new Error('Debate session not found'); }, saveDebateSession: (...a: unknown[]) => (saveDebateSession as (...x: unknown[]) => unknown)(...a) })); // t/2247: loadDebateSession = the stored debate (a new one is not found)
vi.mock('../ai/aiBackends.js', () => ({}));
// t/723: the anonymous Quick Take shape gate runs BEFORE the community guard and the save. Tests about those two bypass it
// (it has its own tests); one test keeps the real gate to pin the order: an anonymous community body is refused, nothing written.
const gate = vi.hoisted(() => ({ real: false }));
vi.mock('../routes/anonDebateLimits.js', async (orig) => {
  const actual = await orig<typeof import('../routes/anonDebateLimits.js')>();
  return { ...actual, refuseAnonDebateSave: (res: never, body: unknown, topic: never) => (gate.real ? actual.refuseAnonDebateSave(res, body as never, topic) : false) };
});

import { log } from '../logger.js';
import { runWithUser } from '../security/userContext.js';
import { registerDebatesRoutes } from '../routes/debates.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void> | void;

function makeRouter() {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
  return { router: { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') }, handlers };
}

function fakeRes(): ServerResponse & { _status?: number; _body?: string } {
  const res = {
    writeHead: vi.fn((s: number) => { res._status = s; }),
    end: vi.fn((b?: string) => { res._body = b; }),
    setHeader: vi.fn(),
  } as unknown as ServerResponse & { _status?: number; _body?: string };
  return res;
}

const anon = { principalName: '', idp: '', storageUserId: 'anon-aaaa', isAnonymous: true, anonymousSessionId: 'sess-secret-1' };
const signedIn = { principalName: 'alice@example.org', idp: 'github', storageUserId: 'u-alice', isAnonymous: false };

describe('PUT /api/debates community guard and anonymous save log (t/927)', () => {
  let put: Handler;
  let warn: ReturnType<typeof vi.spyOn>;
  let info: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    saveDebateSession.mockClear();
    gate.real = false;
    warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined as never);
    info = vi.spyOn(log.server, 'info').mockImplementation(() => undefined as never);
    const { router, handlers } = makeRouter();
    registerDebatesRoutes(router as never, { leadImage: { after: () => undefined, inFlight: () => 0 }, topic: { current: async () => BUILTIN_AI_CONTEXT } } as never); // t/2279: the ctx carries the lead image trigger
    put = handlers['PUT /api/debates'];
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const call = (ctx: typeof anon | typeof signedIn, body: unknown, raw?: string) => {
    const res = fakeRes();
    const req = { __rawBody: raw } as unknown as IncomingMessage;
    return runWithUser(ctx, async () => { await put(req, res, body); return res; });
  };
  const guardWarns = () => warn.mock.calls.filter(c => (c[0] as { reason?: string })?.reason === 'community_debate_personal_put');
  const savedLines = () => info.mock.calls.filter(c => c[1] === 'Debate session saved');

  it('refuses a community debate in a personal save: 409, no write, one WARN with the debate id', async () => {
    const res = await call(signedIn, { id: 'deb-1', community_metadata: { submitted_by: 'x' } });
    expect(res._status).toBe(409);
    expect(JSON.parse(res._body!).error).toBe('community_debate_not_savable');
    expect(saveDebateSession).not.toHaveBeenCalled();
    expect(guardWarns()).toHaveLength(1);
    expect(guardWarns()[0][0]).toMatchObject({ debateId: 'deb-1', userClass: 'signed-in' });
  });

  it('refuses the same body from an anonymous caller (guard reached with the Quick Take gate bypassed)', async () => {
    const res = await call(anon, { id: 'deb-2', community_metadata: {} });
    expect(res._status).toBe(409);
    expect(saveDebateSession).not.toHaveBeenCalled();
    expect(guardWarns()[0][0]).toMatchObject({ debateId: 'deb-2', userClass: 'anonymous' });
  });

  it('with the real anonymous gate on, an anonymous community body is refused before the guard and nothing is written', async () => {
    gate.real = true;
    const res = await call(anon, { id: 'deb-2b', community_metadata: {} });
    expect(res._status).toBe(403);
    expect(saveDebateSession).not.toHaveBeenCalled();
  });

  it('saves an intentional copy (community_metadata with copied_from_community)', async () => {
    const res = await call(signedIn, { id: 'deb-3', community_metadata: {}, copied_from_community: 'deb-orig' });
    expect(res._status).toBe(200);
    expect(saveDebateSession).toHaveBeenCalledTimes(1);
    expect(guardWarns()).toHaveLength(0);
  });

  it('saves a plain personal debate', async () => {
    const res = await call(signedIn, { id: 'deb-4' });
    expect(res._status).toBe(200);
    expect(saveDebateSession).toHaveBeenCalledTimes(1);
    expect(guardWarns()).toHaveLength(0);
  });

  it('an anonymous save logs one "Debate session saved" with id, bytes and backend, and no identity', async () => {
    const raw = JSON.stringify({ id: 'deb-5' });
    const res = await call(anon, { id: 'deb-5' }, raw);
    expect(res._status).toBe(200);
    const lines = savedLines();
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toMatchObject({ debateId: 'deb-5', bytes: raw.length, backend: 'anonymous-session-store' });
    const text = JSON.stringify(lines[0][0]);
    expect(text).not.toContain('sess-secret-1');
    expect(text).not.toContain('anon-aaaa');
  });

  it('a signed-in save adds no line of its own here (the store logs that one)', async () => {
    await call(signedIn, { id: 'deb-6' }, '{}');
    expect(savedLines()).toHaveLength(0);
  });

  it('a refused community save logs no "saved" line', async () => {
    await call(anon, { id: 'deb-7', community_metadata: {} }, '{}');
    expect(savedLines()).toHaveLength(0);
  });
});
