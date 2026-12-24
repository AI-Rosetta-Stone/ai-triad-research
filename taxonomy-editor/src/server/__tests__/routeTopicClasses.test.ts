// @vitest-environment node
// t/2170 step B0: every registered route has one topic class, and the one gate decides a non-default topic's request.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractRoutes } from './extractRoutes.js';
import { classifyRoute, topicRouteGate, signedInCallerMayRead, EXACT_ROUTE_ROWS, ROUTE_CLASS_PREFIXES, NOT_AVAILABLE_BODY } from '../routeTopicClasses.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const routes = extractRoutes(path.join(here, '..', 'server.ts'));

describe('the route table is fully classed (t/2170 B0)', () => {
  it('every registered route has a class: add a row to routeTopicClasses.ts, on purpose', () => {
    const unclassed = routes.filter((r) => classifyRoute(r.method, r.path) === undefined).map((r) => `${r.method} ${r.path}`);
    expect(unclassed).toEqual([]);
  });

  it('every prefix rule and every exact row matches at least one registered route (no stale rule)', () => {
    const unusedPrefix = ROUTE_CLASS_PREFIXES.filter((p) => !routes.some((r) => r.path === p || r.path.startsWith(p + '/')));
    expect(unusedPrefix).toEqual([]);
    const unusedExact = Object.keys(EXACT_ROUTE_ROWS).filter((k) => !routes.some((r) => `${r.method} ${r.path}` === k));
    expect(unusedExact).toEqual([]);
  });

  it('a prefix stops at a segment boundary: /api/taxonomy-dir is its own rule, not /api/taxonomy', () => {
    expect(classifyRoute('GET', '/api/taxonomy/x')).toBe('default-only');
    expect(classifyRoute('GET', '/api/taxonomy-dirs')).toBe('default-only');
    expect(classifyRoute('GET', '/api/taxonomyzzz')).toBeUndefined();
  });

  it('the only `topic` routes are the ones whose handler already reads the request topic (a short list that grows with step B)', () => {
    const topicRoutes = routes.filter((r) => classifyRoute(r.method, r.path) === 'topic').map((r) => `${r.method} ${r.path}`);
    expect([...topicRoutes].sort()).toEqual(['GET /api/config/client', 'GET /api/conflicts', 'GET /api/conflicts/clusters', 'GET /api/container-mentions/:containerId', 'GET /api/cruxes', 'GET /api/data/available', 'GET /api/edges', 'GET /api/edges/:index', 'GET /api/entity/:ref', 'GET /api/lineage-categories', 'GET /api/lineage-info', 'GET /api/node-source-index/:nodeId', 'GET /api/nodes/:id/aligned', 'GET /api/organizations/:id/edges', 'GET /api/organizations/by-topic/:topicRef', 'GET /api/policy-registry', 'GET /api/source-documents/:docId', 'GET /api/source-documents/:docId/file', 'GET /api/source-evidence-index', 'GET /api/taxonomy/:pov', 'GET /api/taxonomy/synthetic/:pov', 'GET /api/topic', 'GET /api/topic/page-copy', 'GET /api/topic/personas', 'GET /api/topic/source-marks', 'POST /api/analytics/event', 'POST /api/embeddings/compute']);
  });

  // t/3092 criterion 4 (Security t/3095#3): `site` lets a second topic's request through to a handler that does not read the request topic, so a SAVING route classed `site` would
  // write the default topic's stores. A new non-GET `site` route needs a line here, and the reviewer checks that it writes nothing that belongs to a topic.
  it('the non-GET `site` routes are exactly this list', () => {
    const written = routes.filter((r) => r.method !== 'GET' && classifyRoute(r.method, r.path) === 'site').map((r) => `${r.method} ${r.path}`);
    expect([...written].sort()).toEqual([
      'DELETE /api/admin/allowlist/:userId',
      'DELETE /api/admin/flags/:name',
      'DELETE /api/admin/paid-fallback-key',
      'DELETE /api/keys/:backend/:index',
      'POST /api/admin/allowlist',
      'POST /api/admin/config/reload',
      'POST /api/admin/errors',
      'POST /api/admin/feedback',
      'POST /api/admin/paid-fallback-key',
      'POST /api/admin/rotate-keys',
      'POST /api/admin/telemetry',
      'POST /api/ai/chat-stream',
      'POST /api/ai/generate',
      'POST /api/ai/search',
      'POST /api/ai/temperature',
      'POST /api/diagnostics/sw-state',
      'POST /api/embeddings/query',
      'POST /api/focus-node',
      'POST /api/keys',
      'POST /api/keys/:backend/add',
      'POST /api/keys/delete',
      'POST /api/keys/delete-all',
      'POST /api/keys/validate',
      'POST /api/keys/verify-stored',
      'POST /api/models/refresh',
      'POST /debug/events',
      'POST /focus-node',
      'POST /internal/canary/loop-sampler/report',
      'POST /internal/canary/loop-sampler/start',
      'PUT /api/admin/config',
      'PUT /api/admin/flags/:name',
    ]);
  });

  it('the aligned route is default-only until it asks for the request topic (t/2170 B)', () => {
    expect(classifyRoute('GET', '/api/nodes/:id/aligned')).toBe('topic');
  });
});

