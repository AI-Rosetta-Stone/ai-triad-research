// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// NOTE: in-process rotator — per replica. Correct while maxReplicas=1 (t/3046).
// If replicas scale beyond 1, the effective per-key call rate becomes N×actual
// and this must be replaced with a shared counter (Redis / Durable Object).

import { createHash } from 'node:crypto';
import { getLimiter } from './rpmLimiter.js';
import { is429Error, retryAfterMs, providerErrorDetail, classifyQuota429, GroundingQuotaError, type QuotaKind } from './providerErrors.js';
import { FREE_TIER_RPM_PER_KEY, parseFreeTierKeys } from './proxyTiers.js';
import { log } from '../logger.js';

const _cursors = new Map<string, number>();   // backend → next-cursor index
const _cooldowns = new Map<string, number>();  // full api key → cooldown expiry ms

// t/1168: a Gemini grounded-search quota is its own bucket, not the model's. It cools a key for SEARCH calls only, so plain generation
// keeps using the key. Same per-replica scope as _cooldowns.
const _searchCooldowns = new Map<string, number>(); // full api key → search-cooldown expiry ms

function keyHash(key: string): string {
  // codeql[js/insufficient-password-hash] -- not password storage; partial-key (75%) SHA-256 truncated to 8-char log-safe fingerprint, never stored or verified as a credential.
  return createHash('sha256').update(key.slice(0, Math.floor(key.length * 0.75))).digest('hex').slice(0, 8);
}

// Round-robin across keys, skipping any in their 429 cooldown window.
function nextKey(backend: string, keys: string[], search = false): { key: string; slot: number } {
  const base = _cursors.get(backend) ?? 0;
  const N = keys.length;
  const now = Date.now();
  for (let i = 0; i < N; i++) {
    const slot = (base + i) % N;
    const k = keys[slot];
    const exp = _cooldowns.get(k);
    const searchExp = search ? _searchCooldowns.get(k) : undefined;
    if ((!exp || now >= exp) && (!searchExp || now >= searchExp)) {
      _cursors.set(backend, (slot + 1) % N);
      return { key: k, slot };
    }
  }
  // All keys cooled — fall through to base-slot key; outer withRetry handles the 429.
  const slot = base % N;
  _cursors.set(backend, (base + 1) % N);
  return { key: keys[slot], slot };
}

function markKeyCooled(key: string, delayMs: number): void {
  _cooldowns.set(key, Date.now() + delayMs);
}

function markKeySearchCooled(key: string, delayMs: number): void {
  _searchCooldowns.set(key, Date.now() + delayMs);
}

/** t/1168: the soonest a search-cooled key is usable again (ms from now), or 0 when at least one key is not search-cooled. */
function searchCooldownRemainingMs(keys: string[]): number {
  const now = Date.now();
  let soonest = Infinity;
  for (const k of keys) {
    const exp = _searchCooldowns.get(k);
    if (!exp || now >= exp) return 0;
    soonest = Math.min(soonest, exp - now);
  }
  return keys.length > 0 ? soonest : 0;
}

// Lazily-evaluated free-tier key set — reads the env var once per process lifetime.
// Using a function (not a module-level constant) keeps tests that mutate process.env
// working without cache invalidation logic.
function freeTierKeySet(): Set<string> {
  return new Set(parseFreeTierKeys(process.env.FREE_TIER_GEMINI_KEY));
}

/**
 * Select the next available key (round-robin, 429-cooldown-aware), pace it if it
 * belongs to the free-tier pool (detected via parseFreeTierKeys — no flag to
 * thread or forget), call fn(key), and on 429 mark the key cooled until Retry-After.
 *
 * Rotation and pacing share one discriminator: allFree = every key in `keys` is a
 * free-tier pool member. BYOK/platform callers pass a single non-pool key → allFree
 * is false → they bypass both rotation (cursor untouched) and pacing (no rate limit).
 * This prevents BYOK keys[0] (len=1) from resetting the shared free-tier cursor to 0
 * and skewing round-robin distribution (t/3057).
 *
 * v1 assumption: non-pool callers always pass a single key. If multi-key non-pool
 * callers are ever added, they will always receive keys[0] without rotation — revisit.
 *
 * On 429, the cooled key is marked and the loop immediately tries the next available
 * key (up to keys.length attempts for free-tier). This prevents outer withRetry from
 * burning its 120s minimum backoff against the same exhausted key (t/3062). When all
 * keys are 429'd the last error is rethrown so outer withRetry backs off normally.
 * AbortError bypasses rotation and propagates immediately.
 *
 * Per-caller audit (t/3052 #4, updated t/3061+t/3062): all server paths using the
 * FREE_TIER_GEMINI_KEY pool were audited:
 * - Generate: generateWithPaidFallback, /api/ai/search, /api/ai/generate, chat-stream,
 *   sources.ts, debates.ts, opedAdapter.ts, generateWithSearch → all route here ✓
 * - Embeddings: /api/embeddings/compute + /api/embeddings/query → local ONNX, key=undefined,
 *   bypass pacing (zero Gemini quota); separate embed:<ip> bucket guards CPU-abuse (t/3061) ✓
 * - NLI: /api/nli/classify → passes key pool directly to classifyNli (t/3061 t/1650 restore) ✓
 * - resolveExplicitAiKey (routes/ai.ts + chat.ts): returns full array for callWithKeyRotation ✓
 * - server.ts + meta.ts: pool size diagnostic only, no AI calls ✓
 * BYOK/platform pass a single non-pool key → allFree=false → bypass pacing (no flag to thread).
 */
