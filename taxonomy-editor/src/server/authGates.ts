// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/616 (TL p/16#376, Security p/93#69): the auth gate and the anonymous route guard, MOVED VERBATIM out of server.ts
// so a test can drive them over real HTTP (server.ts listens on import). Behaviour is unchanged: same order, same
// early returns, same status codes, headers and bodies. The only change is that the authorized-users lookups, which
// server.ts also uses elsewhere, are passed in as `deps` instead of being module functions here.

import type http from 'http';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { parseCookies } from './httpCookies.js';
import { anonRouteDecision } from './anonAiRoutes.js';
import { isAnonAllowedRoute } from './security/accessControl.js';
import * as proxyTiers from './ai/proxyTiers.js';
import { buildLoginPage, FORBIDDEN_PAGE, loginPageHeaders } from './loginPage.js';
import { sanitizeReturnPath } from './returnPath.js';
import { topicUrlPrefix } from './topicReturn.js';

/** The authorized-users lookups (server.ts owns the file cache). */
export interface AuthGateDeps {
  getAuthorizedUsers: () => unknown;
  isUserAuthorized: (principalName: string, idp: string) => boolean;
}

// ── Anonymous route guard ──
// When AUTH_OPTIONAL is enabled, anonymous users get read-only, non-AI access.
// Auth-gate 403 rejection reason codes, surfaced in the response and the flight
// recorder so a 403 can be triaged without reading the auth code (t/763).
export type AuthDenyReason = 'anon_route_blocked' | 'no_auth_header' | 'user_not_in_allowlist' | 'no_session';

export function recordAuthDenied(reason: AuthDenyReason, method: string, urlPath: string): void {
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'auth',
    level: 'warn',
    message: `Auth gate 403 (${reason}): ${method} ${urlPath}`,
  });
}

/** Read-mostly context shared by the auth-gate helpers. */
export interface AuthGateCtx {
  urlPath: string;
  isPublicPath: boolean;
  authDisabled: boolean;
  authOptional: boolean;
  principalName: string;
  idp: string;
  /** t/2383: the id of the request's topic when it is NOT the default (the rebuilt return prefix comes from it); absent for the default topic. */
  topicId?: string;
}

/** t/1489 (t/1487 home redesign): GET /login is the server-rendered sign-in page (the fallback with the service-worker
 *  self-heal and the stale-cookie expiry), served here because the home page is now the SPA. A signed-in visitor has nothing
 *  to sign in to and goes to '/'. `?next=` (validated) is carried to the "Browse without an account" link; the default is
 *  none, never this URL, which would send that link back to /login. */
function serveLoginRoute(req: http.IncomingMessage, res: http.ServerResponse, principalName: string, topicId?: string): void {
  if (principalName) { res.writeHead(302, { Location: topicId ? `${topicUrlPrefix(topicId)}/` : '/' }); res.end(); return; } // t/2383: a signed-in visitor at /t/<id>/login goes to that topic's root
  let next: string | null = null;
  try { next = sanitizeReturnPath(new URL(req.url ?? '/login', 'http://local').searchParams.get('next'), topicId); } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'auth', level: 'warn', message: 'GET /login: request URL not parseable; serving the login page without a return path (t/1489)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  res.writeHead(200, loginPageHeaders(req));
  res.end(req.method === 'HEAD' ? undefined : buildLoginPage(true, next, topicId));
}

/** AUTH_OPTIONAL mode gate: 401 for an /api call that needs a session; the SPA for a page; /login is the old page. */
export function enforceOptionalAuthGate(req: http.IncomingMessage, res: http.ServerResponse, ctx: AuthGateCtx): boolean {
  const { principalName, urlPath, topicId } = ctx;
  const method = req.method || 'GET';
  if (urlPath === '/login' && (method === 'GET' || method === 'HEAD')) { serveLoginRoute(req, res, principalName, topicId); return true; }
  // Optional mode: a visitor with no principal and no anonymous cookie gets the SPA (below) or a 401 for /api.
  if (principalName) return false;
  const isAnonymousSession = parseCookies(req).get('auth_anonymous') === '1';
  if (isAnonymousSession) return false;
  // t/1473: API clients can't act on an HTML login page — anonymous /api/*
  // calls (no auth_anonymous cookie) were getting 200 text/html, which the
  // client mis-parsed as "corrupted data" and got permanently stuck. Return
  // a structured 401 so the client can re-establish an anonymous session and
  // retry (client recovery is the child ticket). Mirrors the required-mode
  // /api/ check (t/763) but 401 (a session CAN be established here) not 403.
  // t/1501: skip 401 for routes that don't need a session — isAnonAllowedRoute
  // and freeTierRoute are designed for truly cookie-less anonymous access.
  if (urlPath.startsWith('/api/')) {
    const m = method;
    // t/475: the one anonymous-route decision (anonRouteDecision), shared with the guard below.
    if (!anonRouteDecision(m, urlPath, proxyTiers.freeTierEnabled(), isAnonAllowedRoute)) {
      recordAuthDenied('no_session', m, urlPath);
      res.writeHead(401, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'no_session' });
      res.end(JSON.stringify({ error: 'Anonymous session required', reason: 'no_session' }));
      return true;
    }
  }
  // t/1489: the home page is the web sign-in page. A GET page request from a visitor with no session is served the
  // SPA (return false: the static handler answers), the same as a guest; its first /api call gets the 401 above and the
  // bridge mints the guest session (single-flight). A stale EasyAuth cookie is expired by /login and by fresh-login.
  // GET only: the anonymous route guard that runs next treats any other method (HEAD included) as a write and refuses it, so
  // a HEAD keeps the old page as before (a guest's HEAD / was already refused there).
  if (method === 'GET') return false;
  res.writeHead(200, loginPageHeaders(req));
  res.end(buildLoginPage(true, null, topicId));
  return true;
}

