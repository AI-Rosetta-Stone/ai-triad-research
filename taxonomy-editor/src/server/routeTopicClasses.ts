// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B0 (Platform Architect p/475#59, TL p/16#1323): every registered route has exactly ONE topic class, declared HERE (one reviewable table), and ONE gate decides what a
// request for a NON-default topic may reach. Until a route reads a topic's own data it is `default-only`: the day a non-default topic can be ready, a route that still reads the
// process-wide fileIO must not serve the default topic's data under that topic's address.
//
//  - `topic`        answers from the request's topic's own data (reads through the topic-aware readers);
//  - `site`         the same for every topic (health, auth, keys, admin, flight recorder, support, runtime config);
//  - `default-only` reads the process-wide fileIO: correct only for the default topic.
//
// Nothing is classed by omission: `__tests__/routeTopicClasses.test.ts` fails on a registered route with no class, on a rule that matches no route, and on a `topic` route whose
// source does not use the request-topic accessor. PURE: no I/O, no environment, no module state beyond the frozen tables.

import { normalizeStableId } from '../../../lib/allowlist/identity.js';

export type RouteTopicClass = 'topic' | 'site' | 'default-only';

export interface ClassRow { readonly class: RouteTopicClass; readonly reason: string }
const topic = (reason: string): ClassRow => ({ class: 'topic', reason });
const site = (reason: string): ClassRow => ({ class: 'site', reason });

/**
 * Exact `METHOD /pattern` rows (the pattern as registered, `:id` and all); they win over a prefix. EVERY `site` and `topic` row is explicit and carries its reason (Platform Architect
 * p/475#61): a wrong `site` is the failure B0 exists to stop, and a route that uses the request's topic in any way is not `site` (the flight-recorder dump routes and the admin dump
 * route are `default-only` until they are converted, then `topic`).
 */
