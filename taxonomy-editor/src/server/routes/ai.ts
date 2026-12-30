// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1687 (Phase 2 server.ts split, ADR-007): the auth-logout / AI-generation /
// proxy-info / embeddings+NLI route run, moved verbatim out of server.ts behind
// the registration seam. This run sits between registerKeysRoutes and
// registerDebatesRoutes, so registration order — and the routeTable snapshot —
// is preserved by placing registerAiRoutes() at its former position.
//
// The run's module-level helpers move in with it: FRESH_LOGIN_PROVIDERS,
// callerIdentity, BACKEND_DISPLAY, freeTierEmbeddingGate. callerIdentity and
// parseCookies are PURE mirrors of the server.ts helpers (they depend only on
// imports, hold no state) — duplicated here so this run needs no ServerCtx
// surface; server.ts keeps its own copies for the routes that stay behind.

import http from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { json, error, param, limiterKeyIp, withEndpointTimeout } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { callerTierIdentity, missingApiKeyError, expiredAuthCookies } from '../security/accessControl.js';
import { getCurrentUser, getCurrentUserId, getStorageUserId } from '../security/userContext.js';
import * as allowlistStore from '../storage/allowlistStore.js';
import { EMBEDDING_COMPUTE_CHUNK, EMBEDDINGS_REQUEST_TIMEOUT_MS, type GenerateTextProgress } from '../ai/aiBackends.js';
import { log, getRequestContext, getRequestId } from '../logger.js';
import { DEFAULT_MODEL } from '../../../../lib/ai-client/index.js';
import { hasApiKey, getPaidGeminiFallbackKey, getStoredUserKeysBeforeFreePool, STORAGE_MODE, type AIBackend } from '../config.js';
import * as proxyTiers from '../ai/proxyTiers.js';
import { noteKeySource, currentKeySource } from '../ai/keySourceTrace.js';
import { getConfig } from '../runtimeConfig.js';
import * as rateLimiter from '../security/rateLimiter.js';
import { isAdmin } from '../community/community.js';
import { freshLoginLocation } from './freshLoginReturn.js';
import { reserveDailyTokens, refuseDailyReserve, settleDailyTokens, assumedOutputCapTokens, estimateUsage, getDailyTokenBudget, reservePaidFallback, estimateCallTokens } from './dailyTokenGate.js';
import type { TokenHold } from '../security/dailyTokenBudget.js';
import * as ai from '../ai/aiBackends.js';
import { SEARCH_QUERY_MAX_CHARS } from '../ai/groundedSearch.js';
import { callerHasKey } from '../ai/keyPresenceForCaller.js';
import { resolveGenerationContext, enforceBackendAllowed, enforceAnonDebateGate } from './generationContext.js';
import { limitFreeKeyUser, allowlistedPaidKey, freeKeyTierAnswer } from './freeKeyUser.js';
import { warnModelSubstitution } from '../ai/modelSubstitution.js';
import { enforceFreePoolSearchBlock } from './freePoolSearchBlock.js';
import { refuseCompanySwitch } from './noFallback.js';
import { getFreePoolKeys } from '../ai/freePoolKeyAccess.js';
import {
  reserveFreePoolCall, commitFreePoolCall, releaseFreePoolCall, getFreePoolHeadroomSnapshot,
  admitOrDrawDownDebateCall, reconcileDebateDrawDown, FREE_POOL_CALL_TOKEN_ESTIMATE,
} from '../ai/freePoolBudgetGate.js';

import * as fileIO from '../storage/fileIO.js';
import { createTopicEmbeddingsCorpora, resolveRequestCorpusOrRefuse } from './topicEmbeddingsCorpus.js';
import { anonDebateLimitsApply, refuseAnonDebateCall, refuseFreeKeyDebateCall } from './anonDebateLimits.js';
import { beginEmbeddingCompute, endEmbeddingCompute, embeddingLoadSnapshot, evaluateEmbeddingLoadShed, isEmbeddingModelWarm, markEmbeddingModelWarm } from '../embeddingsLoad.js';

// Pure mirror of the server.ts parseCookies helper (used by the logout /
// fresh-login handlers). Depends only on the request headers; holds no state.
function parseCookies(req: http.IncomingMessage): Record<string, string> {
  const cookies: Record<string, string> = {};
  const header = req.headers.cookie;
  if (!header) return cookies;
  for (const pair of header.split(';')) {
    const [key, ...rest] = pair.trim().split('=');
    if (key) cookies[key] = rest.join('=');
  }
  return cookies;
}

/**
 * t/848: resolve the caller's identity from the verified ALS user context (set
 * once by the S9 middleware from AZURE_AUTH_ENABLED-guarded headers) — NEVER by
 * re-reading raw x-ms-client-principal-* headers, which are spoofable when the
 * container is reachable without Easy Auth (direct ingress / misconfig). An
 * anonymous caller maps to '' so resolveTier yields the free/anonymous tier
 * (the free tier keys on an empty principal), never platform.
 */
function callerIdentity(): { principalName: string; idp: string } {
  return callerTierIdentity(getCurrentUser());
}

// t/896: user-facing provider names for the missing_api_key fast-fail message.
// t/1959: keyed off the ApiKeyBackend union (AIBackend re-export) so omitting a
// backend is a COMPILE error, not a runtime fall-through to the raw backend id.
// Labels mirror ai-models.json (the single source of truth for provider names).
const BACKEND_DISPLAY: Record<AIBackend, string> = {
  gemini: 'Gemini', claude: 'Claude (Anthropic)', groq: 'Groq',
  openai: 'OpenAI', deepseek: 'DeepSeek', tavily: 'Tavily', ollama: 'Ollama',
  azure: 'Azure OpenAI', zai: 'Z.AI (GLM)', moonshot: 'Moonshot (Kimi)',
  xai: 'xAI (Grok)',
};

// ── POST /api/ai/generate guard/step helpers (extracted from the handler, ADR-007)
// Each guard returns true when it has already sent a response (caller must return).
type ResolvedTier = ReturnType<typeof proxyTiers.resolveTier>;

/** Guard branch: enforce access controls and resolve the execution tier.
 *  Returns false if the handler should proceed; true if access was denied (response written). */
function enforceGenerateAccess(res: http.ServerResponse, tier: ResolvedTier, backend: AIBackend, debateId: string | undefined, isFree: boolean, limitKey: string, search?: boolean, keylessOnFreeKey = false): boolean {
  // t/3230: a single anonymous debate drains the shared free Gemini key pool (K=4) → 429 storm
  // → ~485s retry → user-facing 500. Block free-tier debate generation (reversible via the
  // `anon-debates` flag) BEFORE any key/provider call — covers debate rounds AND the fact-check
  // `search` calls (both carry debateId). Authenticated debates + non-debate free-tier untouched.
  if (enforceAnonDebateGate(res, isFree, debateId)) return true;
  if (enforceFreePoolSearchBlock(res, isFree || keylessOnFreeKey, debateId, search)) return true; // t/1496 (t/3697): no web search on the free pool
  if (enforceBackendAllowed(res, tier, backend)) return true;
  if (enforceAiRateLimits(res, isFree, limitKey, tier, backend)) return true;
  return false;
}

/** t/915 (TL p/16#551, SO p/252#122): the tier to RATE-LIMIT a generate call with. The 120 per-minute BYOK allowance is
 *  for a call that runs on the user's own key. A byok caller with no client key and no stored key falls back to the shared
 *  free pool (byokGeminiFallbackApplies, the same test resolveExplicitAiKey uses later), so that call spends the pool and
 *  gets `sessions.byokPoolFallbackRpm` (30) instead. Everything but the per-minute figure is unchanged. Exported as a test seam. */
export async function tierForRateLimit(tier: ResolvedTier, backend: AIBackend, clientKey: string | undefined): Promise<ResolvedTier> {
  if (tier.level === 'platform') { noteKeySource('platform'); return tier; } // t/914: the platform tier ignores a client key
  if (tier.level === 'free' || tier.level === 'anonymous') { noteKeySource('pool'); return tier; }
  if (clientKey) { noteKeySource('client'); return tier; }
  if (!proxyTiers.byokGeminiFallbackApplies(tier.level, backend, undefined)) return tier;
  if ((await getStoredUserKeysBeforeFreePool(backend)).length > 0) { noteKeySource('stored'); return tier; }
  noteKeySource('pool');
  const rpm = Math.min(tier.limits.requestsPerMinute, getConfig().sessions.byokPoolFallbackRpm);
  return { ...tier, limits: { ...tier.limits, requestsPerMinute: rpm } };
}

/** Response header carrying the per-minute call limit this caller is held to (the figure the limiter applies to this request). */
export const RPM_LIMIT_HEADER = 'X-AI-Rpm-Limit';

/** The replica count the limiter divides by (same parse as security/rateLimiter.ts MAX_REPLICAS). Each process enforces
 *  floor(limit / replicas), so one replica can refuse while the fleet total is under the limit (t/972: staging 12 / 2 = 6). */
export const RPM_REPLICAS_HEADER = 'X-AI-Rpm-Replicas';
function maxReplicas(): number { return Math.max(1, Math.trunc(Number(process.env.MAX_REPLICAS)) || 1); }

/** t/972 (TL p/16#602): tell the client its live RPM limit on every generate response, 200 and 429 alike, so a pacer can
 *  size itself before any 429. A number only, no identity. Admins are exempt from the limiter, so they get no header. */
export function announceRpmLimit(res: http.ServerResponse, tier: ResolvedTier): void {
  if (isAdmin() || res.headersSent) return;
  res.setHeader(RPM_LIMIT_HEADER, String(tier.limits.requestsPerMinute));
  res.setHeader(RPM_REPLICAS_HEADER, String(maxReplicas()));
}

/** t/914: BYOK callers already spend their own key, so their 429 must never suggest 'use your own key'. */
export const BYOK_RPM_MESSAGE = 'Rate limited by this server (not your provider); retrying shortly.';

/** The RPM 429. The free tier counts per IP (`free:<ip>`); every other tier counts per user (checkRequestRate), so it
 *  is labelled per_user_rpm (t/914). t/924: logged and recorded so the 429 is diagnosable. */
function refuseRpm(res: http.ServerResponse, rpm: { limit?: number; current?: number; retryAfterMs?: number }, isFree: boolean, limitKey: string, tier: ResolvedTier, backend: AIBackend): void {
  const source = isFree ? 'per_ip_rpm' : 'per_user_rpm';
  log.server.warn({ component: 'rate-limiter', type: 'requests_per_minute', source, limitKey, limit: rpm.limit, current: rpm.current, retryAfterMs: rpm.retryAfterMs, backend, keySource: currentKeySource() ?? null }, 'AI request rate-limited (RPM)');
  getGlobalRecorder()?.record({
    type: 'ai.error', component: 'rate-limiter', level: 'warn',
    message: `RPM limit reached (${rpm.current}/${rpm.limit})`,
    data: { type: 'requests_per_minute', rate_limit_source: source, limitKey, limit: rpm.limit, current: rpm.current, retryAfterMs: rpm.retryAfterMs, backend, tier: tier.level },
  });
  res.writeHead(429);
  res.end(JSON.stringify({
    error: 'Rate limit exceeded', limitType: 'requests_per_minute', rate_limit_source: source, rate_limit_type: 'api_call',
    retryAfterMs: rpm.retryAfterMs, limit: rpm.limit, current: rpm.current,
    ...(tier.level === 'byok' ? { message: BYOK_RPM_MESSAGE } : {}),
  }));
}

