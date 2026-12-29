// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3673: the REAL 'community-submit' handler against the REAL hosted server gates and submit route, over HTTP
// (AUTH_OPTIONAL, server.ts's order). The community store is a recording fake. Electron's two fetches are doubles:
// `net.fetch` sends no cookies (what failed for every desktop user), and the partition's `fetch` keeps a cookie jar
// the way the real one does (checked on Electron 45: session cookies go at restart, Max-Age ones stay).

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import crypto from 'crypto';
import type { AddressInfo } from 'net';

const { handlers, refusal, stored, jar, partitions, fetchOptions, recorded } = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => Promise<unknown>>(),
  stored: [] as { type: string; userId: string }[],
  refusal: { next: null as Error | null },
  jar: new Map<string, { value: string; persistent: boolean }>(),
  partitions: [] as string[],
  fetchOptions: [] as RequestInit[],
  recorded: [] as unknown[],
}));

async function jarFetch(url: string, init: RequestInit): Promise<Response> {
  fetchOptions.push(init);
  const headers = new Headers(init.headers);
  if (init.credentials === 'include' && jar.size) headers.set('cookie', [...jar].map(([n, c]) => `${n}=${c.value}`).join('; '));
  const res = await fetch(url, { ...init, headers });
  for (const line of res.headers.getSetCookie()) {
    const [pair, ...attrs] = line.split(';');
    const eq = pair.indexOf('=');
    jar.set(pair.slice(0, eq), { value: pair.slice(eq + 1), persistent: attrs.some((a) => a.trim().startsWith('Max-Age=')) });
  }
  return res;
}
const restartApp = () => { for (const [n, c] of jar) if (!c.persistent) jar.delete(n); };

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  net: { fetch: (url: string, init: RequestInit) => fetch(url, init) },
  session: { fromPartition: (name: string) => { partitions.push(name); return { fetch: jarFetch }; } },
}));
vi.mock('../ipc/trustedHandle.js', () => ({ trustedHandle: (c: string, h: (...a: unknown[]) => Promise<unknown>) => handlers.set(c, h) }));
vi.mock('../communityReviewIO.js', () => ({ isAzureReviewConfigured: () => false }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: unknown) => recorded.push(e) }) }));
vi.mock('../../server/logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r', getRequestContext: () => undefined };
});
vi.mock('../../server/community/community.js', async () => {
  const { getStorageUserId } = await import('../../server/security/userContext.js');
  return { submitToCommunity: async (type: string) => { if (refusal.next) throw refusal.next; stored.push({ type, userId: getStorageUserId() }); return { submissionId: `s${stored.length}` }; } };
});

import { registerCommunityHandlers } from '../ipc/communityHandlers.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { registerCommunityRoutes } from '../../server/routes/community.js';
import { duplicateSubmissionError } from '../../server/community/duplicateSubmission.js';
import { isAlreadyCommunityError } from '../../renderer/lib/isCommunityDebate.js';
import type { ServerCtx } from '../../server/routes/context.js';
import { handleAnonAuthEndpoints } from '../../server/anonAuthEndpoints.js';
import { enforceAuthGate, enforceAnonRouteGuard, type AuthGateCtx } from '../../server/authGates.js';
import { anonRequestIdentity, refuseUnkeyedHostedAnonymous } from '../../server/anonRequestIdentity.js';
import { normalizedRequestPath } from '../../server/httpKit.js';
import { computeIsPublicPath } from '../../server/publicPaths.js';
import { runWithUser } from '../../server/security/userContext.js';
import { setAnonSessionSecret, clearAnonSessionSecret } from '../../server/security/anonSessionSigning.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
let submitRoute: Handler;
let server: http.Server;
let base: string;
let requests: string[] = [];
let savedAuthOptional: string | undefined;
let savedAuthDisabled: string | undefined;

