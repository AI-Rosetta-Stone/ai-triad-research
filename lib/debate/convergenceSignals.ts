// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type {
  SpeakerId,
  DebatePhase,
  TranscriptEntry,
  ArgumentNetworkNode,
  ArgumentNetworkEdge,
  ConvergenceSignals,
  ConvergenceTracker,
  ProcessRewardEntry,
  TurnValidation,
  TrackedCrux,
} from './types.js';
import { wordOverlap, getMoveName, ATTACK_MOVES, SUPPORT_MOVES } from './helpers.js';
import type { MoveAnnotation } from './helpers.js';
import { computeQbafStrengths } from './qbaf.js';
import type { QbafNode, QbafEdge } from './qbaf.js';
import { cosineSimilarity } from './taxonomyRelevance.js';
import { SEMANTIC_RECYCLING_THRESHOLD } from './constants.js';

export { SEMANTIC_RECYCLING_THRESHOLD };
export const ARCO_DRIFT_THRESHOLD = 0.5;
/** Below this max-clause-similarity, the turn is considered to engage with
 *  no clause of the resolution — i.e., a candidate for redirect. */
export const CLAUSE_ENGAGEMENT_FLOOR = 0.45;

function computeMovePolarity(moveNames: string[]) {
  let confrontational = 0;
  let collaborative = 0;
  for (const move of moveNames) {
    const normalized = move.toUpperCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
    const hyphenated = normalized.replace(/ /g, '-');
    if (ATTACK_MOVES.has(normalized) || ATTACK_MOVES.has(hyphenated)) confrontational++;
    if (SUPPORT_MOVES.has(normalized) || SUPPORT_MOVES.has(hyphenated)) collaborative++;
  }
  const total = confrontational + collaborative;
  return { confrontational, collaborative, ratio: total > 0 ? collaborative / total : 0 };
}

function computeEngagement(entryId: string, nodes: ArgumentNetworkNode[], edges: ArgumentNetworkEdge[]) {
  const turnNodes = nodes.filter(node => node.source_entry_id === entryId);
  const turnNodeIds = new Set(turnNodes.map(node => node.id));
  let targeted = 0;
  let standalone = 0;
  for (const node of turnNodes) {
    const hasEdge = edges.some(edge =>
      (edge.source === node.id && !turnNodeIds.has(edge.target)) ||
      (edge.target === node.id && !turnNodeIds.has(edge.source)),
    );
    if (hasEdge) targeted++;
    else standalone++;
  }
  return { turnNodes, turnNodeIds, targeted, standalone, ratio: targeted + standalone > 0 ? targeted / (targeted + standalone) : 0 };
}

function computeSelfOverlap(entry: TranscriptEntry | undefined, priorEntries: TranscriptEntry[]) {
  let avgSelfOverlap = 0;
  let maxSelfOverlap = 0;
  if (entry && priorEntries.length > 0) {
    for (const previous of priorEntries) {
      const overlap = wordOverlap(entry.content, previous.content);
      avgSelfOverlap += overlap;
      if (overlap > maxSelfOverlap) maxSelfOverlap = overlap;
    }
    avgSelfOverlap /= priorEntries.length;
  }
  return { avgSelfOverlap, maxSelfOverlap };
}

function computeSemanticRecycling(entryId: string, priorEntries: TranscriptEntry[], turnEmbeddings?: Map<string, number[]>) {
  if (!turnEmbeddings) return { semanticMaxSimilarity: undefined, semanticallyRecycled: undefined };
  const currentEmbed = turnEmbeddings.get(entryId);
  if (!currentEmbed) return { semanticMaxSimilarity: undefined, semanticallyRecycled: undefined };
  let maxSimilarity = 0;
  for (const previous of priorEntries) {
    const previousEmbed = turnEmbeddings.get(previous.id);
    if (previousEmbed) maxSimilarity = Math.max(maxSimilarity, cosineSimilarity(currentEmbed, previousEmbed));
  }
  return {
    semanticMaxSimilarity: maxSimilarity > 0 ? maxSimilarity : undefined,
    semanticallyRecycled: maxSimilarity > 0 ? maxSimilarity >= SEMANTIC_RECYCLING_THRESHOLD : undefined,
  };
}

