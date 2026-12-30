// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * AI backend service — mirrors main/embeddings.ts without Electron's net.fetch.
 * Uses standard fetch (Node 22+).
 *
 * Provider logic (Gemini, Claude, Groq, OpenAI), retry, and utility functions
 * are delegated to the shared lib/ai-client package.
 */

import path from 'path';
import { execFile } from 'child_process';
import { createRequire } from 'module';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';

const require = createRequire(import.meta.url);
import { getApiKey, getProjectRoot, EMBED_SCRIPT, getApiKeySource } from '../config.js';
import { isKeyRoutingRefusal } from '../../../../lib/ai-client/apiKeyFallback.js';
import { chainLinkKeys, throwNoApiKeyError } from './chainLinkKeys.js';
import { explicitMaxTokens } from './usageMaxTokens.js';
import { writeAICallLogEntry, isAICallLogEnabled, classifyKeySource, resolveChainLinkKeySource, emitChainLinkComplete, type ChainLinkComplete } from './aiCallLog.js';
import { logGenerateOutcome } from './generateOutcomeLog.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { parseJsonRobust } from '../../../../lib/debate/helpers.js';
import { readFileWithMtime } from './fsCache.js';
import { getCurrentUserId, isAnonymousUser } from '../security/userContext.js';
import {
  resolveBackend,
  callProvider,
  withRetry,
  buildModelEntryMap,
  getApiModelId as getApiModelIdFromMap,
  resolveTimeout,
  withTimeout,
  SERVER_RETRY_CONFIG,
  geminiGroundedSearch,
  DEFAULT_MODEL,
  getUsage,
  renderTemplate,
  type ModelEntry,
  type ModelRegistry,
  type UsageConfig,
  type GenerateOptions,
  type ProviderResult,
  type RateLimitType,
  type GroundingCitation as SharedGroundingCitation,
} from '../../../../lib/ai-client/index.js';

import { log } from '../logger.js';
import { callWithKeyRotation } from './keyRotator.js';
import { GroundingQuotaError } from './providerErrors.js';
import { generateWithTavilySearch, degradeGroundedSearch, getGroundingFallbackCounts, _resetGroundingFallbackCountsForTest, type SearchResult, type GroundingSource } from './groundedSearch.js';
export { getGroundingFallbackCounts, _resetGroundingFallbackCountsForTest };
export type { SearchResult, GroundingSource };
// Re-export for existing callers (functions moved to providerErrors.ts to break circular dep).
export { is429Error, isContextTooLongError, retryAfterMs, providerErrorDetail } from './providerErrors.js';

// ── Multi-provider availability (t/772) ──

export interface BackendAvailability {
  id: string;
  available: boolean;
  models?: string[];
  reason?: 'no_key' | 'tier_restricted' | 'rate_limited';
}

/**
 * Pure computation behind GET /api/backends/available (t/772): a backend is
 * available only when BOTH a key exists for it AND it's authorized for the
 * caller's tier — so the multi-provider UI stops assigning speaker models to
 * backends that 403 at generation time. tier_restricted takes precedence over
 * no_key (a missing key is moot if the tier forbids the backend).
 */
// Narrow structural type is load-bearing: backendAvailability.test.ts passes {}
// (no backends/models) to exercise the empty-registry path. Narrowing to ModelRegistry
// would require a fully-populated object and break that test.
export function computeAvailableBackends(
  registry: { backends?: { id: string }[]; models?: { id: string; backend: string }[] },
  allowedBackends: string[],
  keyPresence: Record<string, boolean>,
): BackendAvailability[] {
  const models = registry.models ?? [];
  return (registry.backends ?? []).map(({ id }) => {
    const tierAllowed = allowedBackends.includes(id);
    if (!tierAllowed) return { id, available: false, reason: 'tier_restricted' as const };
    if (!keyPresence[id]) return { id, available: false, reason: 'no_key' as const };
    return { id, available: true, models: models.filter(m => m.backend === id).map(m => m.id) };
  });
}

// ── Temperature state ──

let _debateTemperature: number | null = null;

export function setDebateTemperature(temp: number | null): void {
  if (temp === _debateTemperature) return;
  _debateTemperature = temp;
}

export function getDebateTemperature(): number | null {
  return _debateTemperature;
}

// ── Re-export shared types ──

export type { RateLimitType };

export interface GenerateTextProgress {
  attempt: number;
  maxRetries: number;
  backoffSeconds: number;
  limitType: RateLimitType;
  limitMessage: string;
}

// ── Model ID mapping (mtime-cached) ──

