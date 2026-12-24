// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateEngineInternals } from './internals.js';
import path from 'path';
import { fileURLToPath } from 'url';
import { type ExtendedAIAdapter } from '../aiAdapter.js';
import { type TaxonomyRef, POVER_INFO, POV_KEYS, type PovKey, type TurnValidation, type SpeakerId, type TaxonomySuggestion } from '../types.js';
import { type TaxonomyContext, formatTaxonomyContext, computeInjectionManifest } from '../taxonomyContext.js';
import { resolveRepoRoot, resolveDataRoot, loadSituationStatements } from '../taxonomyLoader.js';
import { scoreNodeRelevance, scoreNodesLexical, scoreNodesViaAN, selectRelevantNodes, selectRelevantSituationNodes, buildRelevanceQuery, computePolicymakerRelevanceBoost, excludeWellTestedModeOptions, summarizeTestingSelection, type RelevanceOptions, type ANClaimEmbedding, type ScoredPovNode, filterByTopicConstraints } from '../taxonomyRelevance.js';
import { applyTagSelection } from '../relevanceSelection.js';
import { formatRecentTranscript } from '../helpers.js';
import { loadGreatestHitsFile } from '../corpusCoverage.js';
import { ActionableError } from '../errors.js';
import { filterByExclusionAbsolute, SCOPE_BOUNDARY_THRESHOLD } from '../exclusionGuard.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import {
  TOPIC_SCORE_FLOOR_MULTIPLIER,
  RECENT_CITATION_PENALTY_MULTIPLIER,
  TAXONOMY_MIN_NODES_PER_BDI_DEFAULT,
  TAXONOMY_MAX_POV_NODES_DEFAULT,
  LINEAGE_BOOST_INCREMENT,
  NON_APPROVED_EDGE_CONFIDENCE_FILTER,
  EDGE_CONTEXT_TOP_N,
  TAG_BOOST_INCREMENT,
} from '../debateConfig.js';
import { selectSyntheticGroundedPovNodes, type SyntheticGroundingResult } from './syntheticGrounding.js';
import { loadProvisionalWeights } from '../phaseTransitions.js';
import { cosineSimilarity } from '../../embeddings/similarity.js';
import { computePreDebateFreshness, computeBdiEntropy, weightedSituationScore, PRE_DEBATE_WEIGHTS } from '../situationScoring.js';
import { type Category, type PovNode } from '../taxonomyTypes.js';

export function getNodeLabelMap(engine: DebateEngineInternals): Map<string, string> {
  if (engine._nodeLabelMap) return engine._nodeLabelMap;
  const m = new Map<string, string>();
  for (const pov of [engine.taxonomy.accelerationist, engine.taxonomy.safetyist, engine.taxonomy.skeptic]) {
    for (const n of pov.nodes) m.set(n.id, n.label);
  }
  for (const n of engine.taxonomy.situations?.nodes ?? []) m.set(n.id, n.label);
  engine._nodeLabelMap = m;
  return m;
}

function buildScoreMap(engine: DebateEngineInternals): Map<string, number> {
  const manifest = engine._lastInjectionManifest!;
  const scoreMap = engine._lastRelevanceScores ?? new Map<string, number>();
  if (scoreMap.size === 0 && manifest.nodeScores && manifest.povNodeIds) {
    for (let i = 0; i < manifest.povNodeIds.length; i++) {
      if (i < manifest.nodeScores.length) scoreMap.set(manifest.povNodeIds[i], manifest.nodeScores[i]);
    }
  }
  return scoreMap;
}

export function enrichTaxonomyRefs(engine: DebateEngineInternals, refs: TaxonomyRef[]): void {
  const manifest = engine._lastInjectionManifest;
  if (!manifest) return;

  const scoreMap = buildScoreMap(engine);
  const primarySet = new Set(manifest.povPrimaryIds);
  const labelMap = getNodeLabelMap(engine);

  for (const ref of refs) {
    const score = scoreMap.get(ref.node_id);
    if (score != null) ref.relevance_score = score;
    if (primarySet.has(ref.node_id)) ref.primary = true;
    const label = labelMap.get(ref.node_id);
    if (label) ref.label = label;
  }
}

/** Find node label + pov from the loaded taxonomy, or undefined if not present. */
export function findNodeMeta(engine: DebateEngineInternals, nodeId: string): { label: string; pov: string; description: string } | undefined {
  for (const pov of POV_KEYS) {
    const n = engine.taxonomy[pov]?.nodes.find(x => x.id === nodeId);
    if (n) return { label: n.label, pov, description: n.description };
  }
  const sit = engine.taxonomy.situations?.nodes.find(x => x.id === nodeId);
  if (sit) return { label: sit.label, pov: 'situations', description: sit.description };
  return undefined;
}

/** Convert TurnValidation.clarifies_taxonomy hints into TaxonomySuggestion entries,
 *  append to session, dedupe by (node_id, suggestion_type, source). */
