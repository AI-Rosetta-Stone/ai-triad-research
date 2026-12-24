// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/184 (Orca t/4745, T2): the HTTP layer over Community's DraftStore (community/draftStore.ts), which owns the
// store, its 24 h TTL, the cleanup sweep and the caps. Design: t/184#11. Three routes:
//   POST /api/community/submit/draft                      anonymous: create a draft from { result, note }
//   GET  /api/community/submit/draft/:draftId             signed in: the stored community projection, as JSON
//   POST /api/community/submit/draft/:draftId/finalize    signed in: turn the draft into a pending submission
// Only the POST create is anonymous-reachable (security/accessControl.ts ANON_SAFE_POST_PATHS, t/923); the other two
// are signed-in only in the handler AND classified sign-in-only in anonGetAllowlist (Security t/923#2 condition 2).
// Mutations are protected by the global cross-origin guard (networkSecurity.ts), which covers every non-public path.
//
// What the create does, in order: a per-IP rate limit BEFORE the body is read, a 512 KB streamed cap (413) read by this
// handler (the route is in server.ts's STREAMED_BODY_ROUTES), a strict parse (400, nothing echoed), then the store.
// The rate limit is in-process per replica, like every checkRate: a brake, not a global quota; the store's own caps
// (50 pending drafts, 5 per client per 24 h) are the shared, durable ones.
//
// The client IP stored in a draft record (`clientId`, for the per-client cap) is personal data: it is never returned by
// the GET projection and never logged here (Security t/923#2 condition 3).

import type http from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, limiterKeyIp } from '../httpKit.js';
import { checkRate } from '../security/rateLimiter.js';
import { isAnonymousUser, getStorageUserId } from '../security/userContext.js';
import { getDraftStore, isDraftId, type CanonicalNodeRef } from '../community/draftStore.js';
import { communityPseudonym } from '../community/submitterPseudonym.js';
import { createInquirySchemas, type InquiryPayload } from '../../../../lib/inquiry/index.js';
import { readTaxonomyFile } from '../storage/fileIO.js';
import { log } from '../logger.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

/** The raw request body cap for the anonymous create (the store also caps the payload at 1 MB after parsing). */
export const DRAFT_BODY_MAX_BYTES = 512 * 1024;
/** Anonymous creates per IP per minute, in this process. */
export const DRAFT_POSTS_PER_IP_PER_MINUTE = 10;
/** The relative link returned to the client, which prefixes the base URL it already has (Rosetta Stone t/184: the web
 *  review page is a signed-in SPA route at exactly this path). The id shape is the one isDraftId accepts. */
export const DRAFT_REVIEW_LINK_PREFIX = '/community/draft/';

const CREATE_PATH = '/api/community/submit/draft';
const ITEM_PATH = '/api/community/submit/draft/:draftId';
const FINALIZE_PATH = '/api/community/submit/draft/:draftId/finalize';

// ── The canonical node map the store re-derives every ref's label and camp from (client strings are never stored) ──

/** `cc` stays a reserved prefix whatever a topic declares (t/1969#2); the topic's own camp prefixes come from its context. */
const RESERVED_PREFIXES: readonly string[] = ['cc'];
const NODE_MAP_TTL_MS = 60_000;
/** t/1969 S4: keyed by TOPIC id (ADR-0004 rule 6), so one topic's map is never served for another's. */
const nodeMapCache = new Map<string, { at: number; map: ReadonlyMap<string, CanonicalNodeRef> }>();

/** Test seam: drop the cached node maps. */
export function _resetDraftNodeMapForTest(): void { nodeMapCache.clear(); }

/** Taxonomy node id → canonical label and camp, from the topic's camp files plus situations (no camp). Cached for a minute so an
 *  anonymous flood doesn't re-read the large files per request. A file that can't be read is skipped with a WARN. */