let _modelEntryCache: Record<string, ModelEntry> | null = null;
let _fallbackChainCache: Record<string, string[]> | null = null;
let _defaultsCache: Record<string, string> | null = null;
let _debateTiersCache: Record<string, Record<string, string>> | null = null;
let _rawRegistryCache: ModelRegistry | null = null;
let _modelConfigMtime = 0;
function loadModelConfig(): { entryMap: Record<string, ModelEntry>; fallbackChains: Record<string, string[]>; defaults: Record<string, string>; debateTiers: Record<string, Record<string, string>> } {
  try {
    const configPath = path.join(getProjectRoot(), 'ai-models.json');
    const { content: raw, mtimeMs } = readFileWithMtime(configPath, _modelEntryCache ? _modelConfigMtime : undefined);
    if (raw !== null) {
      const registry = JSON.parse(raw) as ModelRegistry;
      _modelEntryCache = buildModelEntryMap(registry);
      _fallbackChainCache = registry.fallbackChains ?? {};
      _defaultsCache = registry.defaults ?? {};
      _debateTiersCache = (registry.debateTiers ?? {}) as Record<string, Record<string, string>>;
      _rawRegistryCache = registry;
      _modelConfigMtime = mtimeMs;
      log.api.debug({ models: Object.keys(_modelEntryCache!).length, chains: Object.keys(_fallbackChainCache!).length }, 'Reloaded model config');
    }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'ai-backends',
      level: 'error',
      message: 'Failed to load/reload the model registry (ai-models.json) — serving from the previous cache or empty maps', // e/134 #4
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    log.api.warn({ err }, 'Failed to load model config');
    if (!_modelEntryCache) _modelEntryCache = {};
    if (!_fallbackChainCache) _fallbackChainCache = {};
    if (!_defaultsCache) _defaultsCache = {};
    if (!_debateTiersCache) _debateTiersCache = {};
  }
  return { entryMap: _modelEntryCache!, fallbackChains: _fallbackChainCache!, defaults: _defaultsCache!, debateTiers: _debateTiersCache! };
}

/** t/3563: the friendly model id designated for a debate tier + backend in ai-models.json
 *  (e.g. debateTiers.basic.gemini). Single source of truth for "the current, cheap, fast model
 *  for this backend" — used by the key-probe so a model retirement is a registry edit, not a
 *  hand-maintained literal. Returns undefined if the registry lacks the tier/backend entry. */
export function resolveDebateTierModel(tier: string, backend: string): string | undefined {
  return loadModelConfig().debateTiers[tier]?.[backend];
}

/** t/3581: the raw parsed model registry (ai-models.json), for consumers that need the whole
 *  ModelRegistry rather than a decomposed slice — e.g. deriveDebateConfig in the inquiry pipeline.
 *  Same mtime-cached read as the rest of this module; returns an empty registry if the file is
 *  unreadable (loadModelConfig already WARNs on that path). */
export function getModelRegistry(): ModelRegistry {
  loadModelConfig(); // ensure the cache is populated / refreshed
  return _rawRegistryCache ?? ({ backends: [], models: [] } as unknown as ModelRegistry);
}

function loadModelMap(): Record<string, string> {
  const { entryMap } = loadModelConfig();
  return Object.fromEntries(Object.entries(entryMap).map(([k, v]) => [k, v.apiModelId]));
}

// t/4196 Stage 1: registry is required (null = prefix-only, acknowledged) so a mismatch between
// ai-models.json and resolveBackend's id-prefix guess can't silently pick the wrong chain shape.
function getFallbackChain(modelId: string, registry: Pick<ModelRegistry, 'models'> | null): string[] {
  const { fallbackChains, defaults } = loadModelConfig();
  const explicit = fallbackChains[modelId];
  if (explicit) return explicit;

  const backend = resolveBackend(modelId, registry);
  const chain: string[] = [];
  const sameDefault = defaults[backend];
  if (sameDefault && sameDefault !== modelId) chain.push(sameDefault);
  for (const fb of ['gemini', 'groq'] as const) {
    if (fb === backend) continue;
    const fbDefault = defaults[fb];
    if (fbDefault && !chain.includes(fbDefault)) { chain.push(fbDefault); break; }
  }

  if (chain.length > 0) {
    getGlobalRecorder()?.record({
      type: 'ai.fallback', component: 'ai-backends', level: 'info',
      message: `Auto-generated fallback chain for ${modelId}: ${chain.join(' → ')}`,
      data: { model: modelId, chain, source: 'auto-generated' },
    });
  }

  return chain;
}

function getApiModelId(friendlyId: string): string {
  const map = loadModelMap();
  const mapped = getApiModelIdFromMap(map, friendlyId);

  if (mapped !== friendlyId && !map[friendlyId]) {
    getGlobalRecorder()?.record({
      type: 'ai.fallback', component: 'ai-backends', level: 'warn',
      message: `Fuzzy-remapped model ${friendlyId} → ${mapped}`,
      data: { requestedModel: friendlyId, resolvedModel: mapped },
    });
    log.api.warn({ friendlyId, mapped }, 'Fuzzy-remapped unknown model ID');
  } else if (mapped === friendlyId && !map[friendlyId]) {
    log.api.warn({ friendlyId }, 'Unknown model ID — sending as-is (this may fail)');
  }

  return mapped;
}

// ── Token usage tracking ──

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface GenerateResult {
  text: string;
  tokenUsage?: TokenUsage;
  servedModel: string;
  stopReason?: ProviderResult['stopReason'];
}

/** Convert shared ProviderResult.usage to the local TokenUsage shape. */
function mapUsage(usage: ProviderResult['usage']): TokenUsage | undefined {
  if (!usage) return undefined;
  return {
    inputTokens: usage.promptTokens ?? 0,
    outputTokens: usage.completionTokens ?? 0,
    totalTokens: usage.totalTokens ?? ((usage.promptTokens ?? 0) + (usage.completionTokens ?? 0)),
  };
}

