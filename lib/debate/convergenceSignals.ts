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

  // 1. Move disposition — uses canonical ATTACK_MOVES / SUPPORT_MOVES from helpers.ts
  const disposition = tallyMoveDisposition(moveNames);

  // 2. Engagement depth — targeted (edges from this turn's nodes to others) vs standalone
  const turnNodes = nodes.filter(n => n.source_entry_id === entryId);
  const turnNodeIds = new Set(turnNodes.map(n => n.id));
  const engagement = tallyEngagementDepth(turnNodes, edges, turnNodeIds);

  // 3. Recycling rate — word overlap of this turn's content vs previous turns by same speaker
  const RECYCLING_LOOKBACK = 10;
  const priorSpeakerEntries = transcript.slice(0, entryIdx)
    .filter(e => e.speaker === speaker)
    .slice(-RECYCLING_LOOKBACK);
  const selfRecycling = computeSelfRecycling(priorSpeakerEntries, entry);

  // 3b. Semantic recycling — embedding-based similarity between same-speaker turns
  const semRecycling = computeSemanticRecycling(turnEmbeddings, entryId, entry, priorSpeakerEntries);

  // 4. Strongest opposing argument — find the strongest attack against this speaker's nodes
  const strengths = computeStrengths(nodes, edges, precomputedStrengths);
  const speakerNodeIds = new Set(nodes.filter(n => n.speaker === speaker).map(n => n.id));
  const attacksOnSpeaker = edges.filter(e => e.type === 'attacks' && speakerNodeIds.has(e.target));
  const strongestOpposing = findStrongestOpposing(attacksOnSpeaker, nodes, strengths);

  // 5. Concession opportunity — did speaker face strong attacks and use a concession move?
  const concession = computeConcessionOutcome(moveNames, attacksOnSpeaker, strengths);

  // 6. Position delta — word overlap between this turn and speaker's opening statement
  const positionDelta = computePositionDelta(transcript, speaker, entry, existingSignals);

  // 7. Crux rate — structural detection: did this turn's AN nodes engage any tracked crux?
  const cruxUsedThisTurn = detectCruxEngagement(cruxTracker, turnNodes, turnNodeIds, edges, round);
  const priorCruxSignals = existingSignals.filter(s => s.speaker === speaker);
  const cruxCumulative = tallyCruxCumulative(priorCruxSignals, cruxUsedThisTurn, disposition.collaborative);

  // 8. ArCo (Argument Coherence) — semantic relevance to debate topic
  const arco = computeArcoSignals(meta, existingSignals, transcript, topicEmbedding, turnEmbeddings, entryId);

  // 9. Clause coverage — which decomposed clause this turn most closely engages.
  const clauseCoverage = computeClauseCoverage(clauseEmbeddings, turnEmbeddings, entryId);

  return {
    entry_id: entryId,
    round,
    speaker,
    move_polarity: { confrontational: disposition.confrontational, collaborative: disposition.collaborative, ratio: disposition.moveRatio },
    dialectical_engagement: { targeted: engagement.targeted, standalone: engagement.standalone, ratio: engagement.engagementRatio },
    argument_redundancy: { avg_self_overlap: selfRecycling.avgSelfOverlap, max_self_overlap: selfRecycling.maxSelfOverlap, semantic_max_similarity: semRecycling.semanticMaxSimilarity, semantically_recycled: semRecycling.semanticallyRecycled },
    dominant_counterargument: strongestOpposing,
    concession_opportunity: { strong_attacks_faced: concession.strongAttacksFaced, concession_used: concession.concessionUsed, outcome: concession.outcome },
    position_drift: { overlap_with_opening: positionDelta.overlapWithOpening, drift: positionDelta.drift },
    crux_engagement_rate: { used_this_turn: cruxUsedThisTurn, cumulative_count: cruxCumulative.cumulativeCruxCount, cumulative_follow_through: cruxCumulative.cumulativeFollowThrough },
    arco,
    clause_coverage: clauseCoverage,
  };
}

