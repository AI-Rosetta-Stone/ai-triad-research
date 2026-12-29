// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Policy consensus scoring and real-world legislation reference types.
 *
 * Computes a composite consensus_score for each policy based on:
 * - member_count (breadth of taxonomy support)
 * - cross-POV endorsement (distinct source_povs)
 * - debate citation frequency
 * - edge analysis (SUPPORTS vs CONTRADICTS ratio)
 */

import { createPolicyIdResolver, isRetiredPolicy } from '../policy/mergedPolicies.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';

// ── Types ────────────────────────────────────────────────

/** Where a referenced law stands. `enacted` and `in force` both occur in the data: rows not yet re-checked keep the older word. */
export type LegislationStatus =
  | 'enacted' | 'proposed' | 'expired' | 'withdrawn'
  | 'in force' | 'revoked' | 'replaced' | 'non-binding' | 'not checked';

/** Real-world legislation reference for a policy item. */
export interface LegislationRef {
  jurisdiction: string;      // e.g., "EU", "US-Federal", "California"
  instrument: string;        // e.g., "AI Act Art. 57-58", "EO-14110 §4.2"
  status: LegislationStatus;
  url?: string;
  /** The day the law took its status (YYYY-MM-DD). This and the fields below are absent on rows that were not checked (t/3249). */
  status_date?: string;
  /** The day the row was checked against its source (YYYY-MM-DD). */
  checked_at?: string;
  /** Set when the law covers only part of what the policy asks. */
  match?: 'partly';
  note?: string;
}

/** Extended policy entry with scoring and legislation fields. */
export interface ScoredPolicy {
  id: string;
  action: string;
  source_povs: string[];
  member_count: number;
  tags?: string[];
  consensus_score: number;
  score_components: {
    breadth: number;        // 0-1: member_count normalized
    cross_pov: number;      // 0-1: distinct POVs / 4 (max POVs including situations)
    debate_cited: number;   // 0-1: fraction of debates that cited this policy
    edge_support: number;   // 0-1: SUPPORTS/(SUPPORTS+CONTRADICTS) ratio
  };
  real_world_refs?: LegislationRef[];
  status?: 'active' | 'superseded' | 'merged' | 'archived';
  superseded_by?: string;
  merged_into?: string;
  last_refined_at?: string;
  framing_count_at_refinement?: number;
}

/** Raw policy entry from policy_actions.json. */
export interface RawPolicy {
  id: string;
  action: string;
  source_povs?: string[];
  member_count?: number;
  tags?: string[];
  real_world_refs?: LegislationRef[];
  status?: string;
  superseded_by?: string;
  merged_into?: string;
  last_refined_at?: string;
  framing_count_at_refinement?: number;
}

// ── Consensus scoring ────────────────────────────────────

/**
 * Compute consensus scores for all policies.
 *
 * @param policies - Raw policy entries from the registry
 * @param edges - All edges (for SUPPORTS/CONTRADICTS analysis involving policy-connected nodes)
 * @param debatePolicyRefs - Map of debate_id → set of pol-NNN IDs cited in that debate
 */
export function computeConsensusScoresIn(
  ctx: TopicContext,
  policies: RawPolicy[],
  edges?: Array<{ source: string; target: string; type: string }>,
  debatePolicyRefs?: Map<string, Set<string>>,
): ScoredPolicy[] {
  const maxMemberCount = Math.max(1, ...policies.map(p => p.member_count ?? 0));
  const totalDebates = debatePolicyRefs?.size ?? 0;
  // t/3251: a citation of a merged id counts for the policy kept in its place.
  const resolve = createPolicyIdResolver(policies);
  const citedByDebate = [...(debatePolicyRefs?.values() ?? [])].map(refs => new Set([...refs].map(resolve)));

  return policies.map(policy => {
    // Breadth: member_count normalized by the most-referenced policy
    const breadth = (policy.member_count ?? 0) / maxMemberCount;

    // Cross-POV: distinct POVs out of the possible ones: the topic's camps and the situations (4 for the built-in AI topic)
    const povs = new Set(policy.source_povs ?? []);
    const crossPov = Math.min(1, povs.size / (ctx.camps.length + 1));

    // Debate citation: fraction of debates that referenced this policy
    let debateCited = 0;
    if (totalDebates > 0) debateCited = citedByDebate.filter(refs => refs.has(policy.id)).length / totalDebates;

    // Edge support ratio: among edges involving nodes that reference this policy,
    // what fraction are SUPPORTS vs CONTRADICTS?
    let edgeSupport = 0.5; // neutral default
    if (edges && edges.length > 0) {
      // Simplified: count edges where source or target contains this policy's POV prefix
      // Full implementation would cross-reference node-to-policy mappings
      const policyPovPrefixes = (policy.source_povs ?? []).map(p => ctx.campByKey(p)?.nodePrefix ?? p + '-');

      let supports = 0;
      let contradicts = 0;
      for (const edge of edges) {
        const involvesPolicy = policyPovPrefixes.some(
          pfx => edge.source.startsWith(pfx) || edge.target.startsWith(pfx),
        );
        if (!involvesPolicy) continue;
        if (edge.type === 'SUPPORTS') supports++;
        else if (edge.type === 'ASSUMES') supports += 0.5;
        else if (edge.type === 'CONTRADICTS') contradicts++;
      }
      const total = supports + contradicts;
      if (total > 0) edgeSupport = supports / total;
    }

    // Composite: weighted average
    const consensus_score =
      0.30 * breadth +
      0.35 * crossPov +
      0.20 * debateCited +
      0.15 * edgeSupport;

    return {
      ...policy,
      source_povs: policy.source_povs ?? [],
      member_count: policy.member_count ?? 0,
      consensus_score: Math.round(consensus_score * 100) / 100,
      score_components: {
        breadth: Math.round(breadth * 100) / 100,
        cross_pov: Math.round(crossPov * 100) / 100,
        debate_cited: Math.round(debateCited * 100) / 100,
        edge_support: Math.round(edgeSupport * 100) / 100,
      },
    } as ScoredPolicy;
  }).sort((a, b) => b.consensus_score - a.consensus_score);
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use computeConsensusScoresIn(ctx, ...). */
export function computeConsensusScores(
  policies: RawPolicy[],
  edges?: Array<{ source: string; target: string; type: string }>,
  debatePolicyRefs?: Map<string, Set<string>>,
): ScoredPolicy[] {
  return computeConsensusScoresIn(BUILTIN_AI_CONTEXT, policies, edges, debatePolicyRefs);
}

/**
 * Get the top N policies by consensus score.
 */
export function topPolicies(scored: ScoredPolicy[], n: number = 10): ScoredPolicy[] {
  return scored.filter(p => !isRetiredPolicy(p)).slice(0, n);
}
