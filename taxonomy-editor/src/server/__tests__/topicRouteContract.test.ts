// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2898 (TL design t/2889#2): the two-topic route contract. WARN MODE until 2027-01-12, then required.
//
// A route classed `topic` says it reads the REQUEST topic; nothing used to check that it does. This test holds, for EVERY `topic` route in `EXACT_ROUTE_ROWS` (so a newly classed route is
// picked up by itself), one row in a table: how its two-topic behaviour is shown.
//   - `executed`: this file runs the route's real handler for two fixture topics (the AI fixture and `nonAiTopicContext`, each with a marker the other does not have) and asserts the
//     answer holds the pack's own marker and never the other pack's, plus its Cache-Control. Differential, by behaviour.
//   - `covered`: the two-topic assertion lives in a named existing test (a file that must exist and must name the route). Not yet differential through this table; listed as a WARN
//     until 2027-01-12, after which a `covered` row fails and must become `executed` (one fix or conversion ticket per row).
// Hard from today: a `topic` route with no row fails; a row for a route that is not `topic`-class fails; a `covered` row's file must exist and name the route.
// The CALLER AXIS (Security) is also executed here: for every `topic` route URL under a GATED topic, an anonymous caller and a signed-in non-reader get the unknown-topic response byte for
// byte, and a listed reader is let through.

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { IncomingMessage, ServerResponse } from 'http';
import { EXACT_ROUTE_ROWS, topicGatedForCaller } from '../routeTopicClasses.js';
import { parseTopicPrefix, topicIdForRequest, writeUnknownTopic } from '../topicPrefix.js';
import { createCallerMayReadTopic } from '../topicCallerGate.js';
import { createRouter, normalizedRequestPath, type Handler } from '../httpKit.js';
import { registerTopicRoutes } from '../routes/topic.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';
import { DATA_RIGS, runDataRoute, AI, OTHER } from './topicRouteRigs.js';

// t/3154: the default topic reads through fileIO's process-wide backend, so that backend is faked here: an index that knows of citations, and one camp node with no link.
vi.mock('../organizations.js', async (orig) => ({
  ...(await orig<typeof import('../organizations.js')>()),
  getOrganizationById: async () => ({ id: 'org-1', name: 'accelerationist' }),
  organizationsByTopic: async () => [{ id: 'accelerationist' }],
  organizationEdges: async () => [{ source: 'org-1', target: 'accelerationist' }],
}));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  isDataAvailable: async () => true,
  loadSyntheticCorpus: async () => ({ from: 'accelerationist' }),
  readContainerMentions: async () => ({ from: 'accelerationist' }),
  readLineageCategories: async () => ({ from: 'accelerationist' }),
  readLineageEnrichments: async () => ({ accelerationist: { category: 'c' } }),
  readEdgesFileWithVersion: async () => ({ data: { edges: [{ id: 'accelerationist' }] }, version: 'dv' }),
  readAllConflictFilesWithVersion: async () => ({ conflicts: [{ id: 'accelerationist' }], version: 'dv' }),
  readConflictClustersWithVersion: async () => ({ data: { from: 'accelerationist' }, version: 'dv' }),
  readAggregatedCruxesWithVersion: async () => ({ data: { from: 'accelerationist' }, version: 'dv' }),
  readPolicyRegistry: async () => ({ from: 'accelerationist' }),
  getBackend: () => ({
    readBinaryFile: async () => Buffer.from(JSON.stringify({ from: 'accelerationist' })),
    readFile: async (p: string) => (p.endsWith('source_index.json') ? JSON.stringify({ totals: { byLinkSource: { citation: 0 } }, index: { 'accelerationist-node': [] } })
      : JSON.stringify({ nodes: p.endsWith('accelerationist.json') ? [{ id: 'accelerationist-node' }] : [] })),
  }),
}));