// ── Public API ──

export { resolveBackend };

/**
 * The ordered list of models generateText() will attempt: the resolved model
 * followed by its fallback chain.
 *
 * t/829: when an explicit key is supplied (e.g. the free-tier server Gemini
 * key), that key belongs to a single provider — so cross-provider fallbacks are
 * dropped. Passing a Gemini key to Groq/Claude only produces auth errors,
 * making the fallback chain useless. Without an explicit key each model resolves
 * its own per-backend key, so the full cross-provider chain is kept.
 */
export function buildModelsToTry(resolved: string, hasExplicitKey: boolean, registry: Pick<ModelRegistry, 'models'> | null): string[] {
  return filterChainForExplicitKey([resolved, ...getFallbackChain(resolved, registry)], hasExplicitKey, registry);
}

/** t/467 (SO / TL p/16#215): the chain a call may try. With `noFallback`, only the primary model, so a
 *  fallback can never serve a model that was not price-checked (anonymous op-ed runs). */
export function chainModelsToTry(resolved: string, hasExplicitKey: boolean, registry: Pick<ModelRegistry, 'models'> | null, options?: { noFallback?: boolean }): string[] {
  const all = buildModelsToTry(resolved, hasExplicitKey, registry);
  return options?.noFallback === true ? all.slice(0, 1) : all;
}

/**
 * Pure filter (t/829): when an explicit key is in play, keep only models that
 * resolve to the same backend as the first (resolved) model — the explicit key
 * belongs to one provider. No-op when there's no explicit key or the chain is
 * empty. Split out from buildModelsToTry so the filtering is unit-testable
 * without loading ai-models.json.
 * t/4196 Stage 1 (key-routing site, AC2): this decides which models a caller's explicit key may
 * be sent to — an id-prefix/registry disagreement here sends the key to the wrong provider (the
 * t/4099 class). registry is required; pass null only with a reason for prefix-only acceptance.
 */
export function filterChainForExplicitKey(models: string[], hasExplicitKey: boolean, registry: Pick<ModelRegistry, 'models'> | null): string[] {
  if (!hasExplicitKey || models.length === 0) return models;
  const primaryBackend = resolveBackend(models[0], registry);
  return models.filter(m => resolveBackend(m, registry) === primaryBackend);
}

/** Parse a withRetry progress message and forward it to onRetry + the recorder. */
function reportProviderRetry(
  msg: string,
  backend: string,
  apiModel: string,
  onRetry?: (p: GenerateTextProgress) => void,
): void {
  const attemptMatch = msg.match(/attempt (\d+)\/(\d+)/);
  const backoffMatch = msg.match(/waiting (\d+)s/);
  const reasonMatch = msg.match(/failed \((.+?)\), waiting/);
  const attempt = attemptMatch ? parseInt(attemptMatch[1], 10) : 1;
  const maxRetries = attemptMatch ? parseInt(attemptMatch[2], 10) : SERVER_RETRY_CONFIG.maxRetries;
  const backoffSeconds = backoffMatch ? parseInt(backoffMatch[1], 10) : 5;
  const reason = reasonMatch?.[1] ?? msg;
  onRetry?.({ attempt, maxRetries, backoffSeconds, limitType: 'unknown', limitMessage: msg });
  getGlobalRecorder()?.record({
    type: 'ai.retry', component: 'ai-adapter', level: 'warn',
    message: `Retry ${attempt}/${maxRetries}: ${reason}`,
    data: { attempt, maxRetries, backoffSeconds, reason, backend, model: apiModel },
  });
}

/** Resolve a friendly model name to its provider API model ID (t/2457 streaming path). */
export function getResolvedApiModelId(friendlyId: string): string {
  return getApiModelId(friendlyId);
}

/**
 * Whether `model` is a registered friendly id in ai-models.json (t/2687). `resolveBackend` /
 * `resolveModel` fall back to a prefix guess for unknown ids, so they never reject — callers that
 * must NOT send an unregistered id to a provider (e.g. the op-ed create boundary) use this to gate.
 */
export function isRegisteredModel(model: string): boolean {
  return loadModelConfig().entryMap[model] !== undefined;
}

// Normalize the caller-supplied key(s) to a filtered array, or undefined when the
// caller passed nothing (→ fall back to the stored keys for each backend).
function normalizeExplicitKeys(explicitApiKey: string | string[] | undefined): string[] | undefined {
  if (explicitApiKey === undefined) return undefined;
  return Array.isArray(explicitApiKey) ? explicitApiKey.filter(Boolean) : [explicitApiKey];
}

