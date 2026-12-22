// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Web bridge — implements AppAPI via REST and WebSocket calls to the server when run in a browser served by the container. All renderer HTTP calls must route through this bridge — never a bare `fetch()` — except `analyticsEmitter.ts` (sendBeacon telemetry), `flightRecorderInit.ts` (must work when the bridge is broken), `trace.ts` (low-level perf tracing), `dumpToast.ts` (error dump upload), `healthProbe.ts` (bypasses retry/circuit-breaker), and `components/PublicPovView.tsx` (public read-only view; session-recovery would mint an anonymous session, violating the no-session invariant, t/1790, TL t/1787#2).
 * Centralizes timeout, retry, error normalization, and 429/503 handling (t/4763, moved from taxonomy-editor/AGENTS.md).
 */
import { webGlossaryMethods } from './webGlossary';
import { webRoundTitles } from './webRoundTitles';
import { webLeadImagePick } from './webLeadImagePick';
import { guardedReport } from './errorReportGuard';
import type { AppAPI, SourceDocumentResolution, SourceCardAnswer, DebateDelta, UserPreferences, BriefExportJobView, BriefExportRecord, StartInquiryRequest, InquiryStatusResponse, InquiryResultSummary, InquiryResult, RefreshModelsResponse, DebateGlossary } from './types';
import { pullDataUpdatesRest } from './dataUpdatesPull'; import { sessionForUpload, deltaForUpload } from './anonUpload'; // t/725
import { submitAskToCommunityRest } from './communityAskSubmit';
import { createTaxonomyVersions } from './taxonomyVersions';
import { exportInquiryToFileWeb } from './inquiryExportWeb';
import { instrumentBridge } from './instrumentBridge'; import { makeCancellationError } from './cancellation';
import { parseRetryAfterS, rethrowIfRateLimited } from './retryAfter';
import { ActionableError } from '@lib/debate/errors';
import { desktopOnlyError } from './desktopOnly';
import { withTopicRefusal } from './topicRouteRefusal';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { ALL_API_KEY_BACKENDS } from '@lib/ai-client/types';
import type { OpEdSet, OpEdSetSummary } from '../../../../lib/oped/types';
import { encryptKeysForSharing, decryptKeysFromSharing } from '../utils/keyShareCrypto';
import { createEventBus, socketGate } from './eventSocket';
import { resilientFetch, categorizeEndpoint, registerConnectionPoolProvider, type EndpointCategory } from './resilience';
import { nextStepsForStatus } from './httpErrorSteps'; import { computeEmbeddingsChunked } from './embeddingsBatch';
import { runChatStream, chatStreamBus } from './chatStream';
import { checkAnonymousSessionForModelSelection } from './anonymousSessionCheck'; import { withClientBuild } from './clientBuild';
import { absolutePageAddress, pageAddress, pageTopic, wsAddress } from '../lib/siteAddress'; // t/678
import { runOpEdCreate, cancelActiveOpEdRun, opedProgressBus } from './opedStream';
import { readByokKeys, maskByokKey } from './byokKeys'; import { anonMintOutcome, anonSessionUnavailableResponse, type AnonMintOutcome } from './anonSession'; // t/467
import { pickBrowserDocument, extractDocumentText } from './webDocumentUpload'; import { snapshotOrSignIn } from './sourceAccess'; // t/276, t/678
import { onQuotaMilestone } from '../hooks/useQuotaWarning'; import { shareChatRest, unshareChatRest } from './chatShare'; import { pacedAi, noteAiRpmHeaders } from './aiPacer'; // t/4922, t/972
import { fetchAlignedItems } from './alignedItems'; // t/2513
import { stripRestorePoint } from '@lib/debate/restorePoint'; // t/2473
import { printHtmlInHiddenFrame } from './printHtmlInHiddenFrame'; // t/2487
export { getResilienceState, subscribeResilience, resetResilience } from './resilience';
export type { ResilienceStatus, CircuitState, ThrottleState, EndpointCategory } from './resilience';

let _activeDebateId: string | null = null;
export function setActiveDebateId(id: string | null): void { _activeDebateId = id; }

function isMobilePlatform(): boolean {
  return /iPad|iPhone|iPod|Android/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent));
}

function openAppWindow(hash: string): void {
  if (isMobilePlatform()) {
    window.location.hash = hash;
  } else {
    window.open(`${absolutePageAddress('/')}#${hash}`, '_blank');
  }
}

function isDiagnosticsInline(): boolean { return !window.location.hash.includes('debate-window') && window.innerWidth <= 1023; } // t/4642
let diagWindowRef: Window | null = null;
function throwHttpError(status: number, err: ActionableError): never {
  (err as ActionableError & { httpStatus: number }).httpStatus = status;
  throw withTopicRefusal(status, err); // t/2587: a 403 with the topic refusal code becomes its own error
}

/**
 * t/4186: a concurrent GitHub write conflict on commit. Discriminated by body `code`
 * (TL contract, p/772#1), not the bare 409 — other 409s on this path (e.g. save_in_progress)
 * must keep their existing generic handling. Extracted from `post` to keep its complexity
 * within the file's complexity budget. Reads a clone so `post` can still read the body.
 */
async function throwIfWriteConflict(res: Response, path: string): Promise<void> {
  if (res.status !== 409 || path !== '/api/sync/commit') return;
  const data = await res.clone().json().catch(bridgeWarn('Failed to parse 409 response body', {})) as Record<string, unknown>;
  if (data.code !== 'WRITE_CONFLICT') return;
  const err = new ActionableError({
    goal: 'Commit taxonomy changes',
    problem: 'Someone else changed this file. Reload to see their version.',
    location: 'web-bridge.post',
    nextSteps: ['Reload to see the other writer’s change', 'Reapply your edit after reloading'],
  });
  (err as ActionableError & { code: string }).code = 'WRITE_CONFLICT';
  throwHttpError(409, err);
}

// nextStepsForStatus moved to ./httpErrorSteps (leaf module, unit-tested) — t/2366.

// ── Resilient fetch options for callers ──

interface FetchOptions {
  timeoutMs?: number;
  maxRetries?: number;
  idempotent?: boolean;
  critical?: boolean;
  /** Caller abort signal (t/2508) — threaded to the fetch so a deliberate cancel
   *  tears down the request; on abort `post` throws a tagged cancellation error. */
  signal?: AbortSignal;
}

const DEFAULT_READ_TIMEOUT_MS = 30_000;
const DEFAULT_MUTATION_TIMEOUT_MS = 180_000;
const DEBATE_SAVE_TIMEOUT_MS = 300_000;

function defaultMaxRetries(cat: EndpointCategory, method: string, idempotent?: boolean): number {
  if (cat === 'telemetry') return 0;
  if (method === 'GET') return 3;
  // AI mutations get 0 retries: the server already retries 5× per backend + model fallback chain (t/878)
  return idempotent ? 1 : 0;
}

function throwTimeoutError(method: string, path: string, timeoutMs: number): never {
  throw new ActionableError({
    goal: 'Call server API',
    problem: `${method} ${path} timed out after ${Math.round(timeoutMs / 1000)}s`,
    location: `web-bridge.${method.toLowerCase()}`,
    nextSteps: ['The server may be overloaded — try again', 'Check server logs for errors'],
  });
}

// ── Anonymous session recovery ──

let _sessionRecoveryInFlight: Promise<AnonMintOutcome> | null = null;
/** t/1735: when the last guest mint succeeded (performance.now()). A request that STARTED before it and then reads a no_session 401 was answered
 *  without the new cookie: it retries with that cookie and must not mint again, because a second mint replaces the cookie under the retry. */
let _lastMintOkAt = -1;

async function recoverAnonymousSession(): Promise<AnonMintOutcome> {
  if (_sessionRecoveryInFlight) return _sessionRecoveryInFlight;
  _sessionRecoveryInFlight = (async () => {
    try {
      getGlobalRecorder()?.record({
        type: 'auth.session-recovery',
        component: 'web-bridge',
        level: 'info',
        message: 'Attempting anonymous session recovery via POST /api/auth/anonymous',
      });
      // bare fetch: this IS the recovery path that post() calls on 401 — using post() here would loop
      const res = await fetch(pageAddress('/api/auth/anonymous'), withClientBuild({
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
      }));
      const outcome = await anonMintOutcome(res);
      if (outcome === 'ok') _lastMintOkAt = performance.now();
      return outcome;
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'auth.session-recovery',
        component: 'web-bridge',
        level: 'error',
        message: 'Anonymous session recovery failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return 'failed';
    } finally {
      _sessionRecoveryInFlight = null;
    }
  })();
  return _sessionRecoveryInFlight;
}

async function isNoSessionResponse(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  try {
    const data = await res.clone().json() as Record<string, unknown>;
    return data.reason === 'no_session';
  } catch { /* telemetry — silent by design: non-JSON 401 is simply not a no_session response */ }
  return false;
}

// ── Auth state cache ──

let _authAnonymous: boolean | null = null;

// An auth-wall failure can surface two ways: a 401 { reason: 'no_session' }
// (JSON) or an HTTP 200 whose body is the login page (Content-Type: text/html).
// isNoSessionResponse only sees the former; isHtmlLoginPage covers the latter.
function isHtmlLoginPage(res: Response): boolean {
  return (res.headers.get('content-type') ?? '').includes('text/html');
}

export async function fetchWithSessionRecovery(path: string, init: RequestInit, opts: import('./resilience').ResilientFetchOptions): Promise<Response> {
  // t/1735: a first-time guest's page fires its first reads before any session exists. While a mint is running, a new request waits for it instead of
  // going out with the cookie the mint is about to replace (a community deep link read 401, the debate "couldn't be found", fine on reload).
  if (_sessionRecoveryInFlight) await _sessionRecoveryInFlight;
  const startedAt = performance.now();
  let res = await resilientFetch(path, init, opts);
  if (await isNoSessionResponse(res) || isHtmlLoginPage(res)) {
    const recovered = _lastMintOkAt > startedAt ? 'ok' as const : await recoverAnonymousSession();
    if (recovered === 'ok') {
      _authAnonymous = true;
      res = await resilientFetch(path, init, opts);
    } else if (recovered === 'unavailable') res = anonSessionUnavailableResponse(); // t/467: say why, in place of the 401
  }
  return res;
}
const taxonomyVersions /* t/4187: ETag/If-Match version cell, taxonomyVersions.ts; a PUT is never retried */ = createTaxonomyVersions((path, init) => { const m = init.method ?? 'GET', cat = categorizeEndpoint(path, m); return fetchWithSessionRecovery(path, init, { timeoutMs: m === 'GET' ? DEFAULT_READ_TIMEOUT_MS : DEFAULT_MUTATION_TIMEOUT_MS, maxRetries: m === 'GET' ? defaultMaxRetries(cat, 'GET') : 0, critical: true, category: cat }); });

