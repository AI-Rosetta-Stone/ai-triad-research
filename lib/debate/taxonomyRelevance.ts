// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Compute relevance scores for taxonomy nodes against a debate context.
 * Uses embedding cosine similarity to select the most relevant nodes
 * for each debater's prompt.
 */

import type { PovNode, SituationNode, Category } from './taxonomyTypes.js';
import { cosineSimilarity } from '../embeddings/similarity.js';
import type { TrackedCrux, ArgumentNetworkNode } from './types.js';
import { stripExcludes } from './helpers.js';
import { filterByExclusionRatio, type ExclusionFilterResult } from './exclusionGuard.js';
import { POV_PREFIXES } from './nodeIdUtils.js';
import { loadProvisionalWeights } from './phaseTransitions.js';
import { WELL_TESTED_EXCLUSION, isReeligible } from './debateTested.js';
import { applyUnderTestedBoost, type UnderTestedBoostConfig, type UnderTestedBoostResult } from './wellTestedSelection.js';

export interface NodeRelevanceScore {
  nodeId: string;
  score: number;
}

export interface ScoredPovNode {
  node: PovNode;
  score: number;
}

export interface ScoredSituationNode {
  node: SituationNode;
  score: number;
}

export interface RelevanceOptions {
  threshold?: number;
  embeddingThreshold?: number;
  lexicalThreshold?: number;
  minPerCategory?: number;
  maxTotal?: number;
  scoringMode?: 'embedding' | 'lexical';
  /** Optional lineage boost configuration — promotes nodes matching the debate's intellectual traditions. */
  lineageBoost?: LineageBoostConfig;
  /** Embeddings map with optional exclusion_vector — enables exclusion ratio filtering. */
  nodeEmbeddings?: Record<string, { pov: string; vector: number[]; exclusion_vector?: number[] }>;
  /** Query embedding vector — required for exclusion filtering. */
  queryVector?: number[];
  /** Minimum nodes per POV (accelerationist/safetyist/skeptic) to include. Default 2. */
  minPerPov?: number;
  /** Branch-aware situation selection — boosts nodes in topic-relevant root categories. */
  situationBranchBoost?: SituationBranchBoostConfig;
  /** Greatest-hits exclusion set — pre-filters retread nodes before scoring (t/1438). */
  greatestHitsExclude?: Set<string>;
  /** Well-tested exclusion lever — downweights or excludes well_tested nodes (Phase 3, t/1587). */
  wellTested?: WellTestedConfig;
  /** Under-tested boost — lifts near-threshold untested/cited nodes so they win selection slots. */
  underTestedBoost?: UnderTestedBoostConfig;
}

export type { UnderTestedBoostConfig, UnderTestedBoostResult, TestingSelectionSummary } from './wellTestedSelection.js';
export { excludeWellTestedModeOptions, summarizeTestingSelection } from './wellTestedSelection.js';

export interface SituationBranchBoostConfig {
  /** Score boost for nodes in topic-relevant branches (default 0.06). */
  boost?: number;
  /** Minimum branch score to activate boosting. Defaults to the node threshold. */
  branchThreshold?: number;
  /** Max branches to boost (default 4). */
  maxBranches?: number;
}

export interface BranchBoostResult {
  selectedBranches: { rootId: string; label: string; branchScore: number }[];
  boostedNodeIds: string[];
  promotedNodeIds: string[];
  promotedCount: number;
}

export interface LineageBoostConfig {
  /** Level 2 cluster IDs from the debate's lineage_frame. */
  traditions: string[];
  /** Score boost for matching nodes (default 0.08). */
  boost: number;
  /** Per-node lineage: nodeId → lineage name list. */
  lineageByNode: Record<string, string[]>;
  /** Name-to-Level2-cluster mapping. */
  nameToCluster: Record<string, string>;
}

/** Result of applying POV diversity floor — for diagnostics logging. */
export interface PovDiversityResult {
  /** Node counts per POV before diversity enforcement. */
  povCounts: Record<string, number>;
  /** Node IDs added to fill POV deficits. */
  addedNodeIds: string[];
  /** Number of nodes added. */
  addedCount: number;
}

/** Result of applying lineage boost — for diagnostics logging. */
export interface LineageBoostResult {
  /** Node IDs that received a boost. */
  boostedNodeIds: string[];
  /** Node IDs that crossed the threshold thanks to the boost. */
  promotedNodeIds: string[];
  /** Number of nodes that crossed the threshold thanks to the boost. */
  promotedCount: number;
}

export interface GreatestHitsExcludeResult {
  excludedNodeIds: string[];
  excludedCount: number;
}

export interface WellTestedConfig {
  wellTestedMultiplier?: number;
  excludeWellTested?: boolean;
  organicCitationsSinceLastTest?: Record<string, number>;
  consecutiveExclusions?: Record<string, number>;
  now?: Date;
}

export interface WellTestedExclusionResult {
  downweightedNodeIds: string[];
  excludedNodeIds: string[];
  reeligibleNodeIds: string[];
  downweightedCount: number;
  excludedCount: number;
}

export { cosineSimilarity } from '../embeddings/similarity.js';

/**
 * Compute relevance scores for all nodes against a query embedding.
 * Returns a Map of nodeId → similarity score.
 */
export function scoreNodeRelevance(
  queryVector: number[],
  nodeEmbeddings: Record<string, { pov: string; vector: number[] }>,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const [nodeId, entry] of Object.entries(nodeEmbeddings)) {
    if (entry.vector && Array.isArray(entry.vector)) {
      scores.set(nodeId, cosineSimilarity(queryVector, entry.vector));
    }
  }
  return scores;
}

/**
 * Mean-of-top-N scoring: for a query embedding, compute cosine similarity
 * against all node vectors (synthetic multi-vector when available, single-vector
 * fallback), then take the mean of the top N similarities.
 *
 * This captures how well a claim overlaps with a node's semantic neighborhood
 * rather than relying on a single centroid embedding.
 */