// Per-attempt generation options: explicit temperature > debate override > 0.7;
// explicit timeout > backend default. entryMap is the full model registry keyed by
// friendly id — fixedTemperature is resolved for currentModel on each attempt so
// fallback models get their own value, not the primary's (t/2108).
function buildGenerateOptions(
  options: { temperature?: number; signal?: AbortSignal; responseSchema?: Record<string, unknown>; maxTokens?: number } | undefined,
  timeoutMs: number | undefined, currentModel: string, entryMap: Record<string, ModelEntry>,
): GenerateOptions {
  const entry = entryMap[currentModel];
  return {
    temperature: resolveTemperature(options?.temperature),
    timeoutMs: resolveTimeout(timeoutMs, currentModel, getModelRegistry()), // t/3644: floor-enforced
    ...(entry?.fixedTemperature != null ? { fixedTemperature: entry.fixedTemperature } : {}),
    // t/2510: caller cancellation (client disconnect) → callProvider passes this into
    // the provider fetch's init.signal (AbortSignal.any with the per-attempt timeout).
    ...(options?.signal ? { signal: options.signal } : {}),
    // t/2610: structured-output pass-through. callProvider → gemini.ts (90-94) turns
    // responseSchema into native constrained decoding (responseMimeType=application/json
    // + toGeminiSchema). Threaded here so the web op-ed AIAdapter matches the Electron/
    // CLI adapter's schema-enforced path exactly (no prompt-instructed divergence).
    ...(options?.responseSchema ? { responseSchema: options.responseSchema } : {}),
    ...(options?.maxTokens != null ? { maxTokens: options.maxTokens } : {}),
    identityRegistry: getModelRegistry(), // t/4019: served-identity classifier cross-check
  };
}
function resolveTemperature(explicit: number | undefined): number { return explicit ?? _debateTemperature ?? 0.7; } // explicit > debate override > 0.7

export async function generateText(
  prompt: string,
  model?: string,
  onRetry?: (p: GenerateTextProgress) => void,
  timeoutMs?: number,
  explicitApiKey?: string | string[],
  options?: {
    temperature?: number;
    signal?: AbortSignal;
    responseSchema?: Record<string, unknown>;
    maxTokens?: number;
    /** t/4088: called once per chain link completion (success or failure) for the AI call log. */
    onChainLinkComplete?: ChainLinkComplete;
    /** t/467 (TL p/16#215): only the primary model may serve this call (no fallback chain). */
    noFallback?: boolean;
  },
): Promise<GenerateResult> {
  const resolved = model || DEFAULT_MODEL;
  const explicitKeys = normalizeExplicitKeys(explicitApiKey);
  const registry = getModelRegistry(); // read once per call, not once per chain link (TL e/284#19)
  const modelsToTry = chainModelsToTry(resolved, explicitKeys !== undefined, registry, options);
  const entryMap = loadModelConfig().entryMap;
  const linkBackends = modelsToTry.map(m => resolveBackend(m, registry)); // registry first (t/4105 cond 3)

  let lastError: unknown;
  const onChainLinkComplete = options?.onChainLinkComplete; // t/4088: hoisted once — repeated optional access adds no further complexity
  for (let mi = 0; mi < modelsToTry.length; mi++) {
    const currentModel = modelsToTry[mi];
    const backend = linkBackends[mi];
    const keys = await chainLinkKeys(modelsToTry, mi, linkBackends, explicitKeys);
    if (!keys) continue;

    // t/4088: per-link retry count and key source for the AI call log.
    let linkRetryCount = 0;
    const linkKeySource = await resolveChainLinkKeySource(onChainLinkComplete, explicitKeys, keys, backend);

    const apiModel = getApiModelId(currentModel);
    const opts = buildGenerateOptions(options, timeoutMs, currentModel, entryMap); const linkStartMs = Date.now(); // t/2237: this link's latency, retries included

    try {
      // t/3052+t/3056: rotate across the key pool (round-robin + 429 cooldown);
      // callWithKeyRotation paces free-tier keys automatically via pool membership.
      // t/3062: withRetry wraps callWithKeyRotation (not inside it) so a 429 bubbles
      // out to the rotation loop immediately; the inner loop exhausts the key pool
      // before outer withRetry ever sees the error and backs off for 120s.
      // t/2510: signal-aware backoff + pre-attempt abort check; an AbortError is
      // rethrown non-retryable so a deliberate cancel never enters the retry ladder.
      const result = await withRetry(
        () => callWithKeyRotation(backend, keys,
          (apiKey) => callProvider(fetch, backend, prompt, apiModel, apiKey, opts)),
        SERVER_RETRY_CONFIG,
        `${backend}/${apiModel}`,
        (msg: string) => { linkRetryCount++; reportProviderRetry(msg, backend, apiModel, onRetry); },
        options?.signal,
      );

      if (mi > 0) {
        getGlobalRecorder()?.record({
          type: 'ai.fallback', component: 'ai-adapter', level: 'info',
          message: `Fallback succeeded: ${currentModel} (after ${resolved} failed)`,
          data: { originalModel: resolved, fallbackModel: currentModel, fallbackIndex: mi },
        });
      }
      emitChainLinkComplete(onChainLinkComplete, { model: currentModel, backend, keySource: linkKeySource, retryCount: linkRetryCount, status: '200' });
      const tokenUsage = mapUsage(result.usage);
      logGenerateOutcome({ model: currentModel, requestedModel: resolved, backend, retryCount: linkRetryCount, tokenUsage, latencyMs: Date.now() - linkStartMs }); // t/4410 sizing, t/2237
      return { text: result.text, tokenUsage, servedModel: currentModel, stopReason: result.stopReason };
    } catch (err) {
      // t/2524: a deliberate cancellation (client disconnect) must NOT advance the
      // fallback chain — otherwise every remaining chain entry emits a spurious
      // warn-level ai.fallback on user cancel. Rethrow AbortError immediately (same
      // name-check as t/2507; DOMException-compatible).
      if ((err as { name?: unknown } | null)?.name === 'AbortError') {
        emitChainLinkComplete(onChainLinkComplete, { model: currentModel, backend, keySource: linkKeySource, retryCount: linkRetryCount, status: 'aborted' });
        throw err;
      }
      if (isKeyRoutingRefusal(err)) throw err; // cond 6: a refused key is never a reason to fail over — no log entry (no call made)
      lastError = err;
      emitChainLinkComplete(onChainLinkComplete, { model: currentModel, backend, keySource: linkKeySource, retryCount: linkRetryCount, status: deriveCallLogStatus(err) });
      logGenerateOutcome({ model: currentModel, requestedModel: resolved, backend, retryCount: linkRetryCount, err, latencyMs: Date.now() - linkStartMs }); // t/4410 sizing: 429 cause, t/2237
      if (mi < modelsToTry.length - 1) {
        const nextModel = modelsToTry[mi + 1];
        getGlobalRecorder()?.record({
          type: 'ai.fallback', component: 'ai-adapter', level: 'warn',
          message: `${currentModel} failed after retries — falling back to ${nextModel}`,
          data: { failedModel: currentModel, nextModel, fallbackIndex: mi, error: String(err), chain: modelsToTry },
        });
      }
    }
  }

  if (lastError === undefined) throwNoApiKeyError(modelsToTry, linkBackends); // every link was skipped
  throw lastError;
}