/** Per-IP (free) / per-user RPM + daily-token limits. 429 + log/record on breach. Admins skip the RPM check. Exported as a test seam (t/914). */
export function enforceAiRateLimits(res: http.ServerResponse, isFree: boolean, limitKey: string, tier: ResolvedTier, backend: AIBackend): boolean {
  // t/914 (TL t/914#2): admins are exempt from the RPM limiter (the daily token cap below still applies).
  const rpmCheck = isAdmin() ? { allowed: true as const } : isFree
    ? rateLimiter.checkRate(limitKey, tier.limits.requestsPerMinute, 60_000)
    : rateLimiter.checkRequestRate(limitKey, tier.limits.requestsPerMinute);
  if (!rpmCheck.allowed) {
    refuseRpm(res, rpmCheck, isFree, limitKey, tier, backend);
    return true;
  }
  const tokenCheck = rateLimiter.checkTokenLimit(limitKey, tier.limits.tokensPerDay);
  if (!tokenCheck.allowed) {
    log.server.warn({ component: 'rate-limiter', type: 'tokens_per_day', limitKey, limit: tokenCheck.limit, current: tokenCheck.current, backend }, 'AI request rate-limited (daily tokens)');
    getGlobalRecorder()?.record({
      type: 'ai.error', component: 'rate-limiter', level: 'warn',
      message: `Daily token limit reached (${tokenCheck.current}/${tokenCheck.limit})`,
      data: { type: 'tokens_per_day', rate_limit_source: 'daily_token', limitKey, limit: tokenCheck.limit, current: tokenCheck.current, backend, tier: tier.level },
    });
    res.writeHead(429); res.end(JSON.stringify({ error: 'Daily token limit exceeded', limitType: 'tokens_per_day', rate_limit_source: 'daily_token', rate_limit_type: 'api_call', limit: tokenCheck.limit, current: tokenCheck.current })); return true;
  }
  return false;
}

/** t/4485#5: the debate-admission requester scope — the signed-in principal, or the correctly-
 *  derived IP for anonymous callers. Deliberately called ONLY from the debate branch below, not
 *  unconditionally — `getClientIp` has logging side effects (a proxy-without-XFF WARN) that a
 *  platform/BYOK call has no reason to trigger just to compute a value it won't use. */
function requesterIdFor(req: http.IncomingMessage): string {
  return callerIdentity().principalName || `ip:${limiterKeyIp(req)}`;
}

type AdmitFreePoolCallResult =
  | { ok: true; reservationId: string | null; debateReservationId: string | null }
  | { ok: false };

/** t/4485 phase 2: admits (first call) or draws down (later calls) a free-tier debate's budget
 *  when `debateId` is present, else falls back to a normal per-call reservation. Keeps this
 *  branch out of resolveExplicitAiKey's own body so its complexity doesn't grow (t/3821
 *  baseline) — same reasoning as trackFreePoolReservation below. `reservationId` (fallback or
 *  plain per-call) and `debateReservationId` (covered-by-the-debate's-own-reservation) are
 *  mutually exclusive — trackFreePoolReservation below dispatches on which one is set. */
async function admitFreePoolCall(req: http.IncomingMessage, res: http.ServerResponse, budgetKey: string, debateId: string | undefined, estimateTokens?: number): Promise<AdmitFreePoolCallResult> {
  if (!debateId) {
    const result = await reserveFreePoolCall(res, budgetKey, estimateTokens);
    if (!result.ok) return { ok: false };
    return { ok: true, reservationId: result.reservationId, debateReservationId: null };
  }
  const debateResult = await admitOrDrawDownDebateCall(res, requesterIdFor(req), debateId);
  if (!debateResult.ok) return { ok: false };
  return { ok: true, reservationId: debateResult.fallbackReservationId, debateReservationId: debateResult.debateReservationId };
}

type ExplicitKeyResult = { ok: true; key: string | string[] | undefined; reservationId: string | null; debateReservationId: string | null } | { ok: false };

/** The free tier's key (resolveExplicitAiKey, server-provided key): the geo-gated pool, then the pool budget. */
async function resolveFreeTierKey(req: http.IncomingMessage, res: http.ServerResponse, budgetKey: string, debateId: string | undefined, estimateTokens?: number): Promise<ExplicitKeyResult> {
  // t/4486: the ONLY injection-path reader of the free pool — applies the geo gate.
  const poolResult = await getFreePoolKeys(req, res);
  if (!poolResult.ok) return { ok: false }; // 403 free_pool_region already written
  // t/846: FREE_TIER_GEMINI_KEY may be a comma-separated list; >1 key round-robins
  // across server keys via callWithKeyRotation in generateText.
  const freeKeys = poolResult.keys;
  if (freeKeys.length === 0) { res.writeHead(503); res.end(JSON.stringify({ error: 'Free tier is not available' })); return { ok: false }; }
  const budgetResult = await admitFreePoolCall(req, res, budgetKey, debateId, estimateTokens); // t/4485: 429/503 already written on refusal
  if (!budgetResult.ok) return { ok: false };
  return { ok: true, key: freeKeys.length === 1 ? freeKeys[0] : freeKeys, reservationId: budgetResult.reservationId, debateReservationId: budgetResult.debateReservationId };
}

/** A BYOK Gemini caller with no key of their own (resolveExplicitAiKey): their stored Settings key, else the free pool. */
async function resolveByokGeminiFallbackKey(req: http.IncomingMessage, res: http.ServerResponse, backend: AIBackend, budgetKey: string, debateId: string | undefined, estimateTokens?: number): Promise<ExplicitKeyResult> {
  // t/204: the user's own stored Settings key comes before the free pool (and its geo gate).
  const stored = await getStoredUserKeysBeforeFreePool(backend);
  if (stored.length > 0) return { ok: true, key: stored.length === 1 ? stored[0] : stored, reservationId: null, debateReservationId: null };
  // t/3697: an allowlisted user's paid key comes before the free pool; taking a pool key first meant it was never used.
  const paid = await allowlistedPaidKey();
  if (paid) {
    log.server.info({ userId: getStorageUserId(), timestamp: new Date().toISOString() }, 'allowlist-key-used');
    return { ok: true, key: paid, reservationId: null, debateReservationId: null };
  }
  const poolResult = await getFreePoolKeys(req, res);
  if (!poolResult.ok) return { ok: false }; // 403 free_pool_region already written
  if (poolResult.keys.length > 0) {
    const explicitKey = poolResult.keys.length === 1 ? poolResult.keys[0] : poolResult.keys;
    const budgetResult = await admitFreePoolCall(req, res, budgetKey, debateId, estimateTokens); // t/4485: same budget as the free tier itself
    if (!budgetResult.ok) return { ok: false };
    return { ok: true, key: explicitKey, reservationId: budgetResult.reservationId, debateReservationId: budgetResult.debateReservationId };
  }
  // An empty pool is NOT an error for this branch — unlike the free tier's own 503, a BYOK
  // user with no fallback available just proceeds with no key, same as pre-t/4486 behavior.
  // No budget reservation either — there's no free-pool key to reserve against.
  return { ok: true, key: undefined, reservationId: null, debateReservationId: null };
}

/** Resolve the key to inject: free tier → server FREE_TIER_GEMINI_KEY, gated by the free-pool
 *  geo restriction (t/4486) — 403 `free_pool_region` when the caller's IP is EEA/CH/UK or
 *  unresolvable, 503 if the pool has no keys configured; platform → undefined (server-side
 *  keys); BYOK → client key, with a free-tier Gemini fallback for a BYOK user with no key for
 *  the pinned backend (t/945) — **also geo-gated** (t/4486#4, TL review: this fallback used to
 *  read the pool directly, a fourth bypass of the restriction). **Also budget-gated** (t/4485):
 *  both free-pool paths go through `admitFreePoolCall` — a debate's calls admit/draw-down
 *  server-side (phase 2, t/4485#5); any other call reserves 1 call against the daily budget.
 *  429 `free_pool_exhausted`/`free_pool_debate_limit` or 503 `free_pool_unavailable` when
 *  refused. The debate-admission requester scope is the signed-in principal, or the correctly-
 *  derived IP for anonymous callers (t/4485#5 — never the per-tier `limitKey`, which free-tier
 *  rate limiting keys on IP even for signed-in users). Returns `{ ok: false }` after sending the
 *  error response on any refusal; on success, `reservationId`/`debateReservationId` are
 *  mutually exclusive and non-null only when the caller still has something to settle later
 *  (trackFreePoolReservation dispatches on which one is set). */
async function resolveExplicitAiKey(req: http.IncomingMessage, res: http.ServerResponse, tier: ResolvedTier, clientKey: string | undefined, backend: AIBackend, debateId: string | undefined, estimateTokens?: number):
  Promise<ExplicitKeyResult> {
  const budgetKey = debateId ?? 'generate';
  if (tier.serverProvidedKey) return resolveFreeTierKey(req, res, budgetKey, debateId, estimateTokens);
  const explicitKey: string | string[] | undefined = tier.level === 'platform' ? undefined : (clientKey || undefined);
  if (!explicitKey && proxyTiers.byokGeminiFallbackApplies(tier.level, backend, explicitKey)) {
    return resolveByokGeminiFallbackKey(req, res, backend, budgetKey, debateId, estimateTokens);
  }
  return { ok: true, key: explicitKey, reservationId: null, debateReservationId: null };
}

/** t/4485 (+ t/4485#9 debate reconciliation): tracks one free-pool budget reservation's
 *  lifecycle so the generate handler doesn't need its own `if (reservationId)` / `if
 *  (!committed)` branches at each of its several commit/release points (that inline branching is
 *  what pushed the handler's cyclomatic complexity over its baseline, t/3821) — `commit`/
 *  `releaseIfUnsettled` absorb the null-checks and the settled-or-not bookkeeping internally.
 *  `reservationId` and `debateReservationId` are mutually exclusive: a plain/fallback
 *  reservation commits/releases normally; a debate-covered call instead reconciles the real
 *  token count via `reconcileDebateDrawDown` (its estimate was already drawn down up front) and
 *  has nothing to release (there's no partial amount to undo once drawn down). A no-op
 *  throughout when both are null (budget enforcement off, the common case today, or a BYOK call
 *  with no free-pool key). */