function resolveArgumentStrengths(nodes: ArgumentNetworkNode[], edges: ArgumentNetworkEdge[], precomputed?: Map<string, number>): Map<string, number> {
  if (precomputed) return precomputed;
  const qbafNodes: QbafNode[] = nodes.map(node => ({ id: node.id, base_strength: node.base_strength ?? 0.5 }));
  const qbafEdges: QbafEdge[] = edges
    .filter(edge => edge.type === 'supports' || edge.type === 'attacks')
    .map(edge => ({ source: edge.source, target: edge.target, type: edge.type as 'attacks' | 'supports', weight: edge.weight ?? 0.5, attack_type: edge.attack_type }));
  return computeQbafStrengths(qbafNodes, qbafEdges).strengths;
}

function findStrongestOpposition(
  speaker: SpeakerId,
  nodes: ArgumentNetworkNode[],
  edges: ArgumentNetworkEdge[],
  strengths: Map<string, number>,
) {
  const speakerNodeIds = new Set(nodes.filter(node => node.speaker === speaker).map(node => node.id));
  const attacksOnSpeaker = edges.filter(edge => edge.type === 'attacks' && speakerNodeIds.has(edge.target));
  let strongestOpposing: ConvergenceSignals['dominant_counterargument'] = null;
  for (const attack of attacksOnSpeaker) {
    const strength = strengths.get(attack.source) ?? 0.5;
    const attackerNode = nodes.find(node => node.id === attack.source);
    if (!strongestOpposing || strength > strongestOpposing.strength) {
      strongestOpposing = {
        node_id: attack.source,
        strength,
        attacker: (attackerNode?.speaker as string) ?? 'unknown',
        bdi_category: attackerNode?.bdi_category,
      };
    }
  }
  return { strongestOpposing, attacksOnSpeaker };
}

function computeConcessionOpportunity(moveNames: string[], attacks: ArgumentNetworkEdge[], strengths: Map<string, number>) {
  const strongAttacksFaced = attacks.filter(edge => (strengths.get(edge.source) ?? 0.5) >= 0.6).length;
  const concessionUsed = moveNames.some(move => {
    const normalized = move.toUpperCase().replace(/[_]/g, '-').trim();
    return SUPPORT_MOVES.has(normalized) || SUPPORT_MOVES.has(normalized.replace(/-/g, ' '));
  });
  const outcome: ConvergenceSignals['concession_opportunity']['outcome'] = strongAttacksFaced === 0 ? 'none' : concessionUsed ? 'taken' : 'missed';
  return { strong_attacks_faced: strongAttacksFaced, concession_used: concessionUsed, outcome };
}

function computePositionDrift(entry: TranscriptEntry | undefined, speaker: SpeakerId, transcript: TranscriptEntry[], existingSignals: ConvergenceSignals[]) {
  const openingEntry = transcript.find(candidate => candidate.speaker === speaker && candidate.type === 'opening');
  const overlapWithOpening = openingEntry && entry ? wordOverlap(entry.content, openingEntry.content) : 0;
  const priorDelta = existingSignals.filter(signal => signal.speaker === speaker).slice(-1)[0]?.position_drift;
  return { overlap_with_opening: overlapWithOpening, drift: priorDelta ? Math.abs(overlapWithOpening - priorDelta.overlap_with_opening) : 0 };
}