export async function loadNodesById(topic: TopicContext): Promise<ReadonlyMap<string, CanonicalNodeRef>> {
  const now = Date.now();
  const hit = nodeMapCache.get(topic.id);
  if (hit && now - hit.at < NODE_MAP_TTL_MS) return hit.map;
  const prefixes = new Set<string>([...topic.camps.map((c) => c.prefix), ...RESERVED_PREFIXES]);
  const map = new Map<string, CanonicalNodeRef>();
  for (const file of [...topic.camps.map((c) => c.fileStem), 'situations']) {
    try {
      const data = await readTaxonomyFile(file) as { nodes?: Array<{ id?: unknown; label?: unknown }> };
      for (const n of Array.isArray(data?.nodes) ? data.nodes : []) {
        if (typeof n?.id !== 'string' || typeof n.label !== 'string') continue;
        const prefix = n.id.split('-')[0];
        const camp = file === 'situations' || !prefixes.has(prefix) ? undefined : prefix;
        map.set(n.id, camp ? { label: n.label, camp } : { label: n.label });
      }
    } catch (err) {
      log.server.warn({ component: 'community-draft', file, err: (err as Error).name }, 'taxonomy file unreadable; its nodes are unknown to draft creation (t/184)');
    }
  }
  nodeMapCache.set(topic.id, { at: now, map });
  return map;
}

// ── Reading the capped body ──

/** Read the request body, giving up (null) as soon as it passes the cap. Nothing of it is ever logged or echoed. */
async function readCappedBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > maxBytes) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function tooLarge(res: http.ServerResponse): void {
  res.setHeader('Connection', 'close'); // the unread rest of an oversize body is discarded
  error(res, `Draft too large (max ${DRAFT_BODY_MAX_BYTES} bytes)`, 413);
}

function rateLimited(res: http.ServerResponse, retryAfterMs: number | undefined): void {
  const retryAfter = Math.max(1, Math.ceil((retryAfterMs ?? 60_000) / 1000));
  res.setHeader('Retry-After', String(retryAfter));
  json(res, { error: 'Too many drafts from this address; try again shortly.', code: 'rate_limited', retryAfter }, 429);
}

/** The body → a strictly validated payload, or null with a 413 or 400 already written. No input is echoed. */
async function parseCreateBody(req: http.IncomingMessage, res: http.ServerResponse, topic: TopicContext) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > DRAFT_BODY_MAX_BYTES) { tooLarge(res); return null; }
  const raw = await readCappedBody(req, DRAFT_BODY_MAX_BYTES);
  if (raw === null) { tooLarge(res); return null; }
  let parsed: unknown;
  try { parsed = JSON.parse(raw.toString('utf8')); } catch { /* telemetry — silent by design; the body is untrusted and never logged or echoed */ error(res, 'Invalid draft payload', 400); return null; }
  const payload = createInquirySchemas(topic).Payload.safeParse(parsed); // t/3115: the topic's camps
  if (!payload.success) { error(res, 'Invalid draft payload', 400); return null; }
  return payload.data;
}

// ── Handlers ──

/** SO p/252#126 (condition 1): the create is public and outside the cross-origin guard, and it parses the body whatever its
 *  type, so a hostile page could send a simple cross-origin `text/plain` POST (no preflight) from a visitor's browser and
 *  borrow that visitor's IP against the per-client cap. Requiring `application/json` forces a preflight, which the CORS
 *  allowlist refuses. Checked BEFORE the rate limit and the body, so such a request spends nobody's budget. */
function isJsonContentType(req: http.IncomingMessage): boolean {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  return type === 'application/json';
}

async function createDraft(req: http.IncomingMessage, res: http.ServerResponse, topic: TopicContext): Promise<void> {
  if (!isJsonContentType(req)) { error(res, 'Content-Type must be application/json', 415); return; }
  const ip = limiterKeyIp(req);
  const rate = checkRate(`community-draft:${ip}`, DRAFT_POSTS_PER_IP_PER_MINUTE, 60_000); // BEFORE the body is read
  if (!rate.allowed) { rateLimited(res, rate.retryAfterMs); return; }
  const payload = await parseCreateBody(req, res, topic);
  if (payload === null) return;
  const created = await getDraftStore().createDraft(payload as InquiryPayload, { nodesById: await loadNodesById(topic), clientId: ip, topic });
  if (created.ok) { json(res, { draftId: created.draftId, link: `${DRAFT_REVIEW_LINK_PREFIX}${created.draftId}` }); return; }
  if (created.reason === 'cap_reached') { error(res, 'Too many drafts are waiting for review; try again later.', 429); return; }
  error(res, 'Invalid draft payload', 400); // the store's detail names a rule, never the input; not echoed either
}