function trackFreePoolReservation(reservationId: string | null, debateReservationId: string | null = null) {
  let settled = false;
  return {
    async commit(usage: { inputTokens: number; outputTokens: number } | undefined): Promise<void> {
      settled = true;
      const tokens = usage ? usage.inputTokens + usage.outputTokens : FREE_POOL_CALL_TOKEN_ESTIMATE;
      if (debateReservationId) { await reconcileDebateDrawDown(debateReservationId, tokens); return; }
      if (!reservationId) return;
      await commitFreePoolCall(reservationId, { calls: 1, tokens });
    },
    async releaseIfUnsettled(): Promise<void> {
      if (settled || debateReservationId || !reservationId) return;
      await releaseFreePoolCall(reservationId);
    },
  };
}

/** 422 fast-fail (t/896) when there's no usable key for the target backend — before
 *  the request reaches the AI adapter (which would surface an opaque upstream 401/403).
 *  Free tier (server-provided) is exempt. Returns true if a 422 was sent. */
async function enforceKeyPresent(res: http.ServerResponse, backend: AIBackend, tier: ResolvedTier, explicitKey: string | string[] | undefined): Promise<boolean> {
  const haveExplicitKey = (typeof explicitKey === 'string' && explicitKey.length > 0)
    || (Array.isArray(explicitKey) && explicitKey.length > 0);
  const missingKey = missingApiKeyError({
    backend,
    displayName: BACKEND_DISPLAY[backend] ?? backend,
    serverProvidedKey: !!tier.serverProvidedKey,
    haveExplicitKey,
    hasResolvedKey: haveExplicitKey || (!tier.serverProvidedKey && await hasApiKey(backend)),
  });
  if (!missingKey) return false;
  res.writeHead(422, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(missingKey));
  return true;
}

/** True for a deliberate cancellation (client disconnect → AbortController.abort()).
 *  The ai-client throws `DOMException('Aborted','AbortError')` and rethrows it
 *  non-retryable (t/2507), so name-matching distinguishes cancel from a genuine
 *  failure — and from a per-attempt timeout, which surfaces as `TimeoutError`. */
export function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError';
}

/** Clean-arm guard for the `/api/ai/generate` disconnect abort (t/2510): abort ONLY
 *  when the request hasn't finished AND the response isn't already written. A `'close'`
 *  that fires after normal completion (response sent) must not false-abort. Exported
 *  for unit testing the clean/failure arms without booting the HTTP server. */
export function shouldAbortOnClientClose(finished: boolean, responseEnded: boolean): boolean {
  return !finished && !responseEnded;
}

/** Generate via the standard chat-response usage; on a free-tier 429 with the whole
 *  free pool exhausted, retry ONCE with the admin-registered paid Gemini key after a
 *  deliberate 3s throttle (t/948). Re-throws the original error when there's no paid
 *  path or the paid retry also fails. The paid key never enters the round-robin pool. */
// Exported for the t/3111 fallback-ordering test (free pool tried first; paid reached
// ONLY on a free-tier 429; paid never in the rotation). Otherwise an internal helper.
export async function generateWithPaidFallback(
  prompt: string,
  usageOverrides: Record<string, unknown>,
  explicitKey: string | string[] | undefined,
  ctx: { isFree: boolean; backend: AIBackend; requestModel: string; t0: number; onRetry?: (p: GenerateTextProgress) => void; signal?: AbortSignal; noFallback?: boolean },
): Promise<Awaited<ReturnType<typeof ai.generateText>>> {
  const { isFree, backend, requestModel, t0, onRetry, signal } = ctx;
  const only: [noFallback?: boolean] = ctx.noFallback ? [true] : []; // t/3819: passed only when asked, so other calls are unchanged
  try {
    return await ai.generateTextByUsage('server.chat-response', { prompt }, usageOverrides, onRetry, explicitKey, signal, ...only);
  } catch (genErr) {
    const paidKey = (ai.is429Error(genErr) && isFree) ? await getPaidGeminiFallbackKey() : null;
    if (!paidKey) throw genErr; // non-free, non-429, or no paid key → outer 429 mapping records it
    const paidReservation = await beginPaidFallback(prompt, genErr, backend, requestModel);
    try {
      const result = await ai.generateTextByUsage('server.chat-response:paid-fallback', { prompt }, usageOverrides, onRetry, paidKey, signal, ...only);
      await settleDailyTokens(paidReservation.hold, result.tokenUsage ?? estimateUsage(Buffer.byteLength(prompt, 'utf8'), result.text));
      recordPaidFallbackSuccess(result, backend, requestModel, t0);
      return result;
    } catch (fallbackErr) {
      getGlobalRecorder()?.record({
        type: 'ai.error', component: 'ai-generate', level: 'warn',
        message: 'Paid fallback also failed',
        data: { model: requestModel, backend, fallback: 'paid', delayMs: 3000 },
        error: { name: (fallbackErr as Error).name ?? 'Error', message: String(fallbackErr), stack: (fallbackErr as Error).stack },
      });
      await settleDailyTokens(paidReservation.hold, null); // a failed paid call releases its hold
      throw genErr; // both pools exhausted → outer catch maps to a 429 for the client
    }
  }
}

/** A paid-fallback reservation that the cap allowed (reservePaidFallback with `proceed: true`). */
type PaidReservation = Extract<Awaited<ReturnType<typeof reservePaidFallback>>, { proceed: true }>;

/** generateWithPaidFallback, before the paid call: reserve against the day's paid-fallback cap (over it, the original 429 `genErr` stands), record the fallback at WARN, and throttle. Returns the reservation to settle. */
async function beginPaidFallback(prompt: string, genErr: unknown, backend: AIBackend, requestModel: string): Promise<PaidReservation> {
  // t/811: the paid retry is reserved against the day's paid-fallback token cap first; over it, the original 429 stands.
  const paidReservation = await reservePaidFallback(Buffer.byteLength(prompt, 'utf8'));
  if (!paidReservation.proceed) throw genErr;
  // e/134 #6: a fallback path must record at WARN, not info (Fallback-Path Logging rule,
  // docs/error-handling.md) — at info it's below the default filter and the free-pool-exhausted
  // → paid-key degradation goes unseen. The search path (generateWithSearch) already does this.
  getGlobalRecorder()?.record({
    type: 'ai.fallback', component: 'ai-generate', level: 'warn',
    message: 'Free-tier keys exhausted — waiting 3s before paid fallback',
    data: { model: requestModel, backend, fallback: 'paid', delayMs: 3000, freeKeyCount: proxyTiers.freeTierKeyCount() },
  });
  // Throttle: caps paid-key throughput (~20/min) and gives free keys time to exit
  // cooldown so the next request reverts to the free pool.
  await new Promise(r => setTimeout(r, 3000));
  return paidReservation;
}

/** generateWithPaidFallback, after a successful paid call: the FR-ring record and the stdout marker DevOps's overflow-cost alert keys on. */
function recordPaidFallbackSuccess(result: Awaited<ReturnType<typeof ai.generateText>>, backend: AIBackend, requestModel: string, t0: number): void {
  getGlobalRecorder()?.record({
    type: 'ai.response', component: 'ai-generate', level: 'info', duration_ms: Date.now() - t0,
    message: `Paid fallback succeeded for ${backend}/${requestModel}`,
    data: { model: requestModel, backend, fallback: 'paid', delayMs: 3000, responseLength: result.text?.length ?? 0 },
  });
  // t/3110 (t/3274): the record() above is FR-ring only — never reaches stdout/Log Analytics, so
  // DevOps's overflow-cost alert (#1733) that keys on "Paid fallback succeeded" could never fire.
  // Emit the same marker to Pino/stdout too (record() kept for forensics). Pattern: log.api.warn @659.
  log.api.info({ component: 'ai-generate', model: requestModel, backend, fallback: 'paid' }, `Paid fallback succeeded for ${backend}/${requestModel}`);
}

/** t/1132: surface the crossed daily-budget milestone (50/80/95) via response headers
 *  so the renderer can show a dismissable quota banner. No-op without token usage. */
function applyTokenBudgetHeaders(res: http.ServerResponse, result: Awaited<ReturnType<typeof ai.generateText>>, limitKey: string, tier: ResolvedTier): void {
  if (!result.tokenUsage) return;
  const milestone = rateLimiter.recordTokenUsage(limitKey, result.tokenUsage.inputTokens, result.tokenUsage.outputTokens, tier.limits.tokensPerDay);
  if (milestone != null) {
    res.setHeader('X-Token-Budget-Warning', String(milestone));
    res.setHeader('X-Token-Budget-Resets', rateLimiter.nextDailyResetUtc());
  }
}

/** The success record of generateWithSearch and of its paid retry: the FR-ring record, plus the stdout marker on the paid branch only. */
function recordSearchSuccess(result: Awaited<ReturnType<typeof ai.generateTextWithSearchByUsage>>, backend: AIBackend, requestModel: string, t0: number, fallback?: 'paid'): void {
  getGlobalRecorder()?.record({
    type: 'ai.response', component: 'ai-generate', level: 'info',
    duration_ms: Date.now() - t0,
    // t/3110: paid-success carries the shared "Paid fallback succeeded" marker DevOps's
    // overflow-cost alert (#1733) keys on — the same token the non-search
    // generateWithPaidFallback path emits — so the alert also counts debate-search overflow.
    // Marker is on the SUCCESS record only (billed overflow), never the attempt/failure logs.
    message: fallback === 'paid'
      ? `Paid fallback succeeded (search) ${backend}/${requestModel}`
      : `generate+search success ${backend}/${requestModel}`,
    data: { model: requestModel, backend, responseLength: result.text?.length ?? 0, search: true, ...(fallback ? { fallback } : {}) },
  });
  // t/3110 (t/3274): the record() above is FR-ring only. On the PAID branch (billed overflow), also emit
  // the "Paid fallback succeeded" marker to Pino/stdout so DevOps's overflow-cost alert (#1733) can fire —
  // it can't see the FR ring. Paid branch only (never the non-fallback success), matching the record().
  if (fallback === 'paid') {
    log.api.info({ component: 'ai-generate', model: requestModel, backend, fallback: 'paid', search: true }, `Paid fallback succeeded (search) ${backend}/${requestModel}`);
  }
}

/** Search-grounded generation (server.search usage) + success record.
 *  t/3175: full parity with generateWithPaidFallback — the in-backend fix routes the
 *  grounded-search provider call through key rotation + retry; this adds the same
 *  route-level paid-overflow safety net: on a free-tier 429 with the whole free pool
 *  exhausted, retry ONCE with the admin paid key after a 3s throttle (the paid key never
 *  enters the free rotation). No-op until GEMINI_PAID_KEY is set (t/3143). */