describe('topicRouteGate (t/2170 B0)', () => {
  const base = { topicId: 'energy', defaultTopicId: 'ai-policy', anonymous: false, allowsAnonymousReading: false } as const;

  it('the default topic always passes, whatever the class', () => {
    for (const routeClass of ['topic', 'site', 'default-only', undefined, null] as const) {
      expect(topicRouteGate({ ...base, topicId: 'ai-policy', routeClass, anonymous: true })).toBe('pass');
    }
  });

  it('an anonymous caller of a gated topic gets the unknown-topic refusal, whatever the route (even a topic route and a missing one)', () => {
    for (const routeClass of ['topic', 'site', 'default-only', undefined, null] as const) {
      expect(topicRouteGate({ ...base, anonymous: true, routeClass })).toBe('unknown-topic');
    }
  });

  it('a default-only route, and a route with no class (fail closed), is not available for a non-default topic', () => {
    expect(topicRouteGate({ ...base, routeClass: 'default-only' })).toBe('not-available');
    expect(topicRouteGate({ ...base, routeClass: undefined })).toBe('not-available');
    expect(topicRouteGate({ ...base, routeClass: 'default-only', anonymous: true, allowsAnonymousReading: true })).toBe('not-available');
  });

  it('topic and site routes pass, and so does a request that matches no route (the static shell)', () => {
    expect(topicRouteGate({ ...base, routeClass: 'topic' })).toBe('pass');
    expect(topicRouteGate({ ...base, routeClass: 'site' })).toBe('pass');
    expect(topicRouteGate({ ...base, routeClass: null })).toBe('pass');
    expect(topicRouteGate({ ...base, routeClass: 'topic', anonymous: true, allowsAnonymousReading: true })).toBe('pass');
  });

  it('the fixed body names no route and no topic', () => {
    expect(JSON.stringify(NOT_AVAILABLE_BODY)).toBe('{"error":"Not available for this topic","code":"topic_route_unavailable"}');
  });
});

describe('server.ts wiring (a source pin: a fake context would not see it)', () => {
  const src = fs.readFileSync(path.join(here, '..', 'server.ts'), 'utf8');
  it('the gate runs AFTER the readiness gate and BEFORE the router dispatch, and writes the unknown-topic answer through the one writer', () => {
    const ready = src.indexOf('refuseUnavailableTopic(req, res, STATIC_DIR)');
    const gate = src.indexOf('topicRouteGate({');
    const dispatch = src.indexOf('await dispatchMatchedRoute(req, res, route, reqPath);');
    expect(ready).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(ready);
    expect(dispatch).toBeGreaterThan(gate);
    expect(src).toMatch(/if \(topicVerdict === 'unknown-topic'\) \{ refuseUnknownTopic\(req, res, STATIC_DIR\); return; \}/);
  });
  it('the terminal upgrade is refused under a non-default topic prefix before it is allowed', () => {
    const terminal = src.indexOf("url.pathname === '/ws/terminal'");
    const refuse = src.indexOf('topicIdForRequest(wsPrefix, topicRegistry.defaultId) !== topicRegistry.defaultId', terminal);
    const allowed = src.indexOf('isTerminalWebSocketAllowed(req)', terminal);
    expect(refuse).toBeGreaterThan(terminal);
    expect(allowed).toBeGreaterThan(refuse);
  });
});