export function scoreNodeRelevanceMeanTopN(
  queryVector: number[],
  nodeEmbeddings: Record<string, { pov: string; vector: number[]; vectors?: number[][] }>,
  topN: number = 3,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const [nodeId, entry] of Object.entries(nodeEmbeddings)) {
    if (entry.vectors && entry.vectors.length > 0) {
      const sims = entry.vectors
        .map(v => cosineSimilarity(queryVector, v))
        .sort((a, b) => b - a);
      const top = sims.slice(0, Math.min(topN, sims.length));
      scores.set(nodeId, top.reduce((s, v) => s + v, 0) / top.length);
    } else if (entry.vector && Array.isArray(entry.vector)) {
      scores.set(nodeId, cosineSimilarity(queryVector, entry.vector));
    }
  }
  return scores;
}

/**
 * Select relevant POV nodes for a debate based on similarity threshold.
 * Includes all nodes above the threshold, sorted by relevance.
 * A minimum of 3 per category is guaranteed even if below threshold.
 */
function matchesTradition(names: string[], lb: NonNullable<RelevanceOptions['lineageBoost']>, tradSet: Set<string>): boolean {
  return names.some(name => {
    const cluster = lb.nameToCluster[name];
    return cluster != null && tradSet.has(cluster);
  });
}

function capLineagePromotions(promotedIds: string[], boostedIds: string[], effectiveScores: Map<string, number>, boost: number): void {
  const LINEAGE_PROMOTION_CAP = 5;
  if (promotedIds.length <= LINEAGE_PROMOTION_CAP) return;
  promotedIds.sort((a, b) => (effectiveScores.get(b) ?? 0) - (effectiveScores.get(a) ?? 0));
  const excess = promotedIds.splice(LINEAGE_PROMOTION_CAP);
  for (const id of excess) {
    effectiveScores.set(id, (effectiveScores.get(id) ?? 0) - boost);
    const bIdx = boostedIds.indexOf(id);
    if (bIdx >= 0) boostedIds.splice(bIdx, 1);
  }
}

function applyLineageBoost(povNodes: PovNode[], effectiveScores: Map<string, number>, threshold: number, lb: NonNullable<RelevanceOptions['lineageBoost']>): LineageBoostResult {
  const tradSet = new Set(lb.traditions);
  const boostedIds: string[] = [];
  const promotedIds: string[] = [];
  for (const node of povNodes) {
    const names = lb.lineageByNode[node.id];
    if (!names) continue;
    const matches = matchesTradition(names, lb, tradSet);
    if (!matches) continue;
    const base = effectiveScores.get(node.id) ?? 0;
    if (base < threshold - 0.06) continue;
    const boosted = base + lb.boost;
    effectiveScores.set(node.id, boosted);
    boostedIds.push(node.id);
    if (base < threshold && boosted >= threshold) promotedIds.push(node.id);
  }
  capLineagePromotions(promotedIds, boostedIds, effectiveScores, lb.boost);
  return { boostedNodeIds: boostedIds, promotedNodeIds: promotedIds, promotedCount: promotedIds.length };
}

function isNodeReeligible(node: PovNode, wt: NonNullable<RelevanceOptions['wellTested']>): boolean {
  const dt = node.graph_attributes?.debate_tested;
  if (!dt) return false;
  const citations = (wt.organicCitationsSinceLastTest ?? {})[node.id] ?? 0;
  const consecutive = (wt.consecutiveExclusions ?? {})[node.id] ?? 0;
  return isReeligible(dt, citations, consecutive, wt.now ?? new Date());
}

function classifyWellTestedNode(node: PovNode, effectiveScores: Map<string, number>, wt: NonNullable<RelevanceOptions['wellTested']>, preExcludeSet: Set<string>, downweightedIds: string[], excludedIds: string[], reeligibleIds: string[]): void {
  const dt = node.graph_attributes?.debate_tested;
  if (!dt || dt.tier !== 'well_tested') return;
  if (isNodeReeligible(node, wt)) {
    reeligibleIds.push(node.id);
    return;
  }
  const current = effectiveScores.get(node.id) ?? 0;
  const mult = wt.wellTestedMultiplier ?? WELL_TESTED_EXCLUSION.WELL_TESTED_INJECTION_MULTIPLIER;
  if (wt.excludeWellTested ?? false) {
    preExcludeSet.add(node.id);
    excludedIds.push(node.id);
  } else {
    effectiveScores.set(node.id, current * mult);
    downweightedIds.push(node.id);
  }
}

function applyWellTestedExclusions(povNodes: PovNode[], effectiveScores: Map<string, number>, opts: RelevanceOptions, preExcludeSet: Set<string>): WellTestedExclusionResult | undefined {
  const wt = opts.wellTested;
  if (!wt) return undefined;
  const downweightedIds: string[] = [];
  const excludedIds: string[] = [];
  const reeligibleIds: string[] = [];
  for (const node of povNodes) classifyWellTestedNode(node, effectiveScores, wt, preExcludeSet, downweightedIds, excludedIds, reeligibleIds);
  if (downweightedIds.length === 0 && excludedIds.length === 0 && reeligibleIds.length === 0) return undefined;
  return {
    downweightedNodeIds: downweightedIds, excludedNodeIds: excludedIds, reeligibleNodeIds: reeligibleIds,
    downweightedCount: downweightedIds.length, excludedCount: excludedIds.length,
  };
}

function applyGreatestHitsExclusion(povNodes: PovNode[], opts: RelevanceOptions, preExcludeSet: Set<string>): GreatestHitsExcludeResult | undefined {
  if (!opts.greatestHitsExclude || opts.greatestHitsExclude.size === 0) return undefined;
  const excludedNodeIds = povNodes.filter(n => opts.greatestHitsExclude!.has(n.id)).map(n => n.id);
  for (const id of excludedNodeIds) preExcludeSet.add(id);
  return excludedNodeIds.length > 0 ? { excludedNodeIds, excludedCount: excludedNodeIds.length } : undefined;
}

function groupByScoreCategory(activePovNodes: PovNode[], effectiveScores: Map<string, number>): Record<string, ScoredPovNode[]> {
  const groups: Record<string, ScoredPovNode[]> = { Beliefs: [], Desires: [], Intentions: [] };
  for (const node of activePovNodes) {
    const cat = node.category || 'Intentions';
    const score = effectiveScores.get(node.id) || 0;
    (groups[cat] ?? groups.Intentions).push({ node, score });
  }
  return groups;
}