/** Test-only (t/2097): forget what the shared taxonomy read cache holds, so a test starts as a fresh page load. */
export function __resetTaxonomyReadCacheForTests(): void { taxonomyVersions.clearReadCache(); }

async function isAnonymous(): Promise<boolean> {
  if (_authAnonymous !== null) return _authAnonymous;
  try {
    const res = await fetch(pageAddress('/api/auth/me'), withClientBuild({}));
    if (res.ok) {
      const data = await res.json();
      _authAnonymous = !!data.anonymous;
    } else {
      _authAnonymous = true;
    }
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'web-bridge', level: 'warn', message: 'Auth check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    _authAnonymous = true;
  }
  return _authAnonymous;
}

// ── HTTP helpers ──

async function assertGetOk(path: string, res: Response): Promise<void> {
  if (!res.ok) {
    const text = await res.text();
    const retryAfterS = res.status === 429 ? parseRetryAfterS(res.headers.get('retry-after')) : undefined; // t/2906: a per-caller limit says when to ask again
    throwHttpError(res.status, Object.assign(new ActionableError({
      goal: 'Fetch data from server', problem: `GET ${path} failed with HTTP ${res.status}: ${text}`, location: 'web-bridge.get',
      nextSteps: nextStepsForStatus(res.status, text),
    }), retryAfterS === undefined ? {} : { retryAfterS }));
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) {
    throw new ActionableError({
      goal: 'Load data from server', problem: 'Server returned a login page instead of JSON data — authentication may be required', location: `web-bridge.get ${path}`,
      nextSteps: ['Sign in or navigate to /.auth/anonymous to start an anonymous session'],
    });
  }
}

function throwGetTimeoutIfAborted(path: string, timeoutMs: number, err: unknown): void {
  if (err instanceof DOMException && err.name === 'AbortError') throwTimeoutError('GET', path, timeoutMs);
}

async function get<T = unknown>(path: string, opts?: FetchOptions): Promise<T> {
  const cat = categorizeEndpoint(path, 'GET');
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetchWithSessionRecovery(path, {}, {
      timeoutMs,
      maxRetries: opts?.maxRetries ?? defaultMaxRetries(cat, 'GET'),
      critical: opts?.critical ?? true,
      category: cat,
    });
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'web-bridge', level: 'error', message: `GET ${path} network error`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    throwGetTimeoutIfAborted(path, timeoutMs, err);
    throw err;
  }
  await assertGetOk(path, res);
  return res.json();
}

function mutationRequestOptions(cat: EndpointCategory, method: string, opts?: FetchOptions): Parameters<typeof fetchWithSessionRecovery>[2] {
  return { timeoutMs: opts?.timeoutMs ?? DEFAULT_MUTATION_TIMEOUT_MS, maxRetries: opts?.maxRetries ?? defaultMaxRetries(cat, method, opts?.idempotent), critical: opts?.critical ?? (cat !== 'telemetry'), category: cat, signal: opts?.signal };
}

function throwMutationTimeoutIfAborted(method: string, path: string, timeoutMs: number, err: unknown): void {
  if (err instanceof DOMException && err.name === 'AbortError') throwTimeoutError(method, path, timeoutMs);
}

/** t/4898 (Quality, t/4898#3/p/356#166): shared request core for the body-bearing mutation
 *  verbs (`post`/`patch`, and `del` with a body) — one place for retry policy, timeout, and
 *  cancellation/network-error mapping, so `patch` can't drift from `post`'s behavior over time. */
async function mutationRequest(
  method: 'POST' | 'PATCH' | 'DELETE', path: string, body: unknown, opts: FetchOptions | undefined, extraHeaders?: Record<string, string>,
): Promise<Response> {
  const cat = categorizeEndpoint(path, method);
  const reqOpts = mutationRequestOptions(cat, method, opts);
  const { timeoutMs } = reqOpts;
  try {
    return await fetchWithSessionRecovery(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', ...extraHeaders } : extraHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }, reqOpts);
  } catch (err) {
    // Caller-initiated cancel (t/2508: Switch model / Cancel debate) — not a network
    // error and not a timeout. Skip the scary system.error and propagate a distinguishable
    // tagged cancellation so pipeline catches bail quietly (no toast, no retry).
    if (opts?.signal?.aborted) {
      throw makeCancellationError(`${method} ${path} cancelled by caller`);
    }
    getGlobalRecorder()?.record({ type: 'system.error', component: 'web-bridge', level: 'error', message: `${method} ${path} network error`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    throwMutationTimeoutIfAborted(method, path, timeoutMs, err);
    throw err;
  }
}

/** The generic "did it work" check shared by every body-bearing mutation verb: write-conflict
 *  check, non-2xx → ActionableError, a login-page HTML body → a distinguishable auth error.
 *  Throws on a problem, otherwise returns — callers parse the body themselves afterward, so
 *  each verb keeps its own existing response-shape handling (post's unconditional `res.json()`,
 *  put/del's 204-aware variant) exactly as it was before this was extracted. Verb-specific
 *  interceptors (post's 429/400/422) run BEFORE this, since they need to inspect the response
 *  before the generic !res.ok throw. */
async function assertMutationOk(method: string, path: string, res: Response, goal: string): Promise<void> {
  await throwIfWriteConflict(res, path);
  if (!res.ok) {
    const text = await res.text();
    throwHttpError(res.status, new ActionableError({
      goal,
      problem: `${method} ${path} failed with HTTP ${res.status}: ${text}`,
      location: `web-bridge.${method.toLowerCase()}`,
      nextSteps: nextStepsForStatus(res.status, text),
    }));
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) {
    throw new ActionableError({
      goal,
      problem: 'Server returned a login page instead of JSON data — authentication may be required',
      location: `web-bridge.${method.toLowerCase()} ${path}`,
      nextSteps: ['Sign in or navigate to /.auth/anonymous to start an anonymous session'],
    });
  }
}

const rateLimitMessage = (data: Record<string, unknown>): string => typeof data.message === 'string' && data.message ? data.message : data.limitType === 'tokens_per_day' ? 'Daily token limit exceeded. Try again tomorrow or use your own API key.' : `Rate limit exceeded. Retry in ${Math.ceil((data.retryAfterMs as number || 60000) / 1000)}s.`; // t/916: the server's own wording first

/** post's 429 interceptor (t/86, extracted for the complexity budget): rate-limit → ActionableError with limit details. */
async function handleRateLimitResponse(res: Response, budgetWarning: string | null): Promise<void> {
  if (res.status !== 429) return;
  const data = await res.json().catch(bridgeWarn('Failed to parse rate-limit response body', {})) as Record<string, unknown>;
  if (data.limitType === 'tokens_per_day' && !budgetWarning) onQuotaMilestone(100, (data.resetsAt as string | undefined));
  const msg = rateLimitMessage(data);
  const err = new ActionableError({
    goal: 'Call AI backend',
    problem: msg,
    location: 'web-bridge.post',
    nextSteps: data.rate_limit_source === 'per_user_rpm' ? ['Wait for the rate limit to reset'] : ['Wait for the rate limit to reset', 'Use your own API key to avoid shared limits'], // t/916: a per-user 429 is already on its own key
  });
  Object.assign(err, { limitType: String(data.limitType ?? ''), retryAfterS: Math.ceil((data.retryAfterMs as number || 60000) / 1000), rateLimitSource: data.rate_limit_source, limit: data.limit, current: data.current }); // 429 retry_after_s (t/3054) + rate_limit_source/limit/current for anon client-only FR (t/3107)
  throwHttpError(429, err);
}

/** post's 400 interceptor for /api/ai/generate|search: context_too_long / free-tier max_prompt_chars (t/86). */
async function handleGenerateBadRequest(res: Response, path: string): Promise<void> {
  if (res.status !== 400 || (path !== '/api/ai/generate' && path !== '/api/ai/search')) return;
  const data = await res.json().catch(bridgeWarn('Failed to parse 400 response body', {})) as Record<string, unknown>;
  if (data.error === 'context_too_long') {
    const err = new ActionableError({
      goal: 'Generate AI response',
      problem: (data.message as string) || 'Input exceeds the model context window.',
      location: 'web-bridge.post',
      nextSteps: ['Try a shorter prompt or fewer debate rounds', 'Switch to a model with a larger context window in Settings'],
    });
    (err as ActionableError & { errorCode: string }).errorCode = 'context_too_long';
    throwHttpError(400, err);
  }
  if (data.limitType === 'max_prompt_chars') {
    throwHttpError(400, new ActionableError({
      goal: 'Generate AI response',
      problem: `Prompt exceeds the ${(data.limit as number)?.toLocaleString() ?? ''} character limit for the free tier.`,
      location: 'web-bridge.post',
      nextSteps: ['Shorten your prompt or debate topic', 'Use your own API key to remove the limit'],
    }));
  }
}

/** post's 422 interceptor for /api/ai/generate: missing_api_key (t/86). */
async function handleMissingApiKey(res: Response, path: string): Promise<void> {
  if (res.status !== 422 || path !== '/api/ai/generate') return;
  const data = await res.json().catch(bridgeWarn('Failed to parse 422 response body', {})) as Record<string, unknown>;
  if (data.error === 'missing_api_key') {
    throwHttpError(422, new ActionableError({
      goal: 'Generate AI response',
      problem: (data.message as string) || `No API key configured for ${(data.backend as string) || 'the selected backend'}.`,
      location: 'web-bridge.post',
      nextSteps: ['Open Settings → API Keys and add a key for this backend', 'Switch to a backend that has a key configured'],
    }));
  }
}

/** put's 409 interceptor for /api/debates: save_in_progress → errorCode-tagged error the store retries (t/86). */
async function throwIfSaveInProgress(res: Response, path: string): Promise<void> {
  if (res.status !== 409 || path !== '/api/debates') return;
  // t/1284: read a clone, so a 409 that is not save_in_progress still has its body for the generic HTTP error below.
  const data = await res.clone().json().catch(bridgeWarn('Failed to parse 409 response body', {})) as Record<string, unknown>;
  if (data.error === 'save_in_progress') {
    const err = new ActionableError({
      goal: 'Save debate session',
      problem: 'Another save is already in progress for this debate.',
      location: 'web-bridge.put',
      nextSteps: ['The save will be retried automatically'],
    });
    (err as ActionableError & { errorCode: string }).errorCode = 'save_in_progress';
    throwHttpError(409, err);
  }
}

async function post<T = unknown>(path: string, body?: unknown, opts?: FetchOptions, extraHeaders?: Record<string, string>): Promise<T> {
  const res = await mutationRequest('POST', path, body, opts, extraHeaders);
  const budgetWarning = res.headers.get('X-Token-Budget-Warning'); noteAiRpmHeaders(path, res.headers); // t/972
  if (budgetWarning) {
    const milestone = parseInt(budgetWarning, 10);
    if (!isNaN(milestone) && milestone >= 0 && milestone <= 100) {
      onQuotaMilestone(milestone, res.headers.get('X-Token-Budget-Resets') ?? undefined);
    }
  }
  await handleRateLimitResponse(res, budgetWarning);
  await handleGenerateBadRequest(res, path);
  await handleMissingApiKey(res, path);
  await assertMutationOk('POST', path, res, 'Send data to server');
  return res.json();
}

async function assertPutOk(path: string, res: Response): Promise<void> {
  if (!res.ok) {
    const text = await res.text();
    throwHttpError(res.status, new ActionableError({
      goal: 'Update data on server', problem: `PUT ${path} failed with HTTP ${res.status}: ${text}`, location: 'web-bridge.put',
      nextSteps: nextStepsForStatus(res.status, text),
    }));
  }
  const putCt = res.headers.get('content-type') || '';
  if (putCt.includes('text/html')) {
    throw new ActionableError({
      goal: 'Update data on server', problem: 'Server returned a login page instead of JSON data — authentication may be required', location: `web-bridge.put ${path}`,
      nextSteps: ['Sign in or navigate to /.auth/anonymous to start an anonymous session'],
    });
  }
}

function throwPutTimeoutIfAborted(path: string, timeoutMs: number, err: unknown): void {
  if (err instanceof DOMException && err.name === 'AbortError') throwTimeoutError('PUT', path, timeoutMs);
}

function putRequestOptions(cat: EndpointCategory, opts?: FetchOptions): Parameters<typeof fetchWithSessionRecovery>[2] {
  return { timeoutMs: opts?.timeoutMs ?? DEFAULT_MUTATION_TIMEOUT_MS, maxRetries: opts?.maxRetries ?? defaultMaxRetries(cat, 'PUT', opts?.idempotent), critical: opts?.critical ?? true, category: cat };
}

async function put<T = unknown>(path: string, body?: unknown, opts?: FetchOptions): Promise<T> {
  const cat = categorizeEndpoint(path, 'PUT');
  const reqOpts = putRequestOptions(cat, opts);
  const { timeoutMs } = reqOpts;
  let res: Response;
  try {
    res = await fetchWithSessionRecovery(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }, reqOpts);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'web-bridge', level: 'error', message: `PUT ${path} network error`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    throwPutTimeoutIfAborted(path, timeoutMs, err);
    throw err;
  }
  await throwIfSaveInProgress(res, path);
  await assertPutOk(path, res);
  return res.status === 204 ? (undefined as T) : res.json(); // 204 No Content has no body — res.json() would throw (t/2980)
}

/** `body` folded into `opts` (Quality, t/4898 should-fix p/356#168) rather than its own
 *  positional param — a bare `del(path, { timeoutMs })` would otherwise silently send the
 *  options object as the request body. Most DELETEs carry no body; an admin removal takes an
 *  optional `reason` — previously worked around with a bare `fetch()` in useCommunityStore
 *  (Network Resilience rule violation) since this helper had no way to send one. */
async function del<T = unknown>(path: string, opts?: FetchOptions & { body?: unknown }): Promise<T> {
  const res = await mutationRequest('DELETE', path, opts?.body, opts);
  await assertMutationOk('DELETE', path, res, 'Delete data on server');
  return res.status === 204 ? (undefined as T) : res.json(); // 204 No Content has no body (standard for DELETE) — res.json() would throw (t/2980)
}

/** t/4898 (Quality, t/4898#3/p/356#166): PATCH-rename is idempotent, so it uses the same
 *  default retry policy as `post`/`del` — no `maxRetries: 0` override (unlike the
 *  non-idempotent `patchDebateDelta` below, which deliberately disables retries). */
async function patch<T = unknown>(path: string, body?: unknown, opts?: FetchOptions): Promise<T> {
  const res = await mutationRequest('PATCH', path, body, opts);
  await assertMutationOk('PATCH', path, res, 'Update data on server');
  return res.status === 204 ? (undefined as T) : res.json();
}

/**
 * Incremental debate save (web-only). Sends only the changed surfaces as a PATCH.
 *
 * Non-idempotent — `maxRetries: 0` (renderer resilience rule 2: never auto-retry a
 * mutation; surface the error for an explicit, caller-driven fallback instead). The
 * server returns two distinct 409s, discriminated by different body fields:
 *   - `code === 'version_conflict'`  → the stored version moved past `delta.baseVersion`;
 *     the caller must fall back to a full `saveDebateSession` PUT and re-sync.
 *   - `error === 'save_in_progress'` → an in-flight save is holding the debate; the
 *     store coalesces and retries the same delta later (existing behavior).
 * Both are surfaced as an `ActionableError` carrying `errorCode` so the store can branch.
 */
async function patchDebateDelta(delta: DebateDelta): Promise<{ newVersion: number }> {
  const path = `/api/debates/${delta.debateId}`;
  const cat = categorizeEndpoint(path, 'PATCH');
  const timeoutMs = DEBATE_SAVE_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetchWithSessionRecovery(path, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(delta),
    }, {
      timeoutMs,
      maxRetries: 0,
      critical: true,
      category: cat,
    });
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'web-bridge', level: 'error', message: `PATCH ${path} network error`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    throwPatchTimeoutIfAborted(path, timeoutMs, err);
    throw err;
  }
  await throwOnDeltaConflict(res);
  return parseDeltaReply(res, path);
}