const here = path.dirname(fileURLToPath(import.meta.url));
/** The day the table becomes required: a `covered` row then fails (TL ruling t/2898#1, Security's condition). */
export const ENFORCE_FROM = '2027-01-12T00:00:00-05:00';
export const enforcing = (now: number = Date.now()): boolean => now >= Date.parse(ENFORCE_FROM);

type Row =
  /** `markers` replaces the camp names for a route whose answer holds no camp name. */
  | { kind: 'executed'; url: string; markers?: { ai: string; other: string } }
  | { kind: 'covered'; url: string; file: string };

/** One row per `topic` route; `url` is a concrete request path under the topic (an id where the pattern has one). */
const TABLE: Readonly<Record<string, Row>> = {
  'GET /api/topic': { kind: 'executed', url: '/api/topic' },
  'GET /api/topic/page-copy': { kind: 'covered', url: '/api/topic/page-copy', file: 'topicPageCopy.test.ts' }, // t/2868: covered by its own test (two fixtures not yet; the pack's wording needs a fixture slot)
  'GET /api/topic/personas': { kind: 'executed', url: '/api/topic/personas' },
  'GET /api/topic/source-marks': { kind: 'executed', url: '/api/topic/source-marks', markers: { ai: 'accelerationist-node', other: 'utl-beliefs-001' } },
  'GET /api/config/client': { kind: 'covered', url: '/api/config/client', file: 'clientConfigTopic.test.ts' },
  'GET /api/data/available': { kind: 'executed', url: '/api/data/available' },
  'GET /api/taxonomy/synthetic/:pov': { kind: 'executed', url: '/api/taxonomy/synthetic/acc' },
  'GET /api/container-mentions/:containerId': { kind: 'executed', url: '/api/container-mentions/c1' },
  'GET /api/lineage-categories': { kind: 'executed', url: '/api/lineage-categories' },
  'GET /api/lineage-info': { kind: 'executed', url: '/api/lineage-info' },
  'GET /api/node-source-index/:nodeId': { kind: 'covered', url: '/api/node-source-index/acc-beliefs-001', file: 'topicRoutesGroup3b.test.ts' },
  'GET /api/source-evidence-index': { kind: 'executed', url: '/api/source-evidence-index' },
  'GET /api/nodes/:id/aligned': { kind: 'covered', url: '/api/nodes/acc-beliefs-001/aligned', file: 'alignedRoute.test.ts' },
  'GET /api/source-documents/:docId': { kind: 'covered', url: '/api/source-documents/doc-1', file: 'topicRoutesGroup3c.test.ts' },
  'GET /api/source-documents/:docId/file': { kind: 'covered', url: '/api/source-documents/doc-1/file', file: 'topicRoutesGroup3c.test.ts' },
  'GET /api/entity/:ref': { kind: 'executed', url: '/api/entity/ref-1' },
  'POST /api/analytics/event': { kind: 'covered', url: '/api/analytics/event', file: 'internalTesterRoute.test.ts' }, // t/3094: the store is asked with the request topic
  'POST /api/embeddings/compute': { kind: 'covered', url: '/api/embeddings/compute', file: 'embeddingsComputeRoute.test.ts' },
  'GET /api/edges': { kind: 'executed', url: '/api/edges' },
  'GET /api/edges/:index': { kind: 'executed', url: '/api/edges/0' },
  'GET /api/organizations/by-topic/:topicRef': { kind: 'executed', url: '/api/organizations/by-topic/t1' },
  'GET /api/organizations/:id/edges': { kind: 'executed', url: '/api/organizations/org-1/edges' },
  'GET /api/conflicts': { kind: 'executed', url: '/api/conflicts' },
  'GET /api/conflicts/clusters': { kind: 'executed', url: '/api/conflicts/clusters' },
  'GET /api/cruxes': { kind: 'executed', url: '/api/cruxes' },
  'GET /api/policy-registry': { kind: 'executed', url: '/api/policy-registry' },
  'GET /api/taxonomy/:pov': { kind: 'covered', url: '/api/taxonomy/acc', file: 'taxonomyGetGzipEtag.test.ts' },
};