export type { SharedGroundingCitation as GroundingCitation };
export type { GroundingSegment } from '../../../../lib/ai-client/providers/gemini-search.js';

export async function generateTextWithSearch(
  prompt: string, model?: string, explicitApiKey?: string | string[], searchQuery?: string,
): Promise<SearchResult> {
  const resolved = model || DEFAULT_MODEL;
  const generatePlain = (p: string) => generateText(p, resolved, undefined, undefined, explicitApiKey);
  // t/4196 Stage 1 (key-routing site, AC2): decides gemini vs Tavily+LLM, and which key goes
  // downstream — the server-side twin of t/4141's embeddings.ts fix. Registry first (t/4105 cond 3).
  const backend = resolveBackend(resolved, getModelRegistry());

  if (backend !== 'gemini') {
    // t/1177 (TL p/16#717): an ANONYMOUS visitor's text never goes to Tavily on any path while the app has no privacy notice.
    // isAnonymousUser() is true with no request context, so this fails closed.
    const configuredTavilyKey = await getApiKey('tavily');
    const anonymous = isAnonymousUser();
    const tavilyKey = anonymous ? null : configuredTavilyKey;
    if (tavilyKey) return generateWithTavilySearch(prompt, resolved, tavilyKey, generatePlain, searchQuery);
    // t/3176 (Fallback-Path Logging): no Tavily key → search is silently omitted and we degrade to
    // plain generation. WARN so a missing-key regression (answers ungrounded) is visible, not silent.
    log.api.warn({ model: resolved, backend, anonymous }, anonymous && configuredTavilyKey
      ? 'generateTextWithSearch: anonymous caller — Tavily not used, falling back to plain generation (search omitted)'
      : 'generateTextWithSearch: no Tavily key — falling back to plain generation (search omitted)');
    const result = await generateText(prompt, resolved, undefined, undefined, explicitApiKey);
    return { text: result.text, grounding: 'none' };
  }

  // t/3175: parity with generateText's resilience stack. Previously this used only
  // explicitApiKey[0] and called geminiGroundedSearch directly — so a debate round's
  // search-verify bursts hammered ONE free-tier key (the other pool keys idle) → 429
  // api_key_exhausted with no retry. Route the grounded-search provider call through
  // callWithKeyRotation (round-robin + 429 cooldown across the whole pool) wrapped in
  // withRetry (backoff), exactly like generateText (aiBackends.ts:383). Paid-overflow
  // is layered at the route caller (routes/ai.ts), mirroring generateWithPaidFallback.
  const fallbackKey = (Array.isArray(explicitApiKey) || explicitApiKey) ? undefined : await getApiKey('gemini');
  const keys: string[] = Array.isArray(explicitApiKey)
    ? explicitApiKey.filter(Boolean)
    : explicitApiKey
      ? [explicitApiKey]
      : (fallbackKey ? [fallbackKey] : []);
  if (keys.length === 0) {
    throw new ActionableError({
      goal: 'Perform grounded search via Gemini',
      problem: 'No Gemini API key configured',
      location: 'aiBackends.generateTextWithSearch',
      nextSteps: ['Set your Gemini API key in Settings'],
    });
  }

  const apiModel = getApiModelId(resolved);
  // t/1168: not a try/catch: a grounding quota is a routed outcome (degrade), anything else propagates unchanged to the caller that records it.
  return withRetry(
    () => callWithKeyRotation('gemini', keys,
      (apiKey) => geminiGroundedSearch(fetch, prompt, apiModel, apiKey), { search: true }),
    SERVER_RETRY_CONFIG,
    `gemini-search/${apiModel}`,
  ).then(
    (result): SearchResult => ({ ...result, grounding: 'google' }),
    (err: unknown) => {
      if (err instanceof GroundingQuotaError) return degradeGroundedSearch(err, prompt, resolved, generatePlain, searchQuery);
      throw err;
    },
  );
}