/** Required-auth mode gate: must sign in and be in the allowlist. */
export function enforceRequiredAuthGate(req: http.IncomingMessage, res: http.ServerResponse, ctx: AuthGateCtx, deps: AuthGateDeps): boolean {
  const { principalName, idp, urlPath, topicId } = ctx;
  // Required mode: must sign in and be in the allowlist
  if (!principalName) {
    // API clients can't act on an HTML login page — return a structured 403
    // with a machine-readable reason (t/763). Browser routes keep the login
    // page so the sign-in flow is unchanged.
    if (urlPath.startsWith('/api/')) {
      recordAuthDenied('no_auth_header', req.method || 'GET', urlPath);
      res.writeHead(403, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'no_auth_header' });
      res.end(JSON.stringify({ error: 'Sign in required', reason: 'no_auth_header' }));
      return true;
    }
    res.writeHead(200, loginPageHeaders(req));
    res.end(buildLoginPage(false, null, topicId));
    return true;
  }

  if (!deps.isUserAuthorized(principalName, idp)) {
    recordAuthDenied('user_not_in_allowlist', req.method || 'GET', urlPath);
    // Browser-facing forbidden page; reason exposed via header for triage.
    res.writeHead(403, { 'Content-Type': 'text/html', 'X-Auth-Reason': 'user_not_in_allowlist' });
    res.end(FORBIDDEN_PAGE(principalName));
    return true;
  }
  return false;
}

/** Auth gate. Same control flow as before: public / kill-switch paths fall through;
 *  AUTH_OPTIONAL takes the optional gate; else the required gate runs iff authorized-users.json
 *  is present (original `else if (getAuthorizedUsers())`). Returns true when a response was sent. */
export function enforceAuthGate(req: http.IncomingMessage, res: http.ServerResponse, ctx: AuthGateCtx, deps: AuthGateDeps): boolean {
  if (ctx.isPublicPath || ctx.authDisabled) return false;
  if (ctx.authOptional) return enforceOptionalAuthGate(req, res, ctx);
  if (deps.getAuthorizedUsers()) return enforceRequiredAuthGate(req, res, ctx, deps);
  return false;
}

/** Anonymous route guard: in AUTH_OPTIONAL mode, block AI + write routes. */
export function enforceAnonRouteGuard(req: http.IncomingMessage, res: http.ServerResponse, ctx: AuthGateCtx): boolean {
  const { authOptional, principalName, isPublicPath, urlPath } = ctx;
  // Anonymous route guard: in AUTH_OPTIONAL mode, block AI + write routes
  if (authOptional && !principalName && !isPublicPath) {
    const method = req.method || 'GET';
    // Free tier (t/793): when configured, keyless users may reach AI generation;
    // the handler enforces the free-tier model pin, per-IP limits, and key. Inert
    // until FREE_TIER_GEMINI_KEY is set, so the AI block otherwise stands.
    // t/475: the one anonymous-route decision (anonRouteDecision), shared with the optional-auth gate above.
    if (!anonRouteDecision(method, urlPath, proxyTiers.freeTierEnabled(), isAnonAllowedRoute)) {
      recordAuthDenied('anon_route_blocked', method, urlPath);
      res.writeHead(403, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'anon_route_blocked' });
      res.end(JSON.stringify({ error: 'Sign in required', reason: 'anon_route_blocked', detail: 'AI features and editing require authentication. Sign in at /.auth/login/github to unlock full access.' }));
      return true;
    }
  }
  return false;
}
