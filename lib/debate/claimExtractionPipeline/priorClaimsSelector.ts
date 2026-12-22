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
/** t/2856: older claims added by word overlap with the statement. Stipulated (CL 2, t/2844#5), config key network.prior_claims_older_top_k. */
export const OLDER_TOP_K = 5;

// The tokeniser and stop list are stipulated (CL 2, older-topk.mjs) and live here so the engine and desktop callers cannot differ.
const STOP = new Set('that this with from have will would could should their there which about because without these those than then them they what when where while into over under more most such only also been being were does must cannot'.split(' '));
export function contentWords(text: string): Set<string> {
  return new Set((text || '').toLowerCase().match(/[a-z0-9][a-z0-9-]{3,}/g)?.filter(w => !STOP.has(w)) ?? []);
}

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
export function selectPriorClaims<T extends { id: string; text?: string }>(
  allClaims: readonly T[],
  declaredTargets: readonly string[] = [],
  caps: { recent?: number; declared?: number; olderTopK?: number; statement?: string } = {},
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
  addOlderByOverlap(allClaims, keep, caps.statement, caps.olderTopK ?? OLDER_TOP_K);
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

/** Adds to `keep` the `k` claims not yet kept with the highest share of their content words found in `statement`; ties go to the more recent. */
function addOlderByOverlap<T extends { id: string; text?: string }>(allClaims: readonly T[], keep: Set<string>, statement: string | undefined, k: number): void {
  if (!statement || k <= 0) return;
  const words = contentWords(statement);
  if (words.size === 0) return;
  const scored: { id: string; score: number; idx: number }[] = [];
  allClaims.forEach((c, idx) => {
    if (keep.has(c.id)) return;
    const cw = contentWords(c.text ?? '');
    if (cw.size === 0) return;
    let hit = 0;
    for (const w of cw) if (words.has(w)) hit++;
    if (hit > 0) scored.push({ id: c.id, score: hit / cw.size, idx });
  });
  scored.sort((a, b) => b.score - a.score || b.idx - a.idx);
  for (const x of scored.slice(0, k)) keep.add(x.id);
}
