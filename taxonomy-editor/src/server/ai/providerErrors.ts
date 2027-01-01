// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Shared provider-error decoding (t/1620 origin, promoted to a shared module in
// t/1624 once a 2nd call site — aiBackends.refreshAIModels — needed the same
// mapping; Shared Utility Rule). Two adopters:
//   - routes/keys.ts        (Test Keys probe verdict)
//   - ai/aiBackends.ts      (Gemini model-discovery refresh)
// Keep this pure and dependency-free so both server layers can import it without
// pulling in HTTP/route wiring.

// Google details[].reason is the most specific code (e.g. SERVICE_DISABLED).
// Returns the first non-empty string reason in the array, or undefined.
function firstDetailReason(details: unknown): string | undefined {
  if (!Array.isArray(details)) return undefined;
  for (const d of details) {
    const reason = (d as { reason?: unknown })?.reason;
    if (typeof reason === 'string' && reason) return reason;
  }
  return undefined;
}

// First non-empty string-valued field among `keys`, in order — the Google
// top-level status / OpenAI-compatible code/type fallback.
function firstStringField(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
}

// t/1620: pull the most specific machine-readable reason out of a provider error
// body so a non-200 can be mapped to a real cause instead of a blanket "Invalid
// API key". Handles both dialects the probed providers speak:
//   Google   → { error: { status, message, details: [{ reason }] } }
//   OpenAI-  → { error: { message, type, code } }   (claude/groq/openai/deepseek/zai)
// The body never carries key material (the key rides in the URL/headers), so the
// extracted reason is safe to record. Returns undefined when no reason is present.
export function extractProviderReason(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const err = (body as { error?: unknown }).error;
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { status?: unknown; code?: unknown; type?: unknown; details?: unknown };
  // Google: details[].reason is the most specific code (e.g. SERVICE_DISABLED).
  const detailReason = firstDetailReason(e.details);
  if (detailReason) return detailReason;
  // Google top-level status (PERMISSION_DENIED, RESOURCE_EXHAUSTED…) or the
  // OpenAI-compatible code/type field, whichever is present.
  return firstStringField(e as Record<string, unknown>, ['status', 'code', 'type']);
}

// Reason/status predicates for deriveKeyErrorMessage — one per distinguished
// case, conditions moved verbatim. `r` is the upper-cased reason string.
// Quota / rate limit — the key itself is fine, just throttled.
function isQuotaError(status: number, r: string): boolean {
  return status === 429 || r.includes('RESOURCE_EXHAUSTED') || r.includes('RATE_LIMIT') || r.includes('QUOTA');
}
// Required API not enabled on the key's project (Google Generative Language API).
function isApiDisabled(r: string): boolean {
  return r.includes('SERVICE_DISABLED') || r.includes('API_NOT_ENABLED');
}
// Key restricted by referrer / IP / app restrictions — real key, wrong context.
function isRestrictedKey(r: string): boolean {
  return r.includes('HTTP_REFERRER') || r.includes('IP_ADDRESS') || r.includes('API_KEY_ANDROID') || r.includes('API_KEY_IOS');
}
// Permission denied — the key is real but lacks access to this API surface.
function isPermissionDenied(status: number, r: string): boolean {
  return status === 403 || r.includes('PERMISSION_DENIED') || r.includes('FORBIDDEN');
}
// Genuinely malformed / wrong key.
function isInvalidKey(status: number, r: string): boolean {
  return status === 400 || status === 401 || r.includes('API_KEY_INVALID') || r.includes('UNAUTHENTICATED') || r.includes('INVALID_API_KEY');
}

// t/1620: map (HTTP status, provider reason) to a specific, user-safe message.
// Reason checks come first (more specific than the status alone); status is the
// fallback. Distinguishes the four cases the ticket calls out — genuinely-invalid
// vs restricted vs API-not-enabled vs quota — all of which the old code collapsed
// into "Invalid API key" and misled users holding a known-good-but-restricted key.
export function deriveKeyErrorMessage(status: number, reason: string | undefined): string {
  const r = (reason ?? '').toUpperCase();
  if (isQuotaError(status, r)) return 'Key is valid but the provider is rate-limiting or out of quota — retry shortly';
  if (isApiDisabled(r)) return 'Key is valid but the required API is not enabled for its project';
  if (isRestrictedKey(r)) return 'Key is restricted (HTTP referrer / IP / app restrictions) and cannot be used here';
  if (isPermissionDenied(status, r)) return 'Key is valid but not permitted to use this API (permission denied)';
  if (isInvalidKey(status, r)) return 'Invalid API key';
  // Unknown non-200 — status-aware fallback still beats a bald verdict.
  return `Provider rejected the key (HTTP ${status})`;
}

// ── Runtime 429 / rate-limit classification (t/835, t/3052) ──
// Pure string-matching helpers — no imports needed. Exported here so both
// aiBackends.ts and keyRotator.ts can import without a circular dependency.

