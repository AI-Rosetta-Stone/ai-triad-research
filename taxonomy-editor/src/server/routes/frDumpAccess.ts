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
import { dumpOwnerOf, dumpOwnerTag, isValidDumpId } from '../flightRecorderDumps.js';
import { limiterKeyIp, error } from '../httpKit.js';
import { getStorageUserId, isHostedAnonymousRequest } from '../security/userContext.js';
import { checkRate } from '../security/rateLimiter.js';
import { isAdmin } from '../community/community.js';
import { log } from '../logger.js';

export const ANON_DUMP_MAX_BYTES = 2 * 1024 * 1024;
export const ANON_DUMPS_PER_SESSION_PER_HOUR = 5;
export const ANON_DUMPS_PER_IP_PER_HOUR = 20;
const HOUR_MS = 3_600_000;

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

/** Upload: a dumpId another session already owns is refused (409). True when written. */
export async function refuseForeignDumpUpload(res: http.ServerResponse, dumpId: string): Promise<boolean> {
  const owner = await dumpOwnerOf(getStateRoot(), dumpId);
  if (owner === undefined || owner === currentDumpOwner()) return false;
  log.server.warn({ component: 'fr-dump', reason: 'dump_id_owned_by_another_session' }, 'Flight-recorder dump upload refused: the dumpId belongs to another session (t/677)');
  error(res, 'This dumpId is already in use', 409);
  return true;
}

/** Download: true when the caller may NOT read this dump (caller writes the not-found response). The owner and admins
 *  may; a dump with no recorded owner (pre-t/677) is readable by its dumpId, with a WARN. */
export async function isForeignDump(dumpId: string): Promise<boolean> {
  const owner = await dumpOwnerOf(getStateRoot(), dumpId);
  if (owner === undefined) {
    log.server.warn({ component: 'fr-dump', reason: 'dump_has_no_owner' }, 'Flight-recorder dump has no recorded owner (written before t/677); allowing by dumpId');
    return false;
  }
  return owner !== currentDumpOwner() && !isAdmin();
}

/** t/677 item 3: every refusal before a paired client dump is written (bad dumpId, anonymous cap, foreign dumpId). True when a
 *  refusal was written. One call from the route keeps the handler inside the complexity budget. */
export async function refuseDumpUpload(req: http.IncomingMessage, res: http.ServerResponse, dumpId: string, ndjson: string): Promise<boolean> {
  if (!isValidDumpId(dumpId)) { error(res, 'dumpId must be a UUID-safe string', 400); return true; }
  if (refuseAnonDumpUpload(req, res, ndjson)) return true;
  return refuseForeignDumpUpload(res, dumpId);
}