const topicRouteKeys = Object.entries(EXACT_ROUTE_ROWS).filter(([, row]) => row.class === 'topic').map(([key]) => key);

describe('the table covers every `topic` route (hard)', () => {
  it('finds the routes it is meant to cover', () => { expect(topicRouteKeys.length).toBeGreaterThan(20); });

  it('every route classed `topic` has a row, so a newly classed route cannot slip through', () => {
    const missing = topicRouteKeys.filter((k) => TABLE[k] === undefined);
    expect(missing, `add a row to TABLE in topicRouteContract.test.ts for: ${missing.join(', ')}`).toEqual([]);
  });

  it('a row names a route that exists and is classed `topic` (no stale row)', () => {
    const stale = Object.keys(TABLE).filter((k) => !topicRouteKeys.includes(k));
    expect(stale, `remove these rows: ${stale.join(', ')}`).toEqual([]);
  });

  it('a `covered` row names a test file that exists and names the route pattern', () => {
    const bad: string[] = [];
    for (const [key, row] of Object.entries(TABLE)) {
      if (row.kind !== 'covered') continue;
      const pattern = key.slice(key.indexOf(' ') + 1);
      const file = path.join(here, row.file);
      if (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').includes(pattern)) bad.push(`${key} -> ${row.file}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('WARN mode until 2027-01-12 (TL ruling t/2898#1)', () => {
  const covered = Object.entries(TABLE).filter(([, r]) => r.kind === 'covered').map(([k]) => k);

  it('lists the rows that are not yet differential through this table; from the enforcement date a `covered` row fails', () => {
    if (covered.length > 0) console.warn(`topicRouteContract: ${covered.length} of ${Object.keys(TABLE).length} topic routes are covered by a named test, not yet executed here (required from ${ENFORCE_FROM.slice(0, 10)}): ${covered.join('; ')}`);
    if (enforcing()) expect(covered, 'convert these rows to `executed` or fix them (t/2898)').toEqual([]);
  });

  it('the switch: not enforcing before 2027-01-12, enforcing on it', () => {
    expect(enforcing(Date.parse('2027-01-11T12:00:00-05:00'))).toBe(false);
    expect(enforcing(Date.parse('2027-01-12T00:00:00-05:00'))).toBe(true);
  });
});

// ── executed rows: the real handler, two fixture topics ──

interface Out { status: number; headers: Record<string, string>; body: string }
function fakeRes(out: Out): ServerResponse {
  return {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    writeHead(s: number, h?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(h ?? {})) out.headers[k.toLowerCase()] = v; },
    end(b?: string) { out.body = b ?? ''; this.writableEnded = true; },
  } as unknown as ServerResponse;
}

/** Each topic's OWN backend: it holds that topic's persona files and nothing else (t/2750). The AI fixture holds none, so it answers the built-in personas. */
const SOUL = fs.readFileSync(path.resolve(here, '../../../../lib/debate/soul-docs/skeptic.soul.json'), 'utf8');
function backendFor(topic: TopicContext): { readFile: (p: string) => Promise<string | null> } {
  const camps = new Map(topic.id === BUILTIN_AI_CONTEXT.id ? [] : topic.personaFiles().map((file) => [file.path, file.campKey]));
  return {
    readFile: async (p) => {
      if (p.endsWith('source_index.json')) return JSON.stringify({ totals: { byLinkSource: { citation: 0 } }, index: { 'utl-beliefs-001': [] } });
      if (topic.id !== BUILTIN_AI_CONTEXT.id && p.endsWith('utilities.json')) return JSON.stringify({ nodes: [{ id: 'utl-beliefs-001' }] });
      if (topic.id !== BUILTIN_AI_CONTEXT.id && p.endsWith('regulators.json')) return JSON.stringify({ nodes: [] });
      const camp = camps.get(p); return camp ? JSON.stringify({ ...JSON.parse(SOUL), pov: camp }) : null;
    },
  };
}

/** The fixture packs do not set the unsourced mark; turn it on so the route answers marks. */
function markOn(topic: TopicContext): TopicContext {
  return { ...topic, manifest: { ...topic.manifest, modules: { ...topic.manifest.modules, unsourcedMark: { visibility: 'everywhere' } } } } as TopicContext;
}

async function runTopicRoute(pattern: string, topic: TopicContext, open: boolean): Promise<Out> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: async () => markOn(topic), current: async () => { throw new Error('a topic route must read forRequest(), never current()'); }, registry: { has: () => true, forTopic: () => ({ anonymousReading: open }) } },
    topicTools: () => 'all',
    topicBackends: { get: async (id: string) => { expect(id).toBe(topic.id); return { backend: backendFor(topic) }; } },
  } as unknown as ServerCtx;
  registerTopicRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === pattern)!;
  const out: Out = { status: 200, headers: {}, body: '' };
  await route.handler({ url: pattern, method: 'GET', headers: {} } as IncomingMessage, fakeRes(out), undefined);
  return out;
}

