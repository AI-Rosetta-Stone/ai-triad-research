// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1347 (route extraction, t/1295 follow-up): the /api/keys route cluster,
// moved verbatim out of server.ts behind the registration seam. Handlers are
// unchanged; only their relative import paths gained one `../` (this file is one
// directory deeper than server.ts). The keys handlers depend only on module-level
// imports (no server-local state), so ServerCtx is threaded but unused here.
//
// Note: `GET /api/keys/has` ⟷ `GET /api/keys/:backend` is a unifiable collision
// pair (has-before-:backend must hold); both live in this cluster and register in
// source order, so first-match routing is preserved (see routeTable.test.ts).

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, query, limiterKeyIp } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';
import { assertKeyForBackend } from '../../../../lib/ai-client/apiKeyFallback.js';
import * as rateLimiter from '../security/rateLimiter.js';
import { getConfig } from '../runtimeConfig.js';
import { resolveDebateTierModel, getResolvedApiModelId } from '../ai/aiBackends.js';
import {
  hasApiKey, storeApiKey, deleteApiKey, deleteAllApiKeys,
  getStoredApiKeys, addApiKey, removeApiKey, type AIBackend,
} from '../config.js';

// ── Multi-key management (t/835) ──
// Per-backend key lists with masked display. Under the /api/keys prefix, so the
// anon AI-route guard already blocks unauthenticated callers. Keys are never
// returned in full — only a masked suffix.
function maskApiKey(key: string): string {
  const visible = getConfig().server.apiKeyMaskLength; // t/929: runtime-configurable (default 4)
  return key.length <= visible ? '••••' : `••••${key.slice(-visible)}`;
}
function maskedKeyList(keys: string[]): { index: number; masked: string }[] {
  return keys.map((k, index) => ({ index, masked: maskApiKey(k) }));
}

/** Validate one raw key against its provider's auth-gated endpoint.
 *  Shared by POST /api/keys/validate and /api/keys/verify-stored (t/1363) so both
 *  probe identically. Never logs or returns the raw key — only a valid/error
 *  verdict; a provider-unreachable error is a result, not a swallowed failure,
 *  but is still recorded (warn) for network diagnostics. */
// Per-backend key-validation probes: each hits an endpoint that returns 401/403
// on a bad key. For most providers that's the lightweight auth-gated model-list
// endpoint. Gemini is the exception (t/1572): its /v1beta/models list is
// effectively unauthenticated (200 for any key → false-green), so it probes
// generateContent — the real auth surface — with a 1-token body instead.
// Data-driven (not an if/else chain) so it's the single source of truth the
// completeness test checks — every registered backend except the local-only ones
// (ollama/azure, no hosted key to validate) must have a probe here, or Test Keys
// silently regresses to "Unsupported backend". That gap recurred 3× as backends
// were added (t/1458); the keysValidation test now forces this map to stay in
// sync with ai-models.json.
type KeyProbe = (key: string) => Promise<Response>;

// t/3563 (mirrors ElectronMain's t/3556 fix, PR #2302): resolve the Gemini probe model from
// ai-models.json's `debateTiers.basic.gemini` (the registry's designated current cheap/fast Gemini
// model) rather than hardcoding a literal. A hardcoded id caused a false "Invalid API key" the moment
// that model was retired from the provider — a valid key passes auth but the retired model resolves
// non-2xx, indistinguishable from a bad key. Deriving from the registry SSOT makes a future retirement
// a registry edit, not a second hand-maintained literal. Falls back to a WARN-logged last-known-good
// literal only if the registry is unreadable (fallback-path-logging rule); a retirement landing on that
// literal would reproduce this bug, but that's strictly rarer than "the registry file can't be read".
const GEMINI_PROBE_FALLBACK_MODEL = 'gemini-2.5-flash-lite';

// CodeQL #5919 (js/file-access-to-http): the probe model id is read from ai-models.json and
// interpolated into the URL PATH of a request that carries the user's API key. Constrain it to a
// bare model-name segment so a malformed or tampered registry value (`/`, `?`, `#`, `:`, `%`, `@`)
// cannot redirect the key to a different Google endpoint or path. Exported for unit testing.
export function isSafeGeminiProbeModelId(id: string): boolean {
  return /^gemini-[a-z0-9][a-z0-9.-]{0,63}$/.test(id);
}