function computeCruxSignals(
  cruxTracker: TrackedCrux[] | undefined,
  turnNodes: ArgumentNetworkNode[],
  turnNodeIds: Set<string>,
  edges: ArgumentNetworkEdge[],
  round: number,
  existingSignals: ConvergenceSignals[],
  speaker: SpeakerId,
  collaborative: number,
) {
  let usedThisTurn = false;
  if (cruxTracker && cruxTracker.length > 0) {
    const currentTurn = turnNodes.length > 0 ? turnNodes[0].turn_number : round;
    const cruxIds = new Set(cruxTracker.map(crux => crux.id));
    usedThisTurn = cruxTracker.some(crux =>
      crux.attacking_claim_ids.some(id => turnNodeIds.has(id)) || crux.history.some(history => history.turn === currentTurn),
    ) || edges.some(edge =>
      (turnNodeIds.has(edge.source) && cruxIds.has(edge.target)) || (turnNodeIds.has(edge.target) && cruxIds.has(edge.source)),
    );
  }
  const priorSignals = existingSignals.filter(signal => signal.speaker === speaker);
  const cumulativeCount = priorSignals.reduce((count, signal) => count + (signal.crux_engagement_rate.used_this_turn ? 1 : 0), 0) + (usedThisTurn ? 1 : 0);
  const priorFollowThrough = priorSignals.length > 0 ? priorSignals[priorSignals.length - 1].crux_engagement_rate.cumulative_follow_through : 0;
  return {
    used_this_turn: usedThisTurn,
    cumulative_count: cumulativeCount,
    cumulative_follow_through: priorFollowThrough + (usedThisTurn && collaborative > 0 ? 1 : 0),
  };
}

function samePhaseArcoValues(currentPhase: string | undefined, existingSignals: ConvergenceSignals[], transcript: TranscriptEntry[]): number[] {
  const values: number[] = [];
  for (const signal of existingSignals) {
    if (!signal.arco) continue;
    const signalEntry = transcript.find(entry => entry.id === signal.entry_id);
    const signalMeta = signalEntry?.metadata as Record<string, unknown> | undefined;
    const signalPhase = (signalMeta?.debate_phase as string) ?? (signalMeta?.phase as string);
    if (signalPhase === currentPhase || (!currentPhase && !signalPhase)) values.push(signal.arco.turn_similarity);
  }
  return values;
}

function computeArco(
  entryId: string,
  meta: Record<string, unknown> | undefined,
  existingSignals: ConvergenceSignals[],
  transcript: TranscriptEntry[],
  topicEmbedding?: number[],
  turnEmbeddings?: Map<string, number[]>,
): ConvergenceSignals['arco'] {
  if (!topicEmbedding || !turnEmbeddings) return undefined;
  const currentEmbed = turnEmbeddings.get(entryId);
  if (!currentEmbed) return undefined;
  const turnSimilarity = cosineSimilarity(currentEmbed, topicEmbedding);
  const currentPhase = (meta?.debate_phase as string) ?? (meta?.phase as string);
  const samePhaseArcos = samePhaseArcoValues(currentPhase, existingSignals, transcript);
  samePhaseArcos.push(turnSimilarity);
  const phaseMean = samePhaseArcos.reduce((sum, value) => sum + value, 0) / samePhaseArcos.length;
  return { turn_similarity: turnSimilarity, phase_mean: phaseMean, drift_warning: phaseMean < ARCO_DRIFT_THRESHOLD };
}

function computeClauseCoverage(entryId: string, clauseEmbeddings?: number[][], turnEmbeddings?: Map<string, number[]>): ConvergenceSignals['clause_coverage'] {
  if (!clauseEmbeddings || clauseEmbeddings.length === 0 || !turnEmbeddings) return undefined;
  const currentEmbed = turnEmbeddings.get(entryId);
  if (!currentEmbed) return undefined;
  let bestId: number | null = null;
  let bestSimilarity = -Infinity;
  for (let index = 0; index < clauseEmbeddings.length; index++) {
    const similarity = cosineSimilarity(currentEmbed, clauseEmbeddings[index]);
    if (similarity > bestSimilarity) {
      bestSimilarity = similarity;
      bestId = index;
    }
  }
  const noClauseEngaged = bestSimilarity < CLAUSE_ENGAGEMENT_FLOOR;
  return { best_clause_id: noClauseEngaged ? null : bestId, best_similarity: bestSimilarity, no_clause_engaged: noClauseEngaged };
}