// ── computeConvergenceSignals section computations (t/2654: one helper per
//    numbered section so each stays at McCabe complexity ≤ 10) ──────────

interface MoveDisposition { confrontational: number; collaborative: number; moveRatio: number }

function tallyMoveDisposition(moveNames: string[]): MoveDisposition {
  let confrontational = 0;
  let collaborative = 0;
  for (const m of moveNames) {
    const normalized = m.toUpperCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
    const hyphenated = normalized.replace(/ /g, '-');
    if (ATTACK_MOVES.has(normalized) || ATTACK_MOVES.has(hyphenated)) confrontational++;
    if (SUPPORT_MOVES.has(normalized) || SUPPORT_MOVES.has(hyphenated)) collaborative++;
  }
  const total = confrontational + collaborative;
  return { confrontational, collaborative, moveRatio: total > 0 ? collaborative / total : 0 };
}

interface EngagementDepth { targeted: number; standalone: number; engagementRatio: number }

function tallyEngagementDepth(
  turnNodes: ArgumentNetworkNode[],
  edges: ArgumentNetworkEdge[],
  turnNodeIds: Set<string>,
): EngagementDepth {
  let targeted = 0;
  let standalone = 0;
  for (const n of turnNodes) {
    const hasEdge = edges.some(e =>
      (e.source === n.id && !turnNodeIds.has(e.target)) ||
      (e.target === n.id && !turnNodeIds.has(e.source)),
    );
    if (hasEdge) targeted++;
    else standalone++;
  }
  return { targeted, standalone, engagementRatio: (targeted + standalone) > 0 ? targeted / (targeted + standalone) : 0 };
}

interface SelfRecycling { avgSelfOverlap: number; maxSelfOverlap: number }

function computeSelfRecycling(priorSpeakerEntries: TranscriptEntry[], entry: TranscriptEntry | undefined): SelfRecycling {
  let avgSelfOverlap = 0;
  let maxSelfOverlap = 0;
  if (priorSpeakerEntries.length > 0 && entry) {
    let sumOverlap = 0;
    for (const prev of priorSpeakerEntries) {
      const o = wordOverlap(entry.content, prev.content);
      sumOverlap += o;
      if (o > maxSelfOverlap) maxSelfOverlap = o;
    }
    avgSelfOverlap = sumOverlap / priorSpeakerEntries.length;
  }
  return { avgSelfOverlap, maxSelfOverlap };
}

interface SemanticRecycling { semanticMaxSimilarity: number | undefined; semanticallyRecycled: boolean | undefined }

function computeSemanticRecycling(
  turnEmbeddings: Map<string, number[]> | undefined,
  entryId: string,
  entry: TranscriptEntry | undefined,
  priorSpeakerEntries: TranscriptEntry[],
): SemanticRecycling {
  if (!turnEmbeddings || !entry) return { semanticMaxSimilarity: undefined, semanticallyRecycled: undefined };
  const currentEmbed = turnEmbeddings.get(entryId);
  if (!currentEmbed) return { semanticMaxSimilarity: undefined, semanticallyRecycled: undefined };
  let maxSim = 0;
  for (const prev of priorSpeakerEntries) {
    const prevEmbed = turnEmbeddings.get(prev.id);
    if (prevEmbed) {
      const sim = cosineSimilarity(currentEmbed, prevEmbed);
      if (sim > maxSim) maxSim = sim;
    }
  }
  if (maxSim > 0) {
    return { semanticMaxSimilarity: maxSim, semanticallyRecycled: maxSim >= SEMANTIC_RECYCLING_THRESHOLD };
  }
  return { semanticMaxSimilarity: undefined, semanticallyRecycled: undefined };
}