describe('executed rows: two fixture topics, each answer holds its own marker and never the other pack\'s', () => {
  const executed = Object.entries(TABLE).filter(([k, r]) => r.kind === 'executed' && !(k in DATA_RIGS)).map(([k]) => k);
  const AI_MARKER = 'accelerationist';
  const OTHER_MARKER = 'utilities';

  it.each(executed)('%s', async (key) => {
    const pattern = key.slice(key.indexOf(' ') + 1);
    const row = TABLE[key] as Extract<Row, { kind: 'executed' }>;
    const aiMarker = row.markers?.ai ?? AI_MARKER; const otherMarker = row.markers?.other ?? OTHER_MARKER;
    const ai = await runTopicRoute(pattern, BUILTIN_AI_CONTEXT, true);
    const other = await runTopicRoute(pattern, nonAiTopicContext(), true);
    expect(ai.status).toBe(200); expect(other.status).toBe(200);
    expect(ai.body).toContain(aiMarker); expect(ai.body).not.toContain(otherMarker);
    expect(other.body).toContain(otherMarker); expect(other.body).not.toContain(aiMarker);
  });

  it.each(executed)('%s: Cache-Control lets a shared cache hold an open topic per address and never a closed one', async (key) => {
    const pattern = key.slice(key.indexOf(' ') + 1);
    expect((await runTopicRoute(pattern, nonAiTopicContext(), true)).headers['cache-control']).toBe('public, max-age=60');
    expect((await runTopicRoute(pattern, nonAiTopicContext(), false)).headers['cache-control']).toBe('private, no-store');
  });
});

describe('executed data rows (t/2907): each topic reads its own data', () => {
  const rigged = Object.keys(DATA_RIGS);

  it('every rig is for a row marked executed', () => { expect(rigged.filter((k) => TABLE[k]?.kind !== 'executed')).toEqual([]); });

  it.each(rigged)('%s', async (key) => {
    const { ai: aiMarker, other: otherMarker } = DATA_RIGS[key].markers ?? { ai: AI, other: OTHER };
    const ai = await runDataRoute(key, BUILTIN_AI_CONTEXT, true);
    const other = await runDataRoute(key, nonAiTopicContext(), true);
    expect(ai.status).toBe(200); expect(other.status).toBe(200);
    expect(ai.body).toContain(aiMarker); expect(ai.body).not.toContain(otherMarker);
    expect(other.body).toContain(otherMarker); expect(other.body).not.toContain(aiMarker);
  });

  it.each(rigged)('%s: a closed topic\'s answer is never marked for a shared cache', async (key) => {
    const cache = (await runDataRoute(key, nonAiTopicContext(), false)).headers['cache-control'] ?? '';
    expect(cache).not.toContain('public');
    expect(cache).not.toContain('s-maxage');
  });
});