function appendNewNodeSuggestion(engine: DebateEngineInternals, hint: TurnValidation['clarifies_taxonomy'][number], entryId: string): void {
  const existing = engine.session.taxonomy_suggestions!;
  const duplicate = existing.some(
    s => s.source === 'turn-validator' && s.suggestion_type === 'new_node' && (s.node_label ?? '') === (hint.label ?? ''),
  );
  if (duplicate || !hint.label) return;
  existing.push({
    node_id: `pending:${hint.label}`, node_label: hint.label, node_pov: 'unknown', suggestion_type: 'new_node',
    rationale: hint.rationale || 'Proposed mid-debate by the turn validator.',
    evidence_claim_ids: hint.evidence_claim_id ? [hint.evidence_claim_id] : undefined,
    source: 'turn-validator', origin_entry_id: entryId,
  });
}

function hasNodeSuggestionDuplicate(engine: DebateEngineInternals, hint: TurnValidation['clarifies_taxonomy'][number], type: string): boolean {
  return engine.session.taxonomy_suggestions!.some(s => s.source === 'turn-validator' && s.node_id === hint.node_id && s.suggestion_type === type);
}

function makeNodeSuggestion(engine: DebateEngineInternals, hint: TurnValidation['clarifies_taxonomy'][number], type: TaxonomySuggestion['suggestion_type'], entryId: string): TaxonomySuggestion {
  const meta = findNodeMeta(engine, hint.node_id!);
  return {
    node_id: hint.node_id!, node_label: meta?.label ?? hint.node_id!, node_pov: meta?.pov ?? 'unknown',
    suggestion_type: type, current_description: meta?.description,
    rationale: hint.rationale || 'Surfaced mid-debate by the turn validator.',
    evidence_claim_ids: hint.evidence_claim_id ? [hint.evidence_claim_id] : undefined,
    source: 'turn-validator' as const, origin_entry_id: entryId,
    merge_with_node_ids: type === 'merge' ? hint.node_ids : undefined,
  };
}

function appendNodeSuggestion(engine: DebateEngineInternals, hint: TurnValidation['clarifies_taxonomy'][number], type: TaxonomySuggestion['suggestion_type'], entryId: string): void {
  if (!hint.node_id) return;
  const existing = engine.session.taxonomy_suggestions!;
  if (hasNodeSuggestionDuplicate(engine, hint, type)) return;
  existing.push(makeNodeSuggestion(engine, hint, type, entryId));
}

export function routeTurnValidatorHints(engine: DebateEngineInternals, validation: TurnValidation, entryId: string): void {
  const HINT_TO_SUGGESTION = {
    narrow: 'narrow',
    broaden: 'broaden',
    split: 'split',
    merge: 'merge',
    qualify: 'qualify',
    retire: 'retire',
    new_node: 'new_node',
  } as const;

  engine.session.taxonomy_suggestions ||= [];

  for (const hint of validation.clarifies_taxonomy) {
    const type = HINT_TO_SUGGESTION[hint.action];
    if (!type) continue;

    if (type === 'new_node') {
      appendNewNodeSuggestion(engine, hint, entryId);
    } else {
      appendNodeSuggestion(engine, hint, type, entryId);
    }
  }
}

// ── Taxonomy context ───────────────────────────────────────

export function getTaxonomyContext(engine: DebateEngineInternals, pov: string): TaxonomyContext {
  const povFile = engine.taxonomy[pov as PovKey];
  return {
    povNodes: povFile?.nodes ?? [],
    situationNodes: engine.taxonomy.situations.nodes,
    policyRegistry: engine.taxonomy.policyRegistry,
  };
}

function incrementScoringModeCounters(engine: DebateEngineInternals, scoringMode: 'embedding' | 'lexical'): void {
  const overview = engine.session.diagnostics?.overview;
  if (!overview) return;
  if (scoringMode === 'lexical') {
    overview.lexical_turn_count = (overview.lexical_turn_count ?? 0) + 1;
  } else {
    overview.embedding_turn_count = (overview.embedding_turn_count ?? 0) + 1;
  }
}

async function computeTopicFloor(engine: DebateEngineInternals, query: string): Promise<{ topicScores: Map<string, number> | null; roundFocusVector: number[] | null }> {
  const adapter = engine.adapter as ExtendedAIAdapter;
  if (!adapter.computeQueryEmbedding) return { topicScores: null, roundFocusVector: null };
  try {
    const { vector } = await adapter.computeQueryEmbedding(query);
    if (vector && vector.length > 0) {
      return { topicScores: scoreNodeRelevance(vector, engine.taxonomy.embeddings), roundFocusVector: vector };
    }
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Topic embedding for relevance floor failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    engine.warn('Topic embedding for relevance floor', err, 'Using AN-only scoring');
  }
  return { topicScores: null, roundFocusVector: null };
}

async function computeHybridScores(engine: DebateEngineInternals, query: string, claimEmbeddings: ANClaimEmbedding[]): Promise<{ scores: Map<string, number>; roundFocusVector: number[] | null }> {
  const { topicScores, roundFocusVector } = await computeTopicFloor(engine, query);
  const anScores = scoreNodesViaAN(claimEmbeddings, engine.taxonomy.embeddings, undefined, true);
  const scores = new Map<string, number>();
  const allIds = new Set([...anScores.keys(), ...(topicScores?.keys() ?? [])]);
  for (const id of allIds) {
    const anScore = anScores.get(id) ?? 0;
    const topicFloor = (topicScores?.get(id) ?? 0) * TOPIC_SCORE_FLOOR_MULTIPLIER;
    scores.set(id, Math.max(anScore, topicFloor));
  }
  return { scores, roundFocusVector };
}

