// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1440 (Second Opinion's conditions 1 and 3, p/263#8): the limits on ANONYMOUS reads of GET /api/documents/:docId/evidence.
//   1. per client address (limiterKeyIp, the real address behind the proxy, not a header): N requests a minute, cached or not;
//   2. a GitHub quota guard: when the App's remaining quota is low, an uncached read is refused 503;
//   3. a per-address share of uncached reads (so one client cannot spend the whole budget below), then
//   4. a process-wide budget of uncached reads a minute: a read whose current.json pointer is not in the pointer cache spends one
//      GitHub request of the shared App quota, so only so many per minute may start.
// A cached read costs no budget. Every refusal logs one WARN, rate-limited per reason (see warnLimiter), with counts only.

import { log } from '../logger.js';

export const QUOTA_GUARD_REMAINING = 1500;
export const QUOTA_GUARD_RETRY_AFTER_SEC = 60;
const WINDOW_MS = 60_000;
/** Distinct addresses tracked at once; the oldest goes first (a flood of addresses cannot grow the table without bound). */
const MAX_ADDRESSES = 5000;

export type AnonEvidenceVerdict =
  | { ok: true }
  | { ok: false; status: 429 | 503; code: 'EVIDENCE_ADDRESS_LIMIT' | 'EVIDENCE_ADDRESS_UNCACHED' | 'EVIDENCE_BUSY' | 'EVIDENCE_QUOTA_LOW'; retryAfterSec: number };

export interface AnonEvidenceLimitConfig { uncachedPerMinute: number; perAddressPerMinute: number; uncachedPerAddressPerMinute: number }

/** A sliding one-minute window of timestamps (oldest first). */
function take(window: number[], limit: number, now: number): { ok: true } | { ok: false; retryAfterSec: number } {
  const cutoff = now - WINDOW_MS;
  while (window.length > 0 && window[0] <= cutoff) window.shift();
  if (window.length >= limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((window[0] + WINDOW_MS - now) / 1000)) };
  window.push(now);
  return { ok: true };
}

const byAddress = new Map<string, number[]>();
const uncachedByAddress = new Map<string, number[]>();
let uncached: number[] = [];

function addressWindow(key: string, table: Map<string, number[]> = byAddress): number[] {
  let w = table.get(key);
  if (w) { table.delete(key); table.set(key, w); return w; } // keep the Map's order oldest-used first
  w = [];
  table.set(key, w);
  if (table.size > MAX_ADDRESSES) table.delete(table.keys().next().value as string);
  return w;
}

/**
 * Decide one ANONYMOUS evidence request. `pointerCached`: the document's current.json is in the fresh pointer cache (no GitHub read).
 * `githubRemaining`: the App's remaining quota, or null when unknown (a backend with no rate limit): unknown never blocks.
 * Order: address limit (every call), then, for an uncached read, the quota guard, then the process-wide budget.
 */
export function checkAnonEvidence(
  addressKey: string, pointerCached: boolean, githubRemaining: number | null, cfg: AnonEvidenceLimitConfig, now: number = Date.now(),
): AnonEvidenceVerdict {
  const addr = take(addressWindow(addressKey), cfg.perAddressPerMinute, now);
  if (!addr.ok) return { ok: false, status: 429, code: 'EVIDENCE_ADDRESS_LIMIT', retryAfterSec: addr.retryAfterSec };
  if (pointerCached) return { ok: true };
  if (githubRemaining !== null && githubRemaining < QUOTA_GUARD_REMAINING) {
    return { ok: false, status: 503, code: 'EVIDENCE_QUOTA_LOW', retryAfterSec: QUOTA_GUARD_RETRY_AFTER_SEC };
  }
  // This address's own share first: a refused address spends nothing of the process-wide budget.
  const share = take(addressWindow(addressKey, uncachedByAddress), cfg.uncachedPerAddressPerMinute, now);
  if (!share.ok) return { ok: false, status: 429, code: 'EVIDENCE_ADDRESS_UNCACHED', retryAfterSec: share.retryAfterSec };
  const budget = take(uncached, cfg.uncachedPerMinute, now);
  if (!budget.ok) return { ok: false, status: 429, code: 'EVIDENCE_BUSY', retryAfterSec: budget.retryAfterSec };
  return { ok: true };
}

// One WARN per reason per minute, with how many were suppressed in between: counts only, never an address or a document id.
const WARN_INTERVAL_MS = 60_000;
const lastWarn = new Map<string, { at: number; suppressed: number }>();

/** WARN that a limiter path fired (a 429/503 refusal or a truncation), at most once a minute per reason. True when a line was written. */
export function warnLimiter(reason: string, now: number = Date.now()): boolean {
  const prev = lastWarn.get(reason);
  if (prev && now - prev.at < WARN_INTERVAL_MS) { prev.suppressed++; return false; }
  const suppressed = prev?.suppressed ?? 0;
  lastWarn.set(reason, { at: now, suppressed: 0 });
  log.api.warn({ component: 'document-evidence', event: 'anon-evidence-limited', reason, suppressed_since_last: suppressed },
    `anonymous evidence read limited: ${reason}`);
  return true;
}

/** Test isolation only. */
export function resetAnonEvidenceLimitsForTest(): void { byAddress.clear(); uncachedByAddress.clear(); uncached = []; lastWarn.clear(); }
