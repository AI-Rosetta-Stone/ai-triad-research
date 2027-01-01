// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
//
// Shared generation-context resolution + backend-entitlement gate (t/2625).
//
// INVARIANT: every route that runs server-side AI generation from a user-supplied model
// MUST resolve through `resolveGenerationContext` (which pins the free tier's model and
// derives the target backend) and gate with `enforceBackendAllowed` BEFORE calling the
// provider. Otherwise a free/restricted-tier caller can select a premium backend via
// `body.model` (the class this closes: /api/evidence-qbaf + /api/ai/search bypassed it;
// chat-stream + /api/ai/generate already routed through this). Extracted from the verbatim
// copies previously duplicated in routes/ai.ts and routes/chat.ts.

import http from 'http';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { DEFAULT_MODEL } from '../../../../lib/ai-client/index.js';
import * as proxyTiers from '../ai/proxyTiers.js';
import * as ai from '../ai/aiBackends.js';
import { type AIBackend } from '../config.js';
import { limiterKeyIp } from '../httpKit.js';
import { callerTierIdentity } from '../security/accessControl.js';
import { getCurrentUser } from '../security/userContext.js';
import { isAnonDebatesEnabled } from '../featureFlags.js';
import { log } from '../logger.js';
import { warnModelSubstitution } from '../ai/modelSubstitution.js';

export type ResolvedTier = ReturnType<typeof proxyTiers.resolveTier>;

/** ALS-verified request identity, not raw headers (t/848). */
function callerIdentity(): { principalName: string; idp: string } {
  return callerTierIdentity(getCurrentUser());
}

/** t/201: the key tier that served a request, from the caller's tier level. Anonymous and signed-in free
 *  callers are served by the free key pool; `byok` uses the caller's own key; `platform` the platform key.
 *  Only the tier and the anonymous flag are returned: no key material. */
export function keyTierFields(level: ResolvedTier['level']): { keyTier: 'free-pool' | 'byok' | 'platform'; anonymous: boolean } {
  if (level === 'anonymous') return { keyTier: 'free-pool', anonymous: true };
  if (level === 'free') return { keyTier: 'free-pool', anonymous: false };
  if (level === 'byok') return { keyTier: 'byok', anonymous: false };
  return { keyTier: 'platform', anonymous: false };
}

/** Resolve the caller's tier + rate-limit key + effective (pinned-for-free) model +
 *  target backend from the request. Pure setup — sends no response. Logs one `ai-key-tier` line per
 *  resolution (t/201) with the key tier, the anonymous flag, the backend and the model. */
export function resolveGenerationContext(req: http.IncomingMessage, model: string | undefined): {
  tier: ResolvedTier; isFree: boolean; limitKey: string; effectiveModel: string | undefined; backend: AIBackend;
} {
  const { principalName, idp } = callerIdentity(); // t/848: verified context, not raw headers
  const tier = proxyTiers.resolveTier(principalName, idp);
  const isFree = tier.level === 'free';
  // Free tier (t/793, t/4487): signed-in callers key per-identity on the stable principal id
  // (one bucket per user, independent of network — closes the "change IP to multiply your
  // limit" gap and the shared-NAT false-sharing gap), since item 0 (#3691) made that id
  // non-spoofable. Anonymous callers (principalName === '') still key per-IP — there's no
  // stable identity to key on. Other tiers key by user and honour the request model.
  const limitKey = isFree
    ? (principalName ? `free:user:${principalName}` : `free:${limiterKeyIp(req)}`)
    : (principalName || '_anonymous');
  const effectiveModel = isFree ? (tier.pinnedModel ?? model) : model;
  // t/1769: the free tier's pin is the policy that replaces the requested model; say so (the served model is unchanged).
  if (isFree) warnModelSubstitution(model, effectiveModel, 'free-tier-pinned-model', tier.level);
  // t/4196 Stage 1 (AC3): null, not the real registry — this module is mocked (partial factory,
  // no getModelRegistry) across many route-level test suites; wiring the real registry through
  // here has a blast radius disproportionate to a routing decision that's already prefix-correct
  // for every registered model today. Prefix-only, acknowledged.
  const backend = backendFor(effectiveModel || DEFAULT_MODEL);
  // t/201: which key tier serves this request. Fields only: never the key or any part of it.
  try {
    log.api.info({ component: 'ai-generate', event: 'ai-key-tier', ...keyTierFields(tier.level), backend, model: effectiveModel ?? null }, 'AI request key tier');
  } catch { /* telemetry — silent by design: the key-tier line must never fail a generation request */ }
  return { tier, isFree, limitKey, effectiveModel, backend };
}