async function computeTopicOnlyScores(engine: DebateEngineInternals, query: string): Promise<{ scores: Map<string, number>; roundFocusVector: number[] | null }> {
  const adapter = engine.adapter as ExtendedAIAdapter;
  if (!adapter.computeQueryEmbedding) return { scores: new Map(), roundFocusVector: null };
  try {
    const { vector } = await adapter.computeQueryEmbedding(query);
    if (vector && vector.length > 0) {
      return { scores: scoreNodeRelevance(vector, engine.taxonomy.embeddings), roundFocusVector: vector };
    }
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Query embedding for relevance filter failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    engine.warn('Query embedding for relevance filter', err, 'Falling back to lexical scoring');
  }
  return { scores: new Map(), roundFocusVector: null };
}

async function computeRelevanceScores(engine: DebateEngineInternals, query: string, taxonomyCtx: TaxonomyContext): Promise<{ scores: Map<string, number>; scoringMode: 'embedding' | 'lexical'; roundFocusVector: number[] | null }> {
  const adapter = engine.adapter as ExtendedAIAdapter;
  const hasEmbeddings = Object.keys(engine.taxonomy.embeddings).length > 0;
  const an = engine.session.argument_network;
  const claimEmbeddings: ANClaimEmbedding[] = (an?.nodes ?? [])
    .filter(n => n.embedding && n.embedding.length > 0)
    .map(n => ({ id: n.id, vector: n.embedding!, strength: n.computed_strength }));
  if (hasEmbeddings && claimEmbeddings.length > 0) {
    const { scores, roundFocusVector } = await computeHybridScores(engine, query, claimEmbeddings);
    return { scores, scoringMode: 'embedding', roundFocusVector };
  }
  if (hasEmbeddings && adapter.computeQueryEmbedding) {
    const { scores, roundFocusVector } = await computeTopicOnlyScores(engine, query);
    if (scores.size > 0) return { scores, scoringMode: 'embedding', roundFocusVector };
  }
  const scores = scoreNodesLexical(query, taxonomyCtx.povNodes, taxonomyCtx.situationNodes);
  console.warn('[relevance] Embedding adapter unavailable — using lexical fallback (reduced precision)');
  return { scores, scoringMode: 'lexical', roundFocusVector: null };
}

function applyScoreAdjustments(engine: DebateEngineInternals, scores: Map<string, number>, priorRefs: string[], tagBoostIds: string[]): void {
  if (priorRefs.length > 0) {
    const recent = new Set(priorRefs);
    for (const [id, score] of scores) if (recent.has(id)) scores.set(id, score * RECENT_CITATION_PENALTY_MULTIPLIER);
  }
  if (engine._situationScoreAdjustments) {
    for (const [id, adj] of engine._situationScoreAdjustments) {
      const base = scores.get(id) ?? 0;
      scores.set(id, Math.max(0, base + adj));
    }
  }
  for (const id of tagBoostIds) {
    const existing = scores.get(id);
    if (existing !== undefined) scores.set(id, existing + TAG_BOOST_INCREMENT);
  }
}

function buildLineageByNode(engine: DebateEngineInternals): Record<string, string[]> {
  const lineageByNode: Record<string, string[]> = {};
  for (const povKey of ['accelerationist', 'safetyist', 'skeptic'] as const) {
    for (const node of engine.taxonomy[povKey]?.nodes ?? []) {
      const ga = (node as { graph_attributes?: { intellectual_lineage?: (string | { name: string })[] } }).graph_attributes;
      const lineage = ga?.intellectual_lineage;
      if (lineage && lineage.length > 0) lineageByNode[node.id] = lineage.map(v => typeof v === 'string' ? v : v.name);
    }
  }
  return lineageByNode;
}

function buildLineageBoost(engine: DebateEngineInternals): RelevanceOptions['lineageBoost'] | undefined {
  const lineageFrame = engine.session.topic.critique?.lineage_frame;
  const lc = engine.taxonomy.lineageCategories;
  if (!lineageFrame || lineageFrame.length === 0 || !lc) return undefined;
  const lineageByNode = buildLineageByNode(engine);
  const nameToCluster: Record<string, string> = {};
  for (const [name, val] of Object.entries(lc.mapping)) nameToCluster[name] = val.l2;
  return { traditions: lineageFrame.map(f => f.cluster_id), boost: LINEAGE_BOOST_INCREMENT, lineageByNode, nameToCluster };
}

function applyGreatestHitsExclusion(engine: DebateEngineInternals, opts: RelevanceOptions): void {
  if (!engine.config.excludeGreatestHits) return;
  Object.assign(opts, excludeWellTestedModeOptions());
  const __dir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolveRepoRoot(__dir);
  const dataRoot = resolveDataRoot(repoRoot);
  const ctx = getTaxonomyContext(engine, 'accelerationist');
  const knownNodeIds = new Set(ctx.povNodes.map(n => n.id));
  const exclusionSet = loadGreatestHitsFile(dataRoot, knownNodeIds);
  if (!exclusionSet) {
    throw new ActionableError({
      goal: 'Apply greatest-hits node exclusion for debate setup',
      problem: 'excludeGreatestHits is enabled but calibration/greatest-hits.json is missing',
      location: 'getRelevantTaxonomyContext',
      nextSteps: [
        'Generate the file: call generateGreatestHitsFile(dataRoot) from corpusCoverage.ts',
        `Expected at: ${path.join(dataRoot, 'calibration', 'greatest-hits.json')}`,
        'Or set excludeGreatestHits: false in the debate config to disable',
      ],
    });
  }
  opts.greatestHitsExclude = exclusionSet;
}

