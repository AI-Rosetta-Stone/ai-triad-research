// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2247 (parent t/2243; rules t/2243#7, #8): the three same-origin reads of a debate's stored lead image. The views never see a third-party
 * image address: they load the stored copy from here. Each route decides ONE thing, who may read this debate, and hands the rest to the
 * shared pieces: `validateLeadImage` (the record is a plain, this-debate-only record), ServerStorage's loader (the directory and the
 * checked read: key, size, signature, sha256) and `sendLeadImage` (nosniff, the record's content type, a sha256 ETag, a fixed 404).
 *
 *   GET /api/debates/:id/lead-image                 the OWNER: the debate loads for the caller's storage user, as GET /api/debates/:id.
 *                                                    An anonymous session has no stored image (404). Private cache.
 *   GET /api/public/debate/:shareId/lead-image      a PUBLIC SHARE: anonymous, under the auth-exempt /api/public/ prefix, the share read's rate
 *                                                    limit and noindex. The record is the SNAPSHOT's, so the stored copy must hash to the
 *                                                    digest the share was made with, or it is a 404: a changed image never serves under an
 *                                                    old share. Public cache.
 *   GET /api/community/debates/:id/lead-image       a COMMUNITY debate: the published item exists (the same rule as its read). Public cache.
 *
 *   POST /api/debates/:id/lead-image/pick           (t/2380) the OWNER asks for the pick and WAITS for it, so a hosted user sees the image without a reload. The hosted
 *                                                    trigger's own guards, limits and write (`ctx.leadImage.pickNow`); idempotent: a debate that already carries a record answers
 *                                                    that stored state. Answers `{ lead_image?, lead_image_attempt? }` (a stored record may hold the image alone), or null when no pick is due yet or the same pick is already running. Anonymous 401.
 *
 * Every failure (no debate, no share, no image, a bad record, a damaged copy) is the SAME fixed 404: a caller learns nothing about which.
 * The cause goes to the flight recorder at warn, as an error code and never the bytes or a path.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { param, limiterKeyIp, json, error } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { LEAD_IMAGE_CONTENT_TYPES, leadImageBlobKey, publicLeadImage, validateLeadImage, type LeadImage, type LeadImageContentType } from '../../../../lib/debate/leadImageCredit.js';
import * as fileIO from '../storage/fileIO.js';
import * as community from '../community/community.js';
import { communityStoreScope } from '../community/communityTopicStore.js'; // t/2961
import { isOtherTopicRequest } from '../storage/userStoreScope.js';
import { getRequestTopicId } from '../logger.js';
import { isAnonymousUser } from '../security/userContext.js';
import { checkRate } from '../security/rateLimiter.js';
import { DEBATE_SHARE_CONFIG } from '../config/debateShareConfig.js';
import { loadShare } from '../debateShareStore.js';
import { loadOwnDebateLeadImage, loadDebateLeadImageOfUser, loadCommunityDebateLeadImage } from '../storage/debateLeadImage.js';
import { sendLeadImage, sendLeadImageNotFound, type ServedLeadImage } from './leadImageServe.js';

const NOINDEX = { 'X-Robots-Tag': 'noindex' } as const;

type Loader = (li: LeadImage) => Promise<ServedLeadImage | null>;

/** The recorder event for a read that ended in a 404. The cause is its error CODE only: never a path, a key, the message or bytes. */
function refusalEvent(component: string, reason: string, err: unknown) {
  const code = (err as { code?: unknown } | null)?.code;
  return {
    type: 'system.error' as const, component, level: 'warn' as const, message: `lead image not served (${reason})`,
    error: { name: String((err as Error)?.name ?? 'Error'), message: typeof code === 'string' ? code : 'error', stack: undefined },
  };
}

/** Validate the record, run the loader, answer. Returns after the response is sent in every case. */
async function serve(
  req: IncomingMessage, res: ServerResponse, opts: { component: string; debateId: string; raw: unknown; load: Loader; scope: 'private' | 'public'; extra?: Record<string, string> },
): Promise<void> {
  const extra = opts.extra ?? {};
  const checked = validateLeadImage(opts.raw, opts.debateId);
  if (!checked.ok) {
    // Absent is the common case: no line. A record that is PRESENT but does not validate for this debate is a data fault: warn (t/2296 item 8).
    if (opts.raw !== undefined && opts.raw !== null) getGlobalRecorder()?.record(refusalEvent(opts.component, 'the stored record is not valid for this debate', { name: 'LeadImageRecordInvalid', code: 'record_invalid' }));
    sendLeadImageNotFound(res, extra);
    return;
  }
  let img: ServedLeadImage | null;
  try { img = await opts.load(checked.value); } catch (err) {
    getGlobalRecorder()?.record(refusalEvent(opts.component, 'the stored copy failed its checks', err));
    sendLeadImageNotFound(res, extra);
    return;
  }
  if (img === null) {
    getGlobalRecorder()?.record(refusalEvent(opts.component, 'the record is valid but no stored copy exists', { name: 'LeadImageCopyMissing', code: 'copy_missing' }));
    sendLeadImageNotFound(res, extra);
    return;
  }
  sendLeadImage(req, res, img, opts.scope, extra);
}

/**
 * t/2244: a community item reaches a public read already projected to the public shape (loadCommunityItem drops `blob_key`), and `validateLeadImage`
 * requires this debate's own key. As the share read does, the key is rebuilt from the debate id and the content type ONLY when the record has none;
 * a record that carries a key is checked as it is, and a content_type that is not on the closed list is left alone so the check refuses it. The
 * rebuilt record is for the check and the loader; a response never carries it (`publicLeadImage` drops the key on the way out).
 */
function withOwnBlobKey(raw: unknown, debateId: string): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || 'blob_key' in raw) return raw;
  const type = (raw as Record<string, unknown>).content_type;
  if (!LEAD_IMAGE_CONTENT_TYPES.some((t) => t === type)) return raw;
  return { ...raw, blob_key: leadImageBlobKey(debateId, type as LeadImageContentType) };
}