function computeStrengths(
  nodes: ArgumentNetworkNode[],
  edges: ArgumentNetworkEdge[],
  precomputedStrengths: Map<string, number> | undefined,
): Map<string, number> {
  if (precomputedStrengths) return precomputedStrengths;
  const qbafNodes: QbafNode[] = nodes.map(n => ({ id: n.id, base_strength: n.base_strength ?? 0.5 }));
  const qbafEdges: QbafEdge[] = edges
    .filter(e => e.type === 'supports' || e.type === 'attacks')
    .map(e => ({
      source: e.source, target: e.target,
      type: e.type as 'attacks' | 'supports',
      weight: e.weight ?? 0.5,
      attack_type: e.attack_type,
    }));
  return computeQbafStrengths(qbafNodes, qbafEdges).strengths;
}

function findStrongestOpposing(
  attacksOnSpeaker: ArgumentNetworkEdge[],
  nodes: ArgumentNetworkNode[],
  strengths: Map<string, number>,
): ConvergenceSignals['dominant_counterargument'] {
  let strongestOpposing: ConvergenceSignals['dominant_counterargument'] = null;
  for (const atk of attacksOnSpeaker) {
    const s = strengths.get(atk.source) ?? 0.5;
    const attackerNode = nodes.find(n => n.id === atk.source);
    if (!strongestOpposing || s > strongestOpposing.strength) {
      strongestOpposing = {
        node_id: atk.source,
        strength: s,
        attacker: (attackerNode?.speaker as string) ?? 'unknown',
        bdi_category: attackerNode?.bdi_category,
      };
    }
  }
  return strongestOpposing;
}

interface ConcessionOutcomeResult { strongAttacksFaced: number; concessionUsed: boolean; outcome: ConvergenceSignals['concession_opportunity']['outcome'] }

function computeConcessionOutcome(
  moveNames: string[],
  attacksOnSpeaker: ArgumentNetworkEdge[],
  strengths: Map<string, number>,
): ConcessionOutcomeResult {
  const strongAttacksFaced = attacksOnSpeaker.filter(e => (strengths.get(e.source) ?? 0.5) >= 0.6).length;
  const concessionUsed = moveNames.some(m => {
    const normalized = m.toUpperCase().replace(/[_]/g, '-').trim();
    return SUPPORT_MOVES.has(normalized) || SUPPORT_MOVES.has(normalized.replace(/-/g, ' '));
  });
  const outcome: ConvergenceSignals['concession_opportunity']['outcome'] =
    strongAttacksFaced === 0 ? 'none' : concessionUsed ? 'taken' : 'missed';
  return { strongAttacksFaced, concessionUsed, outcome };
}

interface PositionDelta { overlapWithOpening: number; drift: number }

function computePositionDelta(
  transcript: TranscriptEntry[],
  speaker: SpeakerId,
  entry: TranscriptEntry | undefined,
  existingSignals: ConvergenceSignals[],
): PositionDelta {
  const openingEntry = transcript.find(e => e.speaker === speaker && e.type === 'opening');
  const overlapWithOpening = (openingEntry && entry) ? wordOverlap(entry.content, openingEntry.content) : 0;
  const priorDelta = existingSignals.filter(s => s.speaker === speaker).slice(-1)[0]?.position_drift;
  const drift = priorDelta ? Math.abs(overlapWithOpening - priorDelta.overlap_with_opening) : 0;
  return { overlapWithOpening, drift };
}

function detectCruxEngagement(
  cruxTracker: TrackedCrux[] | undefined,
  turnNodes: ArgumentNetworkNode[],
  turnNodeIds: Set<string>,
  edges: ArgumentNetworkEdge[],
  round: number,
): boolean {
  // A crux is "engaged this turn" if:
  //   (a) any of its attacking_claim_ids were produced in this entry, OR
  //   (b) a crux transitioned state at the current turn number, OR
  //   (c) any edge connects a turn node to a crux node (covers new attackers
  //       added after crux identification — attacking_claim_ids is frozen at
  //       identification time and misses later engagement).
  if (!cruxTracker || cruxTracker.length === 0) return false;
  const currentTurn = turnNodes.length > 0 ? turnNodes[0].turn_number : round;
  const cruxIds = new Set(cruxTracker.map(c => c.id));
  return cruxTracker.some(crux =>
    crux.attacking_claim_ids.some(cid => turnNodeIds.has(cid)) ||
    crux.history.some(h => h.turn === currentTurn),
  ) || edges.some(e =>
    (turnNodeIds.has(e.source) && cruxIds.has(e.target)) ||
    (turnNodeIds.has(e.target) && cruxIds.has(e.source)),
  );
}