function buildRelevanceOpts(engine: DebateEngineInternals, scoringMode: 'embedding' | 'lexical', roundFocusVector: number[] | null): RelevanceOptions {
  const opts: RelevanceOptions = {
    scoringMode,
    embeddingThreshold: loadProvisionalWeights().relevance!.embedding_threshold,
    lexicalThreshold: loadProvisionalWeights().relevance!.lexical_threshold,
    minPerCategory: parseInt(process.env.TAXONOMY_MIN_PER_BDI || '') || TAXONOMY_MIN_NODES_PER_BDI_DEFAULT,
    maxTotal: parseInt(process.env.TAXONOMY_MAX_NODES || '') || TAXONOMY_MAX_POV_NODES_DEFAULT,
    nodeEmbeddings: roundFocusVector ? engine.taxonomy.embeddings as Record<string, { pov: string; vector: number[]; exclusion_vector?: number[] }> : undefined,
    queryVector: roundFocusVector ?? undefined,
    lineageBoost: buildLineageBoost(engine),
  };
  applyGreatestHitsExclusion(engine, opts);
  return opts;
}

async function computeOffScopeVectors(engine: DebateEngineInternals): Promise<number[][] | undefined> {
  const adapter = engine.adapter as ExtendedAIAdapter;
  const offScopeTopics = engine.session.topic.scope?.off_scope_topics;
  if (!offScopeTopics?.length || !adapter.computeQueryEmbedding) return undefined;
  const results = await Promise.all(offScopeTopics.map(t => adapter.computeQueryEmbedding!(t).then(r => r.vector).catch(() => null)));
  const offScopeVectors = results.filter((v): v is number[] => v !== null);
  if (offScopeVectors.length < offScopeTopics.length) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id,
      message: `Off-scope embedding: ${offScopeTopics.length - offScopeVectors.length}/${offScopeTopics.length} topics failed — will use keyword stems for missing ones`,
    });
  }
  return offScopeVectors;
}

function warnEmptyScope(engine: DebateEngineInternals, tagSelection: { tag: string; mode: string } | undefined, tagCtx: TaxonomyContext, scoredCount: number): void {
  if (tagSelection?.mode !== 'scope' || scoredCount > 0) return;
  engine.warn(
    `Scope seat tag "${tagSelection.tag}" selected 0 POV nodes`,
    null,
    `All ${tagCtx.povNodes.length} nodes are untagged or scored below threshold; turn will have empty POV context`,
  );
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id,
    message: `Scope seat tag "${tagSelection.tag}" selected 0 POV nodes — turn has empty POV context`,
    data: { tag: tagSelection.tag, total_nodes: tagCtx.povNodes.length, tagged_in_pool: tagCtx.povNodes.length },
  });
}

function recordTestingSelection(scoredPovRaw: ScoredPovNode[], scoredPov: ScoredPovNode[]): ReturnType<typeof summarizeTestingSelection> {
  const testingSelection = summarizeTestingSelection(scoredPovRaw, scoredPov);
  if (!testingSelection) return testingSelection;
  const wellTestedSelected = testingSelection.selected_tiers.well_tested ?? 0;
  getGlobalRecorder()?.record({
    type: 'turn.taxonomy_inject', component: 'debate-engine',
    level: wellTestedSelected * 2 > scoredPov.length ? 'warn' : 'info',
    message: `Exclude-well-tested: ${testingSelection.well_tested_excluded} well-tested + ${testingSelection.greatest_hits_excluded} greatest-hits pre-filtered, ${testingSelection.under_tested_promoted} under-tested promoted; ${wellTestedSelected}/${scoredPov.length} selected are well-tested`,
    data: { ...testingSelection },
  });
  return testingSelection;
}

function recordConstraintFilter(constraintFilter: ReturnType<typeof filterByTopicConstraints>): void {
  if (constraintFilter.demoted.length === 0 && constraintFilter.boosted.length === 0) return;
  getGlobalRecorder()?.record({
    type: 'turn.taxonomy_inject', component: 'debate-engine', level: 'info',
    message: `Topic constraint filter: ${constraintFilter.demoted.length} demoted, ${constraintFilter.boosted.length} boosted, ${constraintFilter.restorations.length} restored`,
    data: { demoted: constraintFilter.demoted, boosted: constraintFilter.boosted, restorations: constraintFilter.restorations },
  });
}

function applyPolicymakerBoosts(engine: DebateEngineInternals, sitScores: Map<string, number>): string[] {
  const boosted: string[] = [];
  if (engine.session.audience !== 'policymakers') return boosted;
  const ctx = getTaxonomyContext(engine, 'accelerationist');
  for (const sit of ctx.situationNodes) {
    const boost = computePolicymakerRelevanceBoost(sit, engine.session.audience);
    if (boost > 0) {
      sitScores.set(sit.id, (sitScores.get(sit.id) ?? 0) + boost);
      boosted.push(sit.id);
    }
  }
  return boosted;
}