export const EXACT_ROUTE_ROWS: Readonly<Record<string, ClassRow>> = Object.freeze({
  'GET /api/config/client': topic('answers with the request topic id (t/2303)'),
  'GET /api/topic/personas': topic('the request topic personas and wording slots, the persona files read through its own backend (t/2750)'),
  'GET /api/topic/page-copy': topic('the request topic page-copy wording slots, read through ctx.topic.forRequest() (t/2868)'),
  'GET /api/topic/source-marks': topic('the request topic camp nodes with no source, its source index and camp files read through its own backend, cached per topic (t/3154)'),
  'GET /api/topic': topic('answers the request topic manifest, read through ctx.topic.forRequest() (t/2603)'),
  'GET /api/data/available': topic('whether the request topic has taxonomy data, read through its own backend (t/2170 B2 group 1)'),
  'GET /api/taxonomy/synthetic/:pov': topic('the request topic synthetic corpus for one of its camp prefixes, read through its own backend (t/2170 B2 group 1)'),
  'GET /api/container-mentions/:containerId': topic('the request topic container mentions (t/2170 B2 group 3a)'),
  'GET /api/lineage-categories': topic('the request topic lineage categories (t/2170 B2 group 3a)'),
  'GET /api/lineage-info': topic('the request topic lineage enrichments (t/2170 B2 group 3a)'),
  'GET /api/node-source-index/:nodeId': topic('the request topic sources of one node (t/2170 B2 group 3b)'),
  'GET /api/source-evidence-index': topic('the request topic source evidence index, cached per topic (t/2170 B2 group 3b)'),
  'GET /api/nodes/:id/aligned': topic('the request topic aligned items of one node (t/2569, t/2170 B2 group 3b)'),
  'GET /api/source-documents/:docId': topic('the request topic source document (text or the PDF path), read through its own backend (t/2170 B2 group 3c)'),
  'GET /api/source-documents/:docId/file': topic('the request topic source PDF, read through its own backend, never shared (t/2170 B2 group 3c)'),
  'GET /api/entity/:ref': topic('the request topic entity ref (organization, policy, node, situation, term or entity), every kind read through its own backend, its caches keyed per topic (t/2170 B2 group 4b); GET /api/entities, the list, stays default-only'),
  'POST /api/embeddings/compute': topic('resolves node ids against the request topic own embeddings corpus (loaded and cached per topic), or computes from the texts when it has none; the default topic keeps the process-wide corpus (t/2735)'),
  'GET /api/edges': topic('the request topic edges, read through its own backend; the write baseline cache stays that of the default topic (t/2170 B2 group 4)'),
  'GET /api/edges/:index': topic('one edge of the request topic (t/2170 B2 group 4)'),
  'GET /api/organizations/by-topic/:topicRef': topic('the request topic organizations engaged with a situation, from its own indexes cached per topic (t/2170 B2 group 4)'),
  'GET /api/organizations/:id/edges': topic('the request topic organization edges (t/2170 B2 group 4)'),
  'POST /api/embeddings/query': site('embeds the query text the client sends: no node id, no topic data; the corpus-keyed embeddings/compute stays default-only (PA t/2170#47, t/2735)'),
  'GET /api/conflicts': topic('the request topic conflicts, read through its own backend; the shared cache serves the default topic only (t/2170 B2 group 2)'),
  'GET /api/conflicts/clusters': topic('the request topic conflict clusters (t/2170 B2 group 2)'),
  'GET /api/cruxes': topic('the request topic aggregated cruxes (t/2170 B2 group 2)'),
  'GET /api/policy-registry': topic('the request topic policy registry (t/2170 B2 group 2)'),
  'GET /api/taxonomy/:pov': topic('the request topic taxonomy file (a camp key of that topic, or situations), read through its own backend with the response cache keyed per topic (t/2170 B2 group 1b)'),
  // The feedback inbox and the error list are SITE-level roots (ServerStorage t/2170#25, `60712b9d5`): `admin/feedback` and `admin/errors` resolve to the same path under any topic's address.
  "POST /api/admin/feedback": site("site feedback inbox: a site-level root under every topic's address"),
  "GET /api/admin/feedback": site("site feedback inbox: a site-level root under every topic's address"),
  "POST /api/admin/errors": site("site error list: a site-level root under every topic's address"),
  "GET /api/admin/errors": site("site error list: a site-level root under every topic's address"),
  "GET /api/admin/errors/summary": site("site error list summary: a site-level root"),
  // 'GET /api/admin/errors/:id' stays `default-only`: it also calls `fileIO.listFlightRecorderDumpIds`, and flight-recorder dumps are per topic since K3b (Platform Architect p/475#67).
  "GET /api/admin/health": site("site health view: reads the site feedback and error lists, the admin allow-list, the per-topic readiness snapshot (admin-only, lists every topic by design) and the state-store counters; it reads no topic's data"),
  "GET /third-party-notices": site("static site text"),
  "GET /healthz": site("health probe, the same for every topic"),
  "GET /readyz": site("health probe, one answer for the site"),
  "GET /health": site("public health summary, the same for every topic"),
  "GET /llms.txt": site("static site text"),
  "GET /api/flags": site("feature flags, site level"),
  "GET /api/admin/allowlist": site("the site admin allow-list"),
  "POST /api/admin/allowlist": site("the site admin allow-list"),
  "DELETE /api/admin/allowlist/:userId": site("the site admin allow-list"),
  "GET /api/admin/flags": site("site feature flags"),
  "PUT /api/admin/flags/:name": site("site feature flags"),
  "DELETE /api/admin/flags/:name": site("site feature flags"),
  "POST /api/admin/rotate-keys": site("site key rotation"),
  "GET /api/admin/config": site("site runtime config"),
  "PUT /api/admin/config": site("site runtime config"),
  "POST /api/admin/config/reload": site("site runtime config"),
  "GET /api/admin/config/diff": site("site runtime config"),
  "GET /api/admin/paid-fallback-key": site("the site paid-fallback key"),
  "POST /api/admin/paid-fallback-key": site("the site paid-fallback key"),
  "DELETE /api/admin/paid-fallback-key": site("the site paid-fallback key"),
  "GET /api/admin/rollback/status": site("site rollback status"),
  "POST /api/admin/telemetry": site("site usage telemetry"),
  "GET /api/admin/usages": site("site usage telemetry"),
  "GET /api/admin/telemetry/summary": site("site usage telemetry"),
  "GET /api/models": site("model list, site level"),
  "POST /api/models/refresh": site("model list, site level"),
  "GET /api/keys/has": site("the caller's API keys"),
  "POST /api/keys": site("the caller's API keys"),
  "POST /api/keys/validate": site("the caller's API keys"),
  "POST /api/keys/verify-stored": site("the caller's API keys"),
  "POST /api/keys/delete": site("the caller's API keys"),
  "POST /api/keys/delete-all": site("the caller's API keys"),
  "GET /api/keys/:backend": site("the caller's API keys"),
  "POST /api/keys/:backend/add": site("the caller's API keys"),
  "DELETE /api/keys/:backend/:index": site("the caller's API keys"),
  "GET /api/auth/logout": site("sign-in state, the same for every topic"),
  "GET /api/auth/fresh-login/:provider": site("sign-in state, the same for every topic"),
  "POST /api/ai/generate": site("AI backend settings, site level"),
  "POST /api/ai/search": site("AI backend settings, site level"),
  "GET /api/backends/available": site("storage backend status, site level"),
  "GET /api/proxy/tier": site("AI proxy, the caller's quota"),
  "GET /api/proxy/usage": site("AI proxy, the caller's quota"),
  "POST /api/ai/temperature": site("AI backend settings, site level"),
  "POST /api/ai/chat-stream": site("AI backend settings, site level"),
  "GET /api/health/oped-files": site("health check of the shipped op-ed assets; the soul docs it lists are the request topic camp keys (t/1969 S4), so the answer can differ under another topic address; deploy probes use the un-prefixed path"),
  "GET /api/health/embeddings": site("health check, the same for every topic"),
  "GET /api/auth/me": site("sign-in state, the same for every topic"),
  "GET /api/user/profile": site("the caller, not a topic"),
  "GET /api/analytics/internal": site("usage analytics, one stream across topics"),
  "POST /api/analytics/event": topic("stamps each event with the request topic, read through ctx.topic.forRequest() (t/3094)"),
  "POST /api/diagnostics/sw-state": site("diagnostic log pings, site level"),
  "GET /api/analytics/query": site("usage analytics, one stream across topics"),
  "GET /api/analytics/engagement": site("usage analytics, one stream across topics"),
  "POST /focus-node": site("desktop focus bridge"),
  "POST /api/focus-node": site("the web bridge's focus call, same handler"),
  "POST /debug/events": site("event stream debug page"),
  "POST /internal/canary/loop-sampler/start": site("deploy canary, site level"),
  "POST /internal/canary/loop-sampler/report": site("deploy canary, site level"),
  "GET /api/diag/forwarded-headers": site("diagnostic log pings, site level"),
});

