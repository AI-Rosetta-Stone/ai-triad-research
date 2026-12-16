// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/677 item 3 (t/574 §3, SO t/579): before anonymous GETs go deny-by-default, a flight-recorder dump belongs to the
// session that uploaded it, and anonymous uploads are capped.
//  - Binding: the first upload of a dumpId records dumpOwnerTag(storageUserId) in the dump index. A later upload of the
//    same dumpId from another session is refused (409), and download-merged answers the same 404 as a missing dump to
//    anyone but the owner or an admin. A dump written before t/677 has no owner and stays readable by its dumpId (an
//    unguessable client UUID), with a WARN; those age out under the 20-dump retention.
//  - Anonymous cap: per dump bytes, and dumps per session and per IP per hour (in-process windows, like every
//    checkRate: a brake on storage growth, not a hard global quota).

import type http from 'http';
import { getStateRoot } from '../config.js';
import { dumpOwnerOf, dumpOwnerTag, isValidDumpId, dumpEntryOf, dumpTopicVisible, type DumpTopicScope } from '../flightRecorderDumps.js';
import { getRequestTopicId } from '../logger.js';
import { limiterKeyIp, error } from '../httpKit.js';
import { getStorageUserId, isHostedAnonymousRequest } from '../security/userContext.js';
import { checkRate } from '../security/rateLimiter.js';
import { isAdmin } from '../community/community.js';
import { log } from '../logger.js';

export const ANON_DUMP_MAX_BYTES = 2 * 1024 * 1024;
export const ANON_DUMPS_PER_SESSION_PER_HOUR = 5;
export const ANON_DUMPS_PER_IP_PER_HOUR = 20;
const HOUR_MS = 3_600_000;

/** t/2164 K3b: the topic scope of this request, from the request context only (never a body field or a header); throws when the request has no topic. */
export function currentDumpScope(defaultTopicId: string): DumpTopicScope {
  return { topicId: getRequestTopicId(), defaultTopicId };
}

/** The owner tag for the current request's caller. */
export function currentDumpOwner(): string {
  return dumpOwnerTag(getStorageUserId());
}

/** Anonymous upload cap. True when a refusal (413 or 429) was written. Signed-in and local callers are not capped here. */
export function refuseAnonDumpUpload(req: http.IncomingMessage, res: http.ServerResponse, ndjson: string): boolean {
  if (!isHostedAnonymousRequest()) return false;
  const bytes = Buffer.byteLength(ndjson, 'utf-8');
  if (bytes > ANON_DUMP_MAX_BYTES) {
    log.server.warn({ component: 'fr-dump', reason: 'anon_dump_too_large', bytes, max: ANON_DUMP_MAX_BYTES }, 'Anonymous flight-recorder dump refused: over the size cap (t/677)');
    error(res, `Dump too large (max ${ANON_DUMP_MAX_BYTES} bytes for anonymous sessions)`, 413);
    return true;
  }
  for (const [key, limit, scope] of [
    [`fr-dump-anon:${getStorageUserId()}`, ANON_DUMPS_PER_SESSION_PER_HOUR, 'session'],
    [`fr-dump-anon-ip:${limiterKeyIp(req)}`, ANON_DUMPS_PER_IP_PER_HOUR, 'ip'],
  ] as const) {
    const r = checkRate(key, limit, HOUR_MS);
    if (r.allowed) continue;
    const retryAfter = Math.max(1, Math.ceil((r.retryAfterMs ?? HOUR_MS) / 1000));
    log.server.warn({ component: 'fr-dump', reason: 'anon_dump_rate_limited', scope, limit }, 'Anonymous flight-recorder dump refused: too many this hour (t/677)');
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) });
    res.end(JSON.stringify({ error: 'fr_dump_rate_limited', message: 'Too many flight-recorder dumps this hour. Try again later, or sign in.', retryAfter }));
    return true;
  }
  return false;
}

/** The ONE refusal for a dumpId that is not the caller's to write: another session's (t/677) or another topic's (t/2164 K3b). The response is identical for
 *  both, so it never hints that the id exists elsewhere. */
function refuseDumpIdInUse(res: http.ServerResponse, reason: string): true {
  log.server.warn({ component: 'fr-dump', reason }, 'Flight-recorder dump upload refused: the dumpId is not the caller to write');
  error(res, 'This dumpId is already in use', 409);
  return true;
}

/** t/2164 K3b: a dumpId whose stored topic is not this request's (EVEN for the same owner) is refused; an entry with no stored topic is claimed only under the
 *  default topic. True when a refusal was written. */
export async function refuseDumpTopicConflict(res: http.ServerResponse, dumpId: string, scope: DumpTopicScope): Promise<boolean> {
  const entry = await dumpEntryOf(getStateRoot(), dumpId);
  if (entry === undefined || dumpTopicVisible(entry.topic, scope)) return false;
  return refuseDumpIdInUse(res, 'dump_id_in_another_topic');
}

/** Upload: a dumpId another session already owns, or another topic holds, is refused (409). True when written. */
export async function refuseForeignDumpUpload(res: http.ServerResponse, dumpId: string, scope?: DumpTopicScope): Promise<boolean> {
  if (scope && await refuseDumpTopicConflict(res, dumpId, scope)) return true;
  const owner = await dumpOwnerOf(getStateRoot(), dumpId);
  if (owner === undefined || owner === currentDumpOwner()) return false;
  return refuseDumpIdInUse(res, 'dump_id_owned_by_another_session');
}

/** Download: true when the caller may NOT read this dump (caller writes the not-found response). The owner and admins
 *  may; a dump with no recorded owner (pre-t/677) is readable by its dumpId, with a WARN. */
export async function isForeignDump(dumpId: string, scope?: DumpTopicScope): Promise<boolean> {
  // t/2164 K3b: a dump under another topic, or one with no stored topic read under a non-default topic, reads exactly like a missing one.
  if (scope && !dumpTopicVisible((await dumpEntryOf(getStateRoot(), dumpId))?.topic, scope)) return true;
  const owner = await dumpOwnerOf(getStateRoot(), dumpId);
  if (owner === undefined) {
    log.server.warn({ component: 'fr-dump', reason: 'dump_has_no_owner' }, 'Flight-recorder dump has no recorded owner (written before t/677); allowing by dumpId');
    return false;
  }
  return owner !== currentDumpOwner() && !isAdmin();
}

/** t/677 item 3: every refusal before a paired client dump is written (bad dumpId, anonymous cap, foreign dumpId). True when a
 *  refusal was written. One call from the route keeps the handler inside the complexity budget. */
export async function refuseDumpUpload(req: http.IncomingMessage, res: http.ServerResponse, dumpId: string, ndjson: string, scope?: DumpTopicScope): Promise<boolean> {
  if (!isValidDumpId(dumpId)) { error(res, 'dumpId must be a UUID-safe string', 400); return true; }
  if (refuseAnonDumpUpload(req, res, ndjson)) return true;
  return refuseForeignDumpUpload(res, dumpId, scope);
}