function applyExplorationBoosts(engine: DebateEngineInternals, sitScores: Map<string, number>): void {
  if (engine._explorationBoosts.size === 0) return;
  for (const [sitId, adjustment] of engine._explorationBoosts) {
    if (sitScores.has(sitId)) sitScores.set(sitId, (sitScores.get(sitId) ?? 0) + adjustment);
  }
}

function applyBreadthAwareScores(engine: DebateEngineInternals, sitScores: Map<string, number>): void {
  if (!engine.config.breadthAwareSituationSelection) return;
  const ctx = getTaxonomyContext(engine, 'accelerationist');
  const nodeCategoryLookup = new Map<string, Category>();
  for (const pov of ['accelerationist', 'safetyist', 'skeptic'] as const) {
    for (const node of engine.taxonomy[pov].nodes) nodeCategoryLookup.set(node.id, node.category);
  }
  const maxDebateCount = Math.max(0, ...ctx.situationNodes.map(s => s.debate_refs?.length ?? 0));
  for (const sit of ctx.situationNodes) {
    const components = {
      relevance: sitScores.get(sit.id) ?? 0,
      diversity: 0,
      freshness: computePreDebateFreshness(sit, maxDebateCount),
      bdi_entropy: computeBdiEntropy(sit.linked_nodes ?? [], nodeCategoryLookup),
      conflict_openness: 0,
    };
    sitScores.set(sit.id, weightedSituationScore(components, PRE_DEBATE_WEIGHTS));
  }
}

function selectSituations(engine: DebateEngineInternals, sitScores: Map<string, number>, relevanceOpts: RelevanceOptions, roundFocusVector: number[] | null) {
  const ctx = getTaxonomyContext(engine, 'accelerationist');
  let filteredSit = selectRelevantSituationNodes(ctx.situationNodes, sitScores, { ...relevanceOpts, maxTotal: undefined }, 3, 8);
  if (filteredSit.length === 0 && ctx.situationNodes.length > 0) {
    const topSitScore = sitScores.size > 0 ? Math.max(...sitScores.values()) : 0;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: `situation injection: top score ${topSitScore.toFixed(3)} far below threshold — skipping min-floor backfill, 0 situations injected (out-of-coverage topic)` });
  }
  const situationExclusionSkipped: { node_id: string; similarity_exclusion: number }[] = [];
  if (roundFocusVector) {
    const sitIds = filteredSit.map(s => s.node.id);
    const sitExclResult = filterByExclusionAbsolute(sitIds, roundFocusVector, engine.taxonomy.embeddings as Record<string, { pov: string; vector: number[]; exclusion_vector?: number[] }>);
    if (sitExclResult.skipped.length > 0) {
      const passedSet = new Set(sitExclResult.passed);
      filteredSit = filteredSit.filter(s => passedSet.has(s.node.id));
      situationExclusionSkipped.push(...sitExclResult.skipped);
    }
  }
  return { filteredSit, situationExclusionSkipped };
}

function buildInjectionManifest(engine: DebateEngineInternals, filteredCtx: TaxonomyContext, pov: string, tagCtx: TaxonomyContext, scoringMode: 'embedding' | 'lexical', synthetic: SyntheticArm | undefined, testingSelection: ReturnType<typeof summarizeTestingSelection>, tagSelection: { tag: string; mode: string } | undefined, scoredPov: ScoredPovNode[]): void {
  engine._lastInjectionManifest = computeInjectionManifest(filteredCtx, pov);
  engine._lastInjectionManifest.scoring_mode = scoringMode;
  if (synthetic) (engine._lastInjectionManifest as Record<string, unknown>).synthetic_arm = synthetic.arm;
  const skipRecord = syntheticSkipRecord(synthetic);
  if (skipRecord) {
    (engine._lastInjectionManifest as Record<string, unknown>).synthetic_skips = skipRecord;
    console.warn(`[debate] WARN useSyntheticStatementGrounding: accelerationist skipped ${skipRecord.count} node(s) with no usable synthetic statement (${skipRecord.skipped.join(', ')}); backfilled ${skipRecord.backfilled.length} (t/580)`);
  }
  if (testingSelection) engine._lastInjectionManifest.testing_selection = testingSelection;
  if (tagSelection) {
    (engine._lastInjectionManifest as Record<string, unknown>).tag_selection = {
      tag: tagSelection.tag, mode: tagSelection.mode,
      excluded_untagged: getTaxonomyContext(engine, pov).povNodes.length - tagCtx.povNodes.length,
      tagged_selected: scoredPov.filter(s => (s.node.pov_tags ?? []).includes(tagSelection.tag)).length,
    };
  }
}

function recordTaxonomyInjectLog(scoredPov: ScoredPovNode[], scoringMode: 'embedding' | 'lexical', filteredOut: number): void {
  getGlobalRecorder()?.record({
    type: 'turn.taxonomy_inject', component: 'debate-engine', level: 'info',
    message: `Taxonomy inject: ${scoredPov.length} POV nodes selected`,
    data: {
      pov_nodes: scoredPov.length,
      avg_relevance: scoredPov.length > 0 ? +(scoredPov.reduce((s, n) => s + n.score, 0) / scoredPov.length).toFixed(3) : 0,
      min_relevance: scoredPov.length > 0 ? +Math.min(...scoredPov.map(n => n.score)).toFixed(3) : 0,
      filtered_out: filteredOut,
      scoring_mode: scoringMode,
    },
  });
}