export async function generateWithSearch(
  prompt: string,
  effectiveModel: string | undefined,
  explicitKey: string | string[] | undefined,
  ctx: { isFree: boolean; backend: AIBackend; requestModel: string; t0: number; searchQuery?: string },
): Promise<Awaited<ReturnType<typeof ai.generateTextWithSearchByUsage>>> {
  const { isFree, backend, requestModel, t0, searchQuery } = ctx;
  const overrides = effectiveModel ? { model: effectiveModel } : undefined;
  try {
    const result = await ai.generateTextWithSearchByUsage('server.search', { prompt }, overrides, explicitKey, searchQuery);
    recordSearchSuccess(result, backend, requestModel, t0);
    return result;
  } catch (searchErr) {
    const paidKey = (ai.is429Error(searchErr) && isFree) ? await getPaidGeminiFallbackKey() : null;
    if (!paidKey) throw searchErr; // non-free, non-429, or no paid key → outer catch maps to 429
    const paidReservation = await beginSearchPaidFallback(prompt, searchErr, backend, requestModel);
    try {
      const result = await ai.generateTextWithSearchByUsage('server.search:paid-fallback', { prompt }, overrides, paidKey, searchQuery);
      await settleDailyTokens(paidReservation.hold, (result as { tokenUsage?: { inputTokens: number; outputTokens: number } }).tokenUsage ?? estimateUsage(Buffer.byteLength(prompt, 'utf8'), (result as { text?: string }).text));
      recordSearchSuccess(result, backend, requestModel, t0, 'paid');
      return result;
    } catch (fallbackErr) {
      getGlobalRecorder()?.record({
        type: 'ai.error', component: 'ai-generate', level: 'warn',
        message: 'Paid search fallback also failed',
        data: { model: requestModel, backend, fallback: 'paid', search: true },
        error: { name: (fallbackErr as Error).name ?? 'Error', message: String(fallbackErr), stack: (fallbackErr as Error).stack },
      });
      await settleDailyTokens(paidReservation.hold, null);
      throw searchErr; // both exhausted → outer catch maps to a client 429
    }
  }
}

/** generateWithSearch, before the paid call: reserve against the day's paid-fallback cap (over it, the original 429 `searchErr` stands), record the fallback at WARN, and throttle. Returns the reservation to settle. */
async function beginSearchPaidFallback(prompt: string, searchErr: unknown, backend: AIBackend, requestModel: string): Promise<PaidReservation> {
  // t/811: same cap on the search path's paid retry.
  const paidReservation = await reservePaidFallback(Buffer.byteLength(prompt, 'utf8'));
  if (!paidReservation.proceed) throw searchErr;
  // t/3175 (TL GV): WARN, not info — free-pool exhaustion is the second-front signal we
  // want visible (Fallback-Path Logging rule, docs/error-handling.md); at info it's below
  // the detectable threshold. Records THAT the paid fallback fired and WHY (free 429).
  getGlobalRecorder()?.record({
    type: 'ai.fallback', component: 'ai-generate', level: 'warn',
    message: 'Free-tier search keys exhausted (429) — falling back to paid key after 3s throttle',
    data: { model: requestModel, backend, fallback: 'paid', delayMs: 3000, search: true, freeKeyCount: proxyTiers.freeTierKeyCount() },
  });
  await new Promise(r => setTimeout(r, 3000));
  return paidReservation;
}

/** t/997: Gemini surfaces a too-long context window as RESOURCE_EXHAUSTED — a 400-class
 *  error retrying won't help. Map it to a context_too_long 400 (record + respond).
 *  Returns true if it handled `err`. */
function respondIfContextTooLong(res: http.ServerResponse, err: unknown, modelLabel: string): boolean {
  if (!ai.isContextTooLongError(err)) return false;
  log.server.warn({ component: 'ai-generate', model: modelLabel }, 'AI generate input exceeds model context window');
  getGlobalRecorder()?.record({
    type: 'ai.error', component: 'ai-generate', level: 'warn',
    message: 'AI generate input too long for model context window',
    data: { model: modelLabel, source: 'context_overflow' },
  });
  res.writeHead(400, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'context_too_long', message: 'Input exceeds the model context window — try a shorter prompt or a model with a larger context window' }));
  return true;
}

/** t/920: an upstream provider rate-limit was collapsing into an opaque non-retryable
 *  500. Map it to a retryable 429 with Retry-After (record + respond) so the debate
 *  flow backs off + retries. Returns true if it handled `err`. */
function respondIfUpstream429(res: http.ServerResponse, err: unknown, modelLabel: string): boolean {
  if (!ai.is429Error(err)) return false;
  const retry = ai.retryAfterMs(err);
  log.server.warn({ component: 'ai-generate', model: modelLabel, retryAfterMs: retry, providerDetail: ai.providerErrorDetail(err) }, 'AI generate upstream rate-limited — returning 429');
  getGlobalRecorder()?.record({
    type: 'ai.error', component: 'ai-generate', level: 'warn',
    message: 'AI generate upstream rate-limited',
    data: { model: modelLabel, retryAfterMs: retry, source: 'upstream', rate_limit_source: 'api_key_exhausted' },
  });
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retry / 1000))));
  res.writeHead(429, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Upstream AI provider rate limit — retry shortly', limitType: 'upstream_rate_limit', rate_limit_source: 'api_key_exhausted', rate_limit_type: 'api_call', retryAfterMs: retry, retryable: true }));
  return true;
}

/** Map an /api/ai/search generation error to its HTTP response (t/2625 — the non-recording
 *  tail extracted from the handler catch per ADR-003; the catch records, this only responds). */
function respondAiSearchError(res: http.ServerResponse, err: unknown): void {
  if (ai.isContextTooLongError(err)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'context_too_long', message: 'Input exceeds the model context window — try a shorter prompt or a model with a larger context window' }));
    return;
  }
  if (ai.is429Error(err)) {
    const retry = ai.retryAfterMs(err);
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retry / 1000))));
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Upstream AI provider rate limit — retry shortly', limitType: 'upstream_rate_limit', rate_limit_source: 'api_key_exhausted', rate_limit_type: 'api_call', retryAfterMs: retry, retryable: true }));
    return;
  }
  error(res, String(err), 500, err);
}

/** t/748: the first problem with a compute body's `texts` (already known to be an array) and optional `ids`, as a
 *  message naming the index, or null when every element is a string. */
export function firstBadEmbeddingInput(texts: unknown[], ids: unknown): string | null {
  const badText = texts.findIndex(t => typeof t !== 'string');
  if (badText >= 0) return `texts[${badText}] must be a string`;
  if (ids === undefined || ids === null) return null;
  if (!Array.isArray(ids)) return 'ids must be an array of strings';
  const badId = ids.findIndex(i => typeof i !== 'string');
  return badId >= 0 ? `ids[${badId}] must be a string` : null;
}

/** t/1906: the largest output budget a caller may ask for (the same ceiling as main/ipc/aiHandlers.ts; the registry's maxOutputTokens replaces it once t/1899 lands). */
export const GENERATE_MAX_TOKENS_CEILING = 32_000;

/** t/1906: the caller's optional maxTokens, an untrusted input that scales spend. Absent: undefined. A non-integer or non-positive value is ignored (WARN); one above the ceiling (32,000, or the configured daily output cap if lower) is clamped to it (WARN). */
export function clampGenerateMaxTokens(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    log.server.warn({ component: 'ai-generate', maxTokens: String(raw).slice(0, 40) }, 'generate: ignoring invalid maxTokens (must be a positive integer); the provider default applies');
    return undefined;
  }
  // t/1911: the daily reservation holds assumedOutputCapTokens() for this call, so a request is never allowed above it (the configured cap may be set below 32,000).
  const ceiling = Math.min(GENERATE_MAX_TOKENS_CEILING, assumedOutputCapTokens());
  if (raw > ceiling) {
    log.server.warn({ component: 'ai-generate', maxTokens: raw, ceiling }, 'generate: clamping maxTokens to the ceiling');
    return ceiling;
  }
  return raw;
}