export function computeConvergenceSignals(
  entryId: string,
  speaker: SpeakerId,
  transcript: TranscriptEntry[],
  nodes: ArgumentNetworkNode[],
  edges: ArgumentNetworkEdge[],
  existingSignals: ConvergenceSignals[],
  turnEmbeddings?: Map<string, number[]>,
  precomputedStrengths?: Map<string, number>,
  topicEmbedding?: number[],
  clauseEmbeddings?: number[][],
  cruxTracker?: TrackedCrux[],
): ConvergenceSignals {
  const entryIdx = transcript.findIndex(e => e.id === entryId);
  const entry = transcript[entryIdx];
  const meta = entry?.metadata as Record<string, unknown> | undefined;
  const moveTypes: (string | MoveAnnotation)[] = (meta?.move_types as (string | MoveAnnotation)[]) ?? [];
  const moveNames = moveTypes.map(m => getMoveName(m));

  const round = entryIdx + 1;

  const { confrontational, collaborative, ratio: moveRatio } = computeMovePolarity(moveNames);
  const { turnNodes, turnNodeIds, targeted, standalone, ratio: engagementRatio } = computeEngagement(entryId, nodes, edges);

  // 3. Recycling rate — word overlap of this turn's content vs previous turns by same speaker
  const RECYCLING_LOOKBACK = 10;
  const allPriorSpeaker = transcript.slice(0, entryIdx).filter(e => e.speaker === speaker);
  const priorSpeakerEntries = allPriorSpeaker.slice(-RECYCLING_LOOKBACK);
  const { avgSelfOverlap, maxSelfOverlap } = computeSelfOverlap(entry, priorSpeakerEntries);
  const { semanticMaxSimilarity, semanticallyRecycled } = computeSemanticRecycling(entryId, priorSpeakerEntries, entry ? turnEmbeddings : undefined);

  const strengths = resolveArgumentStrengths(nodes, edges, precomputedStrengths);
  const { strongestOpposing, attacksOnSpeaker } = findStrongestOpposition(speaker, nodes, edges, strengths);
  const concessionOpportunity = computeConcessionOpportunity(moveNames, attacksOnSpeaker, strengths);

  const positionDrift = computePositionDrift(entry, speaker, transcript, existingSignals);

  // 7. Crux rate — structural detection: did this turn's AN nodes engage any tracked crux?
  // A crux is "engaged this turn" if:
  //   (a) any of its attacking_claim_ids were produced in this entry, OR
  //   (b) a crux transitioned state at the current turn number, OR
  //   (c) any edge connects a turn node to a crux node (covers new attackers
  //       added after crux identification — attacking_claim_ids is frozen at
  //       identification time and misses later engagement).
  const cruxEngagement = computeCruxSignals(cruxTracker, turnNodes, turnNodeIds, edges, round, existingSignals, speaker, collaborative);

  const arco = computeArco(entryId, meta, existingSignals, transcript, topicEmbedding, turnEmbeddings);
  const clauseCoverage = computeClauseCoverage(entryId, clauseEmbeddings, turnEmbeddings);

  return {
    entry_id: entryId,
    round,
    speaker,
    move_polarity: { confrontational, collaborative, ratio: moveRatio },
    dialectical_engagement: { targeted, standalone, ratio: engagementRatio },
    argument_redundancy: { avg_self_overlap: avgSelfOverlap, max_self_overlap: maxSelfOverlap, semantic_max_similarity: semanticMaxSimilarity, semantically_recycled: semanticallyRecycled },
    dominant_counterargument: strongestOpposing,
    concession_opportunity: concessionOpportunity,
    position_drift: positionDrift,
    crux_engagement_rate: cruxEngagement,
    arco,
    clause_coverage: clauseCoverage,
  };
}

// ── Concession-driven convergence boost ──────────────────
export const CONCESSION_CONVERGENCE_BOOST = 0.15;

/**
 * Boost convergence tracker scores when a concession event is detected.
 * A concession (CONCEDE AND PIVOT) is the strongest convergence signal —
 * the debater explicitly acknowledges the opponent's point. The QBAF-only
 * convergence computation misses this because the revised position uses
 * different vocabulary, causing embedding dissimilarity.
 *
 * Returns IDs of issues that were boosted.
 */