function resolveGeminiProbeModel(): string {
  const friendlyId = resolveDebateTierModel('basic', 'gemini');
  if (!friendlyId) {
    log.server.warn(
      { component: 'keys', backend: 'gemini', cause: 'debate-tier-model-unresolved' },
      'Could not resolve debateTiers.basic.gemini from ai-models.json — falling back to a hardcoded probe model id, which can drift the same way t/3556 did',
    );
    return GEMINI_PROBE_FALLBACK_MODEL;
  }
  const apiModelId = getResolvedApiModelId(friendlyId); // friendly id → provider apiModelId
  if (!isSafeGeminiProbeModelId(apiModelId)) {
    log.server.warn(
      { component: 'keys', backend: 'gemini', cause: 'probe-model-id-rejected', friendlyId, apiModelId },
      'Registry gemini probe model id is not a bare gemini-* model name — refusing to put it in the key-probe URL; falling back to the hardcoded probe model id',
    );
    return GEMINI_PROBE_FALLBACK_MODEL;
  }
  return apiModelId;
}

export const KEY_VALIDATION_PROBES: Record<string, KeyProbe> = {
  // t/1572: generateContent, not the list endpoint — list-models returns 200 for
  // any key (public metadata), so it can't distinguish a valid key from garbage.
  // 1-token body keeps the cost effectively zero. t/3563: model is resolved at call
  // time from the registry SSOT (see resolveGeminiProbeModel) so it can't drift to a
  // retired id. t/3747: key in x-goog-api-key header, not the ?key= query string —
  // matches the other seven probes and avoids URL-based credential leakage.
  gemini: key => fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${resolveGeminiProbeModel()}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 1 } }),
    },
  ),
  claude: key => fetch('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } }),
  groq: key => fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${key}` } }),
  openai: key => fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${key}` } }),
  deepseek: key => fetch('https://api.deepseek.com/v1/models', { headers: { Authorization: `Bearer ${key}` } }),
  zai: key => fetch('https://api.z.ai/api/paas/v4/models', { headers: { Authorization: `Bearer ${key}` } }),
  moonshot: key => fetch('https://api.moonshot.ai/v1/models', { headers: { Authorization: `Bearer ${key}` } }),
  xai: key => fetch('https://api.x.ai/v1/models', { headers: { Authorization: `Bearer ${key}` } }),
};

// t/1620 origin, t/1624 promotion: the provider-error decoders (extractProviderReason
// + deriveKeyErrorMessage) now live in ai/providerErrors.ts — a shared module once a
// 2nd call site (aiBackends.refreshAIModels) needed the identical mapping (Shared
// Utility Rule). Import for local use in validateProviderKey below AND re-export so
// keysValidation.test.ts keeps importing them from routes/keys.js unchanged. (A bare
// `export … from` re-export creates NO local binding — validateProviderKey's calls
// would throw ReferenceError, get swallowed by the silent catch, and yield reason:null.)
import { extractProviderReason, deriveKeyErrorMessage } from '../ai/providerErrors.js';
export { extractProviderReason, deriveKeyErrorMessage };

// Exported for unit testing (t/1572): lets the false-green scenario assert the
// full valid/invalid verdict against a mocked fetch without booting the server.
export async function validateProviderKey(backend: string, key: string): Promise<{ valid: boolean; error?: string }> {
  const probe = KEY_VALIDATION_PROBES[backend];
  if (!probe) return { valid: false, error: `Unsupported backend: ${backend}` };
  assertKeyForBackend(key, backend, 'probe'); // t/4105 C5: a direct send that bypasses callProvider, so the foreign-key guard runs here (throws; never a silent 'invalid')
  try {
    const resp = await probe(key);
    if (resp.ok) return { valid: true };

    // Non-200: parse the provider error body for the real reason so Test Keys can
    // distinguish invalid vs restricted vs API-not-enabled vs quota (t/1620). The
    // body carries no key material — the key rides in the URL/headers.
    let reason: string | undefined;
    try {
      reason = extractProviderReason(await resp.json());
    } catch {
      /* body absent or non-JSON — silent by design: the non-200 is still
         recorded below with reason:null, so no diagnostic is lost; fall
         through to a status-only mapping */
    }

    // Record the non-200 verdict (previously invisible — only thrown/network
    // errors were recorded). Key material is never included: backend + HTTP
    // status + provider reason only.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'key-validation', level: 'warn',
      message: 'Key validation probe rejected the key',
      data: { backend, httpStatus: resp.status, reason: reason ?? null },
    });

    return { valid: false, error: deriveKeyErrorMessage(resp.status, reason) };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'key-validation', level: 'warn',
      message: 'Key validation request failed',
      data: { backend },
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { valid: false, error: 'Could not reach provider — check your network' };
  }
}