/**
 * t/997: Gemini returns RESOURCE_EXHAUSTED for BOTH RPM/TPM rate limits AND a
 * too-long context window. Only the rate-limit variant is a 429 — context
 * overflow is a 400-class error, so it must not trigger 429 handling or retries.
 */
export function isContextTooLongError(err: unknown): boolean {
  const s = String((err as Error)?.message ?? err).toLowerCase();
  return /context[ _-]?(length|window)/.test(s)
    || /(input|prompt) (is )?too long/.test(s)
    || /(input )?token count[^.]{0,40}exceed/.test(s)
    || /exceeds the maximum (number of )?(input |context )?tokens/.test(s)
    || /request (payload|entity)[^.]{0,40}(too large|exceeds|limit)/.test(s);
}

/** Heuristic 429/rate-limit detection from a provider error (t/835). */
export function is429Error(err: unknown): boolean {
  if (isContextTooLongError(err)) return false;
  const s = String((err as Error)?.message ?? err);
  return /\b429\b/.test(s) || /rate.?limit/i.test(s) || /RESOURCE_EXHAUSTED/i.test(s)
    || /\bquota\b/i.test(s) || /too many requests/i.test(s);
}

/** t/3956: the company that rejected the API key (its HTTP 401, or Gemini's invalid-key reply), else null. The provider's
 *  own text is never returned. */
export function rejectedKeyProvider(err: unknown): string | null {
  const e = err as { problem?: unknown; message?: unknown } | null;
  const text = String(e?.problem ?? e?.message ?? err);
  // Gemini's grounded search names no company: its message starts "API error <status>:".
  if (/^(Gemini\b|API error 400:).*(API_KEY_INVALID|API key not valid)/s.test(text) || text.startsWith('API error 401:')) return 'Gemini';
  return /^([A-Za-z][A-Za-z.() ]{0,30}?)(?: API error)? 401:/.exec(text)?.[1] ?? null;
}

/** Best-effort retry-after (ms) parsed from a provider error; defaults to 30s. */
export function retryAfterMs(err: unknown): number {
  const s = String((err as Error)?.message ?? err);
  const m = s.match(/retry[- ]?after[^0-9]*(\d+)\s*(ms|s|sec|seconds)?/i) || s.match(/\b(\d+)\s*(s|sec|seconds)\b/i);
  if (m) {
    const n = parseInt(m[1], 10);
    return (m[2] ?? 's').toLowerCase().startsWith('ms') ? n : n * 1000;
  }
  return 30_000;
}

/** t/1168: long enough to keep a Gemini 429's quota metric name and limit (per-minute vs per-day, grounded search vs model), which a 200-character cut dropped. */
const PROVIDER_DETAIL_MAX = 800;

/** t/1107: the provider's own error text for a log line, so a 429 names its quota (per project, per model, per minute, or tokens)
 *  instead of only the 30 s default delay. Never returns key material: Google API keys ("AIza..."), "key=" query values and
 *  bearer and basic credentials, "sk-..." keys (OpenAI, Anthropic) and api_key/apiKey assignments are masked, whitespace is collapsed and the result is cut to `max` characters. */
export function providerErrorDetail(err: unknown, max = PROVIDER_DETAIL_MAX): string {
  const raw = String((err as Error)?.message ?? err);
  const masked = raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, 'AIza***')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1***')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
    .replace(/(basic\s+)[A-Za-z0-9+/=]{8,}/gi, '$1***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(api[_-]?key["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, '$1***')
    .replace(/\s+/g, ' ')
    .trim();
  return masked.length > max ? `${masked.slice(0, max)}...` : masked;
}

/** t/1168: what a 429 is about. 'grounding' = Gemini's Google Search grounding quota (a separate bucket from the model's), 'model' = the
 *  model's own request/token quota, 'unknown' = neither is named in the text (the caller keeps its default: cool the key, and WARN).
 *  Reads only the provider's body: an ActionableError's `goal` and nextSteps say "grounded search" on EVERY grounded call, even when the
 *  model quota tripped, so matching the whole message would mislabel model quotas as grounding quotas. */
export type QuotaKind = 'grounding' | 'model' | 'unknown';
export function classifyQuota429(err: unknown): QuotaKind {
  const body = typeof (err as { problem?: unknown } | null)?.problem === 'string'
    ? (err as { problem: string }).problem
    : String((err as Error)?.message ?? err);
  if (/grounding|google[_ ]?search|grounded[_ ]search[_ ]?(requests|quota)/i.test(body)) return 'grounding';
  if (/generate_?content|GenerateRequests|input_?token|output_?token|\bmodel:\s*\S+/i.test(body)) return 'model';
  return 'unknown';
}

/** t/1168: thrown by the key rotator for a grounded-search call when every key is in a search-only cooldown, so the caller can degrade
 *  (Tavily, then ungrounded) instead of waiting. The message must not read as retryable to withRetry (no 429, rate limit, unavailable). */
export class GroundingQuotaError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number, readonly providerDetail?: string) {
    super('Gemini grounded search skipped: every key is in a grounding cooldown');
    this.name = 'GroundingQuotaError';
    this.retryAfterMs = retryAfterMs;
  }
}