export const CRUX_CONCESSION_BOOST_MULTIPLIER = 1.5;

function updateIssueConvergence(issue: ConvergenceTracker['issues'][number], boost: number, turnNumber: number): void {
  issue.convergence = Math.min(1, (issue.convergence ?? 0) + boost);
  const lastHistory = issue.history[issue.history.length - 1];
  if (lastHistory && lastHistory.turn === turnNumber) lastHistory.value = issue.convergence;
  else issue.history.push({ turn: turnNumber, value: issue.convergence });
}

export function boostConvergenceOnConcession(
  tracker: ConvergenceTracker,
  sig: ConvergenceSignals,
  entryId: string,
  speaker: SpeakerId,
  nodes: readonly ArgumentNetworkNode[],
  edges: readonly ArgumentNetworkEdge[],
  turnNumber: number,
  cruxClaimIds?: ReadonlySet<string>,
): string[] {
  if (sig.concession_opportunity.outcome !== 'taken') return [];

  const turnNodeIds = new Set(
    nodes.filter(n => n.source_entry_id === entryId).map(n => n.id),
  );
  const speakerNodeIds = new Set(
    nodes.filter(n => n.speaker === speaker).map(n => n.id),
  );

  const neighborhood = new Set<string>(turnNodeIds);
  for (const id of speakerNodeIds) neighborhood.add(id);
  for (const e of edges) {
    if (turnNodeIds.has(e.source)) neighborhood.add(e.target);
    if (turnNodeIds.has(e.target)) neighborhood.add(e.source);
  }

  const boostedIssueIds: string[] = [];
  for (const issue of tracker.issues) {
    const engaged = issue.claim_ids.some(id => neighborhood.has(id));
    if (!engaged) continue;

    const isCruxLinked = cruxClaimIds ? issue.claim_ids.some(id => cruxClaimIds.has(id)) : false;
    const boost = isCruxLinked
      ? CONCESSION_CONVERGENCE_BOOST * CRUX_CONCESSION_BOOST_MULTIPLIER
      : CONCESSION_CONVERGENCE_BOOST;
    updateIssueConvergence(issue, boost, turnNumber);
    boostedIssueIds.push(issue.id);
  }

  return boostedIssueIds;
}

// ── CONVERGES_WITH taxonomy edge boost ──────────────────
export const CONVERGES_WITH_BOOST = 0.10;

/**
 * Boost convergence tracker scores when CONVERGES_WITH taxonomy edges link
 * argument network nodes on both sides of a tracker issue.
 *
 * Bridges taxonomy-level convergence into the debate convergence tracker
 * via ArgumentNetworkNode.taxonomy_refs.
 *
 * Returns IDs of issues that were boosted.
 */
function buildConvergentPairs(
  taxonomyEdges: readonly { source: string; target: string; type: string; status?: string }[],
  argumentNodes: readonly ArgumentNetworkNode[],
) {
  const convergesEdges = taxonomyEdges.filter(edge => edge.type === 'CONVERGES_WITH' && edge.status !== 'rejected');
  const taxToAN = new Map<string, Set<string>>();
  for (const node of argumentNodes) {
    if (!node.taxonomy_refs) continue;
    for (const ref of node.taxonomy_refs) {
      if (!taxToAN.has(ref)) taxToAN.set(ref, new Set());
      taxToAN.get(ref)!.add(node.id);
    }
  }
  const pairs: { sourceANIds: Set<string>; targetANIds: Set<string> }[] = [];
  for (const edge of convergesEdges) {
    const sourceANIds = taxToAN.get(edge.source);
    const targetANIds = taxToAN.get(edge.target);
    if (sourceANIds && targetANIds) pairs.push({ sourceANIds, targetANIds });
  }
  return pairs;
}