function selectByCategoryAndDiversity(activePovNodes: PovNode[], effectiveScores: Map<string, number>, threshold: number, minPerCategory: number, minPov: number) {
  const groups = groupByScoreCategory(activePovNodes, effectiveScores);
  const result: ScoredPovNode[] = [];
  for (const cat of ['Beliefs', 'Desires', 'Intentions']) {
    const sorted = groups[cat].sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
    const aboveThreshold = sorted.filter(s => s.score >= threshold);
    const selected = aboveThreshold.length >= minPerCategory
      ? aboveThreshold : sorted.slice(0, Math.max(minPerCategory, aboveThreshold.length));
    result.push(...selected);
  }
  let _povDiversityResult: PovDiversityResult | undefined;
  if (minPov > 0) {
    const selectedIds = new Set(result.map(s => s.node.id));
    const povCounts: Record<string, number> = {};
    for (const [prefix, pov] of Object.entries(POV_PREFIXES)) povCounts[pov] = result.filter(s => s.node.id.startsWith(prefix)).length;
    const addedNodeIds: string[] = [];
    for (const [prefix, pov] of Object.entries(POV_PREFIXES)) {
      const count = povCounts[pov];
      if (count >= minPov) continue;
      const deficit = minPov - count;
      const candidates = activePovNodes.filter(n => n.id.startsWith(prefix) && !selectedIds.has(n.id))
        .map(n => ({ node: n, score: effectiveScores.get(n.id) || 0 })).sort((a, b) => b.score - a.score);
      for (let i = 0; i < Math.min(deficit, candidates.length); i++) {
        result.push(candidates[i]);
        selectedIds.add(candidates[i].node.id);
        addedNodeIds.push(candidates[i].node.id);
      }
    }
    if (addedNodeIds.length > 0) _povDiversityResult = { povCounts, addedNodeIds, addedCount: addedNodeIds.length };
  }
  return { result, _povDiversityResult };
}

function applyMaxTotal(result: ScoredPovNode[], maxTotal: number | undefined, minPov: number): ScoredPovNode[] {
  if (maxTotal == null || result.length <= maxTotal || minPov <= 0) return maxTotal != null ? result.slice(0, maxTotal) : result;
  const protectedIds = new Set<string>();
  for (const prefix of Object.keys(POV_PREFIXES)) {
    const povInResult = result.filter(s => s.node.id.startsWith(prefix)).sort((a, b) => b.score - a.score);
    for (let i = 0; i < Math.min(minPov, povInResult.length); i++) protectedIds.add(povInResult[i].node.id);
  }
  const protectedSlice = result.filter(s => protectedIds.has(s.node.id));
  const rest = result.filter(s => !protectedIds.has(s.node.id)).sort((a, b) => b.score - a.score);
  return [...protectedSlice, ...rest.slice(0, Math.max(0, maxTotal - protectedSlice.length))];
}

function applyExclusionRatioFilter(sliced: ScoredPovNode[], opts: RelevanceOptions): ScoredPovNode[] {
  if (!opts.nodeEmbeddings || !opts.queryVector) return sliced;
  const nodeIds = sliced.map(s => s.node.id);
  const exclusionResult = filterByExclusionRatio(nodeIds, opts.queryVector, opts.nodeEmbeddings);
  if (exclusionResult.demoted.length > 0) {
    const passedSet = new Set(exclusionResult.passed);
    sliced = sliced.filter(s => passedSet.has(s.node.id));
  }
  (sliced as ScoredPovNode[] & { _exclusionFilter?: ExclusionFilterResult })._exclusionFilter = exclusionResult;
  return sliced;
}

function stashSelectionDiagnostics(sliced: ScoredPovNode[], lineageBoost?: LineageBoostResult, povDiversity?: PovDiversityResult, greatestHits?: GreatestHitsExcludeResult, wellTested?: WellTestedExclusionResult, underTested?: UnderTestedBoostResult): ScoredPovNode[] {
  if (lineageBoost) (sliced as ScoredPovNode[] & { _lineageBoost?: LineageBoostResult })._lineageBoost = lineageBoost;
  if (povDiversity) (sliced as ScoredPovNode[] & { _povDiversity?: PovDiversityResult })._povDiversity = povDiversity;
  if (greatestHits) (sliced as ScoredPovNode[] & { _greatestHits?: GreatestHitsExcludeResult })._greatestHits = greatestHits;
  if (wellTested) (sliced as ScoredPovNode[] & { _wellTested?: WellTestedExclusionResult })._wellTested = wellTested;
  if (underTested) (sliced as ScoredPovNode[] & { _underTestedBoost?: UnderTestedBoostResult })._underTestedBoost = underTested;
  return sliced;
}

function resolveSelectionThreshold(opts: RelevanceOptions): number {
  return opts.threshold ?? (
    opts.scoringMode === 'lexical'
      ? (opts.lexicalThreshold ?? loadProvisionalWeights().relevance!.lexical_threshold)
      : (opts.embeddingThreshold ?? loadProvisionalWeights().relevance!.embedding_threshold)
  );
}

function applySelectionBoosts(povNodes: PovNode[], effectiveScores: Map<string, number>, threshold: number, opts: RelevanceOptions) {
  const lineageBoostResult = opts.lineageBoost && opts.lineageBoost.traditions.length > 0
    ? applyLineageBoost(povNodes, effectiveScores, threshold, opts.lineageBoost) : undefined;
  const underTestedBoostResult = opts.underTestedBoost
    ? applyUnderTestedBoost(povNodes, effectiveScores, threshold, opts.underTestedBoost) : undefined;
  return { lineageBoostResult, underTestedBoostResult };
}