function recordSituationInjectLog(filteredSit: any[], situationExclusionSkipped: any[], policyBoostedSitIds: string[]): void {
  getGlobalRecorder()?.record({
    type: 'turn.situation_inject', component: 'debate-engine', level: 'info',
    message: `Situation inject: ${filteredSit.length} nodes selected${situationExclusionSkipped.length > 0 ? `, ${situationExclusionSkipped.length} excluded` : ''}`,
    data: {
      injected_ids: filteredSit.map(s => s.node.id), count: filteredSit.length,
      primary_count: filteredSit.filter(s => s.score > 0.5).length,
      divergence_adjusted: policyBoostedSitIds.length,
      exclusion_skipped: situationExclusionSkipped.length > 0 ? situationExclusionSkipped : undefined,
    },
  });
}

function recordManifestDiagnostics(engine: DebateEngineInternals, constraintFilter: ReturnType<typeof filterByTopicConstraints>, policyBoostedSitIds: string[], situationExclusionSkipped: any[], scoredPov: ScoredPovNode[]): void {
  const lbResult = (scoredPov as ScoredPovNode[] & { _lineageBoost?: import('../taxonomyRelevance.js').LineageBoostResult })._lineageBoost;
  if (lbResult && lbResult.boostedNodeIds.length > 0) {
    (engine._lastInjectionManifest as Record<string, unknown>).lineage_boost = {
      boosted: lbResult.boostedNodeIds.length, promoted: lbResult.promotedCount,
      boostedNodeIds: lbResult.boostedNodeIds.slice(0, 20), promotedNodeIds: lbResult.promotedNodeIds.slice(0, 20),
    };
  }
  if (constraintFilter.demoted.length > 0 || constraintFilter.boosted.length > 0 || constraintFilter.restorations.length > 0) {
    (engine._lastInjectionManifest as Record<string, unknown>).scope_filter_trace = {
      demoted: constraintFilter.demoted, boosted: constraintFilter.boosted, restorations: constraintFilter.restorations,
    };
  }
  if (policyBoostedSitIds.length > 0) {
    (engine._lastInjectionManifest as Record<string, unknown>).policymaker_situation_boost = {
      boosted: policyBoostedSitIds.length, situations: policyBoostedSitIds.slice(0, 20),
    };
  }
  if (situationExclusionSkipped.length > 0) {
    (engine._lastInjectionManifest as Record<string, unknown>).situation_exclusion_filter = {
      skipped: situationExclusionSkipped, threshold: SCOPE_BOUNDARY_THRESHOLD,
    };
  }
}

function loadSituationStatementsIfEnabled(engine: DebateEngineInternals): import('../taxonomyContext.js').SituationStatements | null {
  if (!engine.config.enableSituationStatements) return null;
  try {
    const __dir = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = resolveRepoRoot(__dir);
    const dataRoot = resolveDataRoot(repoRoot);
    return loadSituationStatements(dataRoot);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Situation statements sidecar load failed — proceeding without', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return null;
  }
}

function prepareTagContext(engine: DebateEngineInternals, pov: string) {
  const ctx = getTaxonomyContext(engine, pov);
  const seatTag = engine.config.seat_tags?.[pov as SpeakerId];
  const tagSelection = seatTag ? { tag: seatTag.pov_tag, mode: seatTag.tag_mode } : undefined;
  const { filteredNodes: tagFilteredNodes, boostIds: tagBoostIds } = tagSelection
    ? applyTagSelection(ctx.povNodes, tagSelection)
    : { filteredNodes: ctx.povNodes, boostIds: [] as string[] };
  const tagCtx = tagSelection ? { ...ctx, povNodes: tagFilteredNodes } : ctx;
  return { tagSelection, tagCtx, tagBoostIds };
}