function throwPatchTimeoutIfAborted(path: string, timeoutMs: number, err: unknown): void {
  if (err instanceof DOMException && err.name === 'AbortError') throwTimeoutError('PATCH', path, timeoutMs);
}

async function throwOnDeltaConflict(res: Response): Promise<void> {
  if (res.status === 409) {
    // t/1284: read a clone, so a 409 that is neither case still has its body for parseDeltaReply's generic HTTP error.
    const data = await res.clone().json().catch(bridgeWarn('Failed to parse 409 response body', {})) as Record<string, unknown>;
    if (data.code === 'version_conflict') {
      const err = new ActionableError({
        goal: 'Incrementally save debate session', problem: 'The stored debate version has advanced past the delta base version.', location: 'web-bridge.patchDebateDelta',
        nextSteps: ['A full save will be issued to reconcile the divergence'],
      });
      (err as ActionableError & { errorCode: string }).errorCode = 'version_conflict';
      // Carry the server's authoritative currentVersion so the store can stamp a
      // monotonic version on its full-PUT fallback (t/1637).
      if (typeof data.currentVersion === 'number') {
        (err as ActionableError & { currentVersion: number }).currentVersion = data.currentVersion;
      }
      throwHttpError(409, err);
    }
    if (data.error === 'save_in_progress') {
      const err = new ActionableError({
        goal: 'Incrementally save debate session', problem: 'Another save is already in progress for this debate.', location: 'web-bridge.patchDebateDelta',
        nextSteps: ['The save will be retried automatically'],
      });
      (err as ActionableError & { errorCode: string }).errorCode = 'save_in_progress';
      throwHttpError(409, err);
    }
  }
}

async function parseDeltaReply(res: Response, path: string): Promise<{ newVersion: number }> {
  if (!res.ok) {
    const text = await res.text();
    throwHttpError(res.status, new ActionableError({
      goal: 'Incrementally save debate session', problem: `PATCH ${path} failed with HTTP ${res.status}: ${text}`, location: 'web-bridge.patchDebateDelta',
      nextSteps: nextStepsForStatus(res.status, text),
    }));
  }
  const patchCt = res.headers.get('content-type') || '';
  if (patchCt.includes('text/html')) {
    throw new ActionableError({
      goal: 'Incrementally save debate session', problem: 'Server returned a login page instead of JSON data — authentication may be required', location: `web-bridge.patchDebateDelta ${path}`,
      nextSteps: ['Sign in or navigate to /.auth/anonymous to start an anonymous session'],
    });
  }
  const body = await res.json() as { newVersion?: number };
  if (typeof body.newVersion !== 'number') {
    throw new ActionableError({
      goal: 'Incrementally save debate session', problem: 'Server accepted the delta but did not return a numeric newVersion.', location: 'web-bridge.patchDebateDelta',
      nextSteps: ['Retry the save; if it persists, fall back to a full save'],
    });
  }
  return { newVersion: body.newVersion };
}

export { get as bridgeGet, post as bridgePost, put as bridgePut, del as bridgeDel };

function bridgeWarn<T>(message: string, fallback: T) {
  return (err: unknown) => {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'web-bridge',
      level: 'warn',
      message,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return fallback;
  };
}

// ── WebSocket event bus (eventSocket.ts, t/1652) ──

const WS_HANDSHAKE_TIMEOUT_MS = 10_000; // the terminal socket's; the event socket keeps its own in eventSocket.ts

type EventCallback = (data: unknown) => void;
const eventBus = createEventBus({
  // A session exists when the user is signed in, or after the guest mint: GET /api/auth/me through the session-recovery fetch mints one on a no_session 401.
  ensureSession: async () => {
    if (_authAnonymous === false) return true;
    const res = await fetchWithSessionRecovery('/api/auth/me', withClientBuild({}), { timeoutMs: DEFAULT_READ_TIMEOUT_MS, maxRetries: 0, critical: false, category: categorizeEndpoint('/api/auth/me', 'GET') });
    return res.ok;
  },
  remintSession: async () => (await recoverAnonymousSession()) === 'ok',
  open: () => new WebSocket(wsAddress('/ws/events')),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t),
  OPEN: WebSocket.OPEN,
  CONNECTING: WebSocket.CONNECTING,
  pageTopic, // t/2177 S3-1: a message of another topic is dropped
  gate: socketGate, // t/2659: a hidden or idle tab (past 5 min) closes the socket so the replica can scale to zero
});
const addEventListener = eventBus.addEventListener;

// ── Terminal WebSocket ──

let terminalWs: WebSocket | null = null;
const terminalDataCallbacks = new Set<(data: string) => void>();
const terminalExitCallbacks = new Set<() => void>();

registerConnectionPoolProvider(() => ({
  activeWebSockets: [eventBus.socket(), terminalWs].filter(ws => ws?.readyState === WebSocket.OPEN).length,
  connectingWebSockets: [eventBus.socket(), terminalWs].filter(ws => ws?.readyState === WebSocket.CONNECTING).length,
}));

