// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3697 (PI D-320): a signed-in user without a Gemini key runs on the free keys with the visitors' limits: the free model,
 * the free tier's daily tokens, and the debate limits (anonDebateLimits.ts). A separate module (like ai/modelSubstitution.ts)
 * so route tests that mock generationContext keep working.
 */

import type http from 'http';
import * as proxyTiers from '../ai/proxyTiers.js';
import { getStoredUserKeysBeforeFreePool, getPaidGeminiFallbackKey, type AIBackend } from '../config.js';
import * as allowlistStore from '../storage/allowlistStore.js';
import { readAnonDebateUsage } from '../storage/anonDebateCounter.js';
import { getStorageUserId } from '../security/userContext.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getConfig, KNOWN_BACKENDS } from '../runtimeConfig.js';
import { warnModelSubstitution } from '../ai/modelSubstitution.js';
import { checkFreePoolGeo } from '../ai/freePoolGeoGuard.js';
import { getFreePoolHeadroomSnapshot } from '../ai/freePoolBudgetGate.js';
import { getClientIp, limiterKeyIp } from '../httpKit.js';

type ResolvedTier = proxyTiers.ResolvedTier;

export interface FreeKeyUser {
  /** The user has a stored key for another provider, so not every Gemini call of theirs is a free debate. */
  hasOtherKey: boolean;
}

interface LimitableGeneration {
  tier: { level: proxyTiers.TierLevel; limits: { requestsPerMinute: number; tokensPerDay: number } };
  effectiveModel: string | undefined;
  backend: AIBackend;
}

async function hasStoredKeyForAnotherProvider(): Promise<boolean> {
  for (const backend of KNOWN_BACKENDS) {
    if (backend === 'gemini' || backend === 'ollama') continue;
    if ((await getStoredUserKeysBeforeFreePool(backend)).length > 0) return true;
  }
  return false;
}

/** t/3498: the paid key an admin gave this user, or null. Only the generate route honours it. */
export async function allowlistedPaidKey(): Promise<string | null> {
  if (!(await allowlistStore.isAllowlisted(getStorageUserId()))) return null;
  const key = await getPaidGeminiFallbackKey();
  if (!key) log.server.warn({ component: 'free-key-user', userId: getStorageUserId() }, 'Allowlisted user, but no paid key is configured: the free keys apply (t/3697)');
  return key;
}

/**
 * The generation as it may run on the free keys, when this call would be served by them for a signed-in caller: a byok
 * caller, a Gemini call, no key on the request and none stored (the same test as the key choice, resolveExplicitAiKey).
 * The model becomes the free tier's and the daily tokens no more than the free tier's. `freeKey` says the debate limits
 * apply to it. Anyone else gets the input back with `freeKey: null`.
 */
export async function limitFreeKeyUser<G extends LimitableGeneration>(
  generation: G, clientKey?: string, options: { allowlistUsesPaidKey?: boolean } = {},
): Promise<G & { freeKey: FreeKeyUser | null }> {
  const { tier, backend, effectiveModel } = generation;
  const unchanged = { ...generation, freeKey: null };
  if (!proxyTiers.byokGeminiFallbackApplies(tier.level, backend, clientKey || undefined)) return unchanged;
  if (!proxyTiers.freeTierEnabled()) return unchanged;
  if ((await getStoredUserKeysBeforeFreePool(backend)).length > 0) return unchanged;
  // An allowlisted user runs on the paid key where the route honours that, so keeps their model and limits there.
  if (options.allowlistUsesPaidKey && await allowlistedPaidKey()) return unchanged;
  const free = getConfig().tiers.free;
  warnModelSubstitution(effectiveModel, free.pinnedModel, 'keyless-free-key-pinned-model', tier.level);
  return {
    ...generation,
    tier: { ...tier, limits: { ...tier.limits, tokensPerDay: Math.min(tier.limits.tokensPerDay, free.tokensPerDay) } },
    effectiveModel: free.pinnedModel,
    freeKey: { hasOtherKey: await hasStoredKeyForAnotherProvider() },
  };
}