interface CruxCumulative { cumulativeCruxCount: number; cumulativeFollowThrough: number }

function tallyCruxCumulative(
  priorCruxSignals: ConvergenceSignals[],
  cruxUsedThisTurn: boolean,
  collaborative: number,
): CruxCumulative {
  const cumulativeCruxCount = priorCruxSignals.reduce((c, s) => c + (s.crux_engagement_rate.used_this_turn ? 1 : 0), 0) + (cruxUsedThisTurn ? 1 : 0);
  const priorFollowThrough = priorCruxSignals.length > 0
    ? priorCruxSignals[priorCruxSignals.length - 1].crux_engagement_rate.cumulative_follow_through
    : 0;
  const followedThroughThisTurn = cruxUsedThisTurn && collaborative > 0 ? 1 : 0;
  return { cumulativeCruxCount, cumulativeFollowThrough: priorFollowThrough + followedThroughThisTurn };
}

/** Read-time phase shim: 'debate_phase' first, legacy 'phase' fallback. */
function resolveMetaPhase(meta: Record<string, unknown> | undefined): string | undefined {
  return (meta?.debate_phase as string) ?? (meta?.phase as string);
}

function collectSamePhaseArcos(
  existingSignals: ConvergenceSignals[],
  transcript: TranscriptEntry[],
  currentPhase: string | undefined,
): number[] {
  const samePhaseArcos: number[] = [];
  for (const sig of existingSignals) {
    if (sig.arco) {
      const sigEntry = transcript.find(e => e.id === sig.entry_id);
      const sigMeta = sigEntry?.metadata as Record<string, unknown> | undefined;
      const sigPhase = resolveMetaPhase(sigMeta);
      if (sigPhase === currentPhase || (!currentPhase && !sigPhase)) {
        samePhaseArcos.push(sig.arco.turn_similarity);
      }
    }
  }
  return samePhaseArcos;
}

function computeArcoSignals(
  meta: Record<string, unknown> | undefined,
  existingSignals: ConvergenceSignals[],
  transcript: TranscriptEntry[],
  topicEmbedding: number[] | undefined,
  turnEmbeddings: Map<string, number[]> | undefined,
  entryId: string,
): ConvergenceSignals['arco'] {
  if (!topicEmbedding || !turnEmbeddings) return undefined;
  const currentEmbed = turnEmbeddings.get(entryId);
  if (!currentEmbed) return undefined;
  const turnSimilarity = cosineSimilarity(currentEmbed, topicEmbedding);

  // Phase mean: find the current phase from the most recent transcript metadata
  const currentPhase = resolveMetaPhase(meta);
  // Collect ArCo values from same-phase signals (all speakers)
  const samePhaseArcos = collectSamePhaseArcos(existingSignals, transcript, currentPhase);
  samePhaseArcos.push(turnSimilarity);
  const phaseMean = samePhaseArcos.reduce((a, b) => a + b, 0) / samePhaseArcos.length;

  return {
    turn_similarity: turnSimilarity,
    phase_mean: phaseMean,
    drift_warning: phaseMean < ARCO_DRIFT_THRESHOLD,
  };
}

