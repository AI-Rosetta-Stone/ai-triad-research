// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Auth-exempt (public) request paths — extracted verbatim from handleRequestInner's
 * `isPublicPath` OR-chain (t/1910) so the allowlist is testable in isolation (server.ts
 * boots the HTTP server on import) and the match-kind split is explicit.
 *
 * MATCH-KIND IS LOAD-BEARING (Server Auth review, p/135#8): each term keeps EXACTLY the
 * kind it had in the original chain — the 15 `urlPath === X` terms are exact matches
 * (PUBLIC_EXACT_PATHS), the 7 `urlPath.startsWith(X)` terms are prefixes
 * (PUBLIC_PATH_PREFIXES). Promoting an exact path to a prefix WIDENS the allowlist =
 * auth bypass (the severe direction), so never move a term between the two lists.
 * Watch the flip pair: `/sw.js` is EXACT, `/workbox-` is a PREFIX.
 */

import { isCanaryLoopSamplerEnabled } from './config.js';

/** Exact-match public paths (were `urlPath === X`).
 *  ⚠️ Adding/removing an entry trips TWO count-guards — update BOTH or CI goes red
 *  (t/3112): `publicPaths.test.ts` (PUBLIC_EXACT_PATHS.size + samples.length) AND, if the
 *  path is also a new route, `routeTable.test.ts` (route count + snapshot). Missing the
 *  twin is an easy slip — the /readyz add caught the routeTable count but missed this one. */
export const PUBLIC_EXACT_PATHS: ReadonlySet<string> = new Set<string>([
  '/health',
  '/healthz',
  '/readyz',                // t/3112: deploy warm-gate — 200 only when embeddings.json cache present (nodeCount>0); anon so the ACA deploy probe can poll pre-auth
  '/status',
  '/api/models',            // pre-auth model catalog from ai-models.json (labels/ids, no secrets)
  '/api/data/available',
  '/api/auth/me',
  '/api/auth/logout',       // t/897: logout must work even for authed-but-unauthorized users
  '/api/diagnostics/sw-state', // t/1128: pre-auth SW-state beacon from the login page
  '/llms.txt',              // t/1143: public llms.txt discovery file
  '/api/config/client',     // t/927: public client config subset (no secrets)
  '/api/topic',             // t/2603: the request topic's allow-listed manifest (a gated topic never reaches the route for an anonymous caller: B0)
  '/api/user/profile',
  '/api/sync/webhook/github', // GitHub POSTs unauthenticated; handler does its own HMAC verify
  '/api/community/submit',
  '/api/community/submit/draft', // t/184: EXACT. The cookie-less desktop client creates a draft here (a hosted request with no session is otherwise refused 401 no_session); its handler's own limits are the control (per-IP rate limit, 512 KB cap, strict parse, store caps). The item and finalize routes are NOT public.
  '/manifest.webmanifest',
  '/sw.js',                 // EXACT — contrast the '/workbox-' PREFIX below
  '/api/health/oped-files', // t/2689: runtime-asset health check — no secrets, deterministic; cookie-less smoke must get JSON not interstitial
  '/api/health/embeddings', // t/2789: embedding readiness — reflects cached warmup result; no secrets
]);

/** Prefix public paths (were `urlPath.startsWith(X)`). */
export const PUBLIC_PATH_PREFIXES: readonly string[] = [
  '/api/auth/fresh-login/', // t/1032: pre-auth fresh sign-in (clears stale cookies, then OAuth)
  '/api/public/',           // t/1788: reserved auth-exempt namespace — Server Auth sign-off to extend
  '/share/',                // t/1789: public POV-share SPA shell — Server Auth sign-off to extend
  '/opeds/',                // t/3507: public op-ed deep-link SPA shell (renderer OPED_PATH_RE); all its API calls are GETs already anon-allowed via isAnonAllowedRoute
  '/inquiries/',            // t/3626/t/3653: public inquiry-share deep-link SPA shell (PublicInquiryView, t/3628); the public read is GET /api/public/inquiry/:shareId (anon via /api/public/ prefix)
  '/.auth/',
  '/assets/',
  '/workbox-',              // PREFIX — Workbox precache asset filenames
  '/icons/',
];

/**
 * True when `urlPath` is auth-exempt: an exact match in PUBLIC_EXACT_PATHS, or a prefix
 * match against PUBLIC_PATH_PREFIXES. Order-independent (OR / any-match), so this is
 * equivalent to the original `===`/`startsWith` OR-chain regardless of term order.
 */
export function computeIsPublicPath(urlPath: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(urlPath) || PUBLIC_PATH_PREFIXES.some(p => urlPath.startsWith(p))) return true;
  // t/3206: the canary loop-sampler control routes are auth-exempt ONLY when CANARY_LOOP_SAMPLER is
  // set (the isolated staging canary rev) — so a headless driver can POST start/report unauthenticated
  // there. The exemption is FLAG-GATED, not a static allowlist entry: in normal prod the flag is off,
  // so this branch is inert AND routes/canary.ts 404s → double-closed, zero prod exposure. Scoped to
  // EXACTLY `/internal/canary/` (not a broad `/internal/`), per Server-Auth review (e/130#6).
  if (isCanaryLoopSamplerEnabled() && urlPath.startsWith('/internal/canary/')) return true;
  return false;
}