export function selectRelevantNodes(
  povNodes: PovNode[],
  scores: Map<string, number>,
  thresholdOrOpts: number | RelevanceOptions = loadProvisionalWeights().relevance!.embedding_threshold,
  minPerCategory: number = 3,
  maxTotal?: number,
): ScoredPovNode[] {
  const opts = typeof thresholdOrOpts === 'number' ? { threshold: thresholdOrOpts } : thresholdOrOpts;
  const threshold = resolveSelectionThreshold(opts);
  minPerCategory = opts.minPerCategory ?? minPerCategory;
  maxTotal = opts.maxTotal ?? maxTotal;
  const effectiveScores = new Map(scores);
  const { lineageBoostResult, underTestedBoostResult } = applySelectionBoosts(povNodes, effectiveScores, threshold, opts);
  const preExcludeSet = new Set<string>();
  const wellTestedResult = applyWellTestedExclusions(povNodes, effectiveScores, opts, preExcludeSet);
  const greatestHitsResult = applyGreatestHitsExclusion(povNodes, opts, preExcludeSet);
  const activePovNodes = preExcludeSet.size > 0 ? povNodes.filter(n => !preExcludeSet.has(n.id)) : povNodes;
  const { result, _povDiversityResult } = selectByCategoryAndDiversity(activePovNodes, effectiveScores, threshold, minPerCategory, opts.minPerPov ?? 2);
  let sliced = applyMaxTotal(result, maxTotal, opts.minPerPov ?? 2);
  sliced = applyExclusionRatioFilter(sliced, opts);
  return stashSelectionDiagnostics(sliced, lineageBoostResult, _povDiversityResult, greatestHitsResult, wellTestedResult, underTestedBoostResult);
}

/**
 * Build a node→root lookup for situation hierarchy. Returns a Map of nodeId → rootId.
 * Nodes without parent_id (or with invalid parent_id) map to themselves.
 */
export function buildSituationRootLookup(
  nodes: readonly SituationNode[],
): Map<string, string> {
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  const rootCache = new Map<string, string>();
  const inProgress = new Set<string>();

  function findRoot(id: string): string {
    if (rootCache.has(id)) return rootCache.get(id)!;
    if (inProgress.has(id)) { rootCache.set(id, id); return id; }
    inProgress.add(id);
    const node = nodeMap.get(id);
    if (!node || !node.parent_id || !nodeMap.has(node.parent_id)) {
      rootCache.set(id, id);
      return id;
    }
    const root = findRoot(node.parent_id);
    rootCache.set(id, root);
    return root;
  }

  for (const n of nodes) findRoot(n.id);
  return rootCache;
}

/** Gap below threshold that signals out-of-coverage topics (t/3412).
 *  When top situation score < threshold − NO_SIT_COVERAGE_MARGIN, the min-floor
 *  backfill is skipped and 0 situations are injected to avoid misleading grounding. */
export const NO_SIT_COVERAGE_MARGIN = 0.15;

/**
 * Select relevant situation nodes based on similarity threshold.
 * When situationBranchBoost is configured and nodes have parent_id, scores
 * at branch level first and boosts descendants of topic-relevant categories.
 * Falls back to flat selection when no branches score above threshold.
 */
function collectBranchMembers(situationNodes: SituationNode[], rootLookup: Map<string, string>): Map<string, string[]> {
  const branchMembers = new Map<string, string[]>();
  for (const n of situationNodes) {
    const root = rootLookup.get(n.id) ?? n.id;
    if (root === n.id && !n.parent_id) {
      if (!branchMembers.has(root)) branchMembers.set(root, []);
      continue;
    }
    const members = branchMembers.get(root) ?? [];
    members.push(n.id);
    branchMembers.set(root, members);
  }
  return branchMembers;
}

function scoreBranch(rootId: string, memberIds: string[], scores: Map<string, number>, rootNode: SituationNode | undefined): { rootId: string; label: string; branchScore: number } | null {
  if (!rootNode || rootNode.parent_id) return null;
  const rootScore = scores.get(rootId) ?? 0;
  const memberScores = memberIds.map(id => scores.get(id) ?? 0).sort((a, b) => b - a);
  const top3Mean = memberScores.length > 0
    ? memberScores.slice(0, 3).reduce((s, v) => s + v, 0) / Math.min(3, memberScores.length) : 0;
  return { rootId, label: rootNode.label, branchScore: Math.max(rootScore, top3Mean) };
}

function computeBranchScores(situationNodes: SituationNode[], scores: Map<string, number>, rootLookup: Map<string, string>, nodeMap: Map<string, SituationNode>, branchThreshold: number, maxBranches: number) {
  const branchMembers = collectBranchMembers(situationNodes, rootLookup);
  const branchScores: { rootId: string; label: string; branchScore: number }[] = [];
  for (const [rootId, memberIds] of branchMembers) {
    const scored = scoreBranch(rootId, memberIds, scores, nodeMap.get(rootId));
    if (scored) branchScores.push(scored);
  }
  return branchScores.sort((a, b) => b.branchScore - a.branchScore)
    .filter(b => b.branchScore >= branchThreshold).slice(0, maxBranches);
}

function promoteBranchNodes(situationNodes: SituationNode[], selectedRootIds: Set<string>, rootLookup: Map<string, string>, effectiveScores: Map<string, number>, threshold: number, boostAmount: number): { boostedIds: string[]; promotedIds: string[] } {
  const boostedIds: string[] = [];
  const promotedIds: string[] = [];
  for (const n of situationNodes) {
    if (!n.parent_id) continue;
    const root = rootLookup.get(n.id) ?? n.id;
    if (!selectedRootIds.has(root)) continue;
    const base = effectiveScores.get(n.id) ?? 0;
    const boosted = base + boostAmount;
    effectiveScores.set(n.id, boosted);
    boostedIds.push(n.id);
    if (base < threshold && boosted >= threshold) promotedIds.push(n.id);
  }
  return { boostedIds, promotedIds };
}

function applyBranchBoost(situationNodes: SituationNode[], effectiveScores: Map<string, number>, threshold: number, branchCfg: NonNullable<RelevanceOptions['situationBranchBoost']>): BranchBoostResult | undefined {
  const hasHierarchy = situationNodes.some(n => n.parent_id != null);
  if (!hasHierarchy) return undefined;
  const boostAmount = branchCfg.boost ?? 0.06;
  const branchThreshold = branchCfg.branchThreshold ?? threshold;
  const maxBranches = branchCfg.maxBranches ?? 4;
  const rootLookup = buildSituationRootLookup(situationNodes);
  const nodeMap = new Map(situationNodes.map(n => [n.id, n]));
  const selectedBranches = computeBranchScores(situationNodes, effectiveScores, rootLookup, nodeMap, branchThreshold, maxBranches);
  if (selectedBranches.length === 0) return undefined;
  const selectedRootIds = new Set(selectedBranches.map(b => b.rootId));
  const { boostedIds, promotedIds } = promoteBranchNodes(situationNodes, selectedRootIds, rootLookup, effectiveScores, threshold, boostAmount);
  return { selectedBranches, boostedNodeIds: boostedIds, promotedNodeIds: promotedIds, promotedCount: promotedIds.length };
}