/** t/3976: a model id that names no backend is the caller's mistake, so it carries HTTP 400 and `unknown_model`, not a 500. */
function backendFor(model: string): AIBackend {
  try {
    return ai.resolveBackend(model, null);
  } catch (err) {
    log.api.warn({ component: 'ai-generate', model: model.slice(0, 100), err }, 'AI request names no known model');
    throw new ActionableError({
      goal: 'Generate AI response',
      problem: 'The requested AI model is not one this site knows.',
      location: 'routes/generationContext.resolveGenerationContext',
      nextSteps: ['Choose an AI model from the list'],
      httpStatus: 400, code: 'unknown_model', innerError: err,
    });
  }
}

/** 403 + record when the resolved backend isn't allowed on the caller's tier.
 *  Returns true when it has already sent a response (caller must return). */
export function enforceBackendAllowed(res: http.ServerResponse, tier: ResolvedTier, backend: AIBackend): boolean {
  if (proxyTiers.isBackendAllowed(tier, backend)) return false;
  // t/1463: record the tier context so a tier-restriction 403 is a one-line FR read
  // instead of a server.ts → proxyTiers → runtimeConfig code trace.
  getGlobalRecorder()?.record({
    type: 'ai.error', component: 'ai-generate', level: 'warn',
    message: `Backend '${backend}' not available on '${tier.level}' tier`,
    data: { tier_level: tier.level, requested_backend: backend, allowed_backends: tier.allowedBackends },
  });
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: `Backend '${backend}' not available on your tier`, tier_level: tier.level, requested_backend: backend }));
  return true;
}

/** 403 + record when an anonymous/free-tier caller runs a DEBATE while anon debates are disabled
 *  (t/3230: a single anon debate drains the shared free Gemini key pool (K=4) → 429 storm → ~485s
 *  retry → user-facing 500). The `debateId` marker is present on every debate generate — including
 *  the fact-check `search` calls, the biggest key burn — so `isFree && debateId` scopes the block
 *  to exactly the free-tier debate flow; authenticated debates and all non-debate free-tier
 *  generation are untouched. Reversible: an admin flip of the `anon-debates` flag → true re-enables
 *  with no redeploy. Returns true when it has already sent a response (caller must return). */
export function enforceAnonDebateGate(res: http.ServerResponse, isFree: boolean, debateId: string | undefined): boolean {
  if (!isFree || !debateId || isAnonDebatesEnabled()) return false;
  getGlobalRecorder()?.record({
    type: 'ai.error', component: 'ai-generate', level: 'warn',
    message: 'Anonymous debate generation blocked — anon debates disabled (t/3230)',
    data: { tier_level: 'free', debateId: debateId.slice(0, 64), reason: 'anon-debates-disabled' },
  });
  // TL GV condition (observable): also emit to Pino/stdout so blocks are countable in Log Analytics
  // (the FR record above lives in the ring buffer only). One line per blocked anon debate.
  log.api.warn({ component: 'ai-generate', reason: 'anon-debates-disabled', tier_level: 'free', debateId: debateId.slice(0, 64) }, 'anon debate generation blocked (t/3230)');
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: 'Anonymous debates are temporarily disabled. Sign in to run debates.',
    reason: 'anon_debates_disabled', retryable: false,
  }));
  return true;
}
