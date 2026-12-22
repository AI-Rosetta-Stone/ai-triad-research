// @vitest-environment node
// t/2170 #31-33 (Platform Architect, Security, TL), t/2530: a GATED topic (a non-default topic whose entry does not say `anonymousReading`) must look EXACTLY like an absent one to a
// caller with no principal: the full response (status, headers including Set-Cookie and Cache-Control, body) for a request with no cookie, with a guest session, to the guest-mint
// endpoint, to an API path, to a page, to a static file and to a socket upgrade. A signed-in caller of the gated topic still reaches the route.
//
// server.ts is a script, so this composes the REAL units in the order handleRequestInner and the upgrade handler run them (prefix step, identity, the gated-topic check, THEN the mint and
// the auth gate): parseTopicPrefix, writeUnknownTopic, topicGatedForCaller, the real handleAnonAuthEndpoints and enforceAuthGate, over real HTTP and a real WebSocket. A source pin
// proves server.ts uses that order.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import http from 'http';
import type { AddressInfo } from 'net';
import { WebSocketServer, WebSocket } from 'ws';

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l(), storage: l() } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { parseTopicPrefix, topicIdForRequest, writeUnknownTopic } from '../topicPrefix.js';
import { topicGatedForCaller } from '../routeTopicClasses.js';
import { createCallerMayReadTopic } from '../topicCallerGate.js';
import { enforceAuthGate, enforceAnonRouteGuard, type AuthGateCtx, type AuthGateDeps } from '../authGates.js';
import { handleAnonAuthEndpoints } from '../anonAuthEndpoints.js';
import { normalizedRequestPath } from '../httpKit.js';
import { computeIsPublicPath } from '../publicPaths.js';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const DEFAULT_ID = 'ai-policy';
// 'gated' is on the list and does NOT allow anonymous reading; 'open' allows it; 'ghost' is not on the list.
const TOPICS = new Map<string, { anonymousReading: boolean; readers?: string[] }>([[DEFAULT_ID, { anonymousReading: false }], ['gated', { anonymousReading: false, readers: ['github:42'] }], ['open', { anonymousReading: true }]]);
// The SAME composition the three gates in server.ts run (topicCallerGate.ts, t/2590): github:1 is an admin, github:42 is a listed reader of 'gated', github:9 is neither.
const callerMayRead = createCallerMayReadTopic({ registry: { defaultId: DEFAULT_ID, has: (id) => TOPICS.has(id), forTopic: (id) => TOPICS.get(id)! }, isAdminStableId: (s) => s === 'github:1', singleOperator: () => false });
const stableOf = (req: http.IncomingMessage): string | undefined => (typeof req.headers['x-test-stable-id'] === 'string' ? req.headers['x-test-stable-id'] : undefined);
// a principal whose name starts with 'refused-' is one the site allow-list refuses (the auth gate would answer 403)
const DEPS: AuthGateDeps = { getAuthorizedUsers: () => null, isUserAuthorized: (principalName) => !principalName.startsWith('refused-') };
const principalOf = (req: http.IncomingMessage): string => String(req.headers['x-test-principal'] ?? '');

let server: http.Server;
let wss: WebSocketServer;
let routeReached = 0;
let mintReached = 0;