function scoreAndSelectSituations(situationNodes: SituationNode[], effectiveScores: Map<string, number>, threshold: number, min: number, max: number): ScoredSituationNode[] {
  const scored = situationNodes.map(n => {
    let score = effectiveScores.get(n.id) || 0;
    if (n.interpretation_divergence != null && n.interpretation_divergence < 0.20) score -= 0.05;
    return { node: n, score };
  }).sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
  const aboveThreshold = scored.filter(s => s.score >= threshold);
  const topScore = scored[0]?.score ?? 0;
  const outOfCoverage = topScore < threshold - NO_SIT_COVERAGE_MARGIN;
  const selected = outOfCoverage || aboveThreshold.length >= min
    ? aboveThreshold : scored.slice(0, Math.max(min, aboveThreshold.length));
  return selected.slice(0, max);
}

function applySituationExclusionRatio(result: ScoredSituationNode[], opts: RelevanceOptions): ScoredSituationNode[] {
  if (!opts.nodeEmbeddings || !opts.queryVector) return result;
  const nodeIds = result.map(s => s.node.id);
  const exclusionResult = filterByExclusionRatio(nodeIds, opts.queryVector, opts.nodeEmbeddings);
  if (exclusionResult.demoted.length > 0) {
    const passedSet = new Set(exclusionResult.passed);
    result = result.filter(s => passedSet.has(s.node.id));
  }
  (result as ScoredSituationNode[] & { _exclusionFilter?: ExclusionFilterResult })._exclusionFilter = exclusionResult;
  return result;
}

export function selectRelevantSituationNodes(
  situationNodes: SituationNode[],
  scores: Map<string, number>,
  thresholdOrOpts: number | RelevanceOptions = loadProvisionalWeights().relevance!.embedding_threshold,
  min: number = 3,
  max: number = 15,
): ScoredSituationNode[] {
  const opts = typeof thresholdOrOpts === 'number' ? { threshold: thresholdOrOpts } : thresholdOrOpts;
  const threshold = resolveSelectionThreshold(opts);
  const effectiveScores = new Map(scores);
  const branchCfg = opts.situationBranchBoost;
  const _branchBoostResult = branchCfg ? applyBranchBoost(situationNodes, effectiveScores, threshold, branchCfg) : undefined;
  let result = scoreAndSelectSituations(situationNodes, effectiveScores, threshold, min, max);
  if (_branchBoostResult) (result as ScoredSituationNode[] & { _branchBoost?: BranchBoostResult })._branchBoost = _branchBoostResult;
  return applySituationExclusionRatio(result, opts);
}

/**
 * Lexical fallback for when no embedding adapter is available.
 * Scores nodes by normalized token overlap between the query and each node's
 * label+description. Output range is [0,1] per node; uses the same Map shape
 * as `scoreNodeRelevance` so downstream selection logic is interchangeable.
 *
 * This is worse than real embedding similarity but at least varies turn-over-turn
 * with the debate transcript, which the prior "first vector in the map" hack did not.
 */
const STOPWORDS = new Set([
  'the', 'and', 'that', 'this', 'with', 'from', 'have', 'will', 'their', 'they',
  'there', 'which', 'what', 'when', 'where', 'because', 'these', 'those', 'about',
  'would', 'could', 'should', 'than', 'then', 'also', 'into', 'over', 'under',
  'such', 'some', 'been', 'being', 'other', 'more', 'most', 'just', 'like',
]);

function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const t of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (t.length >= 4 && !STOPWORDS.has(t)) tokens.add(t);
  }
  return tokens;
}

export function scoreNodesLexical(
  query: string,
  povNodes: ReadonlyArray<Pick<PovNode, 'id' | 'label' | 'description'>>,
  situationNodes: ReadonlyArray<Pick<SituationNode, 'id' | 'label' | 'description'>>,
): Map<string, number> {
  const q = tokenize(query);
  const scores = new Map<string, number>();
  if (q.size === 0) return scores;

  const score = (nodeId: string, text: string) => {
    const nodeTokens = tokenize(text);
    if (nodeTokens.size === 0) {
      scores.set(nodeId, 0);
      return;
    }
    let overlap = 0;
    for (const t of q) if (nodeTokens.has(t)) overlap++;
    // Normalize by geometric mean of sizes — favors real overlap without
    // over-rewarding short nodes that share one common word.
    const denom = Math.sqrt(q.size * nodeTokens.size);
    scores.set(nodeId, denom > 0 ? overlap / denom : 0);
  };

  for (const n of povNodes) {
    score(n.id, `${n.label} ${stripExcludes(n.description)}`);
  }
  for (const n of situationNodes) {
    score(n.id, `${n.label} ${stripExcludes(n.description)}`);
  }
  return scores;
}

/**
 * Build a query string from the debate context for embedding.
 * Combines topic + recent transcript for relevance scoring.
 */
export function buildRelevanceQuery(
  topic: string,
  recentTranscript: string,
  maxLength: number = 500,
): string {
  const combined = `${topic}\n\n${recentTranscript}`;
  return combined.length > maxLength ? combined.slice(0, maxLength) : combined;
}

// ── Policymaker situation relevance boost ───────────────────────────

const POLICYMAKER_KEYWORDS = /\b(regulation|regulatory|legislation|legislative|enforcement|agency|commission|mandate|compliance|jurisdiction|statute|executive order|rulemaking|oversight body|congressional|parliamentary)\b/gi;

/**
 * Compute a relevance boost for situation nodes in policymaker-audience debates.
 * Returns +0.10 when 2+ institutional/regulatory keywords appear in the description.
 * Returns 0 for non-policymaker audiences or fewer than 2 matches.
 */