const DEFAULT_ONLY_PREFIXES = [
  '/api/admin', '/api/preferences', '/api/ps-prompts', '/api/flight-recorder', '/api/support', '/api/argument-network', '/api/brief-exports', '/api/calibration', '/api/chat', '/api/chats', '/api/community', '/api/conflicts', '/api/container-mentions', '/api/corpus', '/api/cruxes',
  '/api/data', '/api/debate', '/api/debates', '/api/dictionary', '/api/doc-titles', '/api/documents', '/api/edges', '/api/embeddings', '/api/entities', '/api/entity', '/api/evidence-qbaf',
  '/api/export-jobs', '/api/exports', '/api/fetch-url', '/api/greatest-hits', '/api/harvest', '/api/inquiry', '/api/lineage-categories', '/api/lineage-info', '/api/link-targets', '/api/nli',
  '/api/node-delete-log', '/api/node-source-index', '/api/nodes', '/api/oped-runs', '/api/oped-sets', '/api/organizations', '/api/policy-registry', '/api/policy-source-index',
  '/api/pov-tag-proposals', '/api/proposals', '/api/public', '/api/snapshots', '/api/source-card', '/api/source-documents', '/api/source-evidence', '/api/source-evidence-index', '/api/sources',
  '/api/summaries', '/api/sync', '/api/taxonomy', '/api/taxonomy-dir', '/api/taxonomy-dirs', '/api/templates', '/api/upload-document',
] as const;

/** A prefix matches a pattern equal to it or continuing it at a segment boundary ('/api/taxonomy' matches '/api/taxonomy/x' and '/api/taxonomy', never '/api/taxonomy-dir'). */
function underPrefix(pattern: string, prefix: string): boolean {
  return pattern === prefix || pattern.startsWith(prefix + '/');
}

