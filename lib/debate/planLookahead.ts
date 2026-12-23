// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3056 (D-261 option a): score the PLAN stage's claims with the same Lookahead, on the same pre-turn network, as the written
// statement's score. Recorded only: nothing acts on it. A plan without usable claims records why; it never fails the turn.

import { evaluateLookahead, buildTentativeNodeIds, type LookaheadGateInput } from './lookaheadGate.js';
import type { ArgumentNetworkEdge } from './types.js';

export interface PlannedClaimScore {
  claim: string;
  /** The planner's own rating, 0 to 1. */
  strength: number;
  target?: string;
  relation?: 'supports' | 'attacks';
  /** True when `target` names a claim in the network before this turn: only then is the link scored. */
  target_resolved: boolean;
}

export type PlanLookahead =
  | { status: 'scored'; utility_delta: number; pass: boolean; claims: PlannedClaimScore[]; unusable: number }
  | { status: 'no_early_score'; reason: 'no_planned_claims' | 'no_usable_claim' | 'no_plan_stage' }
  /** An opening statement: its plan has another shape, so the measurement leaves it out. */
  | { status: 'not_counted'; reason: 'opening' };

function usable(raw: unknown, knownIds: ReadonlySet<string>): PlannedClaimScore | null {
  if (!raw || typeof raw !== 'object') return null;
  const { claim, strength, target, relation } = raw as Record<string, unknown>;
  if (typeof claim !== 'string' || !claim.trim()) return null;
  if (typeof strength !== 'number' || !(strength >= 0 && strength <= 1)) return null;
  const rel = relation === 'supports' || relation === 'attacks' ? relation : undefined;
  const tgt = typeof target === 'string' && target ? target : undefined;
  return { claim, strength, target: tgt, relation: rel, target_resolved: !!tgt && !!rel && knownIds.has(tgt) };
}

export function scorePlannedClaims(planned: unknown, base: Omit<LookaheadGateInput, 'tentativeClaims' | 'tentativeEdges'>): PlanLookahead {
  if (!Array.isArray(planned) || planned.length === 0) return { status: 'no_early_score', reason: 'no_planned_claims' };
  const knownIds = new Set(base.existingNodes.map(n => n.id));
  const claims = planned.map(c => usable(c, knownIds)).filter((c): c is PlannedClaimScore => c !== null);
  if (claims.length === 0) return { status: 'no_early_score', reason: 'no_usable_claim' };
  const tentativeClaims = claims.map(c => ({ text: c.claim, base_strength: c.strength }));
  const ids = buildTentativeNodeIds(base.existingNodes, tentativeClaims);
  const tentativeEdges = claims.flatMap((c, i) => c.target_resolved
    ? [{ id: `plan-${i}`, source: ids[i], target: c.target!, type: c.relation! } as ArgumentNetworkEdge]
    : []);
  const result = evaluateLookahead({ ...base, tentativeClaims, tentativeEdges });
  return { status: 'scored', utility_delta: result.utility_delta, pass: result.pass, claims, unusable: planned.length - claims.length };
}

/** The early score of a recorded turn (the app scores after the turn is stored): openings are not counted, and a turn that never
 *  had a PLAN stage (the answer to a user question) is told apart from a plan without claims. The last plan attempt is the one used. */
export function scoreEntryPlan(
  entryType: string | undefined,
  stageDiagnostics: readonly { stage: string; work_product?: Record<string, unknown> }[] | undefined,
  base: Omit<LookaheadGateInput, 'tentativeClaims' | 'tentativeEdges'>,
): PlanLookahead {
  if (entryType === 'opening') return { status: 'not_counted', reason: 'opening' };
  const planStage = stageDiagnostics?.filter(s => s.stage === 'plan').at(-1);
  if (!planStage) return { status: 'no_early_score', reason: 'no_plan_stage' };
  return scorePlannedClaims(planStage.work_product?.planned_claims, base);
}