beforeAll(async () => {
  savedAuthOptional = process.env.AUTH_OPTIONAL;
  savedAuthDisabled = process.env.AUTH_DISABLED;
  process.env.AUTH_OPTIONAL = '1'; // prod's mode
  delete process.env.AUTH_DISABLED;
  const ctx = { getGithubBackend: () => null, leadImage: { after: () => undefined, inFlight: () => 0 }, topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx;
  const ignore = () => undefined;
  registerCommunityRoutes({ get: ignore, put: ignore, patch: ignore, del: ignore, post: (p: string, h: Handler) => { if (p === '/api/community/submit') submitRoute = h; } } as never, ctx);
  server = http.createServer((req, res) => {
    const urlPath = normalizedRequestPath(req);
    requests.push(urlPath);
    if (handleAnonAuthEndpoints(req, res, urlPath, true)) return;
    const gctx: AuthGateCtx = { urlPath, isPublicPath: computeIsPublicPath(urlPath), authDisabled: false, authOptional: true, principalName: '', idp: '' };
    if (enforceAuthGate(req, res, gctx, { getAuthorizedUsers: () => null, isUserAuthorized: () => true })) return;
    if (enforceAnonRouteGuard(req, res, gctx)) return;
    if (refuseUnkeyedHostedAnonymous(req, res, gctx)) return;
    const anon = anonRequestIdentity(req);
    const user = { principalName: '_local', idp: '_local', storageUserId: anon.storageUserId, isAnonymous: true, anonymousSessionId: anon.anonymousSessionId };
    void runWithUser(user as never, async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      await submitRoute(req, res, JSON.parse(Buffer.concat(chunks).toString('utf-8')));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  registerCommunityHandlers(BUILTIN_AI_CONTEXT);
});
afterAll(async () => {
  if (savedAuthOptional === undefined) delete process.env.AUTH_OPTIONAL; else process.env.AUTH_OPTIONAL = savedAuthOptional;
  if (savedAuthDisabled !== undefined) process.env.AUTH_DISABLED = savedAuthDisabled;
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  setAnonSessionSecret(crypto.randomBytes(32));
  refusal.next = null; jar.clear(); stored.length = 0; partitions.length = 0; fetchOptions.length = 0; recorded.length = 0; requests = [];
});

const share = (type = 'debate', to = base) => handlers.get('community-submit')!(null, to, { type, data: { id: 'made-up' } });
const SUBMIT = '/api/community/submit';
const MINT = '/api/auth/anonymous';

describe('community-submit against the hosted session guard (t/3673)', () => {
  it('is refused, starts a session and submits exactly once', async () => {
    await expect(share()).resolves.toEqual({ submissionId: 's1' });
    expect(requests).toEqual([SUBMIT, MINT, SUBMIT]);
    expect(stored).toHaveLength(1);
    expect(stored[0].userId).toMatch(/^anon-/);
    expect(new Set(partitions)).toEqual(new Set(['persist:community']));
    for (const o of fetchOptions) expect(o).toMatchObject({ credentials: 'include', redirect: 'error' });
  });

  it('a second share reuses the session', async () => {
    await share();
    requests = [];
    await share('chat');
    expect(requests).toEqual([SUBMIT]);
    expect(stored[1].userId).toBe(stored[0].userId);
  });

  it('after an app restart the stored id alone is enough: same visitor, no new session', async () => {
    await share();
    restartApp();
    expect(jar.has('auth_anonymous')).toBe(false); // gone with the app, as in Electron
    requests = [];
    await share('oped');
    expect(requests).toEqual([SUBMIT]);
    expect(stored[1].userId).toBe(stored[0].userId);
  });

  it('a refused session start shows the server\'s sentence, not the code, and sends nothing more', async () => {
    clearAnonSessionSecret();
    const failure = await share().then(() => null, (e: Error) => e);
    expect(failure?.message).toBe('Couldn\'t share. Anonymous sessions are temporarily unavailable. Sign in to continue, or try again later.');
    expect(requests).toEqual([SUBMIT, MINT]);
    expect(stored).toHaveLength(0);
  });

  // t/3674: the renderer's own predicate reads the message as IPC delivers it.
  it.each(['already-submitted', 'already-community-item'] as const)('a repeat share refused as %s is a short line the app recognises', async (reason) => {
    refusal.next = duplicateSubmissionError(reason, 'debate');
    const failure = await share().then(() => null, (e: Error) => e);
    expect(failure?.message).toBe(`Already shared to the community. (${reason})`);
    expect(isAlreadyCommunityError(new Error(`Error invoking remote method 'community-submit': Error: ${failure!.message}`))).toBe(true);
  });

  it('records no cookie value', async () => {
    await share();
    const value = jar.get('anon_session_id')!.value;
    expect(recorded.length).toBeGreaterThan(0);
    expect(JSON.stringify(recorded)).not.toContain(value);
  });
});

describe('community-submit answers that are not retried (t/3673)', () => {
  const answering = async (status: number, body: unknown, run: (url: string) => Promise<void>) => {
    const paths: string[] = [];
    const other = http.createServer((req, res) => {
      paths.push(req.url!);
      res.writeHead(req.url === MINT ? status : 401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(req.url === MINT ? body : status === 401 ? body : { error: 'Anonymous session required', reason: 'no_session' }));
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    try {
      await run(`http://127.0.0.1:${(other.address() as AddressInfo).port}`);
    } finally {
      await new Promise<void>((r) => other.close(() => r()));
    }
    return paths;
  };

  it('a 401 for another reason starts no session', async () => {
    const paths = await answering(401, { error: 'Sign in required', reason: 'sign_in' }, async (url) => {
      await expect(share('debate', url)).rejects.toThrow('Sign in required');
    });
    expect(paths).toEqual([SUBMIT]);
  });

  it('a 429 from the session start shows its message', async () => {
    const message = 'Too many new sessions from this address. Try again later, or sign in.';
    const paths = await answering(429, { error: 'anon_session_rate_limited', message }, async (url) => {
      await expect(share('debate', url)).rejects.toThrow(`Couldn't share. ${message}`);
    });
    expect(paths).toEqual([SUBMIT, MINT]);
  });
});