/** The class of a registered route, or undefined when no rule names it (the guard test fails on that; the gate treats it as `default-only`). */
export function classifyRoute(method: string, pattern: string): RouteTopicClass | undefined {
  const exact = EXACT_ROUTE_ROWS[`${method} ${pattern}`];
  if (exact !== undefined) return exact.class;
  if (DEFAULT_ONLY_PREFIXES.some((p) => underPrefix(pattern, p))) return 'default-only';
  return undefined;
}

/** Every prefix the tables hold, for the guard test's 'a rule that matches no route' check. */
export const ROUTE_CLASS_PREFIXES: readonly string[] = Object.freeze([...DEFAULT_ONLY_PREFIXES]);

/**
 * Is this request's topic invisible to this caller? True for a NON-default topic whose entry does not say `anonymousReading` when the caller has no principal (not signed in; a guest
 * session is no principal). Decided with the caller's identity only, so it can run BEFORE the anonymous-session mint and the auth gate (t/2170#31): the caller is then refused with the
 * unknown-topic answer, whatever the route, and a gated id cannot be told from an absent one. The default topic is never gated.
 */
export function topicGatedForCaller(input: { topicId: string; defaultTopicId: string; hasPrincipal: boolean; allowsAnonymousReading: boolean }): boolean {
  return input.topicId !== input.defaultTopicId && !input.hasPrincipal && !input.allowsAnonymousReading;
}

/**
 * D-211 (b), t/2590: may a SIGNED-IN caller read this topic? The default topic: yes. A topic open to anonymous readers: yes. Single-operator local mode: yes (nothing is hidden). Otherwise only
 * an admin or a caller named in the topic's `readers` (compared as normalized stable ids, `github:<id>`, `aad:<tid>-<oid>`, `google:<sub>`); no `readers` is admins only, and no stable id (a caller
 * the server cannot name) or no entry for the topic is no. The three gates (HTTP early gate, the route gate, the WebSocket upgrade) treat a signed-in caller who may not read as an anonymous one,
 * so they get the SAME unknown-topic refusal and a gated topic is not probeable.
 */
export function signedInCallerMayRead(input: {
  topicId: string; defaultTopicId: string; entry: { anonymousReading: boolean; readers?: readonly string[] } | undefined;
  stableId: string | undefined; isAdminStableId: (stableId: string | undefined) => boolean; singleOperator: boolean;
}): boolean {
  if (input.topicId === input.defaultTopicId || input.singleOperator) return true;
  if (input.entry === undefined) return false;
  if (input.entry.anonymousReading) return true;
  if (input.isAdminStableId(input.stableId)) return true;
  if (input.stableId === undefined) return false;
  const sid = normalizeStableId(input.stableId);
  return (input.entry.readers ?? []).some((r) => normalizeStableId(r) === sid);
}

export type TopicGateVerdict = 'pass' | 'unknown-topic' | 'not-available';

/** The fixed body (403, no-store) for a default-only route asked under a non-default topic: a code the client can act on, no route name, no topic echoed. */
export const NOT_AVAILABLE_BODY = { error: 'Not available for this topic', code: 'topic_route_unavailable' } as const;

/**
 * The ONE gate for a request whose topic is not the default (t/2170 B0). The default topic always passes, byte for byte as before.
 *  1. an anonymous caller and a topic whose entry does not say `anonymousReading`: `unknown-topic` (the same 404 as an unknown topic, so a gated topic is not probeable), whatever the route;
 *  2. a route of class `default-only`, or one with no class at all (fail closed): `not-available`;
 *  3. `topic` and `site` routes, and a request that matches no route (the static shell): `pass`.
 * Which signed-in users may read a gated topic (D-211, an allow-list) is decided HERE and nowhere else.
 */
export function topicRouteGate(input: {
  topicId: string; defaultTopicId: string; routeClass: RouteTopicClass | undefined | null; anonymous: boolean; allowsAnonymousReading: boolean;
}): TopicGateVerdict {
  if (input.topicId === input.defaultTopicId) return 'pass';
  if (input.anonymous && !input.allowsAnonymousReading) return 'unknown-topic';
  if (input.routeClass === null) return 'pass'; // no route matched: the static shell and the SPA fallback
  if (input.routeClass === undefined || input.routeClass === 'default-only') return 'not-available';
  return 'pass';
}
