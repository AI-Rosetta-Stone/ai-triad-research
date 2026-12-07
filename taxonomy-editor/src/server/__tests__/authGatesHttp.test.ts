// @vitest-environment node
// t/616 (closes t/489's gap; TL p/16#376, Security p/93#69): the REAL auth gate and anonymous route guard, driven over
// real HTTP. server.ts listens on import, so the two gates moved verbatim into authGates.ts; this harness builds the
// gate context exactly as server.ts handleRequestInner does (normalizedRequestPath, computeIsPublicPath, the two env
// switches) and runs enforceAuthGate then enforceAnonRouteGuard. A request that passes both reaches a stub dispatcher
// that answers 200 "reached".
// Asserts: anonymous POST /api/oped-sets passes with the free tier on and is refused with it off; share, PUT and
// DELETE stay refused; the t/579 refusals stay (anonymous GET of the flight-recorder list, admin health, analytics).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { enforceAuthGate, enforceAnonRouteGuard, type AuthGateCtx, type AuthGateDeps } from '../authGates.js';
import { normalizedRequestPath } from '../httpKit.js';
import { computeIsPublicPath } from '../publicPaths.js';

const DEPS: AuthGateDeps = { getAuthorizedUsers: () => null, isUserAuthorized: () => true };
const ENV = ['AUTH_OPTIONAL', 'AUTH_DISABLED', 'FREE_TIER_GEMINI_KEY'];
const saved: Record<string, string | undefined> = {};
let server: http.Server;
let base: string;

beforeEach(async () => {
  for (const n of ENV) { saved[n] = process.env[n]; delete process.env[n]; }
  process.env.AUTH_OPTIONAL = '1'; // the hosted mode: sign-in optional, anonymous sessions allowed
  server = http.createServer((req, res) => {
    // As server.ts: one normalized path for the gate and the router; no EasyAuth principal (anonymous).
    const urlPath = normalizedRequestPath(req);
    const ctx: AuthGateCtx = {
      urlPath, isPublicPath: computeIsPublicPath(urlPath),
      authDisabled: process.env.AUTH_DISABLED === '1', authOptional: process.env.AUTH_OPTIONAL === '1',
      principalName: req.headers['x-test-principal'] ? String(req.headers['x-test-principal']) : '', idp: '', // a test header stands in for the EasyAuth principal
    };
    if (enforceAuthGate(req, res, ctx, DEPS)) return;
    if (enforceAnonRouteGuard(req, res, ctx)) return;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('reached'); // stands for the dispatcher and the static SPA handler
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const n of ENV) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
});

const freeTier = (on: boolean) => { if (on) process.env.FREE_TIER_GEMINI_KEY = 'AIzaFAKE-NOT-A-KEY'; else delete process.env.FREE_TIER_GEMINI_KEY; };

async function anon(method: string, path: string): Promise<{ status: number; reason: string | null; body: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { cookie: 'auth_anonymous=1; anon_session_id=0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', 'content-type': 'application/json' },
    body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
  });
  return { status: res.status, reason: res.headers.get('x-auth-reason'), body: await res.text() };
}

describe('t/616: the real gates over HTTP for anonymous op-ed create', () => {
  it('anonymous POST /api/oped-sets reaches the handler with the free tier on', async () => {
    freeTier(true);
    const r = await anon('POST', '/api/oped-sets');
    expect(r).toMatchObject({ status: 200, body: 'reached' });
  });

  it('with the free tier off it is refused 403 anon_route_blocked', async () => {
    freeTier(false);
    const r = await anon('POST', '/api/oped-sets');
    expect(r.status).toBe(403);
    expect(r.reason).toBe('anon_route_blocked');
  });

  it('only the exact POST is opened: share, rename and delete stay refused, and a trailing segment does not match', async () => {
    freeTier(true);
    for (const [m, p] of [
      ['POST', '/api/oped-sets/abc/share'], ['DELETE', '/api/oped-sets/abc/share'],
      ['PUT', '/api/oped-sets/abc'], ['DELETE', '/api/oped-sets/abc'], ['POST', '/api/oped-sets/abc'],
    ] as const) {
      const r = await anon(m, p);
      expect(`${m} ${p} ${r.status} ${r.reason}`).toBe(`${m} ${p} 403 anon_route_blocked`);
    }
  });

  it('Security p/93#69: the t/579 refusals stay (anonymous flight-recorder list, admin health, analytics query)', async () => {
    for (const on of [true, false]) {
      freeTier(on);
      for (const p of ['/api/flight-recorder/list', '/api/admin/health', '/api/analytics/query']) {
        const r = await anon('GET', p);
        expect(`${on} GET ${p} ${r.status} ${r.reason}`).toBe(`${on} GET ${p} 403 anon_route_blocked`);
        expect(r.body).not.toContain('reached');
      }
    }
  });

  it('other anonymous AI POSTs keep their free-tier behaviour (chat-stream open with the tier on, closed with it off)', async () => {
    freeTier(true);
    expect((await anon('POST', '/api/ai/chat-stream')).status).toBe(200);
    freeTier(false);
    expect((await anon('POST', '/api/ai/chat-stream')).status).toBe(403);
  });

  it('a cookie-less /api/ call to a route that needs a session gets 401 no_session (the optional-auth gate)', async () => {
    freeTier(true);
    const res = await fetch(`${base}/api/admin/health`);
    expect(res.status).toBe(401);
    expect(res.headers.get('x-auth-reason')).toBe('no_session');
  });
});