// ── UsageID wrappers (t/1262) ──

/** t/3245: classify a generateText failure into an AI-call-log Status string — the HTTP/API status when
 *  the error carries one, else a coarse aborted/timeout/error class. Never throws (used on a catch path). */
function deriveCallLogStatus(err: unknown): string {
  const e = err as { statusCode?: number; status?: number; name?: string; message?: string };
  const code = e?.statusCode ?? e?.status;
  if (typeof code === 'number' && Number.isFinite(code)) return String(code);
  const msg = (e?.message ?? '').toLowerCase();
  if (e?.name === 'AbortError' || msg.includes('abort')) return 'aborted';
  if (msg.includes('timeout') || msg.includes('timed out')) return 'timeout';
  return 'error';
}

/**
 * Resolve AI call parameters from the UsageID registry, then delegate to
 * generateText(). Tier-based model overrides and key rotation are preserved —
 * the registry provides defaults; the caller passes overrides for tier pinning.
 */
export async function generateTextByUsage(
  usageId: string,
  values: Record<string, string>,
  overrides?: Partial<UsageConfig>,
  onRetry?: (p: GenerateTextProgress) => void,
  explicitApiKey?: string | string[],
  signal?: AbortSignal, // t/2510: caller cancellation (client disconnect) → provider fetch
  noFallback?: boolean, // t/3819: only the asked model, never another company's
): Promise<GenerateResult> {
  const repoRoot = getProjectRoot();
  const config = getUsage(usageId, repoRoot);
  const merged = overrides ? { ...config, ...overrides } : config;

  const prompt = merged.messageTemplate
    ? renderTemplate(merged.messageTemplate, values)
    : merged.message ?? values.prompt ?? '';

  getGlobalRecorder()?.record({
    type: 'ai.call_by_usage', component: 'ai-backends', level: 'info',
    message: `generateTextByUsage: ${usageId}`,
    data: { usageId, model: merged.model, hasOverrides: !!overrides, valueKeys: Object.keys(values) },
  });

  // t/3245: AI Call Log capture (TS side of t/3242's PS hook). Logs ONE record per call with the final
  // status + total retry count — PS logs per-attempt, a documented granularity divergence (t/3245 PR).
  // Flag off → the onRetry wrap and the write are both skipped (zero overhead). Scenario defaults to
  // usageId, mirroring the PS -Scenario default.
  if (!isAICallLogEnabled()) {
    return generateText(prompt, merged.model, onRetry, merged.timeoutMs, explicitApiKey, { temperature: merged.temperature, signal, noFallback, ...explicitMaxTokens(overrides) });
  }
  // t/4088: per-chain-link logging via onChainLinkComplete — model/backend/keySource captured per link.
  // countingOnRetry replaced: retry count is now tracked inside generateText per link (t/4088).
  return generateText(prompt, merged.model, onRetry, merged.timeoutMs, explicitApiKey, {
    temperature: merged.temperature,
    signal, noFallback, ...explicitMaxTokens(overrides),
    onChainLinkComplete: ({ model, backend, keySource, retryCount, status }) => {
      writeAICallLogEntry({ scenario: usageId, promptId: usageId, promptStart: prompt, model, backend, keySource, retryCount, status });
    },
  });
}

/**
 * UsageID wrapper for search — resolves config from the registry, then
 * delegates to generateTextWithSearch(). The execution path (Gemini grounding
 * or Tavily augmentation) is unchanged; the registry provides observability
 * and centralized parameter defaults.
 */
