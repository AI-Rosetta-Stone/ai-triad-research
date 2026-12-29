// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3697: signed-in users without a Gemini key use the free model on the free keys, the same one the free tier is pinned to.
 * A separate module (like ai/modelSubstitution.ts) so route tests that mock generationContext keep working.
 */

import * as proxyTiers from '../ai/proxyTiers.js';
import { getStoredUserKeysBeforeFreePool, getPaidGeminiFallbackKey, type AIBackend } from '../config.js';
import * as allowlistStore from '../storage/allowlistStore.js';
import { getStorageUserId } from '../security/userContext.js';
import { log } from '../logger.js';
import { getConfig } from '../runtimeConfig.js';
import { warnModelSubstitution } from '../ai/modelSubstitution.js';

interface PinnableGeneration {
  tier: { level: proxyTiers.TierLevel };
  effectiveModel: string | undefined;
  backend: AIBackend;
}

/** t/3498: the paid key an admin gave this user, or null. Only the generate route honours it. */
export async function allowlistedPaidKey(): Promise<string | null> {
  if (!(await allowlistStore.isAllowlisted(getStorageUserId()))) return null;
  const key = await getPaidGeminiFallbackKey();
  if (!key) log.server.warn({ component: 'free-key-user', userId: getStorageUserId() }, 'Allowlisted user, but no paid key is configured: the free keys apply (t/3697)');
  return key;
}

/** The generation with its model replaced by the free model, when this call would be served by the free keys for a
 *  signed-in caller. The same test as the key choice (resolveExplicitAiKey): a byok caller, a Gemini call, no key on the
 *  request and none stored. Anyone else gets the input back unchanged. */
export async function pinModelOnFreeKeys<G extends PinnableGeneration>(generation: G, clientKey?: string, options: { allowlistUsesPaidKey?: boolean } = {}): Promise<G> {
  const { tier, backend, effectiveModel } = generation;
  if (!proxyTiers.byokGeminiFallbackApplies(tier.level, backend, clientKey || undefined)) return generation;
  if (!proxyTiers.freeTierEnabled()) return generation;
  if ((await getStoredUserKeysBeforeFreePool(backend)).length > 0) return generation;
  // t/3697: an allowlisted user runs on the paid key where the route honours that, so keeps their model there.
  if (options.allowlistUsesPaidKey && await allowlistedPaidKey()) return generation;
  const pinned = getConfig().tiers.free.pinnedModel;
  warnModelSubstitution(effectiveModel, pinned, 'keyless-free-key-pinned-model', tier.level);
  return { ...generation, effectiveModel: pinned };
}