describe('t/1489: the home page is the web sign-in page (optional-auth mode)', () => {
  const bare = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { redirect: 'manual', ...init });

  it('a cookie-less GET / is served by the SPA handler, not the login page; HEAD / keeps the old page', async () => {
    const get = await bare('/');
    expect(get.status).toBe(200);
    expect(await get.text()).toBe('reached');
    const head = await bare('/', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('text/html');
  });

  it('a cookie-less deep link (a page path with a query) also reaches the SPA handler', async () => {
    expect(await (await bare('/community/draft/abc?x=1')).text()).toBe('reached');
  });

  it('a cookie-less /api call that needs a session is still 401 no_session, and a non-GET non-API request keeps the old page', async () => {
    const api = await bare('/api/taxonomy-dirs-needs-session', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(api.status).toBe(401);
    expect(api.headers.get('x-auth-reason')).toBe('no_session');
    const post = await bare('/', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(post.status).toBe(200);
    expect(await post.text()).toContain('Browse without an account');
  });

  it('GET /login serves the login page with no-store, and /login without next does not point the anonymous link back at /login', async () => {
    const res = await bare('/login');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('Browse without an account');
    expect(html).toContain('href="/.auth/anonymous"');
    expect(html).not.toContain('next=%2Flogin');
  });

  it('GET /login?next= carries a valid relative path to the anonymous link and drops an off-site one', async () => {
    const ok = await (await bare('/login?next=%2Fcommunity%2Fdraft%2Fabc')).text();
    expect(ok).toContain('/.auth/anonymous?next=%2Fcommunity%2Fdraft%2Fabc');
    const bad = await (await bare('/login?next=https%3A%2F%2Fevil.example%2F')).text();
    expect(bad).toContain('href="/.auth/anonymous"');
    expect(bad).not.toContain('evil.example');
  });

  it('GET /login expires a stale EasyAuth cookie (t/940), and HEAD /login has no body', async () => {
    const res = await bare('/login', { headers: { cookie: 'AppServiceAuthSession=stale' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie') ?? '').toContain('AppServiceAuthSession=');
    const head = await bare('/login', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('a signed-in visitor at /login goes to /, and a signed-in GET / is untouched', async () => {
    const login = await bare('/login', { headers: { 'x-test-principal': 'someone' } });
    expect(login.status).toBe(302);
    expect(login.headers.get('location')).toBe('/');
    expect(await (await bare('/', { headers: { 'x-test-principal': 'someone' } })).text()).toBe('reached');
  });

  it('a guest with the anonymous cookie at /login still sees the login page (an explicit visit)', async () => {
    const res = await bare('/login', { headers: { cookie: 'auth_anonymous=1' } });
    expect(await res.text()).toContain('Browse without an account');
  });
});

describe('t/1489: required mode and the other modes are unchanged', () => {
  it('required mode (AUTH_OPTIONAL off, an authorized-users file present) still serves the login page at / and has no /login special case', async () => {
    delete process.env.AUTH_OPTIONAL;
    const REQUIRED_DEPS: AuthGateDeps = { getAuthorizedUsers: () => ({ users: [] }), isUserAuthorized: () => true };
    const srv = http.createServer((req, res) => {
      const urlPath = normalizedRequestPath(req);
      const ctx: AuthGateCtx = { urlPath, isPublicPath: computeIsPublicPath(urlPath), authDisabled: false, authOptional: false, principalName: '', idp: '' };
      if (enforceAuthGate(req, res, ctx, REQUIRED_DEPS)) return;
      res.writeHead(200); res.end('reached');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const home = await fetch(`${b}/`);
      expect(home.status).toBe(200);
      const body = await home.text();
      expect(body).not.toBe('reached');
      expect(body).not.toContain('Browse without an account'); // required mode: no anonymous link
      expect((await fetch(`${b}/api/x`)).status).toBe(403);
    } finally { await new Promise<void>((r) => srv.close(() => r())); }
  });
});