export function computePolicymakerRelevanceBoost(
  situation: Pick<SituationNode, 'description'>,
  audience?: string,
): number {
  if (audience !== 'policymakers') return 0;
  const matches = stripExcludes(situation.description || '').match(POLICYMAKER_KEYWORDS) || [];
  return matches.length >= 2 ? 0.10 : 0;
}

// ── AN-based relevance scoring ──────────────────────────────────────

export interface ANClaimEmbedding {
  /** Argument network node ID (e.g., AN-3) */
  id: string;
  /** Pre-computed embedding vector */
  vector: number[];
  /** Optional QBAF computed strength — used to weight claim contribution */
  strength?: number;
}

/**
 * Score taxonomy nodes by maximum similarity to any argument network claim.
 *
 * Instead of one blended query embedding, this computes cosine similarity
 * between each node and each AN claim, then takes the max. Nodes that are
 * highly relevant to ANY active argument score high, even if they're
 * irrelevant to the debate topic in aggregate.
 *
 * When `strengthWeighted` is true, the similarity is multiplied by the
 * claim's QBAF strength (0-1), so strong surviving arguments contribute
 * more to node relevance than weak/refuted claims.
 *
 * Falls back to topicVector scoring when no AN claims are available.
 */
function collectNodeVectors(entry: { vector: number[]; vectors?: number[][] }): number[][] {
  return entry.vectors?.length ? [entry.vector, ...entry.vectors] : [entry.vector];
}

function maxClaimSimilarity(nodeVectors: number[][], claimEmbeddings: ANClaimEmbedding[], strengthWeighted: boolean): number {
  let maxScore = 0;
  for (const claim of claimEmbeddings) {
    let sim = 0;
    for (const nv of nodeVectors) {
      const s = cosineSimilarity(nv, claim.vector);
      if (s > sim) sim = s;
    }
    if (strengthWeighted && claim.strength != null) sim = sim * (0.7 + 0.3 * claim.strength);
    if (sim > maxScore) maxScore = sim;
  }
  return maxScore;
}

export function scoreNodesViaAN(
  claimEmbeddings: ANClaimEmbedding[],
  nodeEmbeddings: Record<string, { pov: string; vector: number[]; vectors?: number[][] }>,
  topicVector?: number[],
  strengthWeighted: boolean = false,
): Map<string, number> {
  const scores = new Map<string, number>();

  // Fallback: no AN claims yet (e.g., first opening statement)
  if (claimEmbeddings.length === 0) {
    if (topicVector) {
      return scoreNodeRelevanceMeanTopN(topicVector, nodeEmbeddings);
    }
    return scores;
  }

  for (const [nodeId, entry] of Object.entries(nodeEmbeddings)) {
    if (!entry.vector || !Array.isArray(entry.vector)) continue;

    const nodeVectors = collectNodeVectors(entry);
    scores.set(nodeId, maxClaimSimilarity(nodeVectors, claimEmbeddings, strengthWeighted));
  }

  return scores;
}

// ── Adaptive situation re-scoring (t/23, t/35) ─────────────────────

import {
  computeCruxRelevance,
  computeDiversityComponent,
  computeMidDebateFreshness,
  computeInterpretsBoost,
  computeBdiEntropy,
  computeConflictOpenness,
  type SituationScoreComponents,
} from './situationScoring.js';

/** Diversity bonus for situations covering all three disagreement types. */
const DIVERSITY_BONUS = 0.15;
/** Penalty for previously-injected but never-referenced situations. */
const STALE_PENALTY = -0.20;

export interface SituationReScoreInput {
  situationNodes: readonly SituationNode[];
  cruxes: readonly TrackedCrux[];
  anNodes: readonly ArgumentNetworkNode[];
  nodeEmbeddings: Record<string, { pov: string; vector: number[]; vectors?: number[][] }>;
  /** Situation IDs that were injected in prior turns. */
  injectedSitIds: ReadonlySet<string>;
  /** Situation IDs actually referenced in transcript taxonomy_refs. */
  referencedSitIds: ReadonlySet<string>;
  /** Taxonomy edges — used for INTERPRETS boost scoring. */
  edges?: readonly { source: string; target: string; type: string; status?: string }[];
  /** Category lookup for all POV nodes — required to compute bdi_entropy per situation. */
  nodeCategoryLookup: ReadonlyMap<string, Category>;
}

export interface SituationReScoreResult {
  adjustments: Map<string, number>;
  /** Per-situation shared scoring components (for diagnostics / reconciliation with pre-debate scoring). */
  components: Map<string, SituationScoreComponents>;
}

/**
 * Re-score situation nodes against emerging cruxes at phase transitions.
 *
 * Uses shared scoring components (t/35) with mid-debate-specific computation:
 * 1. Crux alignment (relevance): max cosine similarity to crux-related AN claims, scaled to [0, 0.25].
 * 2. Diversity bonus: +0.15 for underrepresented disagreement types.
 * 3. Stale penalty (freshness): -0.20 for injected but never-referenced situations.
 *
 * Returns a Map of situation node ID → score adjustment to add to base scores.
 */
export function reScoreSituationsForCruxes(input: SituationReScoreInput): Map<string, number> {
  const result = reScoreSituationsForCruxesDetailed(input);
  return result.adjustments;
}

/**
 * Detailed variant that also returns per-situation shared scoring components.
 * Callers that want diagnostics or component-level analysis should use this.
 */
function buildCruxEmbeddings(input: SituationReScoreInput): { vector: number[]; strength: number }[] {
  const cruxClaimIds = new Set<string>();
  for (const crux of input.cruxes) for (const claimId of crux.attacking_claim_ids) cruxClaimIds.add(claimId);
  const cruxEmbeddings: { vector: number[]; strength: number }[] = [];
  for (const node of input.anNodes) {
    if (cruxClaimIds.has(node.id) && node.embedding && node.embedding.length > 0) {
      cruxEmbeddings.push({ vector: node.embedding, strength: node.computed_strength ?? node.base_strength ?? 0.5 });
    }
  }
  return cruxEmbeddings;
}