/** 401 (written) for an anonymous caller. The store refuses `_local` itself (reason 'anonymous'). */
function refuseAnonymous(res: http.ServerResponse): boolean {
  if (!isAnonymousUser()) return false;
  error(res, 'Sign in to review a community draft', 401);
  return true;
}

/** The path's draft id, or null with a 404 written (a malformed id never reaches storage). */
function draftIdOr404(req: http.IncomingMessage, res: http.ServerResponse, routePath: string): string | null {
  const id = param(req, 'draftId', routePath);
  if (isDraftId(id)) return id;
  error(res, 'Draft not found', 404);
  return null;
}

const FAILURE_STATUS = { not_found: 404, expired: 410, already_claimed: 409, user_cap_reached: 429, queue_full: 503, anonymous: 401 } as const;
const FAILURE_MESSAGE: Record<keyof typeof FAILURE_STATUS, string> = {
  not_found: 'Draft not found',
  expired: 'This draft has expired',
  already_claimed: 'This draft has already been submitted',
  user_cap_reached: 'You have too many submissions waiting for review',
  queue_full: 'The review queue is full; try again later',
  anonymous: 'Sign in to submit a community draft',
};

function refuse(res: http.ServerResponse, reason: keyof typeof FAILURE_STATUS): void {
  if (reason === 'queue_full') res.setHeader('Retry-After', '60');
  error(res, FAILURE_MESSAGE[reason], FAILURE_STATUS[reason]);
}

async function readDraft(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (refuseAnonymous(res)) return;
  const draftId = draftIdOr404(req, res, ITEM_PATH);
  if (draftId === null) return;
  const got = await getDraftStore().getDraft(draftId);
  if (!got.ok) { refuse(res, got.reason); return; }
  const d = got.draft;
  // Never fabricates trust or calibration; the projection is the stored community projection, never an InquiryResult.
  json(res, {
    draftId: d.draftId, projection: d.projection, note: d.note, droppedRefs: d.droppedRefs, droppedAuthFields: d.droppedAuthFields,
    provenance: 'client-supplied', degraded: 'unknown', expiresAt: d.expiresAt,
  });
}

async function finalizeDraft(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (refuseAnonymous(res)) return;
  const draftId = draftIdOr404(req, res, FINALIZE_PATH);
  if (draftId === null) return;
  const storageUserId = getStorageUserId();
  // displayName is the PUBLIC pseudonym, never the principal (an email for Google and Entra sign-ins).
  const done = await getDraftStore().finalizeDraft(draftId, { storageUserId, displayName: communityPseudonym(storageUserId) });
  if (!done.ok) { refuse(res, done.reason); return; }
  json(res, { submissionId: done.submissionId });
}

/** Wrap a handler so an unexpected failure is a logged 500 (cause never echoed), never an unhandled rejection. */
function guarded(name: string, fn: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    try { await fn(req, res); }
    catch (err) {
      log.server.error({ component: 'community-draft', route: name, err: (err as Error).name }, 'community draft route failed (t/184)');
      if (!res.headersSent) error(res, 'Draft request failed', 500, err);
    }
  };
}

// The paths are string LITERALS passed to bare get()/post(), not the constants above: the route-table and anonymous-GET
// drift tests find routes by scanning for a line starting `get('...')` / `post('...')` (extractRoutes), as in every
// other routes/*.ts.
export function registerCommunityDraftRoutes(r: Router, ctx: ServerCtx): void {
  const { get, post } = r;
  post('/api/community/submit/draft', guarded('create', async (req, res) => createDraft(req, res, await ctx.topic.current())));
  get('/api/community/submit/draft/:draftId', guarded('read', readDraft));
  post('/api/community/submit/draft/:draftId/finalize', guarded('finalize', finalizeDraft));
}
