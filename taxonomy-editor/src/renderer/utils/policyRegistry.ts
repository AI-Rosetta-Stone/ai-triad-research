// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3255: how screens read the policy registry. It still holds merged policies, because saved work names their ids:
// lists leave them out, and an old id shows (and counts under) the policy it was merged into. The rule itself is
// lib/policy/mergedPolicies (t/3250).

import { createPolicyIdResolver, isRetiredPolicy, type PolicyLifecycle } from '@lib/policy/mergedPolicies';

/** The policies a screen may list or offer for selection. */
export function listedPolicies<T extends PolicyLifecycle>(registry: readonly T[] | null | undefined): T[] {
  return (registry ?? []).filter(p => !isRetiredPolicy(p));
}

/** A function from any policy id to the id it now means. Build once per pass over many ids. */
export function policyIdResolver(registry: readonly PolicyLifecycle[] | null | undefined): (id: string) => string {
  return createPolicyIdResolver(registry ?? []);
}

/** The entry an id now means: the kept policy for a merged id; undefined for an id the registry doesn't list. */
export function keptPolicy<T extends PolicyLifecycle>(registry: readonly T[] | null | undefined, id: string | undefined): T | undefined {
  if (!registry || !id) return undefined;
  const kept = policyIdResolver(registry)(id);
  return registry.find(p => p.id === kept);
}

/** Every id in the registry, mapped to the entry it now means. */
export function keptPolicyMap<T extends PolicyLifecycle>(registry: readonly T[] | null | undefined): Map<string, T> {
  const all = registry ?? [];
  const byId = new Map(all.map(p => [p.id, p]));
  const resolve = policyIdResolver(all);
  return new Map(all.map(p => [p.id, byId.get(resolve(p.id)) ?? p]));
}

/** The kept id and every id merged into it, for reading anything stored under the old ids. */
export function idsMeaning(registry: readonly PolicyLifecycle[] | null | undefined, keptId: string): string[] {
  const resolve = policyIdResolver(registry);
  return [keptId, ...(registry ?? []).map(p => p.id).filter(id => id !== keptId && resolve(id) === keptId)];
}
