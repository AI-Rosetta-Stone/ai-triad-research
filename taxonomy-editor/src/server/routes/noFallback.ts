// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3819 (PI D-335): a call with `noFallback: true` (Test my draft) reaches only the company of the model asked for, or is refused. The draft's author was told about
// that company and no other. Closed here: a tier that pins another company's model, and web search (Tavily). The failure chain is closed in generateText
// (`noFallback`: the asked model only). A missing key keeps its usual 422 (enforceKeyPresent).

import type http from 'http';
import { log } from '../logger.js';
import * as ai from '../ai/aiBackends.js';
import { missingApiKeyError } from '../security/accessControl.js';
import type { AIBackend } from '../config.js';

export interface NoFallbackRequest { noFallback?: boolean; model: string | undefined; search: boolean }

/** t/3822: `search` and `noFallback` are booleans or absent. Anything else is refused (true after writing it), so every later reader sees the same value. */
export function refuseNonBooleanSwitch(res: http.ServerResponse, body: { search?: unknown; noFallback?: unknown }): boolean {
  const bad = (['search', 'noFallback'] as const).find((k) => body[k] !== undefined && typeof body[k] !== 'boolean');
  return bad === undefined ? false : refuse(res, 400, { error: 'invalid_request', message: `${bad} must be true or false.` });
}

/** t/3937: `temperature` is a number from 0 to 2, or absent. Anything else is refused (true after writing it). */
export function refuseBadTemperature(res: http.ServerResponse, temperature: unknown): boolean {
  if (temperature === undefined || temperature === null) return false;
  if (typeof temperature === 'number' && temperature >= 0 && temperature <= 2) return false;
  return refuse(res, 400, { error: 'invalid_request', message: 'temperature must be a number from 0 to 2.' });
}

/** True after writing a refusal. Call before any key is chosen, so nothing is taken from the free pool's budget. No prompt text is logged. */
export function refuseCompanySwitch(res: http.ServerResponse, req: NoFallbackRequest, effectiveModel: string | undefined, names: Record<AIBackend, string>): boolean {
  if (!req.noFallback) return false;
  if (typeof req.model !== 'string' || !req.model) return refuse(res, 400, { error: 'model_required', message: 'Choose an AI model for this call.' });
  if (req.search) return refuse(res, 400, { error: 'search_not_allowed', message: 'Web search is not available for this call.' });
  const registry = ai.getModelRegistry();
  // An unregistered id's company is only guessed from its prefix (and defaults to Gemini), so it cannot be promised.
  if (!registry.models.some((m) => m.id === req.model)) return refuse(res, 400, { error: 'unknown_model', message: 'Choose an AI model from the list for this call.' });
  const asked = ai.resolveBackend(req.model, registry);
  if (ai.resolveBackend(effectiveModel ?? req.model, registry) === asked) return false;
  // The tier would run another company's model: to this caller the chosen company has no usable key.
  return refuse(res, 422, missingApiKeyError({ backend: asked, displayName: names[asked] ?? asked, serverProvidedKey: false, haveExplicitKey: false, hasResolvedKey: false }));
}

/** t/3860: a `noFallback` call never takes a shared free key. To this caller the company has no usable key. Call before the pool is read or its budget reserved. */
export function refuseSharedKey(res: http.ServerResponse, backend: AIBackend, names: Record<AIBackend, string>): { ok: false } {
  refuse(res, 422, missingApiKeyError({ backend, displayName: names[backend] ?? backend, serverProvidedKey: false, haveExplicitKey: false, hasResolvedKey: false }));
  return { ok: false };
}

function refuse(res: http.ServerResponse, status: number, body: { error: string; message?: string } | null): true {
  log.api.warn({ component: 'ai-generate', status, reason: body?.error }, 'AI generate call refused (t/3819, t/3937)');
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
  return true;
}