function computeSituationAdjustment(input: SituationReScoreInput, sit: SituationNode, cruxEmbeddings: { vector: number[]; strength: number }[], typePresence: Set<string>): number {
  const sitEmbedding = input.nodeEmbeddings[sit.id]?.vector;
  const relevance = computeCruxRelevance(sitEmbedding, cruxEmbeddings);
  const diversity = computeDiversityComponent(sit, typePresence);
  const freshness = computeMidDebateFreshness(sit.id, input.injectedSitIds, input.referencedSitIds);
  const divergenceScale = 0.7 + 0.3 * (sit.interpretation_divergence ?? 0.3);
  let adjustment = (relevance * divergenceScale) * 0.25;
  if (diversity > 0) adjustment += DIVERSITY_BONUS;
  if (freshness === 0) adjustment += STALE_PENALTY;
  if (input.edges) adjustment += computeInterpretsBoost(sit.id, input.edges);
  return adjustment;
}

export function reScoreSituationsForCruxesDetailed(input: SituationReScoreInput): SituationReScoreResult {
  const adjustments = new Map<string, number>();
  const components = new Map<string, SituationScoreComponents>();

  const cruxEmbeddings = buildCruxEmbeddings(input);

  // Count disagreement types already injected (not full candidate pool) for diversity bonus.
  // A candidate whose type is not yet injected scores 1; using the full pool made has() always
  // true and returned 0 for every node (t/2193).
  const typePresence = new Set<string>();
  for (const sit of input.situationNodes) {
    if (input.injectedSitIds.has(sit.id) && sit.disagreement_type) typePresence.add(sit.disagreement_type);
  }

  for (const sit of input.situationNodes) {
    // Compute shared components
    const sitEmbedding = input.nodeEmbeddings[sit.id]?.vector;
    const relevance = computeCruxRelevance(sitEmbedding, cruxEmbeddings);
    const diversity = computeDiversityComponent(sit, typePresence);
    const freshness = computeMidDebateFreshness(sit.id, input.injectedSitIds, input.referencedSitIds);

    const comp: SituationScoreComponents = {
      relevance,
      diversity,
      freshness,
      bdi_entropy: computeBdiEntropy(sit.linked_nodes ?? [], input.nodeCategoryLookup),
      conflict_openness: computeConflictOpenness(sit.conflict_ids ?? [], new Set()),
    };
    components.set(sit.id, comp);

    const adjustment = computeSituationAdjustment(input, sit, cruxEmbeddings, typePresence);
    if (adjustment !== 0) adjustments.set(sit.id, adjustment);
  }

  return { adjustments, components };
}

// ── Constraint-aware post-selection filter (t/339) ─────────────────

import type { TopicScope } from './types.js';

const CATASTROPHIC_SIGNALS = new Set([
  'fatal', 'death', 'deaths', 'killed', 'killing', 'catastrophic', 'catastrophe',
  'existential', 'collapse', 'extinction', 'casualty', 'casualties',
  'devastating', 'destroyed', 'destruction',
]);

export interface TopicConstraintFilterConfig {
  mode: 'demote' | 'exclude';
  penaltyFactor: number;
  boostIncrement: number;
  boostCap: number;
  minPerCategory: number;
  /** Cosine similarity threshold for off_scope_topics embedding demotion. Default 0.35. */
  offScopeEmbeddingThreshold: number;
}

export interface TopicConstraintFilterResult {
  nodes: ScoredPovNode[];
  demoted: { nodeId: string; reason: string; originalScore: number; newScore: number }[];
  boosted: { nodeId: string; matchedTerms: string[]; matchCount: number; boostFactor: number; originalScore: number; newScore: number }[];
  restorations: string[];
}

function classifyRiskAndExclusions(desc: string, scope: TopicScope, excludedTerms: string[]): string | null {
  const isLowRisk = scope.risk_level === 'low' || scope.risk_level === 'medium';
  if (isLowRisk) {
    let catSignals = 0;
    for (const signal of CATASTROPHIC_SIGNALS) if (desc.includes(signal)) catSignals++;
    if (catSignals >= 2) return 'risk-level: catastrophic framing in low/medium-risk debate';
  }
  if (excludedTerms.length > 0) {
    let matches = 0;
    for (const term of excludedTerms) if (desc.includes(term)) matches++;
    if (matches >= 2) return `excluded-scenario: matches ${matches} exclusion terms`;
  }
  return null;
}

function maxOffScopeSimilarity(nodeVec: number[], offScopeVectors: number[][]): number {
  let maxSim = 0;
  for (const vec of offScopeVectors) {
    const sim = cosineSimilarity(nodeVec, vec);
    if (sim > maxSim) maxSim = sim;
  }
  return maxSim;
}

function classifyOffScope(desc: string, entry: ScoredPovNode, offScopeTerms: string[], useEmbedding: boolean, nodeEmbeddings: Record<string, { pov: string; vector: number[] }> | undefined, offScopeVectors: number[][] | undefined, embeddingThreshold: number): string | null {
  if (useEmbedding) {
    const nodeVec = nodeEmbeddings![entry.node.id]?.vector;
    if (nodeVec) {
      const maxSim = maxOffScopeSimilarity(nodeVec, offScopeVectors!);
      if (maxSim >= embeddingThreshold) return `off-scope: embedding similarity ${maxSim.toFixed(3)} exceeds threshold ${embeddingThreshold}`;
    }
  } else if (offScopeTerms.length > 0) {
    let matches = 0;
    for (const term of offScopeTerms) if (desc.includes(term)) matches++;
    if (matches >= 3) return `off-scope: matches ${matches} off-scope topic terms`;
  }
  return null;
}

function classifyConstraintReason(entry: ScoredPovNode, scope: TopicScope, excludedTerms: string[], offScopeTerms: string[], useEmbedding: boolean, nodeEmbeddings: Record<string, { pov: string; vector: number[] }> | undefined, offScopeVectors: number[][] | undefined, embeddingThreshold: number): string | null {
  const desc = `${entry.node.label} ${stripExcludes(entry.node.description)}`.toLowerCase();
  const riskReason = classifyRiskAndExclusions(desc, scope, excludedTerms);
  if (riskReason) return riskReason;
  return classifyOffScope(desc, entry, offScopeTerms, useEmbedding, nodeEmbeddings, offScopeVectors, embeddingThreshold);
}