describe('the table rules (Platform Architect p/475#61)', () => {
  it('every explicit row carries a reason, and a prefix rule can only class a route default-only', () => {
    for (const [key, row] of Object.entries(EXACT_ROUTE_ROWS)) {
      expect(row.reason.length, key).toBeGreaterThan(10);
      expect(['site', 'topic']).toContain(row.class);
    }
    const viaPrefixOnly = routes.filter((r) => EXACT_ROUTE_ROWS[`${r.method} ${r.path}`] === undefined);
    for (const r of viaPrefixOnly) expect(classifyRoute(r.method, r.path), `${r.method} ${r.path}`).toBe('default-only');
  });

  it('a route that uses the request topic in any way is not `site`: the flight-recorder dump routes, the admin dump route and support are default-only', () => {
    for (const r of routes.filter((x) => x.path.startsWith('/api/flight-recorder') || x.path.startsWith('/api/support') || x.path === '/api/admin/flight-recorder/dump')) {
      expect(classifyRoute(r.method, r.path), `${r.method} ${r.path}`).toBe('default-only');
    }
  });
});

describe('the unknown-topic refusal of the gate equals the prefix refusal (p/475#61 change 3)', () => {
  const src = fs.readFileSync(path.join(here, '..', 'server.ts'), 'utf8');
  it('the prefix step and the gate write it through the same writer; the unavailable refusal is 403 with no-store and a code', () => {
    const prefixStep = src.indexOf("Refused a request for an unknown or malformed topic id");
    expect(src.slice(prefixStep, prefixStep + 200)).toContain('refuseUnknownTopic(req, res, STATIC_DIR)');
    expect(src).toContain("res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });");
    const writer = fs.readFileSync(path.join(here, '..', 'topicPrefix.ts'), 'utf8');
    expect(writer).toContain("res.writeHead(404, { 'Content-Type': 'application/json', Vary: 'Accept' });");
    expect(writer).toContain('JSON.stringify(UNKNOWN_TOPIC_BODY)');
  });
});

describe('rows moved to default-only, and the six that came back to site (Platform Architect p/475#63, t/2170#23-26)', () => {
  const STILL_DEFAULT_ONLY = [
    'GET /api/preferences', 'PUT /api/preferences', // storage classes preferences/<userId> as a per-topic kind: a save under another topic would write the DEFAULT topic's preferences
    'GET /api/admin/errors/:id', // also lists flight-recorder dump ids, which are per topic since K3b (Platform Architect p/475#67)
    'GET /api/ps-prompts', 'GET /api/ps-prompts/:name', // the AI topic's prompt files from the image
  ];
  const BACK_TO_SITE = [ // ServerStorage ruled the feedback inbox and the error list site-level roots (t/2170#25, `60712b9d5`, on main in #7904)
    'POST /api/admin/feedback', 'GET /api/admin/feedback', 'POST /api/admin/errors', 'GET /api/admin/errors', 'GET /api/admin/errors/summary',
    'GET /api/admin/health', // reads the two site lists, the admin list, the readiness snapshot and the counters; no topic's data (its reason says so)
  ];
  it('the five that stay (preferences x2, error detail, ps-prompts x2) are registered, default-only, and have no explicit site row', () => {
    for (const key of STILL_DEFAULT_ONLY) {
      expect(routes.some((r) => `${r.method} ${r.path}` === key), key).toBe(true);
      const [method, pattern] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)];
      expect(classifyRoute(method, pattern), key).toBe('default-only');
      expect(EXACT_ROUTE_ROWS[key], key).toBeUndefined();
    }
  });
  it('the six (five feedback and error rows, and admin health) are explicit site rows again, each with its reason', () => {
    for (const key of BACK_TO_SITE) {
      expect(routes.some((r) => `${r.method} ${r.path}` === key), key).toBe(true);
      expect(EXACT_ROUTE_ROWS[key]?.class, key).toBe('site');
      expect(EXACT_ROUTE_ROWS[key]?.reason, key).toMatch(/site-level|site health view/);
    }
  });
  it('preferences cannot be written under another topic: the gate answers a non-default topic with the unavailable refusal', () => {
    expect(topicRouteGate({ topicId: 'energy', defaultTopicId: 'ai-policy', routeClass: classifyRoute('PUT', '/api/preferences'), anonymous: false, allowsAnonymousReading: false })).toBe('not-available');
  });
});