// ── the caller axis: the real gate composition, for every `topic` route URL ──

const DEFAULT_ID = BUILTIN_AI_CONTEXT.id;
// 'gated' and 'gated2' are on the list and do NOT allow anonymous reading (readers differ); 'open' allows it; the default topic is never gated.
const TOPICS = new Map<string, { anonymousReading: boolean; readers?: string[] }>([[DEFAULT_ID, { anonymousReading: false }], ['gated', { anonymousReading: false, readers: ['github:42'] }], ['gated2', { anonymousReading: false, readers: ['github:7'] }], ['open', { anonymousReading: true }]]);
const callerMayRead = createCallerMayReadTopic({ registry: { defaultId: DEFAULT_ID, has: (id) => TOPICS.has(id), forTopic: (id) => TOPICS.get(id)! }, isAdminStableId: (s) => s === 'github:1', singleOperator: () => false });

/** What handleRequestInner does before routing: the prefix step, then the gated-topic check; returns the response written, or null when the route is reached. The gate is METHOD-BLIND (a GET and a POST to the same path get the same decision), so `method` is accepted for the caller's readability and not read. */
function gateAnswer(_method: string, url: string, stableId: string | undefined): Out | null {
  const out: Out = { status: 200, headers: {}, body: '' };
  const res = fakeRes(out);
  const prefix = parseTopicPrefix(url, { has: (id) => TOPICS.has(id) });
  if (prefix.kind === 'refused') { writeUnknownTopic(res as never); return out; }
  const topicId = topicIdForRequest(prefix, DEFAULT_ID);
  const hasPrincipal = stableId !== undefined && callerMayRead(topicId, stableId);
  if (topicGatedForCaller({ topicId, defaultTopicId: DEFAULT_ID, hasPrincipal, allowsAnonymousReading: TOPICS.get(topicId)?.anonymousReading === true })) { writeUnknownTopic(res as never); return out; }
  return null;
}

describe('the caller axis, for every `topic` route (hard)', () => {
  const unknown = gateAnswer('GET', '/t/ghost/api/topic', undefined)!; // an id that is not on the list
  it('the unknown-topic response exists (status, headers, body)', () => { expect(unknown.status).toBe(404); expect(unknown.body.length).toBeGreaterThan(0); });

  const rows = Object.entries(TABLE);
  it.each(rows)('%s: an anonymous caller and a signed-in non-reader of a gated topic get the unknown-topic response byte for byte', (key, row) => {
    const method = key.split(' ')[0];
    for (const stable of [undefined, 'github:9']) { // anonymous; signed in but neither admin nor a listed reader
      const got = gateAnswer(method, `/t/gated${row.url}`, stable);
      expect(got, `${key} reached the route for ${stable ?? 'anonymous'}`).not.toBeNull();
      expect(got).toEqual(unknown);
    }
  });

  it.each(rows)('%s: a listed reader and an admin are let through to the route', (key, row) => {
    const method = key.split(' ')[0];
    for (const stable of ['github:42', 'github:1']) expect(gateAnswer(method, `/t/gated${row.url}`, stable)).toBeNull();
  });
});

// ── Security's four additions (p/93#696) ──

