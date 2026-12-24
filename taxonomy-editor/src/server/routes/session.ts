// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1687 (Phase 2 server.ts split, ADR-007): the auth-identity / analytics /
// diagnostics-beacon / focus-node / trace-channel route run, moved verbatim out
// of server.ts behind the registration seam. This run is the last route run,
// registered right after registerSyncRoutes (before the static-file pipeline),
// so registration order — and the routeTable snapshot — is preserved by placing
// registerSessionRoutes() at its former position.
//
// /focus-node broadcasts to connected WebSocket clients via broadcastEvent, which
// closes over the server's WebSocket client set and stays in server.ts; it is
// threaded in through the new ctx.broadcastEvent field. The trace-channel batch
// cap (TRACE_MAX_EVENTS_PER_BATCH) is used only by /debug/events, so it moves in
// as module-local state. All other helpers are pure module imports.

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, getClientIp, query } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';
import { getCurrentUserId, deriveStorageUserId, getStorageUserId, getStableId, isAuthDisabledMode } from '../security/userContext.js';
import { isSafeId } from '../storage/fileIO.js';
import { getQuotaLimits } from '../security/quotas.js';
import { resolveReadOnlyFlag } from '../readOnlyGuard.js';
import { requireAdmin } from '../community/admin/reviewRegistry.js';
import { isAdmin } from '../community/community.js';
import { requireAdminOrOperator, isOwnSignedInId, forbid } from './adminGate.js';
import * as analytics from '../community/analytics.js';
import { engagementCampSet } from '../topicCamps.js';
import { parseCookies } from '../httpCookies.js';
import { anonSessionCreatedCookie, readValidCreatedMs } from './anonSessionCreated.js';
import { internalTesterCookie, isInternalTester, internalTesterPage, unintendedToggleReason } from './internalTester.js';
import { parseExclusionParams } from './analyticsExclusionParams.js';
import * as allowlistStore from '../storage/allowlistStore.js';
import type { UserSession } from '../../../../lib/allowlist/types.js';
import { verifyAnonSessionCookie } from '../security/anonSessionSigning.js';
// Re-exported so server.ts's pre-route anon mint sites import it here (keeps the
// server.ts import list flat / at its max-lines ceiling — t/2493).
export { anonSessionCookiesWithCreated } from './anonSessionCreated.js';

/** Resolve analytics user key for anonymous requests (t/2465).
 *  Returns 'anon:' + first 12 chars of anon_session_id (HttpOnly — server-reads only),
 *  or '_anonymous' when the cookie is absent (cookie-less fallback). */
export function resolveAnonSessionKey(req: IncomingMessage): string {
  // t/664: only a verified signed cookie counts; the key is the verified uuid's first 12 characters.
  const id = verifyAnonSessionCookie(parseCookies(req).get('anon_session_id'));
  return id ? `anon:${id.slice(0, 12)}` : '_anonymous';
}

const TRACE_MAX_EVENTS_PER_BATCH = 100;

// t/4326 ask 3: per-process dedup for the "signed-in, resolved non-admin" INFO log on
// /api/auth/me — keyed on storageUserId (derived, never the raw principal), so a user
// polling this endpoint repeatedly logs once, not once per poll.
const nonAdminLoggedUserIds = new Set<string>();

/** t/4326 ask 3: resolve admin + storageUserId for /api/auth/me (mirrors
 *  /api/user/profile's isAdmin(userId) pattern — session.ts:169 — rather than
 *  re-deriving the logic) and, as a side effect, log one INFO line per process
 *  per storageUserId the first time a signed-in principal resolves non-admin, so
 *  "GitHub sign-in isn't admin" (t/4326) is diagnosable from logs without a manual
 *  query. Per EasyAuth-BestPractices.md §8: derived id only, never the raw
 *  principal — the dedup Set and the log fields are keyed on storageUserId, never
 *  principalName. Extracted so the route handler stays under the complexity ceiling. */