export async function getRelevantTaxonomyContext(engine: DebateEngineInternals, pov: string, priorRefs: string[] = []): Promise<string> {
  const { tagSelection, tagCtx, tagBoostIds } = prepareTagContext(engine, pov);
  const recentTranscript = formatRecentTranscript(engine.session.transcript, 8, engine.session.context_summaries);
  const query = buildRelevanceQuery(engine.session.topic.final, recentTranscript);
  const { scores, scoringMode, roundFocusVector } = await computeRelevanceScores(engine, query, tagCtx);
  applyScoreAdjustments(engine, scores, priorRefs, tagBoostIds);
  const relevanceOpts = buildRelevanceOpts(engine, scoringMode, roundFocusVector);
  const scoredPovRaw = selectRelevantNodes(tagCtx.povNodes, scores, relevanceOpts);
  const offScopeVectors = await computeOffScopeVectors(engine);
  const constraintFilter = filterByTopicConstraints(
    scoredPovRaw, engine.session.topic.scope, undefined,
    offScopeVectors, offScopeVectors?.length ? engine.taxonomy.embeddings : undefined,
  );
  const scoredPov = constraintFilter.nodes;
  warnEmptyScope(engine, tagSelection, tagCtx, scoredPov.length);
  const testingSelection = recordTestingSelection(scoredPovRaw, scoredPov);
  recordConstraintFilter(constraintFilter);
  const sitScores = new Map(scores);
  const policyBoostedSitIds = applyPolicymakerBoosts(engine, sitScores);
  applyExplorationBoosts(engine, sitScores);
  applyBreadthAwareScores(engine, sitScores);
  const { filteredSit, situationExclusionSkipped } = selectSituations(engine, sitScores, relevanceOpts, roundFocusVector);
  const synthetic = resolveSyntheticPromptNodes(engine, scoredPov, tagCtx.povNodes, scores, roundFocusVector);
  const filteredCtx = {
    povNodes: synthetic?.arm === 'synthetic' ? synthetic.nodes : scoredPov.map(s => s.node),
    situationNodes: filteredSit.map(s => s.node),
    policyRegistry: tagCtx.policyRegistry,
    nodeScores: scores,
  };
  engine._activatedSituations = filteredSit.map(s => ({ id: s.node.id, text: `${s.node.label} ${s.node.description}` }));
  buildInjectionManifest(engine, filteredCtx, pov, tagCtx, scoringMode, synthetic, testingSelection, tagSelection, scoredPov);
  engine._lastRelevanceScores = scores;
  incrementScoringModeCounters(engine, scoringMode);
  recordTaxonomyInjectLog(scoredPov, scoringMode, tagCtx.povNodes.length - scoredPov.length);
  recordSituationInjectLog(filteredSit, situationExclusionSkipped, policyBoostedSitIds);
  recordManifestDiagnostics(engine, constraintFilter, policyBoostedSitIds, situationExclusionSkipped, scoredPov);
  engine._lastRelevanceScores = scores;
  const situationStatements = loadSituationStatementsIfEnabled(engine);
  const debateGroundingOverrides = resolveGroundingOverrides(engine, synthetic, filteredCtx.povNodes);
  return formatTaxonomyContext(filteredCtx, pov, undefined, {
    ...(situationStatements ? { situationStatements } : undefined),
    ...(debateGroundingOverrides ? { debateGroundingOverrides } : undefined),
  });
}

// t/3366: debate_grounding register text per node when useDebateGrounding is on.
function resolveDebateGroundingOverrides(engine: DebateEngineInternals, povNodes: PovNode[]): Map<string, string> | undefined {
  if (!engine.config.useDebateGrounding) return undefined;
  const overrides = new Map<string, string>();
  for (const n of povNodes) {
    const grounding = n.graph_attributes?.debate_grounding;
    if (grounding) overrides.set(n.id, grounding);
  }
  if (overrides.size === 0) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'useDebateGrounding: no injected nodes have debate_grounding populated — falling back to description for all nodes' });
  }
  return overrides;
}

/** Outcome of the synthetic arm for one turn. `undefined` from resolveSyntheticPromptNodes means the flag is off. */
export type SyntheticArm =
  | { arm: 'synthetic'; nodes: PovNode[]; overrides: Map<string, string>; skipped?: string[]; backfilled?: string[] }
  | { arm: 'control-fallback'; skipped?: string[]; backfilled?: string[] };

/**
 * Per-turn record of synthetic-grounding skips (t/580), written into the turn's injection manifest
 * (diagnostics.entries[id].injection_manifest.synthetic_skips). Absent when nothing was skipped.
 */
export interface SyntheticSkipRecord {
  count: number;
  reason: 'no usable synthetic statement';
  skipped: string[];
  backfilled: string[];
}

export function syntheticSkipRecord(synthetic: SyntheticArm | undefined): SyntheticSkipRecord | undefined {
  const skipped = synthetic?.skipped ?? [];
  if (skipped.length === 0) return undefined;
  return { count: skipped.length, reason: 'no usable synthetic statement', skipped, backfilled: synthetic?.backfilled ?? [] };
}

// Synthetic-statement arm (t/412). Flag off: undefined. Flag on with no query embedding: the turn is
// marked 'control-fallback' and runs the control prompt, so the experiment can exclude it from arm B.
export function resolveSyntheticPromptNodes(
  engine: DebateEngineInternals,
  scoredPov: ScoredPovNode[],
  eligible: PovNode[],
  scores: Map<string, number>,
  roundFocusVector: number[] | null,
): SyntheticArm | undefined {
  if (!engine.config.useSyntheticStatementGrounding) return undefined;
  if (!roundFocusVector) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'useSyntheticStatementGrounding: no query embedding — control-fallback: this turn runs the control prompt (description) and is marked synthetic_arm=control-fallback' });
    return { arm: 'control-fallback' };
  }
  const grounded: SyntheticGroundingResult = selectSyntheticGroundedPovNodes({
    selected: scoredPov,
    pool: eligible.map(n => ({ node: n, score: scores.get(n.id) ?? 0 })),
    queryVector: roundFocusVector,
    nodeVectors: engine.taxonomy.embeddings,
    nodeStatements: engine.taxonomy.syntheticStatements ?? {},
    debateId: engine.session?.id,
  });
  // Zero-node case (TL decision, p/8#142): never send a prompt with no POV nodes. Fall back to the
  // control path and mark the turn so it is excluded from arm B.
  if (grounded.nodes.length === 0) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: `useSyntheticStatementGrounding: no POV node has a usable synthetic statement (${grounded.skipped.length} skipped, 0 backfilled) — falling back to the control prompt, marked synthetic_arm=control-fallback` });
    return { arm: 'control-fallback', skipped: grounded.skipped, backfilled: grounded.backfilled };
  }
  return { arm: 'synthetic', nodes: grounded.nodes, overrides: grounded.overrides, skipped: grounded.skipped, backfilled: grounded.backfilled };
}