export async function generateTextWithSearchByUsage(
  usageId: string,
  values: Record<string, string>,
  overrides?: Partial<UsageConfig>,
  explicitApiKey?: string | string[],
  searchQuery?: string,
): Promise<SearchResult> {
  const repoRoot = getProjectRoot();
  const config = getUsage(usageId, repoRoot);
  const merged = overrides ? { ...config, ...overrides } : config;

  const prompt = merged.messageTemplate
    ? renderTemplate(merged.messageTemplate, values)
    : merged.message ?? values.prompt ?? '';

  getGlobalRecorder()?.record({
    type: 'ai.call_by_usage', component: 'ai-backends', level: 'info',
    message: `generateTextWithSearchByUsage: ${usageId}`,
    data: { usageId, model: merged.model, hasOverrides: !!overrides, valueKeys: Object.keys(values) },
  });

  // t/3245: AI Call Log capture. generateTextWithSearch exposes no retry callback → RetryCount 0. Same
  // .then(onFulfilled, onRejected) settle-side-effect pattern as generateTextByUsage (no double-record).
  // t/4088: derive model/backend/keySource up-front; generateTextWithSearch doesn't expose chain links.
  if (!isAICallLogEnabled()) {
    return generateTextWithSearch(prompt, merged.model, explicitApiKey, searchQuery);
  }
  const searchModel = merged.model ?? DEFAULT_MODEL;
  const searchBackend = resolveBackend(searchModel, getModelRegistry());
  const normalizedSearchKeys = normalizeExplicitKeys(explicitApiKey);
  const searchKeySource = normalizedSearchKeys !== undefined
    ? classifyKeySource(normalizedSearchKeys[0] ?? '', searchBackend)
    : await getApiKeySource(searchBackend);
  const logCtx = { scenario: usageId, promptId: usageId, promptStart: prompt, model: searchModel, backend: searchBackend, keySource: searchKeySource };
  return await generateTextWithSearch(prompt, merged.model, explicitApiKey, searchQuery).then(
    (result) => { writeAICallLogEntry({ ...logCtx, retryCount: 0, status: '200' }); return result; },
    (err: unknown) => { writeAICallLogEntry({ ...logCtx, retryCount: 0, status: deriveCallLogStatus(err) }); throw err; },
  );
}

// t/2239: the embeddings section lives in aiBackends.embeddings.ts (the file was at the 1500-line cap); re-exported here unchanged,
// so every importer (and every vi.mock of this module) keeps working.
export { prewarmEmbeddingsCache, getEmbeddingsCacheStatus, getEmbeddingsSource, getEmbeddingsResolution, _resetEmbeddingsCacheForTest, _setPythonAvailableForTest, _resetPythonAvailableForTest, EMBEDDINGS_REQUEST_TIMEOUT_MS, EMBEDDING_COMPUTE_CHUNK, resolveEmbeddingsChunked, logWorkerPoolShedIfApplicable, computeEmbeddings, computeQueryEmbedding, updateNodeEmbeddings } from './aiBackends.embeddings.js';
import { PYTHON } from './aiBackends.embeddings.js';

// ── NLI classification ──

const NLI_TIMEOUT_MS = 30_000;
const NLI_LABELS = ['entailment', 'neutral', 'contradiction'] as const;
type NliLabel = (typeof NLI_LABELS)[number];

/** The four fields the Python `nli-classify` path merges into each input item (see scripts/embed_taxonomy.py cmd_nli_classify). */
interface NliFields {
  nli_label: NliLabel;
  nli_entailment: number;
  nli_neutral: number;
  nli_contradiction: number;
}

/**
 * Primary path: classify pairs via the local Python sentence-transformers
 * cross-encoder. Resolves with the merged items (input fields + 4 NLI fields)
 * or rejects on subprocess/parse failure so the caller can fall back.
 */
function classifyNliViaPython(pairs: { text_a: string; text_b: string }[]): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const child = execFile(PYTHON, [EMBED_SCRIPT, 'nli-classify'], { timeout: NLI_TIMEOUT_MS, maxBuffer: 50 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { recordNliSubprocessFailure(err, stderr, pairs.length); reject(err); return; }
      try { resolve(JSON.parse(stdout)); } catch (e) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'ai-backends', level: 'warn',
          message: 'Failed to parse NLI classify output (local Python) — trying API fallback',
          error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack },
          data: { pairCount: pairs.length, stdoutLength: stdout?.length },
        });
        reject(e);
      }
    });
    child.stdin!.write(JSON.stringify(pairs));
    child.stdin!.end();
  });
}

/** Records the warn for a failed local-Python NLI subprocess (a timeout or any other error); the caller then rejects so classifyNli falls back. */
function recordNliSubprocessFailure(err: Error, stderr: string | undefined, pairCount: number): void {
  const isTimeout = !!(err as { killed?: boolean }).killed || /ETIMEDOUT|timed?\s*out/i.test(err.message);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ai-backends', level: 'warn', message: `NLI classify (local Python) failed: ${isTimeout ? 'timeout' : 'subprocess error'} — trying API fallback`,
    error: { name: err.name ?? 'Error', message: err.message, stack: err.stack },
    data: { pairCount, isTimeout, stderr: stderr?.slice(0, 500), backend: 'local-python' },
  });
}

