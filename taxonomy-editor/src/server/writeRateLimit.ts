// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1026 (TL decision t/1026#2, Security conditions t/1026#3): the generic API write limiter.
//
//  - Routes that carry their own AI/compute limiter skip it. The list is EXPLICIT and exact
//    (`METHOD /route/pattern`, no prefix match), so a route not on it, and every new route, is
//    limited by default (fail closed).
//  - A signed-in caller is counted per principal; an anonymous caller per IP. The principal comes only
//    from the request user context (resolveRequestUserContext, the verified Easy Auth path), never
//    from a header. Rotating IPs does not dodge a principal key; the bound on a signed-in caller is
//    the account, which needs a provider sign-in (a new account costs a new provider identity).
//  - A 429 from this limiter never says 'use your own API key'.

import type http from 'http';
import { limiterKeyIp } from './httpKit.js';
import { getCurrentUser } from './security/userContext.js';
import * as rateLimiter from './security/rateLimiter.js';
import { log } from './logger.js';

export const WRITE_LIMIT_PER_MINUTE = 100;
export const WRITE_LIMIT_WINDOW_MS = 60_000;
export const WRITE_LIMIT_MESSAGE = 'Too many saves or changes from this account; retrying shortly';

/** Routes with their own limiter (AI per-user/tier RPM on generate; the embed bucket on embeddings and NLI).
 *  Add a route here ONLY when it is capped elsewhere; writeRateLimit.test.ts pins this list. */
export const WRITE_LIMIT_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/ai/generate',
  'POST /api/embeddings/query',
  'POST /api/embeddings/compute',
  'POST /api/nli/classify',
]);

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isWriteLimitExempt(method: string | undefined, routePath: string): boolean {
  return !!method && WRITE_LIMIT_EXEMPT_ROUTES.has(`${method} ${routePath}`);
}

/** The limiter key and its source. Signed-in (non-anonymous, with a principal) is per principal; else per IP. */
export function writeLimiterKey(req: http.IncomingMessage): { key: string; scope: 'principal' | 'ip' } {
  const user = getCurrentUser();
  if (user && !user.isAnonymous && user.principalName) return { key: `write:user:${user.idp || '_'}:${user.principalName}`, scope: 'principal' };
  return { key: `write:${limiterKeyIp(req)}`, scope: 'ip' };
}

/** Returns true (and has written the 429) when the caller is over the write limit. */
export function enforceWriteLimit(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: { routePath: string } | null | undefined,
  reqPath: string,
  json: (res: http.ServerResponse, body: unknown, status: number) => void,
): boolean {
  if (!route || !req.method || !MUTATING.has(req.method) || !reqPath.startsWith('/api/')) return false;
  if (isWriteLimitExempt(req.method, route.routePath)) return false;
  const { key, scope } = writeLimiterKey(req);
  const wr = rateLimiter.checkRate(key, WRITE_LIMIT_PER_MINUTE, WRITE_LIMIT_WINDOW_MS);
  if (wr.allowed) return false;
  const retryAfter = Math.max(1, Math.ceil((wr.retryAfterMs ?? 60_000) / 1000));
  // t/925 + t/1026: source, limit and current are logged; the key itself (a principal) is not.
  log.server.warn({ component: 'rate-limiter', type: 'write_per_minute', source: 'write_rpm', scope, method: req.method, path: reqPath, limit: wr.limit, current: wr.current, retryAfter }, 'API write rate-limited');
  res.setHeader('Retry-After', String(retryAfter));
  json(res, { error: 'rate_limited', message: WRITE_LIMIT_MESSAGE, source: 'write_rpm', retryAfter }, 429);
  return true;
}