export function boostConvergenceFromTaxonomyEdges(
  tracker: ConvergenceTracker,
  taxonomyEdges: readonly { source: string; target: string; type: string; status?: string }[],
  argumentNodes: readonly ArgumentNetworkNode[],
  turnNumber: number,
): string[] {
  const convergentPairs = buildConvergentPairs(taxonomyEdges, argumentNodes);
  if (convergentPairs.length === 0) return [];

  const boostedIssueIds: string[] = [];
  for (const issue of tracker.issues) {
    const engaged = convergentPairs.some(
      pair =>
        issue.claim_ids.some(id => pair.sourceANIds.has(id)) &&
        issue.claim_ids.some(id => pair.targetANIds.has(id)),
    );
    if (!engaged) continue;

    updateIssueConvergence(issue, CONVERGES_WITH_BOOST, turnNumber);
    boostedIssueIds.push(issue.id);
  }

  return boostedIssueIds;
}

// ── Process reward computation (PRM) ─────────────────────
// Computes a continuous [0,1] per-turn quality score from convergence signals
// and turn validation grounding. This is the "process reward" in PRM terms:
// each debate turn is an intermediate reasoning step evaluated independently
// of the final debate outcome.

/** Default component weights for the process reward composite. */
export const PROCESS_REWARD_WEIGHTS = {
  engagement:      0.20,
  novelty:         0.20,
  consistency:     0.20,
  grounding:       0.15,
  move_quality:    0.10,
  crux_relevance:  0.15,
} as const;

export interface ProcessRewardInput {
  convergenceSignals: ConvergenceSignals;
  turnValidation: TurnValidation;
  phase: DebatePhase;
  /** Number of dialectical moves in this turn. */
  moveCount: number;
  /** Number of moves in the prior turn by the same speaker (for diversity). */
  priorMoveCount?: number;
  /** Number of taxonomy refs attached to this turn. */
  taxonomyRefCount: number;
}

/**
 * Compute a continuous process reward from convergence signals, turn
 * validation, and move metadata.
 *
 * Components (each in [0,1]):
 *  - engagement:    dialectical_engagement.ratio (are claims targeting prior arguments?)
 *  - novelty:       1 - argument_redundancy (is the turn saying something new?)
 *  - consistency:   concession coherence (did the debater concede when warranted?)
 *  - grounding:     taxonomy ref density, boosted by validation grounding pass
 *  - move_quality:  move diversity + phase-appropriate disposition
 */
function computeConsistency(sig: ConvergenceSignals): number {
  const outcome = sig.concession_opportunity?.outcome ?? 'none';
  return outcome === 'taken' ? 1.0 : outcome === 'missed' ? 0.3 : 0.7;
}

function computeGrounding(input: ProcessRewardInput): number {
  const refDensity = Math.min(1, input.taxonomyRefCount / 5);
  const boost = input.turnValidation.dimensions.grounding.pass ? 0.2 : 0;
  return Math.min(1, refDensity + boost);
}

function computeMoveQuality(input: ProcessRewardInput): number {
  const moveRatio = input.convergenceSignals.move_polarity?.ratio ?? 0.5;
  const phaseAppropriate = input.phase === 'concluding'
    ? moveRatio
    : input.phase === 'confrontation'
      ? 1 - moveRatio
      : 0.5 + 0.5 * (moveRatio - 0.5);
  const diversityBonus = input.priorMoveCount != null && input.moveCount !== input.priorMoveCount ? 0.1 : 0;
  return Math.min(1, phaseAppropriate + diversityBonus);
}

function computeCruxRelevance(sig: ConvergenceSignals): number {
  const crux = sig.crux_engagement_rate;
  if (!crux.used_this_turn) return 0.5;
  const followThrough = crux.cumulative_count > 0 ? crux.cumulative_follow_through / crux.cumulative_count : 0;
  return Math.min(1, 0.7 + followThrough * 0.3);
}