/** POST /api/ai/generate: the provider overrides: the pinned model, the caller's timeout and (t/1906) the caller's validated, clamped maxTokens. */
function generateUsageOverrides(effectiveModel: string | undefined, timeout: number | undefined, rawMaxTokens: unknown): Record<string, unknown> {
  const maxTokens = clampGenerateMaxTokens(rawMaxTokens);
  return {
    ...(effectiveModel ? { model: effectiveModel } : {}),
    ...(timeout ? { timeoutMs: timeout } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
}

/** t/1631: the generate body as an object. A body that is not one (malformed JSON arrives as a raw string, or null) is treated as empty. */
function generateBodyOf(body: unknown): { noFallback?: unknown; prompt?: unknown; model?: string; timeout?: number; apiKey?: string; search?: boolean; searchQuery?: unknown; debateId?: string; maxTokens?: unknown } {
  return body !== null && typeof body === 'object' ? body as Record<string, never> : {};
}

/** t/3523: the caller's optional search query for a search=true call, an untrusted input sent to a third party. Absent, blank or not a string: undefined
 *  (the start of the prompt is searched, as before). A long one is cut to what Tavily is asked (SEARCH_QUERY_MAX_CHARS). */
function searchQueryOf(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw.trim()) {
    log.server.warn({ component: 'ai-generate', type: typeof raw }, 'generate: ignoring invalid searchQuery (must be a non-blank string); the prompt is searched');
    return undefined;
  }
  return raw.slice(0, SEARCH_QUERY_MAX_CHARS);
}

/** True for the two expected AI search failures: an over-long context and an upstream 429 (a WARN, not an ERROR). */
function isExpectedAiSearchError(err: unknown): boolean {
  return ai.isContextTooLongError(err) || ai.is429Error(err);
}

/** The `data` of the /api/ai/search failure record: the model, the prompt length, where the failure came from, and the 429 details. */
function aiSearchErrorData(err: unknown, model: string | undefined, prompt: string | undefined): Record<string, unknown> {
  return { model: model ?? 'default', promptLength: prompt?.length, source: ai.isContextTooLongError(err) ? 'context_overflow' : ai.is429Error(err) ? 'upstream' : 'error', ...(ai.is429Error(err) ? { rate_limit_source: 'api_key_exhausted', retryAfterMs: ai.retryAfterMs(err) } : {}) };
}

/** The Pino/stdout line for a failed /api/ai/search: WARN for the two expected cases, ERROR for an unexpected failure. */
function logAiSearchFailure(err: unknown, model: string | undefined): void {
  if (ai.isContextTooLongError(err)) log.server.warn({ component: 'ai-search', model: model ?? 'default' }, 'AI search input exceeds model context window');
  else if (ai.is429Error(err)) log.server.warn({ component: 'ai-search', model: model ?? 'default', retryAfterMs: ai.retryAfterMs(err) }, 'AI search upstream rate-limited — returning 429');
  // e/134 #5: an UNEXPECTED failure is a genuine 500 — always log at error level to Pino/stdout so
  // it's visible in `az containerapp logs show` (the FR record above is ring-buffer only). Mirrors
  // the /api/ai/generate catch. The two expected sub-cases above already log their own WARN.
  else log.server.error({ component: 'ai-search', model: model ?? 'default', err }, 'AI search failed');
}

/** POST /api/embeddings/compute: the corpus node count the cache reports (0 when it reports none). */
function embeddingCorpusNodeCount(): number {
  return ai.getEmbeddingsCacheStatus?.()?.nodeCount ?? 0;
}

/** POST /api/embeddings/compute: how many texts the request carries (0 when `texts` is not an array). */
function embeddingItemCount(texts: unknown): number {
  return Array.isArray(texts) ? texts.length : 0;
}

/** POST /api/embeddings/compute: refuse an oversized batch (413) or a non-string element (400). True when it wrote the refusal. */
function refuseBadEmbeddingBatch(res: http.ServerResponse, texts: string[], ids: string[] | undefined, limits: { MAX_EMBED_BATCH: number }): boolean {
  const { MAX_EMBED_BATCH } = limits;
  // t/3074 Gap 1: reject oversized batches before they enter the compute path.
  // Client (t/3072) chunks to ≤MAX_EMBED_BATCH; this is the server-side backstop.
  if (!Array.isArray(texts) || texts.length > MAX_EMBED_BATCH) {
    const count = Array.isArray(texts) ? texts.length : 'non-array';
    error(res, `Batch too large (${count}) — max ${MAX_EMBED_BATCH} texts per request`, 413);
    return true;
  }
  // t/748: a non-string element is the caller's mistake (400 naming the first bad index), not a worker failure (500).
  const badInput = firstBadEmbeddingInput(texts, ids);
  if (badInput) {
    error(res, badInput, 400, undefined, { code: 'INVALID_EMBEDDING_INPUT' });
    return true;
  }
  return false;
}

/** POST /api/embeddings/compute: the load-shed decision. True when it answered 503 (block mode); warn mode only logs and the call proceeds. */
/** t/2985: the value the shed DECIDED on, under its own name (`event_loop_delay_max_ms` in the same line is the lifetime max). */
const shedSignal = (d: { event_loop_delay_max_ms: number }): { shed_window_delay_max_ms: number } => ({ shed_window_delay_max_ms: d.event_loop_delay_max_ms });

function shedEmbeddingCompute(res: http.ServerResponse): boolean {
  // t/2905: load-shed to prevent the GC event-loop freeze that SIGKILL'd the
  // container. Sheds when in-flight computes hit the concurrency cap OR the
  // event-loop delay is already high. Warn-first by default (logs + proceeds);
  // EMBEDDINGS_LOAD_SHED_MODE=block returns a typed 503 so the client circuit
  // breaker retries instead of tripping on an opaque crash.
  const shedDecision = evaluateEmbeddingLoadShed();
  if (shedDecision.shed) {
    if (shedDecision.mode === 'block') {
      log.api.warn({ ...embeddingLoadSnapshot(), ...shedSignal(shedDecision), reason: shedDecision.reason }, 'embeddings.compute: load-shed 503');
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': String(Math.ceil(shedDecision.retryAfterMs / 1000)) });
      res.end(JSON.stringify({ error: 'Embedding service is at capacity; retry shortly.', retryable: true, reason: shedDecision.reason, retryAfterMs: shedDecision.retryAfterMs }));
      return true;
    }
    log.api.warn({ ...embeddingLoadSnapshot(), ...shedSignal(shedDecision), reason: shedDecision.reason }, 'embeddings.compute: WOULD load-shed (warn-first; not blocking)');
  }
  return false;
}

/** POST /api/embeddings/compute: the two cache-behaviour WARNs after a compute (keyed texts that missed the cache; a large batch that fully re-computed). */
function warnEmbeddingRecompute(texts: string[], ids: string[] | undefined, cacheHits: number, cacheMisses: number, LARGE_RECOMPUTE_WARN_ITEMS: number): void {
  // t/3166 item 2 / t/3165: a boot-only "loaded N nodes" signal (t/3081) can't see a
  // MID-LIFE cache miss — the exact shape of t/3165 (present-but-non-resolving cache
  // re-embedding keyed corpus texts). Emit a WARN when KEYED texts (ids provided) fail to
  // resolve, so a re-embed is directly greppable instead of inferred from latency. Gated on
  // `ids` because ad-hoc query embeds pass none (cacheHits=0 by construction) and would spam.
  if (ids && cacheMisses > 0) {
    const missMsg = `embeddings.compute: cache miss — re-computing ${cacheMisses} of ${texts.length} keyed texts (resolved ${cacheHits} from cache)`;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'embeddings-compute', level: 'warn',
      message: missMsg,
      data: { cache_hits: cacheHits, cache_misses: cacheMisses, item_count: texts.length, request_id: getRequestId() },
    });
    log.api.warn({ component: 'embeddings-compute', cache_hits: cacheHits, cache_misses: cacheMisses, item_count: texts.length, request_id: getRequestId() }, missMsg);
  }
  // t/3165 (TL p/522#111): the keyed-miss WARN above is ids-gated, so it MISSES the actual
  // t/3165 mechanism — a large batch of NOVEL, no-ids text (frames/paras/claims) that
  // legitimately re-computes (correct-miss → VOLUME, ties t/2977). Flag that volume case:
  // a big batch (≥ LARGE_RECOMPUTE_WARN_ITEMS) that fully re-computes (cacheHits==0),
  // regardless of ids. Threshold ≥64 catches the ~200/792 debate batches but stays silent
  // on small legit ad-hoc computes (both arms — TL GV condition).
  if (texts.length >= LARGE_RECOMPUTE_WARN_ITEMS && cacheHits === 0) {
    const volMsg = `embeddings.compute: large no-cache recompute — ${texts.length} texts, 0 cache hits (${ids ? 'keyed but unresolved' : 'novel no-ids text — volume, not a cache miss'})`;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'embeddings-compute', level: 'warn',
      message: volMsg,
      data: { item_count: texts.length, cache_hits: 0, has_ids: !!ids, request_id: getRequestId() },
    });
    log.api.warn({ component: 'embeddings-compute', item_count: texts.length, cache_hits: 0, has_ids: !!ids, request_id: getRequestId() }, volMsg);
  }
}

/** POST /api/embeddings/compute: the HTTP answer for a failed compute: a chunk timeout is a retryable 503, a bad-input code a 400, anything else a 500. The failure itself is recorded in the route's catch. */
function respondEmbeddingComputeFailure(res: http.ServerResponse, err: unknown, texts: string[]): void {
  // t/3074 Sub-change B: per-chunk timeout is transient (server under load) → retryable 503
  // so the client backs off instead of receiving an opaque 500. Branch on the typed
  // .timeout marker set by resolveEmbeddingsChunked (not fragile-prose — t/2952).
  // Deterministic errors (bad input, init failure) have no .timeout → remain 500.
  if ((err as { timeout?: boolean }).timeout === true) {
    // t/3079: log at warn (not error — this is a transient backpressure signal, not a fault)
    // with requestId so the client 503 is correlatable to the server-side stall.
    log.api.warn({ request_id: getRequestId(), item_count: Array.isArray(texts) ? texts.length : 0 }, 'embeddings.compute: chunk timeout → 503');
    res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' });
    res.end(JSON.stringify({ error: 'Embedding compute timed out — retry after backoff', retryable: true, retryAfterMs: 5000 }));
    return;
  }
  // t/748: the lib rejects a non-string text before the worker with this stable code (#5595); the chain-exhaustion error keeps it.
  if ((err as { code?: unknown }).code === 'INVALID_EMBEDDING_INPUT') {
    error(res, `Invalid embedding input: ${(err as Error).message}`, 400, undefined, { code: 'INVALID_EMBEDDING_INPUT' });
    return;
  }
  error(res, String(err), 500, err);
}

/** POST /api/ai/generate: the state one request carries from its gates to its `finally`. */
interface GenerateRun {
  finished: boolean;
  freePoolBudget: ReturnType<typeof trackFreePoolReservation>;
  dailyHold: TokenHold | null;
  dailyUsage: { inputTokens: number; outputTokens: number } | null;
}

function newGenerateRun(): GenerateRun {
  return { finished: false, freePoolBudget: trackFreePoolReservation(null), dailyHold: null, dailyUsage: null };
}

/** POST /api/ai/generate: what the gates resolved for a call that may proceed to the provider. */
interface GenerateCall {
  prompt: string;
  tier: ResolvedTier;
  isFree: boolean;
  limitKey: string;
  effectiveModel: string | undefined;
  backend: AIBackend;
  explicitKey: string | string[] | undefined;
  requestModel: string;
  usageOverrides: Record<string, unknown>;
  promptBytes: number;
  /** t/3819: only the asked model may serve this call. */
  noFallback?: boolean;
}

interface GenerateInput { prompt: string; model: string | undefined; timeout: number | undefined; clientKey: string | undefined; search: boolean; debateId: string | undefined; maxTokens?: unknown; noFallback?: boolean }

interface GenerateDeps {
  applyGeminiAllowlistFallback: (backend: AIBackend, explicitKey: string | string[] | undefined, effectiveModel: string | undefined) => Promise<string | string[] | undefined>;
  recordGenerateRequest: (backend: AIBackend, effectiveModel: string | undefined, prompt: string, tier: ResolvedTier, debateId: string | undefined) => string;
  /** The request's topic: the debaters an anonymous Quick Take may name are its camps (t/1969 S4). */
  topic: () => Promise<TopicContext>;
}

/** POST /api/ai/generate: stamp the client's debateId onto the request context (t/966), cut to 64 characters. */
function stampRequestDebateId(debateId: unknown): void {
  if (typeof debateId === 'string' && debateId) {
    const rc = getRequestContext();
    if (rc) rc.debateId = debateId.slice(0, 64);
  }
}

/** POST /api/ai/generate: the access gates (backend allowlist, rate limits, anonymous debate rules). Null after writing a refusal. */
async function admitGenerateAccess(req: http.IncomingMessage, res: http.ServerResponse, input: GenerateInput, deps: GenerateDeps): Promise<ReturnType<typeof resolveGenerationContext> | null> {
  const { model, clientKey, search, debateId } = input;
  // Free-tier cost is bounded by tokensPerDay + per-IP rate limits; the redundant
  // per-prompt char cap was removed in t/812 (broke long debate prompts).
  const generation = await limitFreeKeyUser(resolveGenerationContext(req, model), clientKey, { allowlistUsesPaidKey: true }); // t/3697
  const { tier, isFree, limitKey, backend } = generation;
  // Enforce access controls: anon debates, backend allowlist, rate limits.
  // Each guard returns true if access was denied (response already written).
  const rateTier = await tierForRateLimit(tier, backend, clientKey);
  announceRpmLimit(res, rateTier); // t/972: the client paces from its first call
  const freeKey = generation.freeKey; // t/3697: a signed-in user on the free keys
  if (enforceGenerateAccess(res, rateTier, backend, debateId, isFree, limitKey, search, freeKey?.hasOtherKey === false)) return null;
  if (freeKey && await refuseFreeKeyDebateCall(res, typeof debateId === 'string' ? debateId : undefined, (id) => fileIO.loadDebateSession(id), deps.topic, freeKey, limiterKeyIp(req))) return null;
  // t/723: a hosted anonymous debate call must belong to the caller's own saved Quick Take (401 on the shared
  // '_local' arm, else 403 anon_limit), after the flag and rate limits and before any key, reserve or provider call.
  if (anonDebateLimitsApply() && await refuseAnonDebateCall(res, typeof debateId === 'string' ? debateId : undefined, (id) => fileIO.loadDebateSession(id), await deps.topic(), Date.now(), limiterKeyIp(req))) return null;
  return generation;
}