export function registerKeysRoutes(r: Router, _ctx: ServerCtx): void {
  const { get, post, del } = r;

  get('/api/keys/has', async (req, res) => {
    const backend = (query(req, 'backend') || 'gemini') as AIBackend;
    json(res, await hasApiKey(backend));
  });

  post('/api/keys', async (_req, res, body) => {
    const { key, backend } = body as { key: string; backend?: string };
    const target = (backend || 'gemini') as AIBackend;
    try {
      await storeApiKey(key, target);
      json(res, { ok: true });
    } catch (err) {
      // Never log the key material itself — only the backend it was destined for.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'key-store', level: 'error',
        message: 'Failed to store API key',
        data: { backend: target },
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });

  post('/api/keys/validate', async (req, res, body) => {
    const { key, backend } = (body ?? {}) as { key?: string; backend?: string };
    if (!key || !backend) { error(res, 'key and backend are required', 400); return; }

    const rateCheck = rateLimiter.checkRate(`key-validate:${limiterKeyIp(req)}`, 5, 60_000);
    if (!rateCheck.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ valid: false, error: 'Rate limit exceeded — try again shortly' }));
      return;
    }

    json(res, await validateProviderKey(backend, key));
  });

  // t/914#18: Settings' Test Keys fires one verify-stored per backend (about 7 in a click), so 5 a minute refused the
  // seventh. Each call only checks the caller's own stored keys against their provider, so the cap is for runaway loops.
  const VERIFY_STORED_PER_MINUTE = 30;

  // t/1363: validate the current user's STORED keys for a backend against their
  // providers, returning per-key masked verdicts — the server half of the Settings
  // "Verify" button (client committed in e376c03e, parent t/1349). Raw keys never
  // leave the server: only masked suffixes appear in the response.
  post('/api/keys/verify-stored', async (req, res, body) => {
    const { backend } = (body ?? {}) as { backend?: string };
    if (!backend) { error(res, 'backend is required', 400); return; }

    const rateCheck = rateLimiter.checkRate(`key-verify-stored:${limiterKeyIp(req)}`, VERIFY_STORED_PER_MINUTE, 60_000);
    if (!rateCheck.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Rate limit exceeded — try again shortly' }));
      return;
    }

    try {
      const keys = await getStoredApiKeys(backend as AIBackend);
      const results = await Promise.all(keys.map(async (key, index) => {
        const verdict = await validateProviderKey(backend, key);
        return { index, masked: maskApiKey(key), valid: verdict.valid, ...(verdict.error ? { error: verdict.error } : {}) };
      }));
      json(res, { results });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'key-verify-stored', level: 'error',
        message: 'Stored key verification failed',
        data: { backend },
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });

  // Delete the current user's stored key for one backend / all backends. Mirrors
  // the web bridge contract. Anon-blocked by the /api/keys AI-route guard.
  post('/api/keys/delete', async (_req, res, body) => {
    try {
      const { backend } = body as { backend?: string };
      await deleteApiKey((backend || 'gemini') as AIBackend);
      json(res, { ok: true });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'error',
        message: 'Failed to delete API key',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });

  post('/api/keys/delete-all', async (_req, res) => {
    try {
      await deleteAllApiKeys();
      json(res, { ok: true });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'error',
        message: 'Failed to delete all API keys',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });

  get('/api/keys/:backend', async (req, res) => {
    try {
      const backend = param(req, 'backend', '/api/keys/:backend') as AIBackend;
      json(res, { backend, keys: maskedKeyList(await getStoredApiKeys(backend)) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'error',
        message: 'Failed to list API keys',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });

  post('/api/keys/:backend/add', async (req, res, body) => {
    try {
      const backend = param(req, 'backend', '/api/keys/:backend/add') as AIBackend;
      const { key } = (body ?? {}) as { key?: string };
      if (!key || !key.trim()) { error(res, 'key is required', 400); return; }
      json(res, { backend, keys: maskedKeyList(await addApiKey(key, backend)) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'error',
        message: 'Failed to add API key',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });

  del('/api/keys/:backend/:index', async (req, res) => {
    try {
      const backend = param(req, 'backend', '/api/keys/:backend/:index') as AIBackend;
      const index = parseInt(param(req, 'index', '/api/keys/:backend/:index'), 10);
      if (Number.isNaN(index)) { error(res, 'index must be a number', 400); return; }
      json(res, { backend, keys: maskedKeyList(await removeApiKey(index, backend)) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'error',
        message: 'Failed to remove API key',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, String(err), 500, err);
    }
  });
}