// Synthetic statements take precedence over debate_grounding. A control-fallback turn gets the
// control path unchanged (debate_grounding when useDebateGrounding is on), so it matches arm A.
export function resolveGroundingOverrides(
  engine: DebateEngineInternals,
  synthetic: SyntheticArm | undefined,
  povNodes: PovNode[],
): Map<string, string> | undefined {
  if (synthetic?.arm === 'synthetic') return synthetic.overrides;
  return resolveDebateGroundingOverrides(engine, povNodes);
}

export function formatDebaterEdgeContext(engine: DebateEngineInternals, debaterPov: string): { text: string; edges_used: { source: string; target: string; type: string; confidence: number }[] } {
  if (!engine.taxonomy.edges?.edges) return { text: '', edges_used: [] };

  const povPrefixes: Record<string, string> = {
    accelerationist: 'acc-', safetyist: 'saf-', skeptic: 'skp-',
  };
  const myPrefix = povPrefixes[debaterPov];
  if (!myPrefix) return { text: '', edges_used: [] };

  const otherPrefixes = Object.entries(povPrefixes)
    .filter(([pov]) => pov !== debaterPov)
    .map(([, prefix]) => prefix);

  const signalTypes = new Set(['CONTRADICTS', 'TENSION_WITH', 'WEAKENS']);

  const relevantEdges = engine.taxonomy.edges.edges.filter(e => {
    if (!signalTypes.has(e.type)) return false;
    if (e.status !== 'approved' && e.confidence < NON_APPROVED_EDGE_CONFIDENCE_FILTER) return false;
    const srcIsMine = e.source.startsWith(myPrefix);
    const tgtIsMine = e.target.startsWith(myPrefix);
    const srcIsOther = otherPrefixes.some(p => e.source.startsWith(p));
    const tgtIsOther = otherPrefixes.some(p => e.target.startsWith(p));
    return (srcIsMine && tgtIsOther) || (tgtIsMine && srcIsOther);
  });

  if (relevantEdges.length === 0) return { text: '', edges_used: [] };

  const top = relevantEdges.sort((a, b) => b.confidence - a.confidence).slice(0, EDGE_CONTEXT_TOP_N);
  const lines = [
    '',
    '=== KNOWN TENSIONS WITH OPPOSING POSITIONS ===',
    'These are documented structural disagreements between your position and other perspectives.',
    'Use these to target your arguments at real fault lines rather than talking past opponents.',
  ];
  for (const e of top) {
    lines.push(`${e.source} ${e.type} ${e.target}`);
    if (e.rationale) lines.push(`  ${e.rationale.slice(0, 150)}`);
  }
  const edges_used = top.map(e => ({ source: e.source, target: e.target, type: e.type, confidence: e.confidence }));
  return { text: lines.join('\n'), edges_used };
}

export function formatModeratorEdgeContext(engine: DebateEngineInternals): { text: string; edges_used: { source: string; target: string; type: string; confidence: number }[] } {
  if (!engine.taxonomy.edges?.edges) return { text: '', edges_used: [] };

  const povPrefixes: Record<string, string> = {
    accelerationist: 'acc-', safetyist: 'saf-', skeptic: 'skp-',
  };
  const signalTypes = new Set(['CONTRADICTS', 'TENSION_WITH', 'WEAKENS', 'RESPONDS_TO']);
  const activePovs = engine.config.activePovers.map(p => POVER_INFO[p].pov);
  const activePrefixes = activePovs.map(p => povPrefixes[p]).filter(Boolean);

  const relevantEdges = engine.taxonomy.edges.edges.filter(e => {
    if (!signalTypes.has(e.type)) return false;
    if (e.status !== 'approved' && e.confidence < NON_APPROVED_EDGE_CONFIDENCE_FILTER) return false;
    const srcPrefix = activePrefixes.find(p => e.source.startsWith(p));
    const tgtPrefix = activePrefixes.find(p => e.target.startsWith(p));
    return srcPrefix && tgtPrefix && srcPrefix !== tgtPrefix;
  });

  if (relevantEdges.length === 0) return { text: '', edges_used: [] };

  const top = relevantEdges.sort((a, b) => b.confidence - a.confidence).slice(0, EDGE_CONTEXT_TOP_N);
  const lines = ['', '=== KNOWN TENSIONS BETWEEN POSITIONS ==='];
  for (const e of top) {
    lines.push(`${e.source} ${e.type} ${e.target} (confidence: ${e.confidence.toFixed(2)})`);
  }
  const edges_used = top.map(e => ({ source: e.source, target: e.target, type: e.type, confidence: e.confidence }));
  return { text: lines.join('\n'), edges_used };
}