export async function callWithKeyRotation<T>(
  backend: string,
  keys: string[],
  fn: (key: string) => Promise<T>,
  opts: { search?: boolean } = {},
): Promise<T> {
  const search = opts.search === true;
  throwIfSearchCooled(search, keys);
  const pool = freeTierKeySet();
  // keys.length > 0 guard: [].every() is vacuously true; empty keys should fail before here.
  const allFree = keys.length > 0 && keys.every(k => pool.has(k));
  // Free-tier: try each key at most once before letting outer withRetry back off.
  // BYOK: single attempt — no rotation.
  const maxAttempts = allFree ? keys.length : 1;
  let lastErr: unknown;
  let groundingOnly = true; // t/1168: every failed attempt was a grounding quota
  let groundingDelay = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { key, slot } = allFree ? nextKey(backend, keys, search) : { key: keys[0], slot: undefined };
    const kh = keyHash(key);
    log.api.debug({ key_hash: kh, key_slot: slot, backend, attempt }, 'keyRotator: selected');
    if (allFree) {
      await getLimiter(key, FREE_TIER_RPM_PER_KEY).acquire();
    }
    try {
      return await fn(key);
    } catch (err) {
      // Abort must never rotate — propagate immediately.
      if ((err as { name?: unknown } | null)?.name === 'AbortError') throw err;
      if (!is429Error(err)) throw err;
      const delay = retryAfterMs(err);
      const kind = search ? classifyQuota429(err) : undefined;
      if (kind === 'grounding') groundingDelay = Math.max(groundingDelay, delay);
      else groundingOnly = false;
      const msg = cool429(key, delay, kind);
      log.api.warn({ key_hash: kh, key_slot: slot, delay_ms: delay, attempt, quota_kind: kind, provider_detail: providerErrorDetail(err) }, msg);
      lastErr = err;
      continue; // immediately try next key; no sleep
    }
  }
  // t/1168: only grounding quotas failed: tell the caller to degrade (Tavily, then ungrounded) instead of backing off.
  throw finalError(search && groundingOnly, groundingDelay, lastErr);
}

/** t/1168: every key already in a search-only cooldown: skip the upstream call, let the caller degrade at once. */
function throwIfSearchCooled(search: boolean, keys: string[]): void {
  const waitMs = search ? searchCooldownRemainingMs(keys) : 0;
  if (waitMs > 0) throw new GroundingQuotaError(waitMs);
}

/** t/1168: what to throw when every attempt failed: a GroundingQuotaError if only grounding quotas failed, else the last error (outer withRetry backs off). */
function finalError(groundingOnly: boolean, groundingDelay: number, lastErr: unknown): unknown {
  return groundingOnly && lastErr !== undefined ? new GroundingQuotaError(groundingDelay, providerErrorDetail(lastErr)) : lastErr;
}

/** t/1168: cool the key for this 429 and log it. A grounding quota cools it for SEARCH only (plain generation keeps the key); anything else
 *  (a model quota, an unrecognised text, or a non-search call) cools it for everything, as before. */
function cool429(key: string, delay: number, kind: QuotaKind | undefined): string {
  if (kind === 'grounding') {
    markKeySearchCooled(key, delay);
    return 'keyRotator: grounded-search quota on key, search-cooling — trying next';
  }
  markKeyCooled(key, delay);
  return kind === 'unknown' ? 'keyRotator: unrecognised 429 text on a search call, cooling the key — trying next' : 'keyRotator: 429 on key, cooling — trying next';
}

/** Reset all rotator state — for test isolation only. */
export function resetRotator(): void {
  _cursors.clear();
  _cooldowns.clear();
  _searchCooldowns.clear();
}