beforeAll(async () => {
  process.env.AUTH_OPTIONAL = '1';
  process.env.AUTH_DISABLED = '0';
  server = http.createServer((req, res) => {
    // the order of handleRequestInner: the prefix step, identity, the gated-topic check, the mint, the auth gate, the route / static
    const prefix = parseTopicPrefix(req.url ?? '/', { has: (id) => TOPICS.has(id) });
    if (prefix.kind === 'refused') { writeUnknownTopic(res); return; }
    const topicId = topicIdForRequest(prefix, DEFAULT_ID);
    const principalName = principalOf(req);
    if (topicGatedForCaller({ topicId, defaultTopicId: DEFAULT_ID, hasPrincipal: principalName !== '' && callerMayRead(topicId, stableOf(req)), allowsAnonymousReading: TOPICS.get(topicId)?.anonymousReading === true })) { writeUnknownTopic(res); return; }
    req.url = prefix.url;
    const urlPath = normalizedRequestPath(req);
    if (urlPath === '/api/auth/anonymous' || urlPath === '/.auth/anonymous') mintReached += 1;
    if (handleAnonAuthEndpoints(req, res, urlPath, true)) return;
    const ctx: AuthGateCtx = { urlPath, isPublicPath: computeIsPublicPath(urlPath), authDisabled: false, authOptional: false, principalName, idp: principalName ? 'github' : '' };
    if (enforceAuthGate(req, res, ctx, DEPS)) return;
    if (enforceAnonRouteGuard(req, res, ctx)) return;
    routeReached += 1;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`reached:${topicId}:${urlPath}`);
  });
  wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const prefix = parseTopicPrefix(req.url ?? '/', { has: (id) => TOPICS.has(id) });
    if (prefix.kind === 'refused') { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    const topicId = topicIdForRequest(prefix, DEFAULT_ID);
    // the gated-topic check runs BEFORE the 401, by the same function
    if (topicGatedForCaller({ topicId, defaultTopicId: DEFAULT_ID, hasPrincipal: principalOf(req) !== '' && callerMayRead(topicId, stableOf(req)), allowsAnonymousReading: TOPICS.get(topicId)?.anonymousReading === true })) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    if (principalOf(req) === '' && topicId !== DEFAULT_ID && !TOPICS.get(topicId)?.anonymousReading) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterAll(async () => {
  for (const c of wss.clients) c.terminate();
  await new Promise<void>((r) => wss.close(() => r()));
  await new Promise<void>((r) => server.close(() => r()));
});

interface Full { status: number; headers: Record<string, string>; body: string }
function call(method: string, p: string, headers: Record<string, string> = {}): Promise<Full> {
  return new Promise((resolve, reject) => {
    const port = (server.address() as AddressInfo).port;
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => { body += c.toString(); });
      res.on('end', () => {
        const h: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (k !== 'date' && k !== 'connection' && k !== 'keep-alive' && k !== 'transfer-encoding' && k !== 'content-length') h[k] = String(v);
        resolve({ status: res.statusCode ?? 0, headers: h, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}
function upgrade(p: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${p}`, { headers });
    ws.on('unexpected-response', (_req, res) => resolve(`HTTP ${res.statusCode}`));
    ws.on('error', (e) => resolve(`error:${String(e.message)}`));
    ws.on('open', () => { ws.close(); resolve('open'); });
  });
}

const LISTED = { 'x-test-principal': 'lister', 'x-test-stable-id': 'github:42' };
const ADMIN = { 'x-test-principal': 'boss', 'x-test-stable-id': 'github:1' };
const STRANGER = { 'x-test-principal': 'stranger', 'x-test-stable-id': 'github:9' };
const REFUSED = { 'x-test-principal': 'refused-person', 'x-test-stable-id': 'github:9' }; // signed in, not a reader, and the site allow-list refuses them
const GUEST = { cookie: 'anon_session_id=00000000-0000-4000-8000-000000000000.deadbeef' };

describe('a gated topic is indistinguishable from an absent one to a caller with no principal (t/2170#31-33)', () => {
  const REQUESTS: Array<[string, string, string, Record<string, string>]> = [
    ['an API request with no cookie', 'GET', '/api/data/available', {}],
    ['an API request with a guest session', 'GET', '/api/data/available', GUEST],
    ['the guest-mint endpoint (POST)', 'POST', '/api/auth/anonymous', {}],
    ['the guest-mint endpoint (GET)', 'GET', '/.auth/anonymous', {}],
    ['a page', 'GET', '/debate', {}],
    ['a static file', 'GET', '/assets/app.js', {}],
    ['a health path', 'GET', '/healthz', {}],
  ];
  for (const [label, method, rest, headers] of REQUESTS) {
    it(`${label}: the FULL response of /t/gated${rest} equals /t/ghost${rest}, and no guest session is minted`, async () => {
      const mintBefore = mintReached;
      const gated = await call(method, `/t/gated${rest}`, headers);
      const ghost = await call(method, `/t/ghost${rest}`, headers);
      expect(gated).toEqual(ghost);
      expect(gated.status).toBe(404);
      expect(JSON.parse(gated.body)).toEqual({ error: 'Unknown topic' });
      expect(gated.headers['set-cookie']).toBeUndefined();
      expect(mintReached).toBe(mintBefore);
    });
  }

  it('a socket upgrade: /t/gated/ws/events answers exactly as /t/ghost/ws/events (404), with no cookie and with a guest session', async () => {
    expect(await upgrade('/t/gated/ws/events')).toBe(await upgrade('/t/ghost/ws/events'));
    expect(await upgrade('/t/gated/ws/events', GUEST)).toBe(await upgrade('/t/ghost/ws/events', GUEST));
    expect(await upgrade('/t/gated/ws/events')).toBe('HTTP 404');
  });

  it('a signed-in caller of the gated topic still reaches the route (and the socket); an OPEN topic and the default topic are reachable with no principal', async () => {
    const signedIn = await call('GET', '/t/gated/api/data/available', LISTED);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body).toContain('reached:gated:/api/data/available');
    expect(await upgrade('/t/gated/ws/events', LISTED)).toBe('open');
    expect((await call('GET', '/t/open/api/data/available')).status).toBe(200);
    expect((await call('GET', '/api/data/available')).status).toBe(200);
    expect(routeReached).toBeGreaterThan(0);
  });
});

describe('a signed-in caller who may not read the topic gets EXACTLY the unknown-topic response (t/2590, PA p/475#116)', () => {
  const CALLERS: Array<[string, Record<string, string>]> = [
    ['a signed-in non-reader', STRANGER],
    ['a signed-in non-reader with a guest cookie', { ...STRANGER, ...GUEST }],
    ['a signed-in person the site allow-list refuses', REFUSED],
  ];
  const PATHS: Array<[string, string, string]> = [['an API request', 'GET', '/api/data/available'], ['the topic itself', 'GET', '/api/topic'], ['a page', 'GET', '/debate'], ['the guest-mint endpoint', 'POST', '/api/auth/anonymous']];
  for (const [who, headers] of CALLERS) {
    for (const [what, method, rest] of PATHS) {
      it(`${who}, ${what}: the FULL response of /t/gated${rest} equals /t/ghost${rest}`, async () => {
        const gated = await call(method, `/t/gated${rest}`, headers);
        const ghost = await call(method, `/t/ghost${rest}`, headers);
        expect(gated).toEqual(ghost);
        expect(gated.status).toBe(404);
        expect(JSON.parse(gated.body)).toEqual({ error: 'Unknown topic' });
      });
    }
    it(`${who}: the socket upgrade of /t/gated equals /t/ghost (404)`, async () => {
      expect(await upgrade('/t/gated/ws/events', headers)).toBe(await upgrade('/t/ghost/ws/events', headers));
      expect(await upgrade('/t/gated/ws/events', headers)).toBe('HTTP 404');
    });
  }
  it('a listed reader and an admin pass: the route is reached and the socket opens', async () => {
    for (const headers of [LISTED, ADMIN]) {
      const r = await call('GET', '/t/gated/api/data/available', headers);
      expect(r.status).toBe(200); expect(r.body).toContain('reached:gated:/api/data/available');
      expect(await upgrade('/t/gated/ws/events', headers)).toBe('open');
    }
  });
});

describe('server.ts runs the check in that order (a source pin: a fake context would not see it)', () => {
  const src = fs.readFileSync(path.join(here, '..', 'server.ts'), 'utf8');
  it('HTTP: after the identity, BEFORE the mint and the auth gate, using the one writer', () => {
    const identity = src.indexOf('const { principalName, idp } = identity;');
    const gate = src.indexOf('topicGatedForCaller({ topicId: getRequestTopicId()');
    const mint = src.indexOf('handleAnonAuthEndpoints(req, res, urlPath, authOptional, returnTopicId)');
    const authGate = src.indexOf('enforceAuthGate(req, res, authGateCtx, AUTH_GATE_DEPS)');
    expect(identity).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(identity);
    expect(mint).toBeGreaterThan(gate);
    expect(authGate).toBeGreaterThan(gate);
    expect(src.slice(gate, gate + 700)).toContain('refuseUnknownTopic(req, res, STATIC_DIR)');
  });
  it('the upgrade: after the prefix step, BEFORE isWebSocketAuthorized (the 401), by the same function', () => {
    const prefixStep = src.indexOf('const wsPrefix = parseTopicPrefix(');
    const gate = src.indexOf('topicGatedForCaller({ topicId: wsTopicId', prefixStep);
    const auth401 = src.indexOf('if (!isWebSocketAuthorized(req))', prefixStep);
    expect(gate).toBeGreaterThan(prefixStep);
    expect(auth401).toBeGreaterThan(gate);
  });
  it('local single-operator mode hides nothing: AUTH_DISABLED counts as a principal (Security t/2170#32 point 4)', () => {
    expect(src).toMatch(/hasPrincipal: \(principalName !== '' \|\| process\.env\.AUTH_DISABLED === '1'\) && callerMayReadTopic\(/); // t/2590 adds the readers check on top
  });
  // t/2590, TL p/16#1489 (#8199): ONE pin per gate, each asserting the call's whole shape, so deleting the readers check from any one gate fails exactly one of these (mutation-checked).
  it('the HTTP early gate asks callerMayReadTopic with the request topic and the request stable id', () => {
    expect(src).toContain("hasPrincipal: (principalName !== '' || process.env.AUTH_DISABLED === '1') && callerMayReadTopic(getRequestTopicId(), getRequestStableId(req))");
  });
  it('the route gate treats a caller who may not read as anonymous: `|| !callerMayReadTopic(` on the anonymous input of topicRouteGate', () => {
    const gate = src.indexOf('topicRouteGate({');
    expect(gate).toBeGreaterThan(0);
    expect(src.slice(gate, gate + 600)).toContain("anonymous: (isAnonymousUser() && process.env.AUTH_DISABLED !== '1') || !callerMayReadTopic(getRequestTopicId(), getRequestStableId(req))");
  });
  it('the upgrade takes `hasPrincipal` from webSocketCallerMayRead, which asks callerMayReadTopic with the socket topic and stable id', () => {
    const upgrade = src.indexOf('const wsTopicId');
    expect(upgrade).toBeGreaterThan(0);
    expect(src.slice(upgrade, upgrade + 800)).toContain('hasPrincipal: webSocketCallerMayRead(req, wsTopicId)');
    expect(src).toContain('return getWebSocketUserId(req) !== null && callerMayReadTopic(topicId, getRequestStableId(req));');
  });
  it('single-operator local mode (AUTH_DISABLED) lets a stranger read: the composition built with singleOperator true is open (Quality p/17#470)', () => {
    const open = createCallerMayReadTopic({ registry: { defaultId: DEFAULT_ID, has: (id) => TOPICS.has(id), forTopic: (id) => TOPICS.get(id)! }, isAdminStableId: () => false, singleOperator: () => true });
    expect(open('gated', 'github:9')).toBe(true);
    expect(callerMayRead('gated', 'github:9')).toBe(false); // the same stranger under the normal composition
  });
});