/**
 * A community debate as the PUBLIC read returns it: its `lead_image` is the public record (no `blob_key`: never where the copy is stored), and a
 * record that does not validate for this debate is dropped. An item with no `lead_image` is returned as it is. Never mutates `item`.
 */
export function withPublicLeadImage<T>(item: T, debateId: string): T {
  if (typeof item !== 'object' || item === null || !('lead_image' in item)) return item;
  const { lead_image: raw, ...rest } = item as Record<string, unknown>;
  const checked = validateLeadImage(withOwnBlobKey(raw, debateId), debateId);
  return (checked.ok ? { ...rest, lead_image: publicLeadImage(checked.value) } : rest) as T;
}

/** The HTTP answer of a requested pick (t/2380): the stored-or-new record, or a fixed refusal. The cause stays in the log (the trigger's WARNs); never a path or text. */
function answerPick(res: ServerResponse, outcome: Awaited<ReturnType<ServerCtx['leadImage']['pickNow']>>): void {
  switch (outcome.kind) {
    case 'answer': json(res, outcome.answer); return;
    case 'not_due': case 'busy': json(res, null); return; // nothing due, or the same pick is already running (the second caller is a no-op, as on the desktop; Debate Engine p/245#108)
    case 'not_found': case 'unavailable': error(res, 'Not found', 404); return;
    case 'limited': error(res, 'Too many lead image picks right now; try again later', 429); return;
    default: error(res, 'The lead image could not be picked', 500);
  }
}

export function registerLeadImageRoutes(r: Router, ctx: ServerCtx): void {
  const { get, post } = r;

  post('/api/debates/:id/lead-image/pick', async (req, res) => {
    const id = param(req, 'id', '/api/debates/:id/lead-image/pick');
    if (isAnonymousUser()) { error(res, 'Sign in required', 401); return; }
    answerPick(res, await ctx.leadImage.pickNow(id));
  });

  get('/api/debates/:id/lead-image', async (req, res) => {
    const id = param(req, 'id', '/api/debates/:id/lead-image');
    if (isAnonymousUser()) { sendLeadImageNotFound(res); return; }
    let session: { lead_image?: unknown };
    try { session = await fileIO.loadDebateSession(id) as { lead_image?: unknown }; } catch { /* telemetry — silent by design: a debate the caller cannot load is a normal 404, the same as no image */ sendLeadImageNotFound(res); return; }
    await serve(req, res, { component: 'lead-image', debateId: id, raw: session?.lead_image, load: (li) => loadOwnDebateLeadImage(id, li), scope: 'private' });
  });

  get('/api/public/debate/:shareId/lead-image', async (req, res) => {
    const shareId = param(req, 'shareId', '/api/public/debate/:shareId/lead-image');
    const limit = checkRate(`debate-share-read:${limiterKeyIp(req)}`, DEBATE_SHARE_CONFIG.PUBLIC_READ_PER_HOUR, 3600_000);
    if (!limit.allowed) {
      res.writeHead(429, { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify({ error: 'Rate limit exceeded', retryAfterMs: limit.retryAfterMs }));
      return;
    }
    let share: Awaited<ReturnType<typeof loadShare>> = null;
    try { share = await loadShare(shareId); } catch (err) { getGlobalRecorder()?.record(refusalEvent('lead-image-share', 'the share could not be read', err)); }
    const snap = share?.snapshot.lead_image;
    if (!share || !snap) { sendLeadImageNotFound(res, NOINDEX); return; }
    // The share holds the PUBLIC record (no blob_key). The key is rebuilt from the debate id and the content type, and the whole record is
    // validated for this debate; the loader then checks the stored copy against THIS record's sha256 (the share's), not the debate's today.
    const record = { ...snap, blob_key: leadImageBlobKey(share.debateId, snap.content_type) };
    await serve(req, res, { component: 'lead-image-share', debateId: share.debateId, raw: record, load: (li) => loadDebateLeadImageOfUser(share.userId, share.debateId, li), scope: 'public', extra: NOINDEX });
  });

  get('/api/community/debates/:id/lead-image', async (req, res) => {
    const id = param(req, 'id', '/api/community/debates/:id/lead-image');
    let item: { lead_image?: unknown } | null = null;
    try { item = await community.loadCommunityItem('debates', id, await ctx.topic.current()) as { lead_image?: unknown } | null; } catch (err) { getGlobalRecorder()?.record(refusalEvent('lead-image-community', 'the community item could not be read', err)); }
    if (!item) { sendLeadImageNotFound(res); return; }
    await serve(req, res, { component: 'lead-image-community', debateId: id, raw: withOwnBlobKey(item.lead_image, id), load: (li) => loadCommunityDebateLeadImage(id, li, isOtherTopicRequest() ? communityStoreScope(getRequestTopicId() as string, 'debates') : undefined), scope: 'public' }); // t/2961: another topic names its own community store
  });
}