export function computeProcessReward(input: ProcessRewardInput): { score: number; components: ProcessRewardEntry['components'] } {
  const w = PROCESS_REWARD_WEIGHTS;
  const sig = input.convergenceSignals;

  // 1. Engagement — ratio of targeted to standalone claims
  const engagement = sig.dialectical_engagement?.ratio ?? 0;

  // 2. Novelty — inverse of recycling rate (prefer semantic if available)
  const recycling = sig.argument_redundancy?.semantic_max_similarity
    ?? sig.argument_redundancy?.avg_self_overlap
    ?? 0;
  const novelty = Math.max(0, 1 - recycling);

  const consistency = computeConsistency(sig);
  const grounding = computeGrounding(input);
  const move_quality = computeMoveQuality(input);
  const crux_relevance = computeCruxRelevance(sig);

  const score =
    w.engagement * engagement +
    w.novelty * novelty +
    w.consistency * consistency +
    w.grounding * grounding +
    w.move_quality * move_quality +
    w.crux_relevance * crux_relevance;

  return { score, components: { engagement, novelty, consistency, grounding, move_quality, crux_relevance } };
}

// ── Anti-sycophancy: 3-tier uncertainty metric (t/26) ─────────────

/** Weights for the uncertainty composite. */
const UNCERTAINTY_WEIGHTS = {
  intra_agent: 0.30,
  inter_agent: 0.40,
  system_level: 0.30,
} as const;

/** Composite threshold above which agreement is considered suspicious. */
const COLLAPSE_THRESHOLD = 0.55;

/** Concession rate gap between most- and least-conceding speakers that triggers a warning. */
export const CONCESSION_ASYMMETRY_THRESHOLD = 0.35;

export interface UncertaintyMetric {
  /** Self-contradiction score: agents attacking their own prior claims. */
  intra_agent: number;
  /** Premature agreement: all agents cooperative without genuine engagement. */
  inter_agent: number;
  /** Weak argumentation: low QBAF scores across the board. */
  system_level: number;
  /** Weighted composite of the three tiers. */
  composite: number;
  /** True when composite exceeds threshold AND agreement appears superficial. */
  collapse_warning: boolean;
  /** True when the gap between most- and least-conceding speakers exceeds CONCESSION_ASYMMETRY_THRESHOLD. */
  concession_asymmetry_warning: boolean;
  /** Per-speaker concession rates: fraction of each speaker's support edges vs total edges. */
  concession_rates_per_speaker?: Record<string, number>;
}

/**
 * Compute a 3-tier uncertainty metric to detect premature consensus collapse.
 *
 * - Intra-agent: self-contradiction (same speaker's nodes attacking each other)
 * - Inter-agent: premature agreement (high support ratio + low engagement depth)
 * - System-level: weak arguments (low mean QBAF computed_strength)
 *
 * Uses only data already available in the convergence signal pipeline.
 */
type UncertaintyNode = { id: string; speaker: string; computed_strength?: number; base_strength?: number };
type UncertaintyEdge = { source: string; target: string; type: 'supports' | 'attacks' };

function buildSpeakerNodeSets(nodes: readonly UncertaintyNode[]): Map<string, Set<string>> {
  const speakerNodeSets = new Map<string, Set<string>>();
  for (const node of nodes) {
    if (node.speaker === 'system' || node.speaker === 'document' || node.speaker === 'user') continue;
    if (!speakerNodeSets.has(node.speaker)) speakerNodeSets.set(node.speaker, new Set());
    speakerNodeSets.get(node.speaker)!.add(node.id);
  }
  return speakerNodeSets;
}

function computeIntraAgentUncertainty(edges: readonly UncertaintyEdge[], speakerNodeSets: Map<string, Set<string>>, drift: number): number {
  let selfAttackCount = 0;
  for (const edge of edges) {
    for (const [, nodeSet] of speakerNodeSets) {
      if (nodeSet.has(edge.source) && nodeSet.has(edge.target) && edge.type === 'attacks') {
        selfAttackCount++;
        break;
      }
    }
  }
  const selfAttackRate = edges.length > 0 ? selfAttackCount / edges.length : 0;
  return Math.min(1, selfAttackRate * 3 + Math.min(1, drift * 2) * 0.3);
}