function computeClauseCoverage(
  clauseEmbeddings: number[][] | undefined,
  turnEmbeddings: Map<string, number[]> | undefined,
  entryId: string,
): ConvergenceSignals['clause_coverage'] {
  if (!clauseEmbeddings || clauseEmbeddings.length === 0 || !turnEmbeddings) return undefined;
  const currentEmbed = turnEmbeddings.get(entryId);
  if (!currentEmbed) return undefined;
  let bestId: number | null = null;
  let bestSim = -Infinity;
  for (let i = 0; i < clauseEmbeddings.length; i++) {
    const sim = cosineSimilarity(currentEmbed, clauseEmbeddings[i]);
    if (sim > bestSim) {
      bestSim = sim;
      bestId = i;
    }
  }
  const noClauseEngaged = bestSim < CLAUSE_ENGAGEMENT_FLOOR;
  return {
    best_clause_id: noClauseEngaged ? null : bestId,
    best_similarity: bestSim,
    no_clause_engaged: noClauseEngaged,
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

  const neighborhood = buildConcessionNeighborhood(turnNodeIds, speakerNodeIds, edges);

  const boostedIssueIds: string[] = [];
  for (const issue of tracker.issues) {
    const engaged = issue.claim_ids.some(id => neighborhood.has(id));
    if (!engaged) continue;

    const isCruxLinked = cruxClaimIds ? issue.claim_ids.some(id => cruxClaimIds.has(id)) : false;
    const boost = isCruxLinked
      ? CONCESSION_CONVERGENCE_BOOST * CRUX_CONCESSION_BOOST_MULTIPLIER
      : CONCESSION_CONVERGENCE_BOOST;
    boostIssueConvergence(issue, boost, turnNumber);
    boostedIssueIds.push(issue.id);
  }

  return boostedIssueIds;
}

/** The nodes in play for a concession boost: this turn's nodes, the speaker's nodes,
 *  and every edge-neighbour of this turn's nodes. */
function buildConcessionNeighborhood(
  turnNodeIds: Set<string>,
  speakerNodeIds: Set<string>,
  edges: readonly ArgumentNetworkEdge[],
): Set<string> {
  const neighborhood = new Set<string>(turnNodeIds);
  for (const id of speakerNodeIds) neighborhood.add(id);
  for (const e of edges) {
    if (turnNodeIds.has(e.source)) neighborhood.add(e.target);
    if (turnNodeIds.has(e.target)) neighborhood.add(e.source);
  }
  return neighborhood;
}

/** Apply one convergence boost to a tracker issue, updating or appending the history point. */
function boostIssueConvergence(issue: ConvergenceTracker['issues'][number], boost: number, turnNumber: number): void {
  issue.convergence = Math.min(1, (issue.convergence ?? 0) + boost);
  const lastHistory = issue.history[issue.history.length - 1];
  if (lastHistory && lastHistory.turn === turnNumber) {
    lastHistory.value = issue.convergence;
  } else {
    issue.history.push({ turn: turnNumber, value: issue.convergence });
  }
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
export function boostConvergenceFromTaxonomyEdges(
  tracker: ConvergenceTracker,
  taxonomyEdges: readonly { source: string; target: string; type: string; status?: string }[],
  argumentNodes: readonly ArgumentNetworkNode[],
  turnNumber: number,
): string[] {
  const convergesEdges = taxonomyEdges.filter(
    e => e.type === 'CONVERGES_WITH' && e.status !== 'rejected',
  );
  if (convergesEdges.length === 0) return [];

  const taxToAN = buildTaxonomyANIndex(argumentNodes);
  const convergentPairs = collectConvergentPairs(convergesEdges, taxToAN);
  if (convergentPairs.length === 0) return [];

  const boostedIssueIds: string[] = [];
  for (const issue of tracker.issues) {
    const engaged = convergentPairs.some(
      pair =>
        issue.claim_ids.some(id => pair.sourceANIds.has(id)) &&
        issue.claim_ids.some(id => pair.targetANIds.has(id)),
    );
    if (!engaged) continue;

    boostIssueConvergence(issue, CONVERGES_WITH_BOOST, turnNumber);
    boostedIssueIds.push(issue.id);
  }

  return boostedIssueIds;
}

/** Map taxonomy-clause id → the argument-network node ids that reference it. */
function buildTaxonomyANIndex(argumentNodes: readonly ArgumentNetworkNode[]): Map<string, Set<string>> {
  const taxToAN = new Map<string, Set<string>>();
  for (const node of argumentNodes) {
    if (!node.taxonomy_refs) continue;
    for (const ref of node.taxonomy_refs) {
      if (!taxToAN.has(ref)) taxToAN.set(ref, new Set());
      taxToAN.get(ref)!.add(node.id);
    }
  }
  return taxToAN;
}

/** Pairs of AN-node sets that a CONVERGES_WITH edge links on both sides. */
function collectConvergentPairs(
  convergesEdges: readonly { source: string; target: string }[],
  taxToAN: Map<string, Set<string>>,
): { sourceANIds: Set<string>; targetANIds: Set<string> }[] {
  const convergentPairs: { sourceANIds: Set<string>; targetANIds: Set<string> }[] = [];
  for (const edge of convergesEdges) {
    const sourceANIds = taxToAN.get(edge.source);
    const targetANIds = taxToAN.get(edge.target);
    if (sourceANIds && targetANIds) {
      convergentPairs.push({ sourceANIds, targetANIds });
    }
  }
  return convergentPairs;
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
export function computeProcessReward(input: ProcessRewardInput): { score: number; components: ProcessRewardEntry['components'] } {
  const w = PROCESS_REWARD_WEIGHTS;
  const engagement = engagementComponent(input.convergenceSignals);
  const novelty = noveltyComponent(input.convergenceSignals);
  const consistency = consistencyComponent(input.convergenceSignals);
  const grounding = groundingComponent(input);
  const move_quality = moveQualityComponent(input);
  const crux_relevance = cruxRelevanceComponent(input.convergenceSignals);

  const score =
    w.engagement * engagement +
    w.novelty * novelty +
    w.consistency * consistency +
    w.grounding * grounding +
    w.move_quality * move_quality +
    w.crux_relevance * crux_relevance;

  return { score, components: { engagement, novelty, consistency, grounding, move_quality, crux_relevance } };
}

// ── computeProcessReward component computations (t/2654) ──

/** 1. Engagement — ratio of targeted to standalone claims */
function engagementComponent(sig: ConvergenceSignals): number {
  return sig.dialectical_engagement?.ratio ?? 0;
}

/** 2. Novelty — inverse of recycling rate (prefer semantic if available) */
function noveltyComponent(sig: ConvergenceSignals): number {
  const recycling = sig.argument_redundancy?.semantic_max_similarity
    ?? sig.argument_redundancy?.avg_self_overlap
    ?? 0;
  return Math.max(0, 1 - recycling);
}

/** 3. Consistency — concession coherence
 *    taken = 1.0 (conceded under pressure), missed = 0.3 (ignored strong attack),
 *    none = 0.7 (no pressure, neutral) */
function consistencyComponent(sig: ConvergenceSignals): number {
  const concessionOutcome = sig.concession_opportunity?.outcome ?? 'none';
  return concessionOutcome === 'taken' ? 1.0
    : concessionOutcome === 'missed' ? 0.3
    : 0.7;
}

/** 4. Grounding — taxonomy ref density clamped to [0,1], boosted if validation
 *    grounding dimension passed */
function groundingComponent(input: ProcessRewardInput): number {
  const refDensity = Math.min(1, input.taxonomyRefCount / 5);
  const groundingBoost = input.turnValidation.dimensions.grounding.pass ? 0.2 : 0;
  return Math.min(1, refDensity + groundingBoost);
}

/** 5. Move quality — phase-appropriate disposition + diversity bonus */
function moveQualityComponent(input: ProcessRewardInput): number {
  const moveRatio = input.convergenceSignals.move_polarity?.ratio ?? 0.5;
  const phaseAppropriate = input.phase === 'concluding'
    ? moveRatio  // collaboration valued in concluding
    : input.phase === 'confrontation'
    ? 1 - moveRatio  // confrontation expected in confrontation
    : 0.5 + 0.5 * (moveRatio - 0.5);  // neutral in argumentation

  // Diversity bonus: having a different number of moves from prior turn
  const diversityBonus = input.priorMoveCount != null && input.moveCount !== input.priorMoveCount ? 0.1 : 0;
  return Math.min(1, phaseAppropriate + diversityBonus);
}

/** 6. Crux relevance — reward engaging active cruxes */
function cruxRelevanceComponent(sig: ConvergenceSignals): number {
  const ce = sig.crux_engagement_rate;
  return ce.used_this_turn ? Math.min(1, 0.7 + (ce.cumulative_count > 0 ? ce.cumulative_follow_through / ce.cumulative_count : 0) * 0.3) : 0.5;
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

/** The convergence-signal slice the uncertainty metric reads. */
interface UncertaintySignalInput {
  argument_redundancy: { avg_self_overlap: number; semantic_max_similarity?: number };
  dialectical_engagement: { ratio: number };
  position_drift: { drift: number };
  concession_opportunity: { outcome: string; strong_attacks_faced: number };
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
export function computeUncertaintyMetric(
  nodes: readonly { id: string; speaker: string; computed_strength?: number; base_strength?: number }[],
  edges: readonly { source: string; target: string; type: 'supports' | 'attacks' }[],
  convergenceSignals: UncertaintySignalInput,
  phase: string,
): UncertaintyMetric {
  const speakerNodeSets = buildSpeakerNodeSets(nodes);
  const intra_agent = computeIntraAgentTier(edges, speakerNodeSets, convergenceSignals.position_drift.drift);
  const { supportEdges, attackEdges } = countEdgeTypes(edges);
  const supportRatio = (supportEdges + attackEdges) > 0
    ? supportEdges / (supportEdges + attackEdges)
    : 0;
  const inter_agent = computeInterAgentTier(supportRatio, convergenceSignals, phase);
  const system_level = computeSystemLevelTier(nodes);

  const composite =
    UNCERTAINTY_WEIGHTS.intra_agent * intra_agent +
    UNCERTAINTY_WEIGHTS.inter_agent * inter_agent +
    UNCERTAINTY_WEIGHTS.system_level * system_level;

  // Collapse warning: high uncertainty AND superficial agreement (high support ratio, low attacks)
  const collapse_warning = composite > COLLAPSE_THRESHOLD && supportRatio > 0.6;

  // ── Per-speaker concession asymmetry ──
  const { rates: concessionRates, warning: concession_asymmetry_warning } = computeConcessionAsymmetry(speakerNodeSets, edges);

  return { intra_agent, inter_agent, system_level, composite, collapse_warning, concession_asymmetry_warning, concession_rates_per_speaker: concessionRates };
}

// ── computeUncertaintyMetric tier computations (t/2654) ──

/** Speaker → node-id index, excluding non-debater speakers. */
function buildSpeakerNodeSets(nodes: readonly { id: string; speaker: string }[]): Map<string, Set<string>> {
  const speakerNodeSets = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (n.speaker === 'system' || n.speaker === 'document' || n.speaker === 'user') continue;
    if (!speakerNodeSets.has(n.speaker)) speakerNodeSets.set(n.speaker, new Set());
    speakerNodeSets.get(n.speaker)!.add(n.id);
  }
  return speakerNodeSets;
}

/** ── Tier 1: Intra-agent (self-contradiction) ──
 * Count edges where source and target belong to the same speaker, plus position
 * drift: high drift = speaker diverging from own opening. */
function computeIntraAgentTier(
  edges: readonly { source: string; target: string; type: 'supports' | 'attacks' }[],
  speakerNodeSets: Map<string, Set<string>>,
  drift: number,
): number {
  let selfAttackCount = 0;
  let totalEdges = 0;
  for (const edge of edges) {
    totalEdges++;
    for (const [, nodeSet] of speakerNodeSets) {
      if (nodeSet.has(edge.source) && nodeSet.has(edge.target) && edge.type === 'attacks') {
        selfAttackCount++;
        break;
      }
    }
  }
  const driftContribution = Math.min(1, drift * 2);
  const selfAttackRate = totalEdges > 0 ? selfAttackCount / totalEdges : 0;
  return Math.min(1, selfAttackRate * 3 + driftContribution * 0.3);
}

function countEdgeTypes(edges: readonly { type: 'supports' | 'attacks' }[]): { supportEdges: number; attackEdges: number } {
  let supportEdges = 0;
  let attackEdges = 0;
  for (const edge of edges) {
    if (edge.type === 'supports') supportEdges++;
    else if (edge.type === 'attacks') attackEdges++;
  }
  return { supportEdges, attackEdges };
}

/** ── Tier 2: Inter-agent (premature agreement) ──
 * High support-to-attack ratio + low engagement depth = suspicious. */
function computeInterAgentTier(supportRatio: number, convergenceSignals: UncertaintySignalInput, phase: string): number {
  const lowEngagement = 1 - convergenceSignals.dialectical_engagement.ratio;
  // Premature agreement = high support + low engagement + high recycling
  // In argumentation phase, this is more concerning than in concluding
  const highRecycling = convergenceSignals.argument_redundancy.semantic_max_similarity
    ?? convergenceSignals.argument_redundancy.avg_self_overlap;
  const phaseMultiplier = phase === 'argumentation' ? 1.2 : phase === 'confrontation' ? 1.5 : 0.6;
  return Math.min(1, (supportRatio * 0.4 + lowEngagement * 0.3 + highRecycling * 0.3) * phaseMultiplier);
}

/** ── Tier 3: System-level (weak QBAF) ──
 * Low mean computed_strength = arguments are superficial. Also count fraction below 0.3. */
function computeSystemLevelTier(nodes: readonly { speaker: string; computed_strength?: number; base_strength?: number }[]): number {
  const debaterNodes = nodes.filter(n =>
    n.speaker !== 'system' && n.speaker !== 'document' && n.speaker !== 'user',
  );
  let meanStrength = 0.5;
  if (debaterNodes.length > 0) {
    const totalStrength = debaterNodes.reduce(
      (sum, n) => sum + (n.computed_strength ?? n.base_strength ?? 0.5), 0,
    );
    meanStrength = totalStrength / debaterNodes.length;
  }
  // Low strength = high system uncertainty.
  const weakFraction = debaterNodes.length > 0
    ? debaterNodes.filter(n => (n.computed_strength ?? n.base_strength ?? 0.5) < 0.3).length / debaterNodes.length
    : 0;
  return Math.min(1, (1 - meanStrength) * 0.6 + weakFraction * 0.4);
}

/** Per-speaker concession rates: fraction of a speaker's outgoing edges that are
 *  supports (to opponent nodes); warns when the most/least gap exceeds the threshold. */
function computeConcessionAsymmetry(
  speakerNodeSets: Map<string, Set<string>>,
  edges: readonly { source: string; target: string; type: 'supports' | 'attacks' }[],
): { rates: Record<string, number>; warning: boolean } {
  const concessionRates: Record<string, number> = {};
  for (const [speaker, nodeSet] of speakerNodeSets) {
    concessionRates[speaker] = speakerConcessionRate(nodeSet, edges);
  }
  const rates = Object.values(concessionRates);
  const maxRate = rates.length > 0 ? Math.max(...rates) : 0;
  const minRate = rates.length > 0 ? Math.min(...rates) : 0;
  const warning = rates.length >= 2 && (maxRate - minRate) > CONCESSION_ASYMMETRY_THRESHOLD;
  return { rates: concessionRates, warning };
}

function speakerConcessionRate(nodeSet: Set<string>, edges: readonly { source: string; target: string; type: 'supports' | 'attacks' }[]): number {
  let speakerSupports = 0;
  let speakerTotal = 0;
  for (const edge of edges) {
    if (nodeSet.has(edge.source) && !nodeSet.has(edge.target)) {
      speakerTotal++;
      if (edge.type === 'supports') speakerSupports++;
    }
  }
  return speakerTotal > 0 ? speakerSupports / speakerTotal : 0;
}