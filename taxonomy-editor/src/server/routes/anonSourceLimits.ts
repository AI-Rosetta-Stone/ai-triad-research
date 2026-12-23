// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2845 (Security, p/93#672): the ANONYMOUS reads of GET /api/source-card/:docId and GET /api/source-documents/:docId now cost sources-repo reads (up to 3 uncached
// misses for a distinct unknown id), so one client could spend the reader's shared budget and make every other sources read answer busy. Same idea as the evidence
// route's limiter (anonEvidenceLimits.ts), kept small: a sliding one-minute window per client address (limiterKeyIp, the real address behind the proxy), counted
// for every anonymous call to these two routes together. A signed-in caller is never limited here. Counts only in the WARN, never an address or a document id.

import { log } from '../logger.js';

export const ANON_SOURCE_PER_ADDRESS_PER_MINUTE = 12;
/** t/2858 item 1 (Server Storage's recommendation, decided on t/2858#3): a SIGNED-IN caller's own ceiling on source reads (card, resolution, summary and file together), so one user's reads are bounded. The reader's viewer bucket is 30 uncached reads a minute for the whole PROCESS, and one document view is about 3 calls that can cost up to 3 to 5 uncached reads each, so a single user at this ceiling can still reach it for a minute (viewer reads only: claims reads have their own bucket); that is accepted (Second Opinion, t/2858#7). 30 is about 10 documents a minute. Keyed by the storage user id, in the same table under a `user:` prefix. */
export const SIGNED_IN_SOURCE_PER_USER_PER_MINUTE = 30;
const WINDOW_MS = 60_000;
/** Distinct addresses tracked at once; the oldest goes first, so a flood of addresses cannot grow the table without bound. */
const MAX_ADDRESSES = 5000;

const byAddress = new Map<string, number[]>();
let lastWarnAt = 0;
let suppressed = 0;

export type AnonSourceVerdict = { ok: true } | { ok: false; retryAfterSec: number };

/** Count one anonymous source read for this address. */
export function checkAnonSourceRead(addressKey: string, now: number = Date.now(), limit: number = ANON_SOURCE_PER_ADDRESS_PER_MINUTE): AnonSourceVerdict {
  let w = byAddress.get(addressKey);
  if (w) { byAddress.delete(addressKey); byAddress.set(addressKey, w); } else {
    w = [];
    byAddress.set(addressKey, w);
    if (byAddress.size > MAX_ADDRESSES) byAddress.delete(byAddress.keys().next().value as string);
  }
  while (w.length > 0 && w[0] <= now - WINDOW_MS) w.shift();
  if (w.length >= limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((w[0] + WINDOW_MS - now) / 1000)) };
  w.push(now);
  return { ok: true };
}

/** One WARN a minute with how many refusals it stands for. */
export function warnAnonSourceLimited(now: number = Date.now()): void {
  if (now - lastWarnAt < WINDOW_MS) { suppressed++; return; }
  log.api.warn({ component: 'source-documents', event: 'anon-source-limited', suppressed_since_last: suppressed }, 'anonymous source read limited per address (t/2845)');
  lastWarnAt = now; suppressed = 0;
}

/** Test isolation only. */
export function resetAnonSourceLimitsForTest(): void { byAddress.clear(); lastWarnAt = 0; suppressed = 0; }