function ensureTerminalSocket(): WebSocket {
  if (terminalWs && terminalWs.readyState === WebSocket.OPEN) return terminalWs;

  terminalWs = new WebSocket(wsAddress('/ws/terminal'));
  const ws = terminalWs;

  const handshakeTimer = setTimeout(() => {
    if (ws.readyState === WebSocket.CONNECTING) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'web-bridge', level: 'warn',
        message: `WebSocket /ws/terminal handshake timed out after ${WS_HANDSHAKE_TIMEOUT_MS / 1000}s`,
      });
      ws.close();
    }
  }, WS_HANDSHAKE_TIMEOUT_MS);

  terminalWs.onopen = () => {
    clearTimeout(handshakeTimer);
  };

  terminalWs.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data) as { type: string; data?: string };
      if (msg.type === 'data' && msg.data) {
        for (const cb of terminalDataCallbacks) cb(msg.data);
      } else if (msg.type === 'exit') {
        for (const cb of terminalExitCallbacks) cb();
      }
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'web-bridge',
        level: 'debug',
        message: 'Failed to parse WebSocket terminal message',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
  };

  terminalWs.onclose = () => {
    clearTimeout(handshakeTimer);
    terminalWs = null;
    for (const cb of terminalExitCallbacks) cb();
  };

  return terminalWs;
}

// ── Diagnostics state (cross-tab via BroadcastChannel) ──

const diagChannel = typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('aitriad-diagnostics')
  : null;

const diagCallbacks = new Set<(state: unknown) => void>();
const diagClosedCallbacks = new Set<() => void>();
const reExtractCallbacks = new Set<(entryId: string) => void>();

// Brief-timeout browser-local event bus (web-only; Electron path uses IPC from ElectronMain).
// Types mirror AppAPI inline shapes in types.ts — NOT imported from useBriefTimeoutEvents.ts
// (that file imports @bridge, which would create a circular dep). (t/2218)
type BriefTimeoutPayload = { debateId: string; speaker: string; attempt: number; maxAttempts: number; currentModel: string };
type BriefExhaustedPayload = { debateId: string; speaker: string; totalAttempts: number; currentModel: string };
const briefTimeoutCbs = new Set<(e: BriefTimeoutPayload) => void>();
const briefExhaustedCbs = new Set<(e: BriefExhaustedPayload) => void>();
export function emitBriefTimeout(e: BriefTimeoutPayload): void { briefTimeoutCbs.forEach(cb => cb(e)); }
export function emitBriefRetriesExhausted(e: BriefExhaustedPayload): void { briefExhaustedCbs.forEach(cb => cb(e)); }

// Receive diagnostics state from the main tab (or from this tab if inline)
const diagChannelHandler = (event: MessageEvent) => {
  const msg = event.data as { type: string; payload?: unknown; entryId?: string };
  if (msg.type === 'diagnostics-state' && msg.payload) {
    for (const cb of diagCallbacks) cb(msg.payload);
  } else if (msg.type === 'diagnostics-closed') {
    for (const cb of diagClosedCallbacks) cb();
  } else if (msg.type === 're-extract-claims' && msg.entryId) {
    for (const cb of reExtractCallbacks) cb(msg.entryId);
  }
};
diagChannel?.addEventListener('message', diagChannelHandler);
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    diagChannel?.close();
    eventBus.socket()?.close();
    terminalWs?.close();
    terminalWs = null;
  });
}

// ── The bridge ──