/** POST /api/ai/generate: choose the key and open the free-pool reservation. `{ explicitKey }` or null after writing a refusal. */
async function admitGenerateKey(req: http.IncomingMessage, res: http.ServerResponse, input: GenerateInput, generation: ReturnType<typeof resolveGenerationContext>, run: GenerateRun, deps: GenerateDeps): Promise<{ explicitKey: string | string[] | undefined } | null> {
  const { prompt, clientKey, debateId } = input;
  const { tier, effectiveModel, backend } = generation;
  // Key injection: free tier → server FREE_TIER_GEMINI_KEY, geo-gated (t/4486, 403 if no
  // keys or restricted region); platform → server-side keys; BYOK → client key, with a
  // free-tier Gemini fallback (t/945).
  // t/4485#5: the debate-admission requester scope — the signed-in principal, or the
  // t/811: the pool reservation holds this call's worst case (prompt bytes / ratio + output cap), not a flat 2,000.
  const keyResult = await resolveExplicitAiKey(req, res, tier, clientKey, backend, debateId, estimateCallTokens(Buffer.byteLength(String(prompt ?? ''), 'utf8')));
  if (!keyResult.ok) return null;
  const explicitKey = await deps.applyGeminiAllowlistFallback(backend, keyResult.key, effectiveModel);
  run.freePoolBudget = trackFreePoolReservation(keyResult.reservationId, keyResult.debateReservationId);

  // t/896: fail fast with a clear 422 when there's no usable key for the target
  // backend — before the request reaches the AI adapter (opaque upstream 401/403).
  // Free tier (server-provided) is exempt; t/945 resolved a BYOK Gemini fallback above.
  if (await enforceKeyPresent(res, backend, tier, explicitKey)) return null;
  return { explicitKey };
}

/** POST /api/ai/generate: reserve the call's worst case against the caller's durable daily allowance. False after writing a refusal. */
async function reserveGenerateDailyBudget(res: http.ServerResponse, generation: ReturnType<typeof resolveGenerationContext>, promptBytes: number, run: GenerateRun): Promise<boolean> {
  const { tier, isFree, limitKey } = generation;
  // t/746: reserve the call's worst case against the caller's durable daily allowance BEFORE the provider call
  // (refused: 429 daily limit, 413 per-call ceiling, 503 when the store is down for a pool-funded call).
  const reserved = await reserveDailyTokens(limitKey, tier.limits.tokensPerDay, {
    promptBytes, outputCapTokens: assumedOutputCapTokens(), poolFunded: isFree || tier.level === 'platform',
  });
  if (!reserved.ok) { refuseDailyReserve(res, reserved); return false; }
  run.dailyHold = reserved.hold;
  return true;
}

/** POST /api/ai/generate: all the gates, in order, and then the request record. The resolved call, or null after a refusal was written. */
async function admitGenerateCall(req: http.IncomingMessage, res: http.ServerResponse, input: GenerateInput, run: GenerateRun, deps: GenerateDeps): Promise<GenerateCall | null> {
  const { prompt, timeout, debateId, maxTokens } = input;
  const generation = await admitGenerateAccess(req, res, input, deps);
  if (!generation) return null;
  if (refuseCompanySwitch(res, input, generation.effectiveModel, BACKEND_DISPLAY)) return null; // t/3819: before any key or pool reservation
  const keyed = await admitGenerateKey(req, res, input, generation, run, deps);
  if (!keyed) return null;
  const promptBytes = Buffer.byteLength(String(prompt ?? ''), 'utf8');
  if (!await reserveGenerateDailyBudget(res, generation, promptBytes, run)) return null;
  const { tier, isFree, limitKey, effectiveModel, backend } = generation;

  // t/839: record the AI request/response on the happy path.
  const requestModel = deps.recordGenerateRequest(backend, effectiveModel, prompt, tier, debateId);

  const usageOverrides = generateUsageOverrides(effectiveModel, timeout, maxTokens);
  return { prompt, tier, isFree, limitKey, effectiveModel, backend, explicitKey: keyed.explicitKey, requestModel, usageOverrides, promptBytes, noFallback: input.noFallback };
}

/** POST /api/ai/generate with search: the grounded call, the pool commit and the answer. */
async function generateSearchResponse(res: http.ServerResponse, call: GenerateCall, run: GenerateRun, t0: number, searchQuery: string | undefined): Promise<void> {
  const { prompt, isFree, effectiveModel, backend, explicitKey, requestModel, promptBytes } = call;
  // generateWithSearch returns { text, searchQueries?, citations? } — no servedModel.
  // Speaker turns never use search=true; servedModel is not required on this path (t/4125 AC).
  const searchResult = await generateWithSearch(prompt, effectiveModel, explicitKey, { isFree, backend, requestModel, t0, searchQuery });
  await run.freePoolBudget.commit((searchResult as { tokenUsage?: { inputTokens: number; outputTokens: number } }).tokenUsage);
  run.dailyUsage = (searchResult as { tokenUsage?: { inputTokens: number; outputTokens: number } }).tokenUsage ?? estimateUsage(promptBytes, (searchResult as { text?: string }).text);
  json(res, { ...searchResult, servedModel: requestModel }); // t/3697: name the model that ran
}

/** POST /api/ai/generate without search: the chat-response call (with the paid fallback), the record, the pool commit and the answer. */
async function generateChatResponse(res: http.ServerResponse, call: GenerateCall, run: GenerateRun, t0: number, hooks: { onRetry: (p: GenerateTextProgress) => void; signal: AbortSignal }): Promise<void> {
  const { prompt, tier, isFree, limitKey, backend, explicitKey, requestModel, usageOverrides, promptBytes } = call;
  const result = await generateWithPaidFallback(prompt, usageOverrides, explicitKey, {
    isFree, backend, requestModel, t0,
    onRetry: hooks.onRetry,
    signal: hooks.signal,
    noFallback: call.noFallback,
  });

  getGlobalRecorder()?.record({
    type: 'ai.response', component: 'ai-generate', level: 'info',
    duration_ms: Date.now() - t0,
    message: `generate success ${backend}/${requestModel}`,
    data: { model: requestModel, backend, responseLength: result.text?.length ?? 0, usage: result.tokenUsage },
  });

  // t/4485: commit() records actual usage unconditionally (t/4484's own contract) —
  // reconciles the upfront estimate to the real token count now that it's known.
  await run.freePoolBudget.commit(result.tokenUsage);
  run.dailyUsage = result.tokenUsage ?? estimateUsage(promptBytes, result.text);

  // t/1769: the provider chain served a different model than the one asked for (a failover link, or a registry alias resolving to its id); the response's servedModel was the only trace.
  warnModelSubstitution(requestModel, result.servedModel, 'served-model-differs', tier.level);
  applyTokenBudgetHeaders(res, result, limitKey, tier);
  json(res, { text: result.text, tokenUsage: result.tokenUsage, servedModel: result.servedModel, stopReason: result.stopReason }); // t/4125: forward registry id so the renderer can track failover
}

/** POST /api/ai/generate: the model named in a failure's log lines ('default' when the request named none). */
function generateModelLabel(model: string | undefined): string {
  return model ?? 'default';
}

/** POST /api/ai/generate: the info record of a call the client cancelled by disconnecting (not a failure). */
function recordGenerateCancelled(req: http.IncomingMessage, modelLabel: string, t0: number): void {
  getGlobalRecorder()?.record({
    type: 'ai.cancelled', component: 'ai-generate', level: 'info',
    duration_ms: Date.now() - t0,
    message: `generate cancelled (client disconnect): ${modelLabel}`,
    data: { model: modelLabel, requestId: String(req.headers['x-request-id'] ?? ''), reason: 'client_disconnect' },
  });
}

/** t/1631: a prompt the provider may be called with: a string with something in it. */
function isUsablePrompt(prompt: unknown): prompt is string {
  return typeof prompt === 'string' && prompt.trim() !== '';
}

function rejectGenerateInput(res: http.ServerResponse): void {
  error(res, 'prompt must be a non-empty string', 400, undefined, { code: 'INVALID_GENERATE_INPUT' });
}