describe('signedInCallerMayRead: who may read a non-public topic (D-211 b, t/2590)', () => {
  const admin = (s: string | undefined): boolean => s === 'github:1';
  const base = { topicId: 'energy', defaultTopicId: 'ai-policy', stableId: 'github:42', isAdminStableId: admin, singleOperator: false } as const;
  const closed = (readers?: string[]) => ({ anonymousReading: false, ...(readers ? { readers } : {}) });

  it('the default topic, a topic open to anonymous readers and single-operator local mode are open to a signed-in caller', () => {
    expect(signedInCallerMayRead({ ...base, topicId: 'ai-policy', entry: undefined })).toBe(true);
    expect(signedInCallerMayRead({ ...base, entry: { anonymousReading: true } })).toBe(true);
    expect(signedInCallerMayRead({ ...base, entry: closed(), singleOperator: true })).toBe(true);
  });
  it('a closed topic: an admin and a listed caller read it (normalized: case and spaces), a stranger does not', () => {
    expect(signedInCallerMayRead({ ...base, stableId: 'github:1', entry: closed() })).toBe(true);
    expect(signedInCallerMayRead({ ...base, entry: closed(['github:42']) })).toBe(true);
    expect(signedInCallerMayRead({ ...base, stableId: ' GitHub:42 ', entry: closed(['github:42']) })).toBe(true);
    expect(signedInCallerMayRead({ ...base, entry: closed(['github:43']) })).toBe(false);
  });
  it('an empty or absent readers list is admins only; a caller with no stable id, or a topic with no entry, is refused', () => {
    expect(signedInCallerMayRead({ ...base, entry: closed([]) })).toBe(false);
    expect(signedInCallerMayRead({ ...base, entry: closed() })).toBe(false);
    expect(signedInCallerMayRead({ ...base, stableId: undefined, entry: closed(['github:42']) })).toBe(false);
    expect(signedInCallerMayRead({ ...base, entry: undefined })).toBe(false);
  });
  it('a prefix or substring of a listed id never matches', () => {
    expect(signedInCallerMayRead({ ...base, stableId: 'github:4', entry: closed(['github:42']) })).toBe(false);
    expect(signedInCallerMayRead({ ...base, stableId: 'github:42', entry: closed(['github:421']) })).toBe(false);
  });
  it('EVERY `topic` row is refused with the unknown-topic answer to a signed-in non-reader (the gate runs before the route class), Security p/93#617', () => {
    const rows = Object.entries(EXACT_ROUTE_ROWS).filter(([, r]) => r.class === 'topic').map(([k]) => k);
    expect(rows.length).toBeGreaterThan(10);
    for (const key of rows) {
      const cls = classifyRoute(key.split(' ')[0], key.slice(key.indexOf(' ') + 1));
      expect(topicRouteGate({ topicId: 'energy', defaultTopicId: 'ai-policy', routeClass: cls, anonymous: true, allowsAnonymousReading: false }), key).toBe('unknown-topic');
    }
  });
  it('server.ts feeds the three gates through callerMayReadTopic (a source pin: a fake context would not see it)', () => {
    const src = fs.readFileSync(path.join(here, '..', 'server.ts'), 'utf8');
    expect(src.match(/callerMayReadTopic\(/g)?.length).toBe(3); // the two HTTP gates and the WebSocket helper; the composition is built once from topicCallerGate.ts
    expect(src).toMatch(/hasPrincipal: \(principalName !== '' \|\| process\.env\.AUTH_DISABLED === '1'\) && callerMayReadTopic\(getRequestTopicId\(\), getRequestStableId\(req\)\)/);
    expect(src).toMatch(/\|\| !callerMayReadTopic\(getRequestTopicId\(\), getRequestStableId\(req\)\),/);
    expect(src).toContain('return getWebSocketUserId(req) !== null && callerMayReadTopic(topicId, getRequestStableId(req));');
    expect(src).toContain('hasPrincipal: webSocketCallerMayRead(req, wsTopicId),');
  });
});