function resolveAuthMeAdmin(principalName: string, idp: string, isAnon: boolean): { admin: boolean; storageUserId: string } {
  const storageUserId = deriveStorageUserId(principalName || '_local', idp || '_local');
  const admin = isAdmin(storageUserId);
  if (!isAnon && !admin && !nonAdminLoggedUserIds.has(storageUserId)) {
    nonAdminLoggedUserIds.add(storageUserId);
    log.server.info({ storageUserId, idp, reason: 'non_admin_signed_in' },
      'Signed-in user resolved non-admin on /api/auth/me');
  }
  return { admin, storageUserId };
}

/** §7.3 subject WHO breakdown — admin-only. Extracted so the engagement handler
 *  stays under the complexity ceiling (ADR-007). `subject` is already validated. */
async function serveSubjectBreakdown(
  res: ServerResponse, from: string, to: string,
  subject: string, groupBy: string | undefined, user: string | undefined,
  exclusion: analytics.AnalyticsExclusionOptions,
): Promise<void> {
  if (!requireAdmin(res)) return;
  if (groupBy !== 'user' && groupBy !== 'session') { error(res, "groupBy must be 'user' or 'session'", 400); return; }
  json(res, await analytics.querySubjectBreakdown(from, to, subject, groupBy, user, exclusion));
}

/** Engagement tree (+ §7.1 session scope, §7.2 sessions list). The session scope,
 *  other-user subtree, users table, and sessions list are all admin-only; non-admins
 *  receive only the anonymized aggregate. */
async function serveEngagementTree(
  res: ServerResponse, from: string, to: string,
  user: string | undefined, session: string | undefined,
  currentUserId: string, admin: boolean,
  exclusion: analytics.AnalyticsExclusionOptions,
  camps: ReadonlySet<string>,
): Promise<void> {
  const needsAdmin = session !== undefined || (user !== undefined && user !== currentUserId);
  if (needsAdmin && !requireAdmin(res)) return;
  const { users, sessions, ...rest } = await analytics.queryEngagement(from, to, camps, { user, session, includeSessions: admin, ...exclusion });
  json(res, admin ? { ...rest, users, ...(sessions ? { sessions } : {}) } : rest);
}

/** t/592: who may read GET /api/analytics/engagement. Admins (and the AUTH_DISABLED local operator) read everything;
 *  a signed-in non-admin reads only their own activity (?user=<self>, YourActivityPanel), bound to their derived id.
 *  An anonymous caller derives the '_local' id, which is the owner's, so it never matches. Returns whether the caller
 *  is admin, or null when the request must be refused. */
function engagementAccess(callerId: string, user: string | undefined, session: string | undefined, subject: string | undefined): boolean | null {
  if (isAuthDisabledMode() || isAdmin(callerId)) return true;
  if (subject !== undefined || session !== undefined) return null;
  return isOwnSignedInId(user, callerId) ? false : null;
}

/** t/1171: { stableId } for a signed-in caller's OWN idp-qualified stable id; {} for anonymous callers or when none was recorded. */
function ownStableIdField(isAnon: boolean): { stableId?: string } {
  const stableId = isAnon ? undefined : getStableId();
  return stableId ? { stableId } : {};
}

/** A node id the /api/focus-node route accepts: a string of at most 128 characters in the safe-id pattern. */
export function isFocusNodeId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && isSafeId(value);
}