export function registerAiRoutes(r: Router, ctx: ServerCtx): void {
  const { get, post } = r;
  const topicEmbeddingCorpora = createTopicEmbeddingsCorpora(); // t/2735: another topic's embeddings corpora, cached per topic

  // t/897: Easy Auth's /.auth/logout left AppServiceAuthSession valid, so "Sign
  // Out" didn't terminate the session (next browser user inherited it). This GET
  // (browser navigates here) expires every Easy Auth session cookie present, then
  // redirects home. Provider-agnostic (same session cookie for GitHub/Google). The client links here, not /.auth/logout.
  // t/997 (Security, TL p/16#615): it no longer hands off to /.auth/logout. On ACA that endpoint returns an empty 200 and
  // ignores post_logout_redirect_uri (a blank page), and the Easy Auth token store is disabled on prod and staging, so there
  // is nothing server-side for it to clear: the cookie expiry ends the session. no-store so no cache replays the redirect.
  get('/api/auth/logout', (req, res) => {
    res.writeHead(302, {
      'Set-Cookie': expiredAuthCookies(Object.keys(parseCookies(req))),
      'Location': '/',
      'Cache-Control': 'no-store',
    });
    res.end();
  });

  // t/1032: defense-in-depth fresh sign-in. The Workbox service worker serves the
  // cached SPA for navigations to '/', so t/940's stale-cookie clearing in the
  // server-rendered login page never runs for returning users. Routing the SPA's
  // sign-in links through here expires any stale Easy Auth session cookie BEFORE
  // initiating OAuth, so every attempt starts from a clean state regardless of SW
  // cache. Provider is allowlisted — it's interpolated into the redirect target.
  const FRESH_LOGIN_PROVIDERS = new Set(['github', 'google', 'aad']);
  get('/api/auth/fresh-login/:provider', (req, res) => {
    const provider = param(req, 'provider', '/api/auth/fresh-login/:provider');
    const location = FRESH_LOGIN_PROVIDERS.has(provider)
      ? freshLoginLocation(provider, req.url, ctx.nonDefaultRequestTopicId?.()) // t/929: the target is `/` or a rebuilt /community/draft/<id> (Security t/929#2); t/2383: under /t/<id>/ the same two, under that prefix
      : '/'; // unknown provider → land on the login page rather than an open redirect
    res.writeHead(302, {
      'Set-Cookie': expiredAuthCookies(Object.keys(parseCookies(req))),
      'Location': location,
    });
    res.end();
  });


  // ── AI generation helpers (extracted to reduce POST /api/ai/generate complexity) ──

  /**  Apply allowlist fallback key for gemini (t/3498): an allowlisted user with no
   *   personal key gets the admin's paid key injected server-side. Mutates explicitKey. */
  async function applyGeminiAllowlistFallback(backend: AIBackend, explicitKey: string | string[] | undefined, effectiveModel: string | undefined): Promise<string | string[] | undefined> {
    const noExplicitKey = !explicitKey || (Array.isArray(explicitKey) && explicitKey.length === 0);
    if (backend !== 'gemini' || !noExplicitKey || !(await allowlistStore.isAllowlisted(getStorageUserId()))) return explicitKey;
    const allowlistKey = await getPaidGeminiFallbackKey();
    if (allowlistKey) {
      log.server.info({ userId: getStorageUserId(), timestamp: new Date().toISOString(), model: effectiveModel ?? DEFAULT_MODEL }, 'allowlist-key-used');
    }
    return allowlistKey || explicitKey;
  }

  /** Record the AI generate request to flight recorder (t/839, mirrors lib/debate aiAdapter). */
  function recordGenerateRequest(backend: AIBackend, effectiveModel: string | undefined, prompt: string, tier: ResolvedTier, debateId: string | undefined): string {
    const requestModel = effectiveModel ?? DEFAULT_MODEL;
    getGlobalRecorder()?.record({
      type: 'ai.request', component: 'ai-generate', level: 'info',
      message: `generate ${backend}/${requestModel}`,
      data: { model: requestModel, backend, tier: tier.level, promptLength: prompt?.length ?? 0, debateId },
    });
    return requestModel;
  }

  // ── AI generation ──

  post('/api/ai/generate', async (req, res, body) => {
    const { prompt, model, timeout, apiKey: clientKey, search, searchQuery, debateId, maxTokens, noFallback } = generateBodyOf(body);
    // t/1631: reject a missing, non-string or blank prompt BEFORE any access check, key choice, reservation or provider call, so an empty
    // request can never spend the free pool. The auth and anonymous-route gates run before this handler, so the gate order is unchanged.
    if (!isUsablePrompt(prompt)) { rejectGenerateInput(res); return; }
    // Capture synchronously before any await — ALS context is available here but not
    // guaranteed across the await boundary in all Node versions.
    const userId = getCurrentUserId();
    // t/966: stamp the debate client's debateId onto the request context so it lands
    // in the request-completion log (and every log line for this request) — debate
    // sessions become filterable in one query instead of correlating by user+time.
    stampRequestDebateId(debateId);
    // t/2510: cancel the in-flight provider request when the client disconnects
    // mid-generate. `finished` is the clean-arm — a 'close' that fires AFTER the
    // response has been sent (normal completion) must NOT abort. abort() is
    // idempotent, so a duplicate 'close' is harmless.
    //
    // t/2522: listen on `res`, NOT `req`. Node ≥15 fires IncomingMessage 'close' at
    // message-complete (nodejs/node#33035), and the body is parsed before this
    // handler runs — so `req.on('close')` had already missed and never fired on a
    // real mid-generate disconnect (dead code). ServerResponse 'close' fires when the
    // connection actually terminates; the writableEnded guard filters the normal-
    // completion 'close'.
    const t0 = Date.now();
    const abort = new AbortController();
    // t/4485: `run.freePoolBudget` is a no-op tracker until resolveExplicitAiKey resolves a real reservationId.
    // `finally` always calls releaseIfUnsettled() — covers every early-return/catch path
    // without duplicating release() calls at each one.
    // t/746: the durable daily token hold; settled in `finally` on every way out (zeros unless a success set `run.dailyUsage`).
    const run = newGenerateRun();
    res.on('close', () => { if (shouldAbortOnClientClose(run.finished, res.writableEnded)) abort.abort(); });
    try {
      const call = await admitGenerateCall(req, res, { prompt, model, timeout, clientKey, search: search === true, debateId, maxTokens, noFallback: noFallback === true }, run, { applyGeminiAllowlistFallback, recordGenerateRequest, topic: () => ctx.topic.current() });
      if (!call) return;
      if (search) await generateSearchResponse(res, call, run, t0, searchQueryOf(searchQuery));
      else await generateChatResponse(res, call, run, t0, { onRetry: (p) => ctx.emitToUser(userId, 'generate-text-progress', p), signal: abort.signal /* t/2510: client disconnect → abort the provider fetch */ });
    } catch (err) {
      const modelLabel = generateModelLabel(model);
      // t/2510: client disconnected mid-generate → the provider fetch was aborted.
      // Not a failure: log ai.cancelled at info (correlate via x-request-id), skip the
      // failure mappings + 500, and write nothing (the socket is already gone). The
      // retry attempt count lives in the ai-client ladder's ai.retry events (same
      // requestId), so it is not re-surfaced here.
      if (isAbortError(err)) { recordGenerateCancelled(req, modelLabel, t0); return; }
      if (respondIfContextTooLong(res, err, modelLabel)) return; // t/997 → context_too_long 400
      if (respondIfUpstream429(res, err, modelLabel)) return;    // t/920 → retryable 429
      // t/1362: also log at error level via Pino so the 500 is visible in
      // `az containerapp logs show` — the FR record alone requires a browser-
      // triggered dump, which may be impossible if the UI is broken.
      log.server.error({ component: 'ai-generate', model: modelLabel, err }, 'AI generate failed');
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'ai-generate', level: 'error',
        message: `AI generate failed: ${String(err)}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        data: { model: modelLabel, promptLength: prompt.length },
      });
      error(res, String(err), 500, err);
    } finally {
      run.finished = true; // clean-arm: any later 'close' (normal completion) won't abort
      // t/4485: a no-op if commit() already settled it (or there was never a reservation) —
      // otherwise returns the unused budget (early return, abort, or any error path above).
      await run.freePoolBudget.releaseIfUnsettled();
      // t/746: settle the daily hold with the real usage on success, zeros on a failure or abort (releases the hold).
      await settleDailyTokens(run.dailyHold, run.dailyUsage);
    }
  });

  post('/api/ai/search', async (req, res, body) => {
    const { prompt, model } = body as { prompt: string; model?: string };
    try {
      // t/2625: gate the user-supplied model through the shared entitlement path (pins free tier).
      const { tier, effectiveModel, backend } = resolveGenerationContext(req, model);
      if (enforceBackendAllowed(res, tier, backend)) return;
      json(res, await ai.generateTextWithSearchByUsage('server.search', { prompt }, effectiveModel ? { model: effectiveModel } : undefined));
    } catch (err) {
      // ADR-003: record literally in the catch; the (non-recording) err→HTTP mapping is extracted.
      const expected = isExpectedAiSearchError(err);
      getGlobalRecorder()?.record({
        type: 'ai.error', component: 'ai-search', level: expected ? 'warn' : 'error',
        message: `AI search failed: ${String(err)}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        data: aiSearchErrorData(err, model, prompt),
      });
      logAiSearchFailure(err, model);
      respondAiSearchError(res, err);
    }
  });

  // ── Proxy info endpoints ──

  // t/772: backends that are BOTH key-configured AND tier-authorized. The
  // multi-provider debate UI uses this instead of per-backend /api/keys/has, which
  // only checks key presence and let it assign models to backends that 403 at
  // generation time. Cheap: tier config is cached (proxyTiers), the model registry
  // is static, and keyStore.get is cached with bust-on-write — no new cache needed.
  get('/api/backends/available', async (_req, res) => {
    try {
      const { principalName, idp } = callerIdentity(); // t/848: verified context, not raw headers
      const tier = proxyTiers.resolveTier(principalName, idp);
      const registry = await fileIO.loadAIModels() as { backends?: { id: string }[]; models?: { id: string; backend: string }[] };
      const ids = (registry.backends ?? []).map(b => b.id);
      const keyPresence: Record<string, boolean> = {};
      // t/516: an anonymous caller is answered from the free pool, never from the owner's _local slots.
      await Promise.all(ids.map(async (id) => { keyPresence[id] = await callerHasKey(id); }));
      json(res, { backends: ai.computeAvailableBackends(registry, tier.allowedBackends, keyPresence) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'error',
        message: 'Failed to compute backend availability',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });

  get('/api/proxy/tier', async (_req, res) => {
    const { principalName, idp } = callerIdentity(); // t/848: verified context, not raw headers
    const tier = proxyTiers.resolveTier(principalName, idp);
    // t/4485 item 4: the free-pool headroom gauge. 'not-enforced' while the budget-enforcement
    // flag is off (today's default); 'unknown' — never a zeroed number — when enforcement is on
    // but the store can't be read. Also fires the once-a-day 80% WARN as a side effect.
    const freePoolHeadroom = await getFreePoolHeadroomSnapshot();
    json(res, { ...await freeKeyTierAnswer(_req, tier), principalName: principalName || null, freePoolHeadroom });
  });

  get('/api/proxy/usage', async (req, res) => {
    const { principalName, idp } = callerIdentity(); // t/848: verified context, not raw headers
    const userId = principalName || '_anonymous';
    const tier = proxyTiers.resolveTier(principalName, idp);
    const usage = rateLimiter.getUsage(userId);
    // t/746: the daily total is the durable one (the same key the call sites reserve under), so it survives a
    // restart and counts every replica. If the store can't be read, the in-process figure stands.
    try {
      const { limitKey } = resolveGenerationContext(req, undefined);
      const durable = await getDailyTokenBudget().usage(limitKey);
      usage.tokensToday = durable.tokensToday;
    } catch (err) {
      log.api.warn({ component: 'ai', err: String(err) }, 'Daily token usage read failed; reporting the in-process figure (t/746)');
    }
    json(res, { tier: tier.level, limits: tier.limits, usage });
  });

  post('/api/ai/temperature', (_req, res, body) => {
    const { temp } = body as { temp: number | null };
    const previous = ai.getDebateTemperature();
    ai.setDebateTemperature(temp);
    log.api.info({ component: 'ai-config', previous, temp }, 'Debate temperature changed');
    getGlobalRecorder()?.record({
      type: 'lifecycle', component: 'ai-config', level: 'info',
      message: 'Debate temperature changed',
      data: { previous, temp },
    });
    json(res, { ok: true });
  });

  // ── Embeddings & NLI ──

  // t/1062 / t/1171: shared free-tier gate for the embeddings + NLI routes.
  // t/3061 (corrected): embeddings/NLI use LOCAL ONNX / Python — zero Gemini API calls.
  // Applying the API per-IP RPM bucket here starved embeddings whenever generate calls
  // exhausted it. Fix: use a SEPARATE "embed:<ip>" bucket at LOCAL_EMBED_RPM_PER_IP
  // (generous vs API RPM, bounded to prevent CPU-abuse). No token check — no quota consumed.
  // Non-free callers pass through immediately (no bucket to hit).
  // NLI note: when the local Python encoder is unavailable, classifyNli falls back to
  // generateTextByUsage which routes through the generate chokepoint (#1586) — the
  // hosted-LLM path is quota-paced there; no double-wrapping needed here.
  function freeTierEmbeddingGate(req: http.IncomingMessage, res: http.ServerResponse): { blocked: boolean } {
    const { principalName, idp } = callerIdentity();
    const tier = proxyTiers.resolveTier(principalName, idp);
    // t/1026: a non-free caller is bounded per principal (these routes are exempt from the generic write limiter).
    const perUser = tier.level !== 'free' && !!principalName;
    if (tier.level !== 'free' && !perUser) return { blocked: false };
    const limitKey = perUser ? `embed:user:${idp || '_'}:${principalName}` : `embed:${limiterKeyIp(req)}`;
    const rpmCheck = rateLimiter.checkRate(limitKey, perUser ? proxyTiers.LOCAL_EMBED_RPM_PER_USER : proxyTiers.LOCAL_EMBED_RPM_PER_IP, 60_000);
    if (!rpmCheck.allowed) {
      res.writeHead(429); res.end(JSON.stringify({ error: 'Rate limit exceeded', limitType: 'embed_requests_per_minute', rate_limit_source: perUser ? 'per_user_rpm' : 'per_ip_rpm', rate_limit_type: 'local_compute', retryAfterMs: rpmCheck.retryAfterMs, limit: rpmCheck.limit, current: rpmCheck.current }));
      return { blocked: true };
    }
    return { blocked: false };
  }

  // Invariant: MAX_EMBED_BATCH must be ≥ the client's chunk size (currently 512 per t/3072).
  // A server cap below the client chunk size would 413 every legitimate request.
  const MAX_EMBED_BATCH = 512;
  // t/3165: a fully-recomputed batch at/above this size is flagged as a volume event (novel
  // no-ids text). ≥64 catches the ~200/792 debate grounding batches; below it, small ad-hoc
  // computes stay silent (TL p/522#111 threshold guidance).
  // TIERED with aiBackends' NOVEL_TEXT_DEMAND_BASELINE=256 (t/3183, TL p/522#134) — NOT redundant:
  // 64 here = "notable volume, a large recompute happened" (expected under cold cache); 256 there =
  // "demand baseline exceeded — the demand ITSELF may be the bug" (the novel-text class's failure
  // mode). Two rungs of the same ladder, different meanings.
  const LARGE_RECOMPUTE_WARN_ITEMS = 64;

  post('/api/embeddings/compute', (req, res, body) => {
    // t/4287: chunks run SEQUENTIALLY inside resolveEmbeddingsChunked, not in parallel — a
    // flat single-chunk endpoint timeout guarantees a 504 for any batch needing more than one
    // EMBEDDING_COMPUTE_CHUNK-sized chunk once a chunk's wall time approaches its own
    // EMBEDDINGS_REQUEST_TIMEOUT_MS budget under concurrent load (canary finding: a 128-text
    // chunk took ~45s at 2 vCPU). Scale the endpoint guard by the chunk count this batch will
    // need instead. For itemCount within one chunk this is exactly today's flat 50_000
    // (1×45_000 + 5_000 margin) — no behavior change for the common case.
    const preview = (body as { texts?: unknown } | null)?.texts;
    const itemCount = Array.isArray(preview) ? preview.length : 0;
    const numChunks = Math.max(1, Math.ceil(itemCount / EMBEDDING_COMPUTE_CHUNK));
    const endpointTimeoutMs = numChunks * EMBEDDINGS_REQUEST_TIMEOUT_MS + 5_000;
    return withEndpointTimeout(res, endpointTimeoutMs, 'embeddings-compute', async () => {
    const { texts, ids } = body as { texts: string[]; ids?: string[] };
    if (refuseBadEmbeddingBatch(res, texts, ids, { MAX_EMBED_BATCH })) return;
    try {
      const gate = freeTierEmbeddingGate(req, res);
      if (gate.blocked) return;
      // t/2904: emit the pre-freeze load signals (event-loop delay + heap + rss +
      // in-flight count) at INFO so a liveness-probe kill under concurrent embedding
      // load is diagnosable in the ACA container logs — the 2026-08-21 crash had none.
      // t/3079: requestId added so Get-DebateRateLimitSummary-style cmdlets can
      // correlate a client 504/500 to the server-side cause.
      log.api.info(
        { ...embeddingLoadSnapshot(), item_count: embeddingItemCount(texts), request_id: getRequestId() },
        'embeddings.compute: entry',
      );
      if (shedEmbeddingCompute(res)) return;
      const requestCorpus = await resolveRequestCorpusOrRefuse(ctx, topicEmbeddingCorpora, res); // t/2735: the default topic's corpus, or the request topic's own
      if (requestCorpus === null) return; // the corpus could not be read: answered with its own status
      const modelWarm = isEmbeddingModelWarm();
      const t0 = Date.now();
      const inFlightAtEntry = embeddingLoadSnapshot().in_flight_embedding_computes;
      beginEmbeddingCompute();
      try {
        // t/3061: local ONNX — no Gemini call, no key needed.
        // t/3183: name the caller so a worker-queue shed WARN (offload on) / demand-baseline WARN
        // attributes the drop to this route rather than 'unknown'.
        const { vectors, cacheHits, cacheMisses } = await ai.computeEmbeddings(texts, ids, undefined, { requester: 'embeddings-compute', ...requestCorpus.corpusOpt });
        markEmbeddingModelWarm();
        // t/3079: item_count; t/3086: cache_hits/cache_misses (sustained 0% hit = t/3085 condition).
        getGlobalRecorder()?.record({
          type: 'system.info', component: 'embeddings-compute', level: 'info',
          message: 'embedding.compute',
          data: { duration_ms: Date.now() - t0, item_count: texts.length, model_cold_start: !modelWarm, in_flight_at_entry: inFlightAtEntry, cache_hits: cacheHits, cache_misses: cacheMisses },
        });
        warnEmbeddingRecompute(texts, ids, cacheHits, cacheMisses, LARGE_RECOMPUTE_WARN_ITEMS);
        // t/3165: expose cacheHits/cacheMisses + corpusNodeCount so the t/3091 resolution gate
        // (DevOps 2) can (1) assert a canary keyed lookup actually HITS the cache — presence≠resolution —
        // and (2) disambiguate a DEAD cache from a bad canary id: cacheHits==0 && corpusNodeCount==0 →
        // cache dead (rollback); cacheHits==0 && corpusNodeCount>0 → id not in corpus (config error, no rollback).
        const corpusNodeCount = requestCorpus.nodeCount ?? embeddingCorpusNodeCount(); // the request topic's own corpus count for another topic (t/2735)
        json(res, { vectors, cacheHits, cacheMisses, corpusNodeCount });
      } finally {
        endEmbeddingCompute();
      }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to compute embeddings', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      respondEmbeddingComputeFailure(res, err, texts);
    }
    });
  });

  // t/1171: same free-tier exemption + rate limiting + key as /compute, so anonymous
  // semantic search finishes the cheap query-embedding step (not just the corpus one).
  post('/api/embeddings/query', (req, res, body) => withEndpointTimeout(res, 35_000, 'embeddings-query', async () => {
    const { text } = body as { text: string };
    if (typeof text !== 'string') { // t/748: same gap as /compute
      error(res, 'text must be a string', 400, undefined, { code: 'INVALID_EMBEDDING_INPUT' });
      return;
    }
    try {
      const gate = freeTierEmbeddingGate(req, res);
      if (gate.blocked) return;
      const vector = await ai.computeQueryEmbedding(text, undefined);
      json(res, { vector });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to compute query embedding', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  }));

  post('/api/embeddings/update-nodes', async (_req, res, body) => {
    const { nodes } = body as { nodes: { id: string; text: string; pov: string; exclusionText?: string }[] };
    // t/1456: embeddings.json (63 MB) is written straight to the data root, which is a read-only mount on hosted
    // (STORAGE_MODE=github-api; the Contents API cannot take a file that size either), so the write can only fail
    // with EROFS. Skip before encoding, answer 200 { skipped }, and say so; the client ignores the body.
    if (STORAGE_MODE === 'github-api') {
      log.api.warn({ component: 'api', route: 'embeddings-update-nodes', nodeCount: Array.isArray(nodes) ? nodes.length : 0 }, 'POST /api/embeddings/update-nodes: skipped on hosted (embeddings.json is not writable in github-api mode); node embeddings not updated (t/1456)');
      getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'warn', message: 'Node embeddings update skipped on hosted: embeddings.json is not writable in github-api mode (t/1456)', error: { name: 'HostedReadOnly', message: 'skipped', stack: '' } });
      json(res, { ok: true, skipped: true, reason: 'hosted-read-only' });
      return;
    }
    try {
      await ai.updateNodeEmbeddings(nodes);
      json(res, { ok: true });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to update node embeddings', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  post('/api/nli/classify', (req, res, body) => withEndpointTimeout(res, 35_000, 'nli-classify', async () => {
    const { pairs, apiKey: clientKey } = body as { pairs: { text_a: string; text_b: string }[]; apiKey?: string };
    try {
      // t/3061: embed gate for RPM (separate "embed:<ip>" bucket, not the API bucket).
      // t/1650: classifyNli needs the free-tier key pool because the local Python venv was
      // removed (t/1642) — the hosted-LLM fallback is the ACTIVE prod path; without a key
      // anon callers get [] → fail. Embeddings stay key-free (true local ONNX, no fallback).
      const gate = freeTierEmbeddingGate(req, res);
      if (gate.blocked) return;
      const resolved = await resolveNliKeys(req, res, clientKey);
      if (resolved.blocked) return;
      const nliKeys = resolved.keys;
      const results = await ai.classifyNli(pairs, nliKeys && nliKeys.length > 0 ? nliKeys : undefined);
      json(res, { results });
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to classify NLI pairs', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  }));
}

/** Resolves the Gemini keys POST /api/nli/classify hands classifyNli: a request (BYOK) key, else the signed-in user's stored key, else the geo-gated free pool; blocked when the pool refused (403 already written). */
async function resolveNliKeys(
  req: http.IncomingMessage, res: http.ServerResponse, clientKey: string | undefined,
): Promise<{ blocked: true } | { blocked: false; keys: string[] | undefined }> {
  // t/4489: BYOK user with their own Gemini key should use it directly, not the free pool.
  // If no BYOK key provided, fall back to free pool (same as before).
  let nliKeys: string[] | undefined;
  if (clientKey) {
    // t/4489: BYOK user with their own key — use it, skip free pool entirely (and its geo gate).
    nliKeys = [clientKey];
  } else {
    // t/204: a signed-in user's stored Settings key comes before the free pool.
    const stored = await getStoredUserKeysBeforeFreePool('gemini');
    if (stored.length > 0) nliKeys = stored;
    // t/4486: the ONLY other injection site besides resolveExplicitAiKey — must go through
    // the same geo-gated accessor (TL review, t/4486#2: this route bypassed
    // resolveGenerationContext entirely, so a guard placed only there would miss it).
    else if (proxyTiers.freeTierEnabled()) {
      const poolResult = await getFreePoolKeys(req, res);
      if (!poolResult.ok) return { blocked: true }; // 403 free_pool_region already written
      nliKeys = poolResult.keys;
    }
  }
  return { blocked: false, keys: nliKeys };
}
