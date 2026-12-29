// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1769: a request served by a different model than it named must say so in the log. Its own module (not generationContext.ts)
// so the many route tests that mock generationContext keep working.
import { log } from '../logger.js';

/** The requested id is the caller's raw body `model`: only a string is logged, capped, so a hostile 10 000-char value cannot bloat the log. */
export const MODEL_ID_LOG_MAX = 120;
/** The free tier's pin is routine policy on every free request: the same requested/served pair WARNs at most once per this interval. */
export const PIN_WARN_INTERVAL_MS = 3_600_000;
const PIN_WARN_MAX_KEYS = 200;

export type SubstitutionReason = 'free-tier-pinned-model' | 'keyless-free-key-pinned-model' | 'served-model-differs';

const lastPinWarn = new Map<string, number>();

const loggable = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v.slice(0, MODEL_ID_LOG_MAX) : undefined);

/** True when this pin substitution should be logged now (first time for the pair, or the interval has passed). Bounded: the oldest key goes first. */
function pinWarnDue(key: string, now: number): boolean {
  const last = lastPinWarn.get(key);
  if (last !== undefined && now - last < PIN_WARN_INTERVAL_MS) return false;
  lastPinWarn.delete(key); // re-insert so the Map's order stays oldest-first
  lastPinWarn.set(key, now);
  if (lastPinWarn.size > PIN_WARN_MAX_KEYS) lastPinWarn.delete(lastPinWarn.keys().next().value as string);
  return true;
}

/** One WARN when the model a request is served by is not the model it named: the requested id, the served id and the reason (the policy or the
 *  mechanism). Ids are model names (the requested one is untrusted, so string-only and capped), never keys or prompt text. A no-op when nothing was
 *  substituted. The pin reason is rate-limited per requested/served pair (see PIN_WARN_INTERVAL_MS); a served-model difference always logs. */
export function warnModelSubstitution(requested: unknown, served: unknown, reason: SubstitutionReason, tierLevel: string, now: number = Date.now()): boolean {
  const req = loggable(requested);
  const srv = loggable(served);
  if (!req || !srv || req === srv) return false;
  if (reason !== 'served-model-differs' && !pinWarnDue(`${req}|${srv}`, now)) return false;
  log.api.warn({ component: 'ai-generate', event: 'model-substituted', requested_model: req, served_model: srv, reason, tier_level: tierLevel },
    `model substituted: requested ${req}, served ${srv} (${reason})`);
  return true;
}

/** Test isolation only. */
export function resetModelSubstitutionForTest(): void { lastPinWarn.clear(); }