const glossaryApi = webGlossaryMethods({ get, put, post });
const rawApi: AppAPI = {
  // User preferences
  getPreferences: () => get<UserPreferences | null>('/api/preferences').catch(() => null),
  setPreferences: (prefs: UserPreferences) => put('/api/preferences', prefs, { idempotent: true }).then(() => {}),
  // Taxonomy directories
  getTaxonomyDirs: () => get('/api/taxonomy-dirs'),
  getActiveTaxonomyDir: () => get('/api/taxonomy-dir/active'),
  setTaxonomyDir: (dirName) => put('/api/taxonomy-dir/active', { dirName }).then(() => {}),
  // Taxonomy CRUD
  loadTaxonomyFile: (pov, opts) => taxonomyVersions.load(pov, opts), // t/2020: shared 5-min read cache; { fresh: true } bypasses it
  loadTaxonomyFileForEdit: (pov) => taxonomyVersions.loadForEdit(pov),
  loadTaxonomyFilesForEdit: (povs) => taxonomyVersions.loadManyForEdit(povs),
  saveTaxonomyFile: (pov, data) => taxonomyVersions.save(pov, data),
  loadPolicyRegistry: () => get('/api/policy-registry'),
  // t/4034: recount member_count / source_povs for these ids after a save (lib/policy/registryRecount.ts).
  recountPolicyMembers: (ids) => post('/api/policy-registry/recount', { ids }),
  loadLineageCategories: () => get('/api/lineage-categories'),
  // t/3852: durable delete-audit log; WARN+swallow on failure (never block the delete it records).
  logNodeDeletion: (entry) => post('/api/node-delete-log', entry).then(() => {}).catch((err) =>
    getGlobalRecorder()?.record({ type: 'system.error', component: 'bridge', level: 'warn',
      message: 'logNodeDeletion endpoint unavailable (t/3860) or failed', data: { nodeId: entry.nodeId },
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } })),
  loadLineageInfo: () => get<Record<string, unknown>>('/api/lineage-info'),
  loadEdges: () => get('/api/edges?include=rationale'), // t/2949: load the FULL set (rationale) so a whole-file save can't drop it; server strips by default
  getAlignedItems: (nodeId) => fetchAlignedItems(nodeId, get), // t/2513
  getEdgeDetail: (index) => get(`/api/edges/${index}`),
  updateEdgeStatus: (index, status) => put('/api/edges/status', { index, status }),
  swapEdgeDirection: (index) => put('/api/edges/swap', { index }),
  bulkUpdateEdges: (indices, status) => put('/api/edges/bulk-status', { indices, status }),
  // New-edge persistence (t/1816). Whole-file atomic replace — PUT the resource, mirroring
  // saveTaxonomyFile's PUT convention (idempotent), NOT the by-index status/swap/bulk ops above.
  saveEdges: (data) => put('/api/edges', data).then(() => {}),
  buildNodeSourceIndex: () => get('/api/node-source-index'),
  buildPolicySourceIndex: () => get('/api/policy-source-index'),
  getNodeSources: (nodeId) => get(`/api/node-source-index/${encodeURIComponent(nodeId)}`),
  // t/1423: REST route owned by TaxonomyServer (t/1427). GET, so the resilient reader retries it.
  getDocumentEvidence: (docId, opts) => get(`/api/documents/${encodeURIComponent(docId)}/evidence${opts?.includeRejected ? '?includeRejected=1' : ''}`),
  getCorpusSourceCount: () => get('/api/corpus/source-count'), // t/1217: anonymous-readable

  // Conflict CRUD
  loadConflictFiles: () => get('/api/conflicts'),
  loadConflictClusters: () => get('/api/conflicts/clusters'),
  loadAggregatedCruxes: () => get('/api/cruxes'),
  addCruxEvidence: (cruxId, entry) => post(`/api/cruxes/${encodeURIComponent(cruxId)}/evidence`, entry).then(() => {}),
  removeCruxEvidence: (cruxId, entryIndex) => del(`/api/cruxes/${encodeURIComponent(cruxId)}/evidence/${entryIndex}`).then(() => {}),
  saveConflictFile: (id, data) => put(`/api/conflicts/${encodeURIComponent(id)}`, data).then(() => {}),
  createConflictFile: (id, data) => post(`/api/conflicts/${encodeURIComponent(id)}`, data).then(() => {}),
  deleteConflictFile: (id) => del(`/api/conflicts/${encodeURIComponent(id)}`).then(() => {}),

  // Summaries & Sources
  discoverSources: () => get('/api/sources'),
  loadSummary: (docId) => get(`/api/summaries/${encodeURIComponent(docId)}`).catch(bridgeWarn('loadSummary failed', null)),
  loadSnapshot: (sourceId) => snapshotOrSignIn(get(`/api/snapshots/${encodeURIComponent(sourceId)}`), bridgeWarn('loadSnapshot failed', null)), // t/678: sign-in refusal → prompt
  // t/1513: the hosted server never fetches a user-supplied URL (HLD 2.6 option a): no Ollama server selection on the web build.
  listOllamaModels: async () => ({ models: [], error: 'Choosing an Ollama server is available in the desktop app only.' }),
  getSourceCard: (docId) => get(`/api/source-card/${encodeURIComponent(docId)}`).then(r => r as SourceCardAnswer).catch((err: unknown) => { rethrowIfRateLimited(err); return bridgeWarn('getSourceCard failed', { available: false } as SourceCardAnswer)(err); }), // t/2402, t/2906
  resolveSourceDocument: (docId) => get(`/api/source-documents/${encodeURIComponent(docId)}`).then(r => r as SourceDocumentResolution).catch(bridgeWarn('resolveSourceDocument failed', { available: false, type: null })),

  // Data management
  isDataAvailable: () => get('/api/data/available'),
  getDataRoot: () => get('/api/data/root'),
  getCopyStatus: () => get<{ state: string; dir?: string; copied?: number; total?: number }>('/status').catch(bridgeWarn('getCopyStatus failed', { state: 'unknown' })),
  cloneDataRepo: (targetPath) => post('/api/data/clone', { targetPath }),
  setDataRoot: (newRoot) => post('/api/data/set-root', { newRoot }),
  pickDirectory: () => Promise.resolve({ cancelled: true }),
  // t/1181: the server answers 403 to an anonymous reader (admin-only), so skip the request: no update is on offer.
  checkDataUpdates: async () => ((await isAnonymous()) ? { available: false } : post('/api/data/check-updates')),
  pullDataUpdates: () => pullDataUpdatesRest(), // extracted (ADR-007) — see dataUpdatesPull.ts

  getChangedFiles: () => post<{ path: string; status: string }[]>('/api/data/changed-files').catch(bridgeWarn('getChangedFiles failed', [])),
  // t/4052: read everywhere; review is desktop-only (hosted answers 405), so the web queue disables it.
  loadPovTagProposals: () => get('/api/pov-tag-proposals'),
  reviewPovTagProposal: (nodeId, decision, expectedStatus) => post('/api/pov-tag-proposals/review', { nodeId, decision, expectedStatus }),
  getFileDiff: (filePath) => post<string>('/api/data/file-diff', { filePath }).catch(bridgeWarn('getFileDiff failed', '')),

  // AI models & keys
  loadAIModels: () => get('/api/models'),
  checkAnonymousSession: () => checkAnonymousSessionForModelSelection(() => _authAnonymous, (v) => { _authAnonymous = v; }), // t/4628: see anonymousSessionCheck.ts
  // t/4031: opts travel as the POST body; a plain refresh still sends none. Not retried (a mutation).
  refreshAIModels: (opts) => post<RefreshModelsResponse>('/api/models/refresh', opts),
  validateApiKey: (key, backend) => post('/api/keys/validate', { key, backend }),
  verifyStoredKeys: (backend) => post('/api/keys/verify-stored', { backend }),
  setApiKey: async (key, backend) => {
    const storageKey = backend ? `byok-${backend}` : 'byok-api-key';
    sessionStorage.setItem(storageKey, JSON.stringify([key]));
    if (!(await isAnonymous())) {
      await post('/api/keys', { key, backend });
    }
  },
  addApiKey: async (key, backend) => {
    if (await isAnonymous()) {
      const keys = readByokKeys(backend);
      if (!keys.includes(key)) keys.push(key);
      sessionStorage.setItem(`byok-${backend}`, JSON.stringify(keys));
      return { count: keys.length };
    }
    const res = await post<{ keys: { index: number; masked: string }[] }>(`/api/keys/${backend}/add`, { key });
    return { count: res.keys.length };
  },
  removeApiKey: async (index, backend) => {
    if (await isAnonymous()) {
      const keys = readByokKeys(backend);
      if (index >= 0 && index < keys.length) keys.splice(index, 1);
      sessionStorage.setItem(`byok-${backend}`, JSON.stringify(keys));
      return;
    }
    await del(`/api/keys/${backend}/${index}`);
  },
  getApiKeys: async (backend) => {
    if (await isAnonymous()) {
      return readByokKeys(backend).map((k, i) => ({ index: i, masked: maskByokKey(k) }));
    }
    const res = await get<{ keys: { index: number; masked: string }[] }>(`/api/keys/${backend}`);
    return res.keys;
  },
  deleteApiKey: async (backend) => {
    const storageKey = backend ? `byok-${backend}` : 'byok-api-key';
    sessionStorage.removeItem(storageKey);
    if (!(await isAnonymous())) {
      await post('/api/keys/delete', { backend });
    }
  },
  deleteAllApiKeys: async () => {
    // Must cover every backend or "delete all" silently leaves keys behind (t/1958).
    for (const b of ALL_API_KEY_BACKENDS) {
      sessionStorage.removeItem(`byok-${b}`);
    }
    sessionStorage.removeItem('byok-api-key');
    if (!(await isAnonymous())) {
      await post('/api/keys/delete-all');
    }
  },
  hasApiKey: async (backend) => {
    if (await isAnonymous()) {
      const storageKey = backend ? `byok-${backend}` : 'byok-api-key';
      return !!sessionStorage.getItem(storageKey);
    }
    return get(`/api/keys/has${backend ? `?backend=${backend}` : ''}`);
  },
  getAvailableBackends: async () => {
    // The server computes the authoritative per-backend `reason` (tier_restricted vs
    // no_key) from the caller's resolved tier — including for an anonymous caller
    // (`/api/backends/available` has no auth gate; resolveTier('') → anonymous/free).
    const res = await get<{ backends: { id: string; available: boolean; models?: string[]; reason?: 'tier_restricted' | 'no_key' }[] }>('/api/backends/available')
      .catch(bridgeWarn('getAvailableBackends failed', { backends: [] }));
    if (!(await isAnonymous())) return res.backends;
    // Anonymous (BYOK) keys live in sessionStorage — the server can't see them, so it
    // reports every in-tier backend as `no_key`. Overlay local key presence to flip
    // those to available. Keep `tier_restricted` as-is: the server 403s those even with
    // a key, so the honest unlock is signing in, not entering a key (t/2036, #3).
    return res.backends.map((b) => {
      if (b.reason === 'tier_restricted') return b;
      const hasLocal = !!sessionStorage.getItem(`byok-${b.id}`);
      return hasLocal
        ? { id: b.id, available: true, models: b.models }
        : { id: b.id, available: false, reason: 'no_key' as const };
    });
  },
  getApiKeySummary: async () => {
    return ALL_API_KEY_BACKENDS.map((b) => {
      const keys = readByokKeys(b);
      return {
        backend: b,
        hasKey: keys.length > 0,
        maskedKey: keys.length > 0 ? maskByokKey(keys[0]) : null,
      };
    });
  },
  exportKeysForSharing: async (passphrase) => {
    const keys: Record<string, string> = {};
    for (const b of ALL_API_KEY_BACKENDS) {
      const stored = sessionStorage.getItem(`byok-${b}`);
      if (stored) keys[b] = stored;
    }
    const byok = sessionStorage.getItem('byok-api-key');
    if (byok && Object.keys(keys).length === 0) keys['default'] = byok;
    if (Object.keys(keys).length === 0) throw new Error('No API keys to export — save at least one key first');
    const encrypted = await encryptKeysForSharing(keys, passphrase);
    const payloadStr = JSON.stringify(encrypted);
    const { default: QRCode } = await import('qrcode');
    const dataUrl = await QRCode.toDataURL(payloadStr, { errorCorrectionLevel: 'M', width: 400 });
    return { dataUrl, payloadText: payloadStr };
  },
  importKeysFromSharing: async (payload, passphrase) => {
    const keys = await decryptKeysFromSharing(payload as { v: 1; salt: string; iv: string; data: string; tag: string }, passphrase);
    const imported: string[] = [];
    for (const [backend, key] of Object.entries(keys)) {
      await post('/api/keys', { key, backend });
      imported.push(backend);
    }
    return imported;
  },

  // AI generation
  generateText: (prompt, model, timeout, temperature, opts) => {
    const requestId = opts?.requestId ?? crypto.randomUUID();
    const body: Record<string, unknown> = { prompt, model, timeout, temperature };
    // t/1906: the per-call output cap rides to the server (which validates and clamps it) so the hosted site gets the same synthesis budget, stopReason and retry as desktop.
    if (opts?.maxTokens !== undefined) body.maxTokens = opts.maxTokens;
    const byokKey = sessionStorage.getItem('byok-api-key');
    if (byokKey) body.apiKey = byokKey;
    if (_activeDebateId) body.debateId = _activeDebateId;
    getGlobalRecorder()?.record({
      type: 'ai.request',
      component: 'web-bridge',
      level: 'info',
      message: `AI generate request: ${model ?? 'default'}`,
      data: { requestId, ..._activeDebateId ? { debateId: _activeDebateId } : {} },
    });
    // Thread the abort signal (t/2508) into the fetch so cancel physically tears down
    // the request; the server also aborts the provider call on client disconnect (t/2510).
    return pacedAi(isAnonymous, () => post('/api/ai/generate', body, { signal: opts?.signal }, { 'x-request-id': requestId }), opts?.signal); // t/972: an anonymous run is paced under the per-user RPM
  },
  generateTextWithSearch: (prompt, model) => {
    const requestId = crypto.randomUUID();
    const body: Record<string, unknown> = { prompt, model, search: true };
    const byokKey = sessionStorage.getItem('byok-api-key');
    if (byokKey) body.apiKey = byokKey;
    if (_activeDebateId) body.debateId = _activeDebateId;
    getGlobalRecorder()?.record({
      type: 'ai.request',
      component: 'web-bridge',
      level: 'info',
      message: `AI generate+search request: ${model ?? 'default'}`,
      data: { requestId, ..._activeDebateId ? { debateId: _activeDebateId } : {} },
    });
    return pacedAi(isAnonymous, () => post('/api/ai/generate', body, undefined, { 'x-request-id': requestId })); // t/972
  },
  // Chat streaming (SSE): transport in ./chatStream (t/2462), shape-identical to the Electron preload.
  startChatStream: (systemInstruction, messages, model, temperature, urlContext, context) =>
    runChatStream(fetchWithSessionRecovery, { systemInstruction, messages, model, temperature, urlContext, chatSessionId: context?.chatSessionId, linkedDebateId: context?.linkedDebateId }),
  onChatStreamChunk: (cb) => chatStreamBus.onChunk(cb),
  onChatStreamDone: (cb) => chatStreamBus.onDone(cb),
  onChatStreamError: (cb) => chatStreamBus.onError(cb),
  onChatStreamUrlMetadata: (cb) => chatStreamBus.onUrlMetadata(cb),
  onChatStreamGenerationContext: (cb) => chatStreamBus.onGenerationContext(cb),
  setDebateTemperature: (temp) => post('/api/ai/temperature', { temp }).then(() => {}),

  // Proxy tier & usage
  getProxyTier: () => get('/api/proxy/tier'),
  getProxyUsage: () => get('/api/proxy/usage'),

  // Embeddings & NLI
  computeEmbeddings: (texts, ids) => computeEmbeddingsChunked(post, texts, ids), // ≤EMBEDDINGS_MAX_BATCH sequential chunks so an oversized batch can't blow the 50s server timeout (t/3072)
  updateNodeEmbeddings: (nodes) => post('/api/embeddings/update-nodes', { nodes }).then(() => ({ staleNodeIds: [] as string[] })), // Web: server embed backend has no GPU-OOM mode → nothing stale → always [] (t/2060).
  computeQueryEmbedding: (text) => post('/api/embeddings/query', { text }),
  chatSyntheticStatements: (payload) => post('/api/taxonomy/chat-synthetic-statements', payload), // t/348 (#5124): EXACT path
  fetchRelevantNodes: (payload) => post('/api/taxonomy/relevant-nodes', payload), // t/3258 (T3): EXACT path — anon free-tier gate is exact-match (TL t/3284#2)
  fetchClaimAttribution: (payload) => post('/api/argument-network/attribution', payload), // t/3316 (t/3297 client half): server-side per-claim attribution
  nliClassify: (pairs) => post('/api/nli/classify', { pairs }),

  // Source evidence
  loadSourceEvidenceIndex: () => get<Record<string, unknown> | null>('/api/source-evidence-index').catch(bridgeWarn('loadSourceEvidenceIndex failed', null)),
  loadDocTitles: () => get<Record<string, string> | null>('/api/doc-titles').catch(bridgeWarn('loadDocTitles failed', null)),
  loadGreatestHits: () => get<{ node_ids: string[] } | null>('/api/greatest-hits').catch(bridgeWarn('loadGreatestHits failed', null)),
  getSourceEvidence: (nodeIds, pov) => post('/api/source-evidence', { nodeIds, pov }),
  runEvidenceQbaf: (claimText, claimId, model) => post<{ computed_strength: number; qbaf_iterations: number; evidence_items: Array<{ id: string; source_doc_id: string; text: string; relation: 'support' | 'contradict'; similarity: number }>; claim_id: string } | null>('/api/evidence-qbaf', { claimText, claimId, model }).catch(bridgeWarn('runEvidenceQbaf failed', null)),

  // Debate sessions
  getDebateQuotaStatus: () => get('/api/debates/quota-status'),
  listDebateSessions: () => get('/api/debates'),
  listDebateSessionsMeta: () => get('/api/debates/list'),
  loadDebateSession: (id) => get(`/api/debates/${encodeURIComponent(id)}`),
  saveDebateSession: async (session, _caller) => { await put('/api/debates', await sessionForUpload(session), { timeoutMs: DEBATE_SAVE_TIMEOUT_MS }); }, // t/725: an anonymous save drops what the server drops
  saveDebateDelta: async (delta) => patchDebateDelta(await deltaForUpload(delta)),
  deleteDebateSession: (id) => del(`/api/debates/${encodeURIComponent(id)}`).then(() => {}),
  getDebateLeadImage: async (id, source) => {
    // t/2249: the same-origin read of the stored copy (TaxonomyServer's route); 404 = the debate has no lead image.
    // t/2177 ruling (TL p/10#1333): this literal is the +1 in siteAddress.baseline.json for #7492; S2 converts it and brings the count back down.
    // t/2244: a published community debate reads the community route (the own-debate route answers 404 for it).
    const res = await resilientFetch(`/api/${source === 'community' ? 'community/debates' : 'debates'}/${encodeURIComponent(id)}/lead-image`, {}, { timeoutMs: 15_000, maxRetries: 1, critical: false, category: 'read' as EndpointCategory });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Lead image read failed: ${res.status}`);
    const blob = await res.blob();
    const dataUri = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error('Lead image could not be read'));
      reader.readAsDataURL(blob);
    });
    return { image: dataUri };
  },
  pickDebateLeadImage: webLeadImagePick(post), // t/2687: the hosted route (t/2380); webLeadImagePick.ts
  runDebateRoundTitles: webRoundTitles(post), // t/2294: the hosted route (t/2293); webRoundTitles.ts
  loadDebateComments: (id) => get(`/api/debates/${encodeURIComponent(id)}/comments`),
  saveDebateComments: (id, data) => put(`/api/debates/${encodeURIComponent(id)}/comments`, data).then(() => {}),
  // t/1623: the glossary methods live in webGlossary.ts (this file is at its max-lines ceiling); named here so the AppAPI completeness guard sees them.
  loadDebateGlossary: (id, opts) => glossaryApi.loadDebateGlossary(id, opts),
  saveDebateGlossary: (id, glossary, baseVersion, opts) => glossaryApi.saveDebateGlossary(id, glossary, baseVersion, opts),
  draftGlossaryTerm: (req) => glossaryApi.draftGlossaryTerm(req),
  findSimilarEntities: (term) => glossaryApi.findSimilarEntities(term),
  searchLinkTargets: (req) => glossaryApi.searchLinkTargets(req),
  getGlossaryLinkCapabilities: () => glossaryApi.getGlossaryLinkCapabilities(),
  // Inquiry (t/3582) — client of routes/inquiry.ts (t/3581); idempotency key rides a header, never the body.
  startInquiry: (request: StartInquiryRequest, idempotencyKey?: string) => post<{ jobId: string }>('/api/inquiry', request, undefined, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined),
  getInquiry: (jobId: string) => get<InquiryStatusResponse>(`/api/inquiry/${encodeURIComponent(jobId)}`),
  listInquiries: () => get<InquiryResultSummary[]>('/api/inquiry').catch(async (err: unknown) => { if ((err as { httpStatus?: number }).httpStatus === 401 && await isAnonymous()) return []; throw err; }), // t/719: the route answers an anonymous visitor 401; they have no questions. The server decides, since isAnonymous() is also true after a failed auth check (Quality p/57#103)
  exportInquiryToFile: (result: InquiryResult, title: string, format: 'json' | 'markdown' | 'pdf') => exportInquiryToFileWeb(result, title, format),
  shareInquiry: (jobId) => post<{ shareId: string; url: string }>(`/api/inquiry/${encodeURIComponent(jobId)}/share`, {}),
  unshareInquiry: (jobId) => del<{ ok: boolean }>(`/api/inquiry/${encodeURIComponent(jobId)}/share`),
  loadCommunityInquiry: (id) => get<InquiryResult>(`/api/community/inquiries/${encodeURIComponent(id)}`),
  // t/4898/t/4897: AppAPI types these `Promise<void>` (Quality, t/4898#3/p/356#166) — the web
  // route's response body (`{jobId, title}` / `{jobId, deleted: true}`) is web-only; typing it
  // through would let a caller come to depend on a field Electron never returns. A still-running
  // delete surfaces as a plain HTTP 409 (via `del`'s normal error path) — InquiryTab maps that
  // status to a friendlier message rather than this bridge method special-casing it.
  renameInquiry: (jobId, title) => patch<{ jobId: string; title: string }>(`/api/inquiry/${encodeURIComponent(jobId)}`, { title }).then(() => {}),
  deleteInquiry: (jobId) => del<{ jobId: string; deleted: boolean }>(`/api/inquiry/${encodeURIComponent(jobId)}`).then(() => {}),
  renameCommunityItem: (type, id, title, reason) => patch<{ ok: boolean }>(`/api/community/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, { title, reason }).then(() => {}),

  // Brief Export (t/2805, T7) — client of the T6 REST API (server: routes/briefExports.ts).
  createBriefExport: (debateId, body) => post<{ jobId: string }>(`/api/debates/${encodeURIComponent(debateId)}/exports`, body),
  getBriefExportJob: (jobId) => get<BriefExportJobView>(`/api/export-jobs/${encodeURIComponent(jobId)}`),
  listBriefExports: (debateId) => get<BriefExportRecord[]>(`/api/debates/${encodeURIComponent(debateId)}/exports`),
  downloadBriefArtifact: async (exportId, name) => {
    // Binary-capable read (pptx is bytes; json artifacts also come back as a Blob) — mirrors
    // downloadCaseAttachment. The route validates the artifact name; we encode defensively.
    const res = await resilientFetch(
      `/api/exports/${encodeURIComponent(exportId)}/artifacts/${encodeURIComponent(name)}`,
      {}, { timeoutMs: 30_000, maxRetries: 1, critical: true, category: 'read' as EndpointCategory },
    );
    if (!res.ok) throw new Error(`Artifact download failed: ${res.status}`);
    return res.blob();
  },
  deleteBriefExport: (exportId) => del(`/api/exports/${encodeURIComponent(exportId)}`).then(() => {}),
  printBriefToPdf: async (html) => {
    const win = window.open('about:blank', '_blank');
    if (!win) throw new ActionableError({ goal: 'Print brief to PDF', problem: 'Pop-up was blocked.', location: 'web-bridge · printBriefToPdf', nextSteps: ['Allow pop-ups for this site and try again.'] });
    win.document.open(); win.document.write(html); win.document.close(); win.focus(); win.print(); return { cancelled: false };
  },

  uploadBriefTemplate: async (file) => { const r = await fetchWithSessionRecovery('/api/templates', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': file.name }, body: await file.arrayBuffer() }, { timeoutMs: 30_000, maxRetries: 1, critical: true, category: 'mutation' as EndpointCategory }); if (!r.ok) { const m = await r.text().catch(() => String(r.status)); throw new Error(`Template upload failed: ${m}`); } return r.json(); },
  listBriefTemplates: () => get('/api/templates'),
  deleteBriefTemplate: (templateId) => del(`/api/templates/${encodeURIComponent(templateId)}`).then(() => {}),

  // Op-Ed Studio (t/2576) — real routes against t/2573's server API (on main). The
  // personal-library path is /api/oped-sets (t/2599 live-smoke found the bridge had
  // assumed /api/opeds). Rename persists topic-only via PUT /api/oped-sets/:id (t/2594).
  listOpEdSets: () => get<OpEdSetSummary[]>('/api/oped-sets'),
  loadOpEdSet: (id) => get<OpEdSet>(`/api/oped-sets/${encodeURIComponent(id)}`),
  saveOpEdSet: (set) => put(`/api/oped-sets/${encodeURIComponent(set.set_id)}`, set).then(() => {}),
  deleteOpEdSet: (id) => del(`/api/oped-sets/${encodeURIComponent(id)}`).then(() => {}),
  // Web op-ed create (t/2614) — POST /api/oped-sets opens an SSE run driven by the shared
  // lib/oped core server-side (t/2610). Topic-only on web (the URL toggle is hidden). The
  // SSE parse/dispatch + run-status recovery live in opedStream.ts (leaf, like chatStream).
  createOpEdSet: (payload) => runOpEdCreate(fetchWithSessionRecovery, payload),
  cancelOpEdSet: () => cancelActiveOpEdRun(), // aborts the in-flight POST → server cancels voices
  onOpEdProgress: (cb) => opedProgressBus.onProgress(cb),
  shareOpEdSet: (id) => post<{ shareId: string; url: string }>(`/api/oped-sets/${encodeURIComponent(id)}/share`, {}), // t/2728: publish/revoke a public share link (routes/oped.ts)
  unshareOpEdSet: (id) => del<{ ok: boolean }>(`/api/oped-sets/${encodeURIComponent(id)}/share`),
  shareCommunityOpEd: (id) => post<{ shareId: string; url: string }>(`/api/community/opeds/${encodeURIComponent(id)}/share`, {}), // t/3315: public link for a community op-ed
  exportDebateToFile: async (session, format = 'json', exportOptions) => {
    const { debateToText, debateToMarkdown, debateToHtml, debateToPackage, debateExportFilename } = await import('@lib/debate/debateExport');
    const debate = session as Parameters<typeof debateToText>[0] & { diagnostics?: unknown };
    let content: string;
    let mimeType: string;
    let ext: string;
    // t/2778: the brief-bearing formats read the debate with the topic's camps, which the asking component passes (DebateTab: useTopic()).
    const briefOptions = () => {
      const camps = exportOptions?.camps;
      if (!camps) {
        throw new ActionableError({
          goal: `Export the debate as ${format}`,
          problem: 'The export options carry no topic camps, so the synthesis brief cannot be built for the debate\'s topic',
          location: 'src/renderer/bridge/web-bridge.ts exportDebateToFile',
          nextSteps: ['Pass the camps of the topic the debate is read under (useTopic()) in the export options, as DebateTab does'],
        });
      }
      return { ...exportOptions, camps };
    };

    switch (format) {
      case 'markdown':
        content = debateToMarkdown(debate, briefOptions());
        mimeType = 'text/markdown';
        ext = 'md';
        break;
      case 'text':
        content = debateToText(debate, briefOptions());
        mimeType = 'text/plain';
        ext = 'txt';
        break;
      case 'pdf': {
        // Open styled HTML in a new tab and trigger browser print dialog
        const html = debateToHtml(debate, briefOptions());
        const printWindow = window.open('', '_blank');
        if (printWindow) {
          printWindow.document.write(html);
          printWindow.document.close();
          printWindow.addEventListener('load', () => printWindow.print());
        }
        return { cancelled: false, filePath: debateExportFilename(debate.title, 'pdf') };
      }
      case 'package': {
        // ZIP package — no PDF generator in browser, so HTML fallback is included
        const zipBytes = await debateToPackage(debate, briefOptions());
        const filename = debateExportFilename(debate.title, 'zip');
        const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
        return { cancelled: false, filePath: filename };
      }
      default:
        content = JSON.stringify(stripRestorePoint(debate), null, 2); // t/2473: the restore point carries deleted text and never leaves in an export
        mimeType = 'application/json';
        ext = 'json';
        break;
    }

    const filename = debateExportFilename(debate.title, ext);
    const blob = new Blob([content], { type: mimeType });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
    return { cancelled: false, filePath: filename };
  },

  // News Report
  generateNewsReport: (debateId) => post(`/api/debates/${encodeURIComponent(debateId)}/news-report`, {}),

  // Chat sessions
  listChatSessions: () => get('/api/chats'),
  loadChatSession: (id) => get(`/api/chats/${encodeURIComponent(id)}`),
  saveChatSession: (session) => put('/api/chats', session).then(() => {}),
  deleteChatSession: (id) => del(`/api/chats/${encodeURIComponent(id)}`).then(() => {}),
  shareChat: (chatId, data) => shareChatRest(chatId, data), // t/4922
  unshareChat: (chatId) => unshareChatRest(chatId), // t/4922
  exportChatToFile: async (entries, format, options) => {
    const { chatToMarkdown, chatToText, chatToPrintHtml, chatToJson, chatExportFilename } = await import('@lib/chat/chatExportFormatters');
    const exportOpts = { title: options.title, mode: options.mode, pov: options.pov, baseUrl: options.baseUrl };

    switch (format) {
      case 'pdf': {
        // t/2487: the refs link to this site's taxonomy pages and carry the node's title; a ref the chat saved with no label looks it up in the taxonomy store.
        const { useTaxonomyStore } = await import('../hooks/useTaxonomyStore');
        const { allNodesById } = await import('../hooks/useTaxonomyStore/superseded');
        const byId = allNodesById(useTaxonomyStore.getState());
        // the refs link to this site's address, with the topic prefix (the siteAddress guard: no bare location.origin)
        const html = chatToPrintHtml(entries, { ...exportOpts, baseUrl: options.baseUrl ?? absolutePageAddress('/').replace(/\/$/, ''), nodeTitle: (id: string) => byId.get(id)?.label });
        printHtmlInHiddenFrame(html, options.title);
        return { cancelled: false, filePath: chatExportFilename(options.title, 'pdf') };
      }
      case 'markdown': {
        const content = chatToMarkdown(entries, exportOpts);
        const filename = chatExportFilename(options.title, 'md');
        const blob = new Blob([content], { type: 'text/markdown' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
        return { cancelled: false, filePath: filename };
      }
      case 'text': {
        const content = chatToText(entries, exportOpts);
        const filename = chatExportFilename(options.title, 'txt');
        const blob = new Blob([content], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
        return { cancelled: false, filePath: filename };
      }
      case 'json': {
        const content = chatToJson(entries, exportOpts);
        const filename = chatExportFilename(options.title, 'json');
        const blob = new Blob([content], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
        return { cancelled: false, filePath: filename };
      }
    }
  },

  // Harvest
  harvestCreateConflict: (conflict) => post('/api/harvest/conflict', conflict),
  harvestAddDebateRef: (nodeId, debateId) => post('/api/harvest/debate-ref', { nodeId, debateId }),
  harvestUpdateSteelman: (nodeId, attackerPov, newText) => post('/api/harvest/steelman', { nodeId, attackerPov, newText }),
  harvestAddVerdict: (conflictId, verdict) => post('/api/harvest/verdict', { conflictId, verdict }),
  harvestQueueConcept: (concept) => post('/api/harvest/concept', concept),
  harvestSaveManifest: (manifest) => post('/api/harvest/manifest', manifest),

  // Dictionary
  loadDictionary: () => get('/api/dictionary'),

  // Proposals
  listProposals: () => get('/api/proposals'),
  saveProposal: (filename, data) => put(`/api/proposals/${encodeURIComponent(filename)}`, data),

  // PowerShell prompts
  readPsPrompt: (name, dir = 'ps') => get(`/api/ps-prompts/${encodeURIComponent(name)}?dir=${encodeURIComponent(dir)}`),
  listPsPrompts: () => get('/api/ps-prompts'),

  // Feedback & error reporting
  submitFeedback: (rating, text, category, context) => post('/api/admin/feedback', { rating, text, category: category ?? 'general', context: { ...context, url: location.href, userAgent: navigator.userAgent } }),
  reportError: (err, context) => guardedReport(err, () => post<{ ok: boolean }>('/api/admin/errors', { error: err, context: { ...context, url: location.href, userAgent: navigator.userAgent } })).catch(bridgeWarn('Error report submission failed', { ok: false })),

  // Telemetry
  trackEvent: (type, view, metadata) => { void post('/api/admin/telemetry', { type, view, metadata }).catch(bridgeWarn('Telemetry event failed', undefined)); },

  // Research file access
  readResearchFile: async () => { throw desktopOnlyError('readResearchFile'); }, // t/2602: the server serves no /api/research route; no request is made
  writeResearchFile: async () => { throw desktopOnlyError('writeResearchFile'); },

  // Synthetic corpus
  loadSyntheticCorpus: (pov) => get(`/api/taxonomy/synthetic/${encodeURIComponent(pov)}`).catch(bridgeWarn('loadSyntheticCorpus failed', null)),
  loadSyntheticEmbeddings: () => get<Record<string, { pov: string; vectors: number[][] }> | null>('/api/taxonomy/synthetic-embeddings').catch(bridgeWarn('loadSyntheticEmbeddings failed', null)),
  updateSyntheticEmbeddings: (nodeId, pov, vectors) => post('/api/taxonomy/synthetic-embeddings', { nodeId, pov, vectors }).then(() => {}),

  // Community Library
  listCommunityChats: () => get<unknown[]>('/api/community/chats').catch(bridgeWarn('listCommunityChats failed', [])),
  listCommunityDebates: () => get<unknown[]>('/api/community/debates').catch(bridgeWarn('listCommunityDebates failed', [])),
  submitToCommunity: (type, itemData, note) => post('/api/community/submit', { type, data: itemData, note }),
  copyFromCommunity: (type, communityId) => post('/api/community/copy', { type, communityId }),
  loadCommunityDebateSession: (id) => get(`/api/community/debates/${encodeURIComponent(id)}`),
  loadCommunityOpEd: (id) => get<OpEdSet>(`/api/community/opeds/${encodeURIComponent(id)}`),
  loadCommunityChatSession: (id) => get(`/api/community/chats/${encodeURIComponent(id)}`),
  communitySubmit: (_baseUrl, payload) => post('/api/community/submit', payload), // web mode: same-origin, baseUrl ignored
  submitAskToCommunity: (_baseUrl, result, note) => submitAskToCommunityRest(result, note), // t/4746 — see communityAskSubmit.ts
  // Support cases
  createSupportCase: (payload) => post('/api/support/cases', payload),
  listSupportCases: () => get('/api/support/cases'),
  getSupportCaseDetail: (caseId) => get(`/api/support/cases/${encodeURIComponent(caseId)}`),
  uploadCaseAttachment: async (caseId, file) => {
    const form = new FormData();
    form.append('file', file);
    const res = await resilientFetch(`/api/support/cases/${encodeURIComponent(caseId)}/attachments`, {
      method: 'POST',
      body: form,
    }, { timeoutMs: 60_000, maxRetries: 0, critical: true, category: 'mutation' as EndpointCategory });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error((err as { error?: string }).error ?? `Upload failed: ${res.status}`);
    }
    return res.json() as Promise<{ id: string; filename: string }>;
  },
  downloadCaseAttachment: async (caseId, attachmentId) => {
    const res = await resilientFetch(
      `/api/support/cases/${encodeURIComponent(caseId)}/attachments/${encodeURIComponent(attachmentId)}`,
      {}, { timeoutMs: 30_000, maxRetries: 1, critical: true, category: 'read' as EndpointCategory },
    );
    if (!res.ok) throw new Error(`Download failed: ${res.status}`);
    return res.blob();
  },
  listAdminSupportCases: () => get('/api/admin/support/cases'),
  respondToSupportCase: (caseId, body) => post(`/api/admin/support/cases/${encodeURIComponent(caseId)}/respond`, { body }),
  updateSupportCaseStatus: (caseId, status) => put(`/api/admin/support/cases/${encodeURIComponent(caseId)}/status`, { status }),

  // Organizations
  listOrganizations: (filters) => {
    const params = new URLSearchParams();
    if (filters?.type) params.set('type', filters.type);
    if (filters?.pov) params.set('pov', filters.pov);
    const qs = params.toString();
    return get(`/api/organizations${qs ? `?${qs}` : ''}`);
  },
  getOrganization: (id) => get(`/api/organizations/${encodeURIComponent(id)}`),
  getOrganizationsByPov: (pov) => get(`/api/organizations/by-pov/${encodeURIComponent(pov)}`),
  getOrganizationsByTopic: (topicRef) => get(`/api/organizations/by-topic/${encodeURIComponent(topicRef)}`),
  getOrganizationsByPolicy: (policyId) => get(`/api/organizations/by-policy/${encodeURIComponent(policyId)}`),
  getOrganizationEdges: (orgId) => get(`/api/organizations/${encodeURIComponent(orgId)}/edges`),

  // Entity / ref resolution (t/1775)
  getEntity: (ref) => get(`/api/entity/${encodeURIComponent(ref)}`),

  // Entity list/browser (t/1883). v1 sends search/sort/type/status as query params
  // (URL-encoded, undefined keys omitted); the server currently returns the full list.
  listEntities: (query) => {
    const params = new URLSearchParams();
    if (query?.search) params.set('search', query.search);
    if (query?.sort) params.set('sort', query.sort);
    if (query?.type) params.set('type', query.type);
    if (query?.status) params.set('status', query.status);
    const qs = params.toString();
    return get(`/api/entities${qs ? `?${qs}` : ''}`);
  },

  // Container mentions (t/1901). Container ids carry a `:` prefix (sei:/node:) → URL-encode.
  // Server route t/1902 returns 200 with a null body for an absent container (derived
  // artifact — absence is "no links", not 404), so this resolves null rather than throwing.
  getContainerMentions: (containerId) => get(`/api/container-mentions/${encodeURIComponent(containerId)}`),

  // Calibration
  getCalibrationHistory: () => get<{ current: unknown; history: unknown[] }>('/api/calibration/history').catch(bridgeWarn('getCalibrationHistory failed', { current: null, history: [] })),
  getCalibrationLog: () => get<{ entries: unknown[]; validationReport: unknown }>('/api/calibration/log').catch(bridgeWarn('getCalibrationLog failed', { entries: [], validationReport: null })),

  // Sync
  syncCommit: (message) => post('/api/sync/commit', message ? { message } : undefined),

  // Flight recorder
  dumpFlightRecorder: (ndjson, dumpId) => post('/api/flight-recorder/dump', { ndjson, dumpId }),
  openFile: async () => {}, // No local file access in web mode
  openFlightRecorderViewer: async (dumpPath) => {
    const filename = dumpPath.split('/').pop() ?? dumpPath;
    if (isMobilePlatform()) {
      window.location.href = pageAddress(`/api/flight-recorder/view/${encodeURIComponent(filename)}`);
    } else {
      window.open(pageAddress(`/api/flight-recorder/view/${encodeURIComponent(filename)}`), '_blank');
    }
  },

  // Diagnostics — in web mode, communicate cross-tab via BroadcastChannel
  openDiagnosticsWindow: async () => {
    if (isDiagnosticsInline()) { window.dispatchEvent(new CustomEvent('open-diagnostics-drawer')); return 'inline'; }
    // t/4648: mobile's in-place hash nav has no separate window either — report 'inline' too.
    if (isMobilePlatform()) { window.location.hash = 'diagnostics-window'; return 'inline'; }
    diagWindowRef = window.open(`${absolutePageAddress('/')}#diagnostics-window`, 'aitriad-diagnostics');
    return 'popout';
  },
  setZoomFactor: () => false, // t/163: no page-zoom API on web (see types.ts)
  onZoomCommand: () => () => {},
  focusDiagnosticsWindow: async () => {
    if (isDiagnosticsInline()) return 'inline';
    if (!diagWindowRef || diagWindowRef.closed) return 'not-open';
    diagWindowRef.focus(); return 'focused';
  },
  openPovProgressionWindow: async () => { openAppWindow('pov-progression-window'); },
  closeDiagnosticsWindow: async () => {
    diagChannel?.postMessage({ type: 'diagnostics-closed' });
  },
  sendDiagnosticsState: (state) => {
    // Broadcast to same-window listeners AND cross-tab via BroadcastChannel
    for (const cb of diagCallbacks) cb(state);
    diagChannel?.postMessage({ type: 'diagnostics-state', payload: state });
  },
  // Data file diff popout
  openDiffWindow: async (filePath) => {
    openAppWindow(`diff-window?file=${encodeURIComponent(filePath)}`);
  },
  // Prompt Diff popout
  openPromptDiffWindow: async (debateId, entryId) => {
    openAppWindow(`prompt-diff-window?debateId=${encodeURIComponent(debateId)}&entryId=${encodeURIComponent(entryId)}`);
  },
  // Debate popout — in web mode, open in a new browser tab (mobile: in-page navigation)
  openDebateWindow: async (debateId, source) => {
    openAppWindow(`debate-window?id=${encodeURIComponent(debateId)}${source ? `&source=${encodeURIComponent(source)}` : ''}`);
  },
  closeDebateWindow: async (_debateId: string) => { /* no-op in web mode */ },

  getCliFileArg: async () => null, // No CLI mode in browser

  // Terminal — via WebSocket
  terminalSpawn: async () => { ensureTerminalSocket(); },
  terminalWrite: async (data) => {
    if (terminalWs?.readyState === WebSocket.OPEN) {
      terminalWs.send(JSON.stringify({ type: 'write', data }));
    }
  },
  terminalResize: async (cols, rows) => {
    if (terminalWs?.readyState === WebSocket.OPEN) {
      terminalWs.send(JSON.stringify({ type: 'resize', cols, rows }));
    }
  },
  terminalKill: async () => {
    if (terminalWs?.readyState === WebSocket.OPEN) {
      terminalWs.send(JSON.stringify({ type: 'kill' }));
    }
    terminalWs?.close();
    terminalWs = null;
  },

  // File operations
  fetchUrlContent: (url) => post('/api/fetch-url', { url }),
  // t/276/t/966: a File's bytes go to the server's extractor (webDocumentUpload.ts), never file.text();
  // pickDocumentFromFile is the dropped-File entry (web has no path), pickDocumentFile the dialog.
  pickDocumentFromFile: async (file) => {
    const content = await extractDocumentText(file, {
      send: init => fetchWithSessionRecovery('/api/documents/extract', init, { timeoutMs: 120_000, maxRetries: 0, critical: true, category: categorizeEndpoint('/api/documents/extract', 'POST') }),
    });
    return { cancelled: false, fileName: file.name, content, wordCount: content.trim() ? content.trim().split(/\s+/).length : 0 };
  },
  pickDocumentFile: async () => {
    const file = await pickBrowserDocument();
    if (!file) return { cancelled: true };
    return { cancelled: false, filePath: file.name, content: (await rawApi.pickDocumentFromFile(file)).content };
  },
  documentExtractionAvailable: async () => true, // t/634: the server extracts; only desktop is gated
  clipboardWriteText: async (text) => {
    await navigator.clipboard.writeText(text);
  },

  // Window control — no-ops in browser
  growWindow: async () => {},
  shrinkWindow: async () => {},
  isMaximized: async () => false,
  // t/1746: noopener,noreferrer so a page opened from a metadata URL gets no window.opener. A refusal is a logged WARN, not silent.
  openExternal: async (url) => {
    if (/^https?:\/\//i.test(url)) { window.open(url, '_blank', 'noopener,noreferrer'); return; }
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'web-bridge', level: 'warn',
      message: 'openExternal refused a URL that is not http(s)',
      data: { scheme: url.split(':')[0].slice(0, 20) },
    });
  },

  // Event listeners
  onDiagnosticsStateUpdate: (cb) => {
    diagCallbacks.add(cb);
    return () => { diagCallbacks.delete(cb); };
  },
  onDiagnosticsPopoutClosed: (cb) => {
    diagClosedCallbacks.add(cb);
    return () => { diagClosedCallbacks.delete(cb); };
  },
  openChatWindow: async (chatId, source) => {
    openAppWindow(`chat-window?id=${encodeURIComponent(chatId)}${source ? `&source=${encodeURIComponent(source)}` : ''}`);
  },
  onChatPopoutClosed: () => () => {},
  onChatWindowLoad: () => () => {},
  requestReExtractClaims: (entryId) => {
    diagChannel?.postMessage({ type: 're-extract-claims', entryId });
  },
  onReExtractClaims: (cb) => {
    reExtractCallbacks.add(cb);
    return () => { reExtractCallbacks.delete(cb); };
  },
  onDebateWindowLoad: () => () => {}, // Web mode: debate ID comes via URL hash
  onDebatePopoutClosed: () => () => {},
  onGenerateTextProgress: (cb) => addEventListener('generate-text-progress', cb as EventCallback),
  onReloadTaxonomy: (cb) => addEventListener('reload-taxonomy', cb as EventCallback),
  onFocusNode: (cb) => addEventListener('focus-node', (d) => cb((d as { nodeId: string }).nodeId)),
  onTaxonomyUpdated: (cb) => addEventListener('taxonomy-updated', (d) => cb(d as { user: string; nodeCount: number; povs: string[] })),
  focusNodeInMainWindow: (nodeId) => { void post('/api/focus-node', { nodeId }); },
  onTerminalData: (cb) => {
    terminalDataCallbacks.add(cb);
    return () => { terminalDataCallbacks.delete(cb); };
  },
  onTerminalExit: (cb) => {
    terminalExitCallbacks.add(cb);
    return () => { terminalExitCallbacks.delete(cb); };
  },
  captureScreenshot: () => Promise.resolve({ cancelled: true }),

  // Feature flags
  getFlags: () => get<Record<string, boolean>>('/api/flags').catch(bridgeWarn('getFlags failed', {})),

  // UsageID registry
  getUsageRegistry: () => get<{ usages: Record<string, unknown> }>('/api/admin/usages').then(r => r.usages) as ReturnType<AppAPI['getUsageRegistry']>,

  // Admin Error Dashboard
  getErrorSummary: () => get('/api/admin/errors/summary'),
  listErrors: (opts) => {
    const params = new URLSearchParams();
    for (const key of ['since', 'until', 'userId', 'errorName', 'limit', 'offset'] as const) {
      const value = opts?.[key];
      if (value) params.set(key, String(value));
    }
    const qs = params.toString();
    return get(`/api/admin/errors${qs ? `?${qs}` : ''}`);
  },
  getErrorDetail: (id) => get(`/api/admin/errors/${encodeURIComponent(id)}`),

  // Deep-link URL — web builds use the current origin
  getWebAppUrl: () => Promise.resolve(absolutePageAddress('/')),

  // Admin Review (HTTP to server)
  adminReviewConfigured: () => Promise.resolve(true),
  // t/85: routed through `get`/`post` instead of a bare `fetch()` (Network Resilience rule) —
  // a non-2xx still throws an ActionableError carrying `.httpStatus`, and its message keeps the
  // "HTTP {N}" substring CommunityReviewViewer's 409 check parses.
  adminReviewQueue: async () => {
    const body = await get<{ items?: unknown }>('/api/admin/review/queue');
    return { items: (body.items ?? body) as Awaited<ReturnType<AppAPI['adminReviewQueue']>>['items'] };
  },
  adminReviewStats: () => get('/api/admin/review/stats'),
  adminReviewDetail: (groupId: string) => get(`/api/admin/review/detail/${encodeURIComponent(groupId)}`),
  adminReviewAction: (action: unknown) => post<void>('/api/admin/review/action', action).then(() => {}),
  // t/4898 (Quality, t/4898#3/p/356#166): routed through `del()` instead of a bare `fetch()` —
  // the Network Resilience rule's reason this needed its own workaround (`del` had no body
  // support) is gone now that `del` takes one.
  adminRemoveCommunityItem: (type, id, reason) =>
    del<{ ok: boolean }>(`/api/community/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, { body: { reason } }).then(() => {}),

  // Brief-timeout browser-local subscriptions (t/2218). Electron path goes via IPC in preload.
  onBriefTimeout: (cb) => { briefTimeoutCbs.add(cb); return () => briefTimeoutCbs.delete(cb); },
  onBriefRetriesExhausted: (cb) => { briefExhaustedCbs.add(cb); return () => briefExhaustedCbs.delete(cb); },
};

export const api = instrumentBridge(rawApi);

export function isElectronMode(): boolean {
  return typeof window !== 'undefined' && 'electronAPI' in window;
}