export type FreeDebateReason = 'off' | 'region' | 'pool_exhausted' | 'daily_limit' | 'address_limit';

export interface FreeDebateStatus {
  /** May this user start a free debate now. */
  available: boolean;
  reason: FreeDebateReason | null;
  model: string;
  /** Debates left today for this user from this address; null when the count could not be read. */
  remaining: number | null;
  quickTakeOnly: true;
}

async function freeDebateStatus(regionAllowed: boolean, req: http.IncomingMessage): Promise<FreeDebateStatus> {
  const model = getConfig().tiers.free.pinnedModel;
  const answer = (reason: FreeDebateReason | null, remaining: number | null): FreeDebateStatus =>
    ({ available: reason === null, reason, model, remaining, quickTakeOnly: true });
  if (!proxyTiers.freeTierEnabled()) return answer('off', 0);
  if (!regionAllowed) return answer('region', 0);
  const pool = await getFreePoolHeadroomSnapshot();
  if (typeof pool === 'object' && pool.callsUsed >= pool.callsCap) return answer('pool_exhausted', 0);
  const { anonDebatesPerDay: perUser, anonDebatesPerIpPerDay: perIp } = getConfig().sessions;
  try {
    const used = await readAnonDebateUsage(getStorageUserId(), limiterKeyIp(req));
    if (used.debatesToday >= perUser) return answer('daily_limit', 0);
    if (used.ipDebatesToday >= perIp) return answer('address_limit', 0);
    return answer(null, Math.min(perUser - used.debatesToday, perIp - used.ipDebatesToday));
  } catch (err) {
    // The page may offer Start; the call itself fails closed if the counter still can't be read.
    log.api.warn({ component: 'free-key-user', err: String(err) }, 'Free debate count unreadable; the tier answer reports it as unknown (t/3697)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'free-key-user', level: 'warn', message: 'Free debate count unreadable for the tier answer',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return answer(null, null);
  }
}

export type FreeKeyTierAnswer = ResolvedTier & { freeDebate?: FreeDebateStatus; helperStepsUseFreeKey: boolean };

/**
 * What GET /api/proxy/tier tells the page. A signed-in user with no key at all is reported as the visitors' tier (`free`,
 * `serverProvidedKey`: the page's data-use notice keys on both). One with another provider's key stays `byok`. Both get
 * `freeDebate`. Anyone with a Gemini key, or a paid key from an admin, gets neither change.
 *
 * t/3700: `helperStepsUseFreeKey` is true when a Gemini call by this signed-in user would use a free key (none of their own
 * stored, the free keys on and allowed where they are), so the page can show the data-use notice. It chooses no key and no
 * limit. True for an allowlisted user too: their chat and op-ed calls still use the free keys.
 */
export async function freeKeyTierAnswer(req: http.IncomingMessage, tier: ResolvedTier): Promise<FreeKeyTierAnswer> {
  const unchanged = { ...tier, helperStepsUseFreeKey: false };
  if (!proxyTiers.byokGeminiFallbackApplies(tier.level, 'gemini', undefined)) return unchanged;
  if ((await getStoredUserKeysBeforeFreePool('gemini')).length > 0) return unchanged;
  const enabled = proxyTiers.freeTierEnabled();
  const regionAllowed = enabled && (await checkFreePoolGeo(getClientIp(req))).allowed;
  const helperStepsUseFreeKey = regionAllowed;
  if (await allowlistedPaidKey()) return { ...tier, helperStepsUseFreeKey };
  const freeDebate = await freeDebateStatus(regionAllowed, req);
  if (!enabled || await hasStoredKeyForAnotherProvider()) return { ...tier, freeDebate, helperStepsUseFreeKey };
  return { ...proxyTiers.resolveTier('', ''), readOnly: tier.readOnly, freeDebate, helperStepsUseFreeKey };
}
