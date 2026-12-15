// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4410 sizing (Azure p/806#31, TL p/806#32): model, token counts and the 429 cause per generate
// call reached only the flight recorder, so prod data couldn't say which free-tier limit binds
// (RPM, TPM or RPD) or how many tokens a debate spends. One stdout line per chain-link outcome.
// Emitted under component:'api' — the component proven to reach Log Analytics (t/3246).
// Never logs prompt text, response text or keys.

import { log, getRequestContext } from '../logger.js';
import { is429Error } from './providerErrors.js';
import { currentKeySource } from './keySourceTrace.js';

export type QuotaCause = 'rpm' | 'tpm' | 'rpd' | 'unclassified';

/** Gemini's 429 body names the exhausted quota, e.g. `GenerateRequestsPerMinutePerProjectPerModel-FreeTier`,
 *  `GenerateContentInputTokensPerModelPerMinute-FreeTier`, `GenerateRequestsPerDayPerProjectPerModel-FreeTier`.
 *  Returns the cause plus the quota-id token itself (an identifier, not sensitive) when present. */
export function classify429(err: unknown): { cause: QuotaCause; quotaId?: string } {
  const s = String((err as Error)?.message ?? err);
  const quotaId = s.match(/\b[A-Za-z]*(?:PerMinute|PerDay)[A-Za-z]*(?:-[A-Za-z]+)?\b/)?.[0];
  if (!quotaId) return { cause: 'unclassified' };
  if (/PerDay/.test(quotaId)) return { cause: 'rpd', quotaId };
  if (/Token/i.test(quotaId)) return { cause: 'tpm', quotaId };
  return { cause: 'rpm', quotaId };
}

export interface GenerateOutcome {
  model: string;
  backend: string;
  retryCount: number;
  /** aiBackends.ts's mapped TokenUsage; undefined when the provider reported none. */
  tokenUsage?: { inputTokens: number; outputTokens: number };
  err?: unknown;
  /** t/2237: the model the caller asked for (it differs from `model` when a fallback link served). */
  requestedModel?: string;
  /** t/2237: wall time of this chain link in ms, retries and backoff included. */
  latencyMs?: number;
}

export type ErrorClass = 'rate_limited' | 'timeout' | 'tls' | 'network' | 'http_4xx' | 'http_5xx' | 'aborted' | 'error';

const TEXT_CLASSES: ReadonlyArray<readonly [RegExp, ErrorClass]> = [
  [/timeout|timed out|etimedout/, 'timeout'],
  [/certificate|ssl|tls|cert_|self.signed|unable_to_verify/, 'tls'],
  [/econnreset|econnrefused|enotfound|eai_again|fetch failed|network/, 'network'],
];

interface ErrorFacts { err: unknown; status: number | undefined; name: unknown; text: string }

function statusClass(code: number): ErrorClass | undefined {
  if (code === 429) return 'rate_limited';
  if (code >= 500) return 'http_5xx';
  return code >= 400 ? 'http_4xx' : undefined;
}

const CLASSIFIERS: ReadonlyArray<(f: ErrorFacts) => ErrorClass | undefined> = [
  f => (f.status === undefined ? undefined : statusClass(f.status)),
  f => (is429Error(f.err) ? 'rate_limited' : undefined),
  f => (f.name === 'AbortError' ? 'aborted' : undefined),
  f => TEXT_CLASSES.find(([re]) => re.test(f.text))?.[1],
];

function errorFacts(err: unknown): ErrorFacts {
  const e = err as { statusCode?: unknown; status?: unknown; name?: unknown; code?: unknown; message?: unknown } | null;
  const raw = e?.statusCode ?? e?.status;
  return {
    err, name: e?.name,
    status: typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined,
    text: `${String(e?.code ?? '')} ${String(e?.message ?? '')}`.toLowerCase(),
  };
}

/** t/2237: a coarse class for a failed provider call, for a release watch and triage. Reads the status code and the
 *  error's name and code; it matches the message only to choose a class and never returns or logs any of it. */
export function classifyError(err: unknown): { errorClass: ErrorClass; httpStatus?: number } {
  const facts = errorFacts(err);
  for (const classify of CLASSIFIERS) {
    const errorClass = classify(facts);
    if (errorClass) return { errorClass, httpStatus: facts.status };
  }
  return { errorClass: 'error', httpStatus: facts.status };
}

const ROUTE_MAX = 100;

/** t/2237: the request path (no query string) of the call being served, capped at ROUTE_MAX characters so a future
 *  caller whose path holds an id cannot log a long one (Security p/93#443); null outside a request. */
function currentRoute(): string | null {
  try { return getRequestContext()?.path?.slice(0, ROUTE_MAX) ?? null; } catch { return null; /* telemetry: silent by design */ }
}

export function logGenerateOutcome(o: GenerateOutcome): void {
  const base = { component: 'api', subsystem: 'ai-generate', model: o.model, requestedModel: o.requestedModel ?? o.model, backend: o.backend, retryCount: o.retryCount, latencyMs: o.latencyMs ?? null, route: currentRoute(), keySource: currentKeySource() ?? null }; // t/914: client|stored|pool|platform, from the request's key choice
  if (o.err === undefined) {
    log.api.info({
      ...base, outcome: 'ok', status: 'ok',
      inputTokens: o.tokenUsage?.inputTokens ?? null, outputTokens: o.tokenUsage?.outputTokens ?? null,
    }, 'generate outcome');
    return;
  }
  const rateLimited = is429Error(o.err);
  const { errorClass, httpStatus } = classifyError(o.err);
  log.api.warn({
    ...base,
    outcome: rateLimited ? 'rate_limited' : 'error',
    status: errorClass,
    httpStatus: httpStatus ?? null,
    ...(rateLimited ? classify429(o.err) : {}),
  }, 'generate outcome');
}