function computeInterAgentUncertainty(
  edges: readonly UncertaintyEdge[],
  convergenceSignals: { argument_redundancy: { avg_self_overlap: number; semantic_max_similarity?: number }; dialectical_engagement: { ratio: number } },
  phase: string,
) {
  const supportEdges = edges.filter(edge => edge.type === 'supports').length;
  const attackEdges = edges.filter(edge => edge.type === 'attacks').length;
  const supportRatio = supportEdges + attackEdges > 0 ? supportEdges / (supportEdges + attackEdges) : 0;
  const lowEngagement = 1 - convergenceSignals.dialectical_engagement.ratio;
  const highRecycling = convergenceSignals.argument_redundancy.semantic_max_similarity ?? convergenceSignals.argument_redundancy.avg_self_overlap;
  const phaseMultiplier = phase === 'argumentation' ? 1.2 : phase === 'confrontation' ? 1.5 : 0.6;
  const interAgent = Math.min(1, (supportRatio * 0.4 + lowEngagement * 0.3 + highRecycling * 0.3) * phaseMultiplier);
  return { supportRatio, interAgent };
}

function computeSystemUncertainty(nodes: readonly UncertaintyNode[]): number {
  const debaterNodes = nodes.filter(node => node.speaker !== 'system' && node.speaker !== 'document' && node.speaker !== 'user');
  if (debaterNodes.length === 0) return Math.min(1, (1 - 0.5) * 0.6);
  const totalStrength = debaterNodes.reduce((sum, node) => sum + (node.computed_strength ?? node.base_strength ?? 0.5), 0);
  const meanStrength = totalStrength / debaterNodes.length;
  const weakFraction = debaterNodes.filter(node => (node.computed_strength ?? node.base_strength ?? 0.5) < 0.3).length / debaterNodes.length;
  return Math.min(1, (1 - meanStrength) * 0.6 + weakFraction * 0.4);
}

function computeConcessionRates(edges: readonly UncertaintyEdge[], speakerNodeSets: Map<string, Set<string>>) {
  const rates: Record<string, number> = {};
  for (const [speaker, nodeSet] of speakerNodeSets) {
    let supports = 0;
    let total = 0;
    for (const edge of edges) {
      if (nodeSet.has(edge.source) && !nodeSet.has(edge.target)) {
        total++;
        if (edge.type === 'supports') supports++;
      }
    }
    rates[speaker] = total > 0 ? supports / total : 0;
  }
  return rates;
}

export function computeUncertaintyMetric(
  nodes: readonly { id: string; speaker: string; computed_strength?: number; base_strength?: number }[],
  edges: readonly { source: string; target: string; type: 'supports' | 'attacks' }[],
  convergenceSignals: {
    argument_redundancy: { avg_self_overlap: number; semantic_max_similarity?: number };
    dialectical_engagement: { ratio: number };
    position_drift: { drift: number };
    concession_opportunity: { outcome: string; strong_attacks_faced: number };
  },
  phase: string,
): UncertaintyMetric {
  const speakerNodeSets = buildSpeakerNodeSets(nodes);
  const intra_agent = computeIntraAgentUncertainty(edges, speakerNodeSets, convergenceSignals.position_drift.drift);

  const { supportRatio, interAgent: inter_agent } = computeInterAgentUncertainty(edges, convergenceSignals, phase);

  const system_level = computeSystemUncertainty(nodes);

  const composite =
    UNCERTAINTY_WEIGHTS.intra_agent * intra_agent +
    UNCERTAINTY_WEIGHTS.inter_agent * inter_agent +
    UNCERTAINTY_WEIGHTS.system_level * system_level;

  // Collapse warning: high uncertainty AND superficial agreement (high support ratio, low attacks)
  const collapse_warning = composite > COLLAPSE_THRESHOLD && supportRatio > 0.6;

  const concessionRates = computeConcessionRates(edges, speakerNodeSets);
  const rates = Object.values(concessionRates);
  const maxRate = rates.length > 0 ? Math.max(...rates) : 0;
  const minRate = rates.length > 0 ? Math.min(...rates) : 0;
  const concession_asymmetry_warning = rates.length >= 2 && (maxRate - minRate) > CONCESSION_ASYMMETRY_THRESHOLD;

  return { intra_agent, inter_agent, system_level, composite, collapse_warning, concession_asymmetry_warning, concession_rates_per_speaker: concessionRates };
}
