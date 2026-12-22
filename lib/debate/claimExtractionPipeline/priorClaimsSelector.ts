// Prior-claims selector shared by the engine path (extract.ts) and the desktop path (t/2844, t/2841 defect F).
// Which earlier claims an extraction prompt offers as relationship targets: the debater's declared targets
// (capped) plus the most recent claims, as one deduplicated list in chronological order, so the same inputs give
// byte-identical prompts on both paths.
//
// Provenance (CL, t/2844#3 note 6): RECENT_CLAIMS_CAP = 30 and DECLARED_TARGETS_CAP = 10 are `derived` from a replay
// on 199 stored desktop debates (edge-target recall 90.6% on turns with >30 prior claims, 30.2 claims sent vs 44.7),
// `stipulated` as thresholds, not human-validated, no live runs. Declared targets add 3.6 points over the last 30 alone;
// edges the extractor finds on its own and that point further back than 30 claims (9.4% of binding-turn edges) are lost.

import { getGlobalRecorder } from '../../flight-recorder/index.js';

export const RECENT_CLAIMS_CAP = 30;
export const DECLARED_TARGETS_CAP = 10;

export interface SelectedPriorClaims<T> {
  /** The claims to offer, oldest first, no duplicates. */
  claims: T[];
  /** How many of the input claims were left out. */
  dropped: number;
}

/**
 * @param allClaims every prior claim, oldest first
 * @param declaredTargets claim ids the debater declared as targets (`my_claims[].targets`); ids not in `allClaims` are ignored
 */
export function selectPriorClaims<T extends { id: string }>(
  allClaims: readonly T[],
  declaredTargets: readonly string[] = [],
  caps: { recent?: number; declared?: number } = {},
): SelectedPriorClaims<T> {
  const recentCap = caps.recent ?? RECENT_CLAIMS_CAP;
  const declaredCap = caps.declared ?? DECLARED_TARGETS_CAP;
  const wanted = new Set(declaredTargets);
  // Declared first, most recent first, capped; the recent window then adds the rest.
  const declaredHits: T[] = [];
  for (let i = allClaims.length - 1; i >= 0 && declaredHits.length < declaredCap; i--) {
    if (wanted.has(allClaims[i].id)) declaredHits.push(allClaims[i]);
  }
  const keep = new Set<string>(declaredHits.map(c => c.id));
  for (const c of allClaims.slice(Math.max(0, allClaims.length - recentCap))) keep.add(c.id);
  const claims = allClaims.filter(c => keep.has(c.id));
  const dropped = allClaims.length - claims.length;
  if (dropped > 0) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'priorClaimsSelector', level: 'warn',
      message: `prior-claims selector left out ${dropped} of ${allClaims.length} claims (t/2844)`,
      data: { sent: claims.length, dropped, declared_requested: wanted.size, declared_kept: declaredHits.length },
    });
  }
  return { claims, dropped };
}