function restoreDemotedNodes(result: (ScoredPovNode & { _demoted?: boolean })[], demoted: TopicConstraintFilterResult['demoted'], minPerCat: number): string[] {
  const restorations: string[] = [];
  const categories = ['Beliefs', 'Desires', 'Intentions'] as const;
  for (const cat of categories) {
    const catNodes = result.filter(n => (n.node.category || 'Intentions') === cat);
    const nonDemoted = catNodes.filter(n => !n._demoted);
    if (nonDemoted.length >= minPerCat) continue;
    const deficit = minPerCat - nonDemoted.length;
    const demotedInCat = catNodes.filter(n => n._demoted).sort((a, b) => b.score - a.score);
    for (let i = 0; i < Math.min(deficit, demotedInCat.length); i++) {
      const restored = demotedInCat[i];
      const orig = demoted.find(d => d.nodeId === restored.node.id);
      if (orig) {
        restored.score = orig.originalScore;
        delete restored._demoted;
        restorations.push(restored.node.id);
      }
    }
  }
  return restorations;
}

function processConstraintEntry(entry: ScoredPovNode, scope: TopicScope, excludedTerms: string[], offScopeTerms: string[], disciplineTerms: string[], penalty: number, boostIncrement: number, boostCap: number, useEmbedding: boolean, nodeEmbeddings: Record<string, { pov: string; vector: number[] }> | undefined, offScopeVectors: number[][] | undefined, embeddingThreshold: number, demoted: TopicConstraintFilterResult['demoted'], boosted: TopicConstraintFilterResult['boosted']): ScoredPovNode & { _demoted?: boolean } {
  const reason = classifyConstraintReason(entry, scope, excludedTerms, offScopeTerms, useEmbedding, nodeEmbeddings, offScopeVectors, embeddingThreshold);
  if (reason) {
    const newScore = entry.score * penalty;
    demoted.push({ nodeId: entry.node.id, reason, originalScore: entry.score, newScore });
    return { node: entry.node, score: newScore, _demoted: true };
  }
  if (disciplineTerms.length > 0) {
    const matchedTerms: string[] = [];
    for (const term of disciplineTerms) if (entry.node.label.toLowerCase().includes(term) || stripExcludes(entry.node.description).toLowerCase().includes(term)) matchedTerms.push(term);
    if (matchedTerms.length >= 2) {
      const factor = Math.min(1.0 + boostIncrement * matchedTerms.length, boostCap);
      const newScore = entry.score * factor;
      boosted.push({ nodeId: entry.node.id, matchedTerms, matchCount: matchedTerms.length, boostFactor: factor, originalScore: entry.score, newScore });
      return { node: entry.node, score: newScore };
    }
  }
  return { ...entry };
}

function constraintPenaltyOptions(config?: Partial<TopicConstraintFilterConfig>) {
  return {
    penalty: config?.penaltyFactor ?? 0.7,
    boostIncrement: config?.boostIncrement ?? 0.1,
    boostCap: config?.boostCap ?? 1.5,
    minPerCat: config?.minPerCategory ?? 3,
  };
}

function constraintEmbeddingOptions(config?: Partial<TopicConstraintFilterConfig>, offScopeVectors?: number[][], nodeEmbeddings?: Record<string, { pov: string; vector: number[] }>) {
  return {
    embeddingThreshold: config?.offScopeEmbeddingThreshold ?? 0.35,
    useEmbedding: (offScopeVectors?.length ?? 0) > 0 && nodeEmbeddings != null,
  };
}

function resolveConstraintOptions(config?: Partial<TopicConstraintFilterConfig>, offScopeVectors?: number[][], nodeEmbeddings?: Record<string, { pov: string; vector: number[] }>) {
  return { ...constraintPenaltyOptions(config), ...constraintEmbeddingOptions(config, offScopeVectors, nodeEmbeddings) };
}

export function filterByTopicConstraints(
  nodes: ScoredPovNode[],
  scope: TopicScope | null | undefined,
  config?: Partial<TopicConstraintFilterConfig>,
  /** Pre-computed embedding vectors for each off_scope_topic string (same order). When provided
   *  alongside nodeEmbeddings, cosine similarity replaces 4-char stem matching for off-scope demotion. */
  offScopeVectors?: number[][],
  /** Node embeddings keyed by node ID — the same object as engine.taxonomy.embeddings. */
  nodeEmbeddings?: Record<string, { pov: string; vector: number[] }>,
): TopicConstraintFilterResult {
  if (!scope) return { nodes, demoted: [], boosted: [], restorations: [] };

  const { penalty, boostIncrement, boostCap, minPerCat, embeddingThreshold, useEmbedding } = resolveConstraintOptions(config, offScopeVectors, nodeEmbeddings);

  const excludedTerms = scope.excluded_scenarios
    .flatMap(s => s.toLowerCase().split(/\s+/).filter(w => w.length >= 4));
  const offScopeTerms = scope.off_scope_topics
    .flatMap(t => t.toLowerCase().split(/\s+/).filter(w => w.length >= 4));
  const disciplineTerms = scope.relevant_disciplines
    .flatMap(d => d.toLowerCase().split(/\s+/).filter(w => w.length >= 4));

  const demoted: TopicConstraintFilterResult['demoted'] = [];
  const boosted: TopicConstraintFilterResult['boosted'] = [];
  const result: (ScoredPovNode & { _demoted?: boolean })[] = [];

  for (const entry of nodes) result.push(processConstraintEntry(entry, scope, excludedTerms, offScopeTerms, disciplineTerms, penalty, boostIncrement, boostCap, useEmbedding, nodeEmbeddings, offScopeVectors, embeddingThreshold, demoted, boosted));
  const restorations = restoreDemotedNodes(result, demoted, minPerCat);

  const cleaned = result.map(({ _demoted, ...rest }) => rest) as ScoredPovNode[];
  cleaned.sort((a, b) => b.score - a.score);

  return { nodes: cleaned, demoted, boosted, restorations };
}