describe('the gate this test composes is the one server.ts runs, in the same order (a source pin: the test would otherwise stay green if the server changed)', () => {
  const src = fs.readFileSync(path.resolve(here, '../server.ts'), 'utf8');
  const at = (needle: string): number => { const i = src.indexOf(needle); expect(i, `server.ts must hold: ${needle}`).toBeGreaterThan(-1); return i; };
  it('the prefix step runs first, then the identity, then the gated-topic check, then the auth gate path', () => {
    const prefix = at('parseTopicPrefix(req.url');
    const identity = at('resolvePrincipalIdentity(req, res)');
    const gated = at('topicGatedForCaller({ topicId: getRequestTopicId()');
    const authPath = src.indexOf('normalizedRequestPath(req)', gated);
    expect(prefix).toBeLessThan(identity); expect(identity).toBeLessThan(gated); expect(gated).toBeLessThan(authPath);
  });
  it('the gate input is the one composed here: a principal that may read, the registry default id, the topic entry anonymousReading, and the SAME refusal writer as an unknown topic', () => {
    const gated = src.slice(src.indexOf('topicGatedForCaller({ topicId: getRequestTopicId()'), src.indexOf('topicGatedForCaller({ topicId: getRequestTopicId()') + 700);
    expect(gated).toContain('defaultTopicId: topicRegistry.defaultId');
    expect(gated).toContain("principalName !== ''");
    expect(gated).toContain('callerMayReadTopic(getRequestTopicId(), getRequestStableId(req))');
    expect(gated).toContain('anonymousReading');
    expect(gated).toContain('refuseUnknownTopic(req, res, STATIC_DIR)'); // the same writer (writeUnknownTopic for a non-document request) as the unknown-topic refusal
  });
});

describe('path variants of every topic route under a gated topic (the t/2383 / #8217 class)', () => {
  const variants = (url: string): Array<[string, string]> => [
    ['trailing slash', `/t/gated${url}/`], ['upper-case prefix', `/T/gated${url}`], ['encoded id', `/t/%67ated${url}`],
    ['dot segment after the id', `/t/gated/..${url}`], ['dot segment before the prefix', `/api/../t/gated${url}`], ['double slash first', `//t/gated${url}`], ['query string', `/t/gated${url}?x=1`],
  ];
  const unknown = gateAnswer('GET', '/t/ghost/api/topic', undefined)!;
  const rows = Object.entries(TABLE);

  it.each(rows)('%s: a non-reader never gets a route answer under any variant', (key, row) => {
    const method = key.split(' ')[0];
    for (const stable of [undefined, 'github:9']) {
      for (const [name, url] of variants(row.url)) {
        const got = gateAnswer(method, url, stable);
        if (got !== null) { expect(got, `${key} ${name}`).toEqual(unknown); continue; }
        // the gate let it through: it must then NOT be a path the router serves as this topic route: after the router's own normalisation it must not equal the route's own path (a path left under a /t/ prefix matches no route and is a 404)
        const normal = normalizedRequestPath({ url } as IncomingMessage);
        expect(normal, `${key} ${name} reached the router as the route path`).not.toBe(row.url);
      }
    }
  });

  it.each(rows)('%s: a listed reader is let through the plain, trailing-slash and query forms', (key, row) => {
    const method = key.split(' ')[0];
    for (const url of [`/t/gated${row.url}`, `/t/gated${row.url}/`, `/t/gated${row.url}?x=1`]) expect(gateAnswer(method, url, 'github:42'), url).toBeNull();
  });
});

describe('a reader of one gated topic is a non-reader of another (cross-topic)', () => {
  const unknown = gateAnswer('GET', '/t/ghost/api/topic', undefined)!;
  it.each(Object.entries(TABLE))('%s: the reader of gated gets the unknown-topic response on gated2, byte for byte', (key, row) => {
    expect(gateAnswer(key.split(' ')[0], `/t/gated2${row.url}`, 'github:42')).toEqual(unknown);
    expect(gateAnswer(key.split(' ')[0], `/t/gated2${row.url}`, 'github:7')).toBeNull(); // and its own reader still gets through
  });
});

describe('the axis does not pass by refusing everyone', () => {
  it.each(Object.entries(TABLE))('%s: an anonymous caller on the unprefixed DEFAULT topic and on an OPEN topic is not refused by the gate', (key, row) => {
    expect(gateAnswer(key.split(' ')[0], row.url, undefined)).toBeNull();
    expect(gateAnswer(key.split(' ')[0], `/t/open${row.url}`, undefined)).toBeNull();
  });
});