export function registerSessionRoutes(r: Router, ctx: ServerCtx): void {
  const { get, post } = r;
  const { broadcastEvent } = ctx;

  // ── Analytics ──

  get('/api/auth/me', (req, res) => {
    const azureAuth = process.env.WEBSITE_AUTH_ENABLED === 'True'
      || process.env.WEBSITE_AUTH_ENABLED === 'true';
    const principalName = azureAuth
      ? (req.headers['x-ms-client-principal-name'] as string) || ''
      : '';
    const idp = azureAuth
      ? (req.headers['x-ms-client-principal-idp'] as string) || ''
      : '';
    const isAnon = !principalName;
    const authOpt = process.env.AUTH_OPTIONAL === '1';
    const { admin, storageUserId } = resolveAuthMeAdmin(principalName, idp, isAnon);

    // t/2493: session_created_at = the anon session's mint time; for sessions
    // predating this feature (id cookie set, no created marker) it is the
    // first-seen time (this request), lazily backfilled server-side so the FR
    // field (t/2490 Gap 1) populates for the existing user base too. The created
    // cookie is untrusted client input — a bad/forged value is discarded and
    // re-backfilled with now; the raw cookie value is never echoed, only an ISO
    // string derived from a validated ms. Authenticated users: omitted (no
    // reliable account-creation source in Easy Auth headers).
    let sessionCreatedAt: string | undefined;
    if (isAnon && verifyAnonSessionCookie(parseCookies(req).get('anon_session_id')) !== undefined) { // t/664: verified only
      const now = Date.now();
      let createdMs = readValidCreatedMs(req, now);
      if (createdMs === null) {
        createdMs = now;
        res.setHeader('Set-Cookie', anonSessionCreatedCookie(createdMs)); // backfill / repair forged value
      }
      sessionCreatedAt = new Date(createdMs).toISOString();
    }

    // t/4296: a read-only account (e.g. ai-triad-smoke) still passes every other
    // capability check above — this is an orthogonal axis the smoke test asserts
    // directly. Shared with server.ts's enforceReadOnlyGuard (same fail-open+WARN default).
    const readOnly = resolveReadOnlyFlag(principalName, idp);

    json(res, {
      user: principalName || resolveAnonSessionKey(req),
      idp: idp || '',
      anonymous: isAnon,
      admin,
      storageUserId,
      // t/1171: the caller's OWN idp-qualified stable id (github:<id>, aad:<tid>-<oid>, google:<sub>), so an operator can read the value
      // ADMIN_USERS must hold. Omitted for anonymous callers; never another user's.
      ...ownStableIdField(isAnon),
      readOnly,
      ...(sessionCreatedAt ? { session_created_at: sessionCreatedAt } : {}),
      capabilities: {
        ai: !isAnon || !authOpt,
        write: (!isAnon || !authOpt) && !readOnly,
      },
    });
  });

  get('/api/user/profile', async (req, res) => {
    const azureAuth = process.env.WEBSITE_AUTH_ENABLED === 'True'
      || process.env.WEBSITE_AUTH_ENABLED === 'true';
    const principalName = azureAuth
      ? (req.headers['x-ms-client-principal-name'] as string) || ''
      : '';
    const idp = azureAuth
      ? (req.headers['x-ms-client-principal-idp'] as string) || ''
      : '';
    const isAnon = !principalName;
    const userId = deriveStorageUserId(principalName || '_local', idp || '_local');
    const quotaLimits = isAnon ? null : getQuotaLimits(userId);
    // t/3498 (t/3495 epic, SO cond 5): ALWAYS a boolean — `false` for anonymous
    // callers and on any allowlist-read error, never absent/undefined (a client
    // reading `undefined` as falsy-but-ambiguous was the exact failure mode SO
    // cond 5 closes). allowlistStore.isAllowlisted already fails CLOSED to `[]`
    // internally (t/3497); the try/catch is a second, cheap belt-and-suspenders
    // layer against any other unexpected throw.
    let geminiAllowlisted = false;
    if (!isAnon) {
      try { geminiAllowlisted = await allowlistStore.isAllowlisted(userId); }
      catch (err) {
        geminiAllowlisted = false;
        log.server.warn({ err, userId, cause: 'allowlist-check-unexpected-throw' },
          'geminiAllowlisted check failed unexpectedly — failing closed to false (t/3498)');
      }
    }
    const profile: UserSession = {
      userId,
      displayName: principalName || 'Anonymous',
      idp: idp || null,
      isAnonymous: isAnon,
      isAdmin: isAdmin(userId), // t/4229: use the shared helper, not an inline ADMIN_USERS re-parse — isAdmin() already excludes '_local'
      quotas: quotaLimits,
      geminiAllowlisted,
    };
    json(res, profile);
  });

  // t/4962: GET /api/analytics/internal?on=1|0 tags or untags the caller's own browser as an
  // internal tester. No auth: the cookie affects only this browser's analytics events.
  get('/api/analytics/internal', (req, res) => {
    const on = query(req, 'on');
    if (on !== '1' && on !== '0') { error(res, 'on must be 1 or 0', 400); return; }
    const refused = unintendedToggleReason(req);
    if (refused) { error(res, `Internal-tester flag not changed: ${refused}. Open this URL directly.`, 403); return; }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Set-Cookie': internalTesterCookie(on === '1'),
    });
    res.end(internalTesterPage(on === '1'));
  });

  post('/api/analytics/event', async (req, res, body) => {
    const raw = (body as { events?: unknown[] }).events;
    if (!Array.isArray(raw)) { json(res, { error: 'events array required' }, 400); return; }
    // t/4962: only the server-set tester cookie marks traffic internal; a client-supplied
    // `internal` field is never copied (each event is rebuilt field by field below).
    const internal = isInternalTester(req);
    // Sanitize: only keep events that have the required string fields
    const events: analytics.AnalyticsEvent[] = [];
    for (const e of raw) {
      if (typeof e !== 'object' || e === null) continue;
      const o = e as Record<string, unknown>;
      if (typeof o.user !== 'string' || typeof o.session_id !== 'string' ||
          typeof o.timestamp !== 'string' || typeof o.event_type !== 'string' ||
          typeof o.category !== 'string') continue;
      events.push({
        user: o.user.slice(0, 200),
        session_id: o.session_id.slice(0, 100),
        timestamp: o.timestamp.slice(0, 30),
        event_type: o.event_type.slice(0, 100),
        category: o.category.slice(0, 50),
        detail: (typeof o.detail === 'object' && o.detail !== null ? o.detail : {}) as Record<string, unknown>,
        duration_ms: typeof o.duration_ms === 'number' ? o.duration_ms : undefined,
        ...(internal ? { internal: true } : {}),
      });
    }
    analytics.appendEvents(events, (await ctx.topic.forRequest()).id).catch((e) => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'analytics', level: 'error',
        message: 'Analytics append failed',
        error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack },
      });
    });
    json(res, { ok: true, count: events.length });
  });

  // t/1128: receives the login page's service-worker state beacon (stuck-SW
  // diagnosis, t/1126). Public — the login page is pre-auth. Best-effort: log the
  // reported SW registrations/controller (captured in server-log dumps), then 204
  // (sendBeacon ignores the response body).
  post('/api/diagnostics/sw-state', (req, res, body) => {
    try {
      const info = (body && typeof body === 'object') ? body as Record<string, unknown> : { raw: String(body).slice(0, 500) };
      log.server.info(
        { component: 'sw-diagnostics', sw: info, ip: getClientIp(req), ua: (req.headers['user-agent'] || '').slice(0, 200) },
        'Login-page service-worker state beacon (t/1128)',
      );
    } catch { /* telemetry — silent by design: never fail a diagnostics beacon */ }
    res.writeHead(204);
    res.end();
  });

  // t/592: admin-only, aggregate included. The anonymous gate (#5500) refused anonymous callers only; any signed-in
  // user could read the site-wide aggregate.
  get('/api/analytics/query', async (req, res) => {
    if (!requireAdminOrOperator(res)) return;
    const url = new URL(req.url!, 'http://localhost');
    const from = url.searchParams.get('from') || new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const to = url.searchParams.get('to') || new Date().toISOString().slice(0, 10);
    const user = url.searchParams.get('user') || undefined;
    const sessionId = url.searchParams.get('session_id') || undefined;
    const exclusion = parseExclusionParams(url.searchParams);
    if ('invalid' in exclusion) { error(res, exclusion.invalid, 400); return; }

    if (user || sessionId) {
      // t/850: raw per-user/session events expose other users' telemetry — admin only.
      if (!requireAdmin(res)) return;
      json(res, { events: await analytics.queryRawEvents(from, to, user, sessionId, exclusion) });
    } else {
      json(res, await analytics.queryAggregated(from, to, exclusion));
    }
  });

  // t/2467: engagement tree (view.dwell roll-up — tool→camp→category→node).
  // Aggregate + daily open to a signed-in caller who passes their own user=<id>.
  // t/2559 (spec §7) — three admin-only extensions over the same single pass:
  //   ?session=<id>              → aggregate/daily recomputed for one session (§7.1)
  //   sessions[] (admin)         → per-session rollup for the session picker (§7.2)
  //   ?subject=<id>&groupBy=…     → WHO breakdown rows, optional &user= scope (§7.3)
  // The per-user subtree, users table, sessions list, and the session/subject
  // extensions are all admin-gated (TL p/333#89). `session`/`subject` are validated
  // with the shared safe-ID validator (t/2526) at the boundary. `user` is an in-memory
  // equality filter only (never a path) and can legitimately carry email-derived chars
  // (e.g. `+` from deriveStorageUserId), so it is deliberately NOT safe-ID-constrained.
  get('/api/analytics/engagement', async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const from = url.searchParams.get('from') || new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const to = url.searchParams.get('to') || new Date().toISOString().slice(0, 10);
    const user = url.searchParams.get('user') || undefined;
    const session = url.searchParams.get('session') || undefined;
    const subject = url.searchParams.get('subject') || undefined;
    const groupBy = url.searchParams.get('groupBy') || undefined;

    // t/2526 safe-ID validation at the boundary, before any query.
    if (session !== undefined && !isSafeId(session)) { error(res, 'Invalid session id', 400); return; }
    if (subject !== undefined && !isSafeId(subject)) { error(res, 'Invalid subject id', 400); return; }
    const exclusion = parseExclusionParams(url.searchParams);
    if ('invalid' in exclusion) { error(res, exclusion.invalid, 400); return; }

    // t/593: the request context's storage id (the same id every per-user store uses; a staging persona is itself).
    const currentUserId = getStorageUserId();
    const admin = engagementAccess(currentUserId, user, session, subject);
    if (admin === null) { forbid(res); return; }
    // t/3094: `?topic=` is not what the request's topic gate checked, so only an admin may name one (D-211: a non-reader must not get a gated topic's figures).
    if (exclusion.topic !== undefined && !admin) { forbid(res); return; }
    if (subject !== undefined) { await serveSubjectBreakdown(res, from, to, subject, groupBy, user, exclusion); return; }
    await serveEngagementTree(res, from, to, user, session, currentUserId, admin, exclusion, engagementCampSet(await ctx.topic.current()));
  });

  // ── Focus node (inter-app communication) ──

  post('/focus-node', (_req, res, body) => {
    const { nodeId } = body as { nodeId: string };
    // Broadcast to connected WebSocket clients
    broadcastEvent('focus-node', { nodeId });
    json(res, { ok: true });
  });
  // t/2618: the web bridge POSTs /api/focus-node. Unlike the desktop's bare path (a broadcast to the topic's sockets), this
  // goes only to the CALLER's own sockets, so one user's click never moves another user's client (Security p/93#559). Not in
  // the anonymous-safe list: the /api form needs a signed-in caller.
  post('/api/focus-node', (_req, res, body) => {
    const nodeId = (body as { nodeId?: unknown } | null)?.nodeId;
    if (!isFocusNodeId(nodeId)) { error(res, 'nodeId must be a safe id of at most 128 characters', 400); return; }
    ctx.emitToUser(getCurrentUserId(), 'focus-node', { nodeId });
    json(res, { ok: true });
  });

  // ── Trace channel (observability) ──
  //
  // Accepts batched trace events from the renderer and emits each as a single
  // line of JSON on stdout. In the Azure Container Apps deployment, stdout is
  // ingested by Log Analytics via appLogsConfiguration (see deploy/azure/main.bicep)
  // which makes the events queryable with KQL:
  //
  //   ContainerAppConsoleLogs_CL
  //   | where Log_s startswith "[trace]"
  //   | extend ev = parse_json(substring(Log_s, 8))
  //   | where ev.debate_id == "<debate-id>"
  //
  // See docs/debate-observability-proposal.md for the full rationale.
  //
  // Events are intentionally not validated beyond basic shape — the renderer
  // owns the schema and we want to preserve unexpected fields for future use.
  // The per-batch cap prevents accidental payload bombs.

  post('/debug/events', (_req, res, body) => {
    try {
      const { events } = (body || {}) as { events?: unknown };
      if (!Array.isArray(events)) {
        error(res, 'events must be an array', 400);
        return;
      }
      const accepted = events.slice(0, TRACE_MAX_EVENTS_PER_BATCH);
      for (const ev of accepted) {
        // Single-line JSON so the log ingestion splits on newlines cleanly.
        log.trace.debug({ event: ev }, 'Client trace event');
      }
      json(res, { received: accepted.length, dropped: Math.max(0, events.length - accepted.length) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'server',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500);
    }
  });
}