/** Clamp/normalize an LLM-returned score into [0,1]; non-finite → 0. */
function normNliScore(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/**
 * Coerce one parsed LLM result object into the 4 canonical NLI fields.
 * Tolerates a missing/garbled label by deriving it from the argmax score.
 */
function coerceNliFields(raw: Record<string, unknown>): NliFields {
  const nli_entailment = normNliScore(raw.nli_entailment ?? raw.entailment);
  const nli_neutral = normNliScore(raw.nli_neutral ?? raw.neutral);
  const nli_contradiction = normNliScore(raw.nli_contradiction ?? raw.contradiction);
  const rawLabel = String(raw.nli_label ?? raw.label ?? '').toLowerCase().trim();
  let nli_label: NliLabel;
  if ((NLI_LABELS as readonly string[]).includes(rawLabel)) {
    nli_label = rawLabel as NliLabel;
  } else {
    const scores: [NliLabel, number][] = [
      ['entailment', nli_entailment], ['neutral', nli_neutral], ['contradiction', nli_contradiction],
    ];
    nli_label = scores.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  }
  return { nli_label, nli_entailment, nli_neutral, nli_contradiction };
}

/**
 * Fallback path: classify pairs via a hosted LLM (UsageID
 * `server.nli-classify-fallback`). Used when the local Python encoder is
 * unavailable (e.g. the ML venv has been removed from the image — t/1641).
 * BYOK: the caller supplies the API key per-request (ADR-002); no keys baked.
 * Returns each input item passed through plus the 4 NLI fields, matching the
 * Python contract so downstream consumers are unaffected.
 */
async function classifyNliViaApi(
  pairs: { text_a: string; text_b: string }[],
  apiKey?: string | string[],
): Promise<unknown[]> {
  const items = pairs.map((p, index) => ({ index, text_a: p.text_a, text_b: p.text_b }));
  const result = await generateTextByUsage(
    'server.nli-classify-fallback',
    { pairs: JSON.stringify(items) },
    undefined,
    undefined,
    apiKey,
  );

  const parsed = parseJsonRobust(result.text);
  const rows: Record<string, unknown>[] = Array.isArray(parsed)
    ? (parsed as Record<string, unknown>[])
    : Array.isArray((parsed as { results?: unknown })?.results)
      ? ((parsed as { results: Record<string, unknown>[] }).results)
      : [];

  if (rows.length === 0) {
    throw new ActionableError({
      goal: 'Classify NLI pairs via hosted LLM fallback',
      problem: `LLM NLI fallback returned no parseable results (${result.text?.length ?? 0} chars)`,
      location: 'aiBackends.classifyNliViaApi',
      nextSteps: [
        'Verify the server.nli-classify-fallback UsageID prompt requests a JSON array',
        'Check the AI backend is reachable and the supplied key is valid',
      ],
    });
  }

  // Map results back to pairs by declared index; fall back to positional order.
  const byIndex = new Map<number, Record<string, unknown>>();
  rows.forEach((row, i) => {
    const idx = typeof row.index === 'number' ? row.index : i;
    if (!byIndex.has(idx)) byIndex.set(idx, row);
  });

  return pairs.map((p, i) => ({
    ...p,
    ...coerceNliFields(byIndex.get(i) ?? rows[i] ?? {}),
  }));
}

/**
 * Classify NLI (entailment/neutral/contradiction) for each text pair.
 *
 * Primary path is the local Python cross-encoder; when it is unavailable or
 * fails (subprocess error, timeout, or unparseable output) the request falls
 * back to a hosted LLM via UsageID `server.nli-classify-fallback`. The fallback
 * needs a caller-supplied API key (BYOK, ADR-002) — omit it and only the local
 * path is attempted. Output items preserve input fields and add the 4 NLI
 * fields regardless of which path served the request.
 */
export async function classifyNli(
  pairs: { text_a: string; text_b: string }[],
  apiKey?: string | string[],
): Promise<unknown[]> {
  if (pairs.length === 0) return [];

  try {
    return await classifyNliViaPython(pairs);
  } catch (pyErr) {
    try {
      const results = await classifyNliViaApi(pairs, apiKey);
      getGlobalRecorder()?.record({
        type: 'ai.fallback', component: 'ai-backends', level: 'info',
        message: 'NLI classify served by hosted LLM fallback (local Python unavailable)',
        data: { pairCount: pairs.length, backend: 'llm-fallback' },
      });
      return results;
    } catch (apiErr) {
      const isTimeout = !!(pyErr as { killed?: boolean }).killed || /ETIMEDOUT|timed?\s*out/i.test((pyErr as Error).message ?? '');
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'ai-backends', level: 'error',
        message: 'NLI classify failed on both local Python and API fallback',
        error: { name: (apiErr as Error).name ?? 'Error', message: String(apiErr), stack: (apiErr as Error).stack },
        data: {
          pairCount: pairs.length,
          pythonError: String((pyErr as Error).message ?? pyErr).slice(0, 300),
          apiError: String((apiErr as Error).message ?? apiErr).slice(0, 300),
        },
      });
      if (apiErr instanceof ActionableError) throw apiErr;
      const apiErrMsg = apiErr instanceof Error ? apiErr.message : String(apiErr);
      throw new ActionableError({
        goal: 'Classify NLI pairs',
        problem: isTimeout
          ? `Local Python NLI subprocess timed out after ${NLI_TIMEOUT_MS / 1000}s and the API fallback also failed (${pairs.length} pairs)`
          : `Local Python NLI encoder failed and the API fallback also failed: ${apiErrMsg}`,
        location: 'aiBackends.classifyNli',
        nextSteps: [
          'Verify the AI backend is reachable and a valid API key was supplied for the fallback',
          'If the local encoder should be available, verify Python sentence-transformers is installed',
          'Reduce the number of pairs per request',
        ],
        innerError: apiErr,
      });
    }
  }
}

// ── Model discovery (refresh) ──
// Moved to refreshModels.ts (t/4318, to keep this file under its max-lines budget).
export { refreshAIModels, clearRefreshAIModelsCacheForTests } from './refreshModels.js';
