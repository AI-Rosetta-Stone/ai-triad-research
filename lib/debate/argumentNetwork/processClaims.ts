// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// ── Shared claim processing ──────────────────────────────────

import { SUPPORT_MOVES, wordOverlap, bestOverlapMatch, lookupTaxonomyEdgeWeight } from '../helpers.js';
import type { ArgumentNetworkNode, ArgumentNetworkEdge } from '../types.js';
import { retrieveEvidence } from '../evidenceRetriever.js';
import { buildEvidenceQbaf } from '../evidenceQbaf.js';
import type { AIAdapter } from '../aiAdapter.js';
import { detectAmbiguityCollapse, findSourcePassage } from '../ambiguityDetector.js';
import { fuzzyCorrectNodeId } from '../nodeIdUtils.js';
import { disambiguateTerms } from '../vocabularyDisambiguation.js';
import type { CampOrigin } from '../../dictionary/types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { normalizeSteelmanTarget } from '../steelman.js';

/** Normalize an extracted steelman_of to a camp id (t/3514); log what gets dropped and why. */
function normalizeClaimSteelmanTarget(raw: string | null | undefined, speaker: string, nodeId: string): string | undefined {
  const { target, rejected } = normalizeSteelmanTarget(raw, speaker);
  if (rejected) {
    getGlobalRecorder()?.record({
      type: 'an.extract', component: 'argument-network', level: 'warn',
      message: `Dropped steelman_of "${raw}" on ${nodeId}: ${rejected === 'self_steelman' ? 'a debater cannot steelman themselves' : 'not a camp'}`,
      data: { node_id: nodeId, raw, speaker, reason: rejected },
    });
  }
  return target ?? undefined;
}
import {
  BELIEF_SPECIFICITY_MAP,
  beliefVerificationToStrength,
  normalizeExtractedClaim,
  overlapToExtractionConfidence,
} from './strength.js';

/** ThinkPRM-style 4-step verification chain for Belief claims (t/455 Stage 3).
 *  Each sub-step is a self-contained judgment the model can perform reliably. */
export interface BeliefVerification {
  /** What specific evidence does the claim cite? */
  evidence_cited: string;
  /** Is the cited evidence present in the source document? */
  source_located: 'found' | 'not_found' | 'no_source';
  /** Does the cited evidence actually support the claim? */
  evidence_supports: 'strongly' | 'partially' | 'weakly' | 'contradicts';
  /** Does the source contain information contradicting the claim? */
  counter_evidence: 'none' | 'minor' | 'significant';
  /** Does this extraction resolve an ambiguity the source left open? */
  ambiguity_resolved?: 'none' | 'acknowledged' | 'collapsed';
}

export interface RawExtractedClaim {
  text: string;
  attribution_text?: string;
  canonical_proposition?: string;
  extraction_confidence?: number;
  bdi_category?: string;
  base_strength?: number | string;
  bdi_sub_scores?: Record<string, number | string>;
  specificity?: string;
  steelman_of?: string | null;
  /** ThinkPRM verification chain for Belief claims (t/455 Stage 3). */
  belief_verification?: BeliefVerification;
  /** Policymaker debates only: political salience classification. */
  political_salience?: 'high' | 'medium' | 'low';
  /** Topic scope relevance when topic constraints are active. */
  topic_relevance?: 'on_topic' | 'adjacent' | 'off_topic';
  responds_to?: {
    prior_claim_id: string;
    relationship: string;
    attack_type?: string;
    /** Legacy float format */
    weight?: number | string;
    /** NLI-style discrete category (decisive/substantial/tangential) */
    strength?: string;
    scheme?: string;
    argumentation_scheme?: string;
    warrant?: string;
  }[];
}

export interface ProcessClaimsOptions {
  groundingOverlapThreshold: number;
  duplicateOverlapThreshold?: number;
  maxClaims?: number;
  isClassifyPath: boolean;
  /** Path to sources directory for evidence retrieval (t/455 Stage 2).
   *  When provided together with `adapter`, Belief claims get QBAF-adjusted
   *  base_strength from retrieved evidence with LLM polarity classification.
   *  Requires Node.js filesystem access. */
  sourcesDir?: string;
  /** AI adapter for LLM-based evidence polarity classification in Stage 2.
   *  Required alongside `sourcesDir` — without it Stage 2 is skipped. */
  adapter?: AIAdapter;
  /** Model to use for evidence classification. Defaults to debate model. */
  evidenceModel?: string;
  /** Colloquial terms for post-extraction vocabulary disambiguation. When provided,
   *  bare terms in claim text are resolved to canonical forms based on speaker POV. */
  colloquialTerms?: import('../../dictionary/types.js').ColloquialTerm[];
}

export interface ProcessClaimsInput {
  claims: RawExtractedClaim[];
  statement: string;
  speaker: string;
  entryId: string;
  taxonomyRefIds: string[];
  turnNumber: number;
  existingNodes: ArgumentNetworkNode[];
  existingEdgeCount: number;
  startNodeId: number;
  taxonomyEdges?: { source: string; target: string; weight?: number }[];
  /** Known valid node IDs for taxonomy ref sanitization. When provided, invalid refs are corrected or stripped. */
  knownNodeIds?: Set<string>;
  /** Resolve a node ID to its canonical survivor. Called after knownNodeIds validation so superseded IDs are
   *  accepted (not fuzzy-corrected to unrelated nodes) and then silently redirected to their live successor. */
  resolveRef?: (id: string) => string;
  /** IDs of nodes identified as crux nodes. Used by marginal value filter to exempt crux-connected claims. */
  cruxNodeIds?: Set<string>;
  /** Activated situation nodes for claim-level grounding. When provided, claims with sufficient word overlap
   *  get sit- IDs added to taxonomy_refs — bridging situation context into AN structure. */
  activatedSituations?: { id: string; text: string }[];
  /** Debate audience — when 'policymakers', political_salience is extracted and QBAF boost applied. */
  audience?: string;
}

export interface ProcessClaimsResult {
  newNodes: ArgumentNetworkNode[];
  newEdges: ArgumentNetworkEdge[];
  accepted: { text: string; id: string; overlap_pct: number }[];
  /** `duplicate_of`/`duplicate_of_text` set only when `reason === 'duplicate_claim'` (t/1614). */
  rejected: { text: string; reason: string; overlap_pct: number; duplicate_of?: string; duplicate_of_text?: string }[];
  commitments: { asserted: string[]; conceded: string[]; challenged: string[] };
  rejectionReasons: Record<string, number>;
  rejectedOverlapPcts: number[];
  maxOverlapVsExisting: number;
  /** Number of claims rejected by the marginal value filter (anti-filibustering). */
  lowValueClaimsRejected: number;
}

const VALID_ATTACK_TYPES = new Set(['rebut', 'undercut', 'undermine']);

interface ClaimLoopState {
  newNodes: ArgumentNetworkNode[];
  newEdges: ArgumentNetworkEdge[];
  accepted: ProcessClaimsResult['accepted'];
  rejected: ProcessClaimsResult['rejected'];
  commitments: ProcessClaimsResult['commitments'];
  rejectionReasons: Record<string, number>;
  rejectedOverlapPcts: number[];
  maxOverlap: number;
  allNodes: ArgumentNetworkNode[];
  priorIds: Set<string>;
  nextNodeId: number;
  nextEdgeId: number;
  taxonomyRefIds: string[];
}

function sanitizeTaxonomyRefs(input: ProcessClaimsInput): string[] {
  const { knownNodeIds, resolveRef } = input;
  if (!knownNodeIds || knownNodeIds.size === 0) return input.taxonomyRefIds;
  return input.taxonomyRefIds.map(id => {
    let accepted: string;
    if (knownNodeIds.has(id)) {
      accepted = id;
    } else {
      const corrected = fuzzyCorrectNodeId(id, knownNodeIds);
      if (corrected) {
        console.log(`[AN] Taxonomy ref ID correction: ${id} → ${corrected}`);
        accepted = corrected;
      } else {
        console.log(`[AN] Taxonomy ref ID removed (unknown): ${id}`);
        return null;
      }
    }
    if (resolveRef) {
      const resolved = resolveRef(accepted);
      if (resolved !== accepted) {
        console.log(`[AN] Taxonomy ref ID superseded: ${accepted} → ${resolved}`);
        return resolved;
      }
    }
    return accepted;
  }).filter((id): id is string => id !== null);
}

function rejectClaim(state: ClaimLoopState, text: string, reason: string, pct = 0, duplicateOf?: { id?: string; text?: string }, trackOverlap = false): void {
  state.rejected.push({ text, reason, overlap_pct: pct, duplicate_of: duplicateOf?.id, duplicate_of_text: duplicateOf?.text });
  state.rejectionReasons[reason] = (state.rejectionReasons[reason] ?? 0) + 1;
  if (trackOverlap) state.rejectedOverlapPcts.push(pct);
}

function buildBaseClaimNode(claim: ReturnType<typeof normalizeExtractedClaim>, state: ClaimLoopState, input: ProcessClaimsInput, taxonomyRefIds: string[], overlap: number): ArgumentNetworkNode {
  const { speaker, entryId, turnNumber } = input;
  const nodeId = `AN-${state.nextNodeId++}`;
  const bdiConfidenceMap: Record<string, number> = { belief: 0.3, desire: 0.65, intention: 0.71 };
  return {
    id: nodeId, text: claim.text,
    attribution_text_genus: claim.attribution_text || undefined,
    canonical_proposition: claim.canonical_proposition || undefined,
    speaker: speaker as ArgumentNetworkNode['speaker'], source_entry_id: entryId,
    taxonomy_refs: taxonomyRefIds, turn_number: turnNumber,
    base_strength: typeof claim.base_strength === 'number' ? claim.base_strength : 0.5,
    scoring_method: typeof claim.base_strength === 'number' ? 'bdi_criteria' : (claim.bdi_category === 'belief' ? 'unscored' : 'bdi_criteria'),
    bdi_sub_scores: claim.bdi_sub_scores && typeof claim.bdi_sub_scores === 'object' ? claim.bdi_sub_scores as ArgumentNetworkNode['bdi_sub_scores'] : undefined,
    bdi_confidence: bdiConfidenceMap[claim.bdi_category ?? ''] ?? 0.5,
    bdi_category: claim.bdi_category as ArgumentNetworkNode['bdi_category'],
    specificity: claim.specificity as ArgumentNetworkNode['specificity'],
    steelman_of: normalizeClaimSteelmanTarget(claim.steelman_of, String(speaker), nodeId),
    extraction_confidence: overlapToExtractionConfidence(overlap),
  };
}

function recordExtractionConfidence(claim: ReturnType<typeof normalizeExtractedClaim>, node: ArgumentNetworkNode, overlap: number): void {
  if (typeof claim.extraction_confidence !== 'number') {
    getGlobalRecorder()?.record({
      type: 'an.extraction_confidence_missing', component: 'argument-network', level: 'debug', speaker: node.speaker,
      message: `LLM output missing extraction_confidence for claim "${claim.text.slice(0, 80)}" — computed server-side from wordOverlap (${Math.round(overlap * 100)}%)`,
      data: { node_id: node.id, overlap, computed_confidence: node.extraction_confidence },
    });
    return;
  }
  const delta = Math.abs(claim.extraction_confidence - node.extraction_confidence!);
  if (delta < 0.3) return;
  getGlobalRecorder()?.record({
    type: 'an.extraction_confidence_delta', component: 'argument-network', level: 'info', speaker: node.speaker,
    message: `extraction_confidence: LLM=${claim.extraction_confidence.toFixed(2)} vs server=${node.extraction_confidence!.toFixed(2)} (delta=${delta.toFixed(2)}) for "${claim.text.slice(0, 80)}"`,
    data: { node_id: node.id, llm_confidence: claim.extraction_confidence, server_confidence: node.extraction_confidence, delta, overlap },
  });
}

function createClaimNode(claim: ReturnType<typeof normalizeExtractedClaim>, state: ClaimLoopState, input: ProcessClaimsInput, taxonomyRefIds: string[], overlap: number): ArgumentNetworkNode {
  const node = buildBaseClaimNode(claim, state, input, taxonomyRefIds, overlap);
  recordExtractionConfidence(claim, node, overlap);
  return node;
}

function applyDesireScoring(node: ArgumentNetworkNode): void {
  if (node.bdi_category !== 'desire' || !node.bdi_sub_scores) return;
  const { values_grounding, tradeoff_acknowledgment, precedent_citation } = node.bdi_sub_scores;
  if (values_grounding == null && tradeoff_acknowledgment == null && precedent_citation == null) return;
  const vg = Number.isFinite(values_grounding) ? values_grounding! : 0.5;
  const ta = Number.isFinite(tradeoff_acknowledgment) ? tradeoff_acknowledgment! : 0.5;
  const pc = Number.isFinite(precedent_citation) ? precedent_citation! : 0.5;
  node.base_strength = (vg + ta + pc) / 3;
  node.scoring_method = 'bdi_composite';
}

function applyIntentionScoring(node: ArgumentNetworkNode): void {
  if (node.bdi_category !== 'intention' || !node.bdi_sub_scores) return;
  const { mechanism_specificity, scope_bounding, failure_mode_addressing } = node.bdi_sub_scores;
  if (mechanism_specificity == null && scope_bounding == null && failure_mode_addressing == null) return;
  const ms = Number.isFinite(mechanism_specificity) ? mechanism_specificity! : 0.5;
  const sb = Number.isFinite(scope_bounding) ? scope_bounding! : 0.5;
  const fm = Number.isFinite(failure_mode_addressing) ? failure_mode_addressing! : 0.5;
  node.base_strength = (ms + sb + fm) / 3;
  node.scoring_method = 'bdi_composite';
}

function applyThinkPrm(node: ArgumentNetworkNode, claim: ReturnType<typeof normalizeExtractedClaim>, statement: string): boolean {
  if (!claim.belief_verification?.source_located || !claim.belief_verification.evidence_supports) return false;
  const sourcePassage = findSourcePassage(statement, claim.text);
  const ambiguityResult = detectAmbiguityCollapse(sourcePassage, claim.text);
  claim.belief_verification.ambiguity_resolved = ambiguityResult.resolution;
  node.base_strength = beliefVerificationToStrength(claim.belief_verification);
  node.scoring_method = 'belief_verification';
  return true;
}

async function applyEvidenceQbaf(node: ArgumentNetworkNode, options: ProcessClaimsOptions): Promise<boolean> {
  if (!options.sourcesDir || !options.adapter) return false;
  try {
    const evidence = retrieveEvidence(node.text, options.sourcesDir, { topK: 5 });
    if (evidence.length === 0) return false;
    const specStrength = BELIEF_SPECIFICITY_MAP[node.specificity ?? ''] ?? 0.50;
    const qbafResult = await buildEvidenceQbaf(
      node.text, evidence, options.adapter, options.evidenceModel ?? 'gemini-3.5-flash-lite',
      { claimBaseStrength: specStrength },
    );
    node.base_strength = qbafResult.computed_strength;
    node.scoring_method = 'evidence_qbaf';
    return true;
  } catch {
    return false;
  }
}

function applySpecificityFallback(node: ArgumentNetworkNode): void {
  const specStrength = BELIEF_SPECIFICITY_MAP[node.specificity ?? ''];
  if (specStrength != null) {
    node.base_strength = specStrength;
    node.scoring_method = 'belief_specificity';
  }
}

async function scoreBeliefNode(node: ArgumentNetworkNode, claim: ReturnType<typeof normalizeExtractedClaim>, statement: string, options: ProcessClaimsOptions): Promise<void> {
  if (applyThinkPrm(node, claim, statement)) return;
  if (await applyEvidenceQbaf(node, options)) return;
  if (options.sourcesDir && !options.adapter) {
    getGlobalRecorder()?.record({
      type: 'an.evidence_qbaf_skipped', component: 'argument-network', level: 'warn',
      speaker: node.speaker,
      message: 'Stage 2 evidence QBAF skipped: sourcesDir provided but no adapter — polarity classification requires an adapter',
      data: { node_id: node.id },
    });
  }
  applySpecificityFallback(node);
}

async function scoreBdiNode(node: ArgumentNetworkNode, claim: ReturnType<typeof normalizeExtractedClaim>, statement: string, options: ProcessClaimsOptions): Promise<void> {
  applyDesireScoring(node);
  applyIntentionScoring(node);
  if (node.bdi_category === 'belief') await scoreBeliefNode(node, claim, statement, options);
}

function hasNovelScheme(state: ClaimLoopState, claim: ReturnType<typeof normalizeExtractedClaim>): boolean {
  const recentSchemes = new Set(
    state.allNodes.slice(-10).flatMap(n => {
      const edges = state.newEdges.filter(e => e.source === n.id || e.target === n.id);
      return edges.map(e => e.argumentation_scheme).filter(Boolean) as string[];
    }),
  );
  const scheme = (claim.responds_to ?? []).find(r => r.scheme || r.argumentation_scheme);
  return !!scheme && !recentSchemes.has(scheme.scheme ?? scheme.argumentation_scheme ?? '');
}

function isLowMarginalValue(state: ClaimLoopState, input: ProcessClaimsInput, claim: ReturnType<typeof normalizeExtractedClaim>, node: ArgumentNetworkNode): boolean {
  const nodeStrength = node.base_strength ?? 0.5;
  if (nodeStrength >= 0.25) return false;
  const cruxIds = input.cruxNodeIds;
  const connectsToCrux = cruxIds && cruxIds.size > 0 && (claim.responds_to ?? []).some(rel => rel.prior_claim_id && cruxIds.has(rel.prior_claim_id));
  const isNovelScheme = hasNovelScheme(state, claim);
  return !connectsToCrux && !isNovelScheme;
}

function applyVocabulary(node: ArgumentNetworkNode, input: ProcessClaimsInput, options: ProcessClaimsOptions): void {
  if (!options.colloquialTerms || options.colloquialTerms.length === 0) return;
  const vocab = disambiguateTerms(node.text, input.speaker as CampOrigin, options.colloquialTerms);
  const resolved = vocab.terms.filter(t => !t.ambiguous);
  if (resolved.length > 0) node.vocabulary_tags = resolved.map(t => ({ colloquial: t.bare, canonical: t.canonical, offset: t.offset }));
}

function applyTopicRelevance(node: ArgumentNetworkNode, claim: ReturnType<typeof normalizeExtractedClaim>): void {
  if (claim.topic_relevance === 'on_topic' || claim.topic_relevance === 'adjacent' || claim.topic_relevance === 'off_topic') {
    node.topic_relevance = claim.topic_relevance;
  }
}

function applyPoliticalSalience(node: ArgumentNetworkNode, claim: ReturnType<typeof normalizeExtractedClaim>, input: ProcessClaimsInput): void {
  if (input.audience !== 'policymakers' || !claim.political_salience) return;
  const salience = claim.political_salience as 'high' | 'medium' | 'low';
  if (salience !== 'high' && salience !== 'medium' && salience !== 'low') return;
  node.political_salience = salience;
  if (salience === 'high') node.base_strength = Math.min(1.0, (node.base_strength ?? 0.5) + 0.10);
}

function applySituationGrounding(node: ArgumentNetworkNode, claim: ReturnType<typeof normalizeExtractedClaim>, input: ProcessClaimsInput): void {
  if (!input.activatedSituations || input.activatedSituations.length === 0) return;
  const existingRefs = new Set(node.taxonomy_refs);
  for (const sit of input.activatedSituations) {
    if (existingRefs.has(sit.id)) continue;
    if (wordOverlap(claim.text, sit.text) >= 0.15) {
      node.taxonomy_refs = [...node.taxonomy_refs, sit.id];
      existingRefs.add(sit.id);
    }
  }
}

function enrichClaimNode(node: ArgumentNetworkNode, claim: ReturnType<typeof normalizeExtractedClaim>, input: ProcessClaimsInput, options: ProcessClaimsOptions): void {
  applyVocabulary(node, input, options);
  applyTopicRelevance(node, claim);
  applyPoliticalSalience(node, claim, input);
  applySituationGrounding(node, claim, input);
}

function buildRelationshipEdge(state: ClaimLoopState, node: ArgumentNetworkNode, rel: NonNullable<ReturnType<typeof normalizeExtractedClaim>['responds_to']>[number], input: ProcessClaimsInput): ArgumentNetworkEdge {
  let edgeWeight: number | undefined = typeof rel.weight === 'number' ? Math.max(0, Math.min(1, rel.weight)) : undefined;
  if (edgeWeight === undefined) {
    const targetNode = state.allNodes.find(n => n.id === rel.prior_claim_id);
    edgeWeight = lookupTaxonomyEdgeWeight(node.taxonomy_refs, targetNode?.taxonomy_refs ?? [], input.taxonomyEdges);
  }
  const raw = (rel.attack_type ?? '').toLowerCase();
  return {
    id: `AE-${state.nextEdgeId++}`, source: node.id, target: rel.prior_claim_id,
    type: rel.relationship === 'attacks' ? 'attacks' : 'supports',
    attack_type: rel.relationship === 'attacks' ? (VALID_ATTACK_TYPES.has(raw) ? raw as 'rebut' | 'undercut' | 'undermine' : 'rebut') : undefined,
    weight: edgeWeight, strength: rel.strength as ArgumentNetworkEdge['strength'],
    scheme: rel.scheme as ArgumentNetworkEdge['scheme'], warrant: rel.warrant,
    argumentation_scheme: rel.argumentation_scheme as ArgumentNetworkEdge['argumentation_scheme'],
  };
}

function recordConcede(state: ClaimLoopState, input: ProcessClaimsInput, rel: NonNullable<ReturnType<typeof normalizeExtractedClaim>['responds_to']>[number]): void {
  if (!rel.scheme) return;
  const normalized = rel.scheme.toUpperCase().replace(/[_]/g, '-').trim();
  if (!SUPPORT_MOVES.has(normalized) && !SUPPORT_MOVES.has(normalized.replace(/-/g, ' '))) return;
  const targetNode = state.allNodes.find(n => n.id === rel.prior_claim_id);
  if (targetNode && targetNode.speaker !== input.speaker && !state.commitments.conceded.includes(targetNode.text)) {
    state.commitments.conceded.push(targetNode.text);
    getGlobalRecorder()?.record({
      type: 'an.commitment_update', component: 'argument-network', level: 'info', speaker: input.speaker,
      message: `Commitment: conceded "${targetNode.text.slice(0, 80)}"`,
      data: { type: 'conceded', claim_text: targetNode.text, target_node_id: rel.prior_claim_id, trigger_scheme: rel.scheme, target_speaker: targetNode.speaker },
    });
  }
}

function recordChallenged(state: ClaimLoopState, input: ProcessClaimsInput, rel: NonNullable<ReturnType<typeof normalizeExtractedClaim>['responds_to']>[number]): void {
  if (rel.relationship !== 'attacks') return;
  const targetNode = state.allNodes.find(n => n.id === rel.prior_claim_id);
  if (targetNode && !state.commitments.challenged.includes(targetNode.text)) {
    state.commitments.challenged.push(targetNode.text);
    getGlobalRecorder()?.record({
      type: 'an.commitment_update', component: 'argument-network', level: 'info', speaker: input.speaker,
      message: `Commitment: challenged "${targetNode.text.slice(0, 80)}"`,
      data: { type: 'challenged', claim_text: targetNode.text, target_node_id: rel.prior_claim_id, trigger_scheme: rel.scheme, target_speaker: targetNode.speaker },
    });
  }
}

function processClaimRelationships(state: ClaimLoopState, input: ProcessClaimsInput, claim: ReturnType<typeof normalizeExtractedClaim>, node: ArgumentNetworkNode): void {
  for (const rel of claim.responds_to ?? []) {
    if (!rel.prior_claim_id || !state.priorIds.has(rel.prior_claim_id)) continue;
    state.newEdges.push(buildRelationshipEdge(state, node, rel, input));
    recordConcede(state, input, rel);
    recordChallenged(state, input, rel);
  }
}

function evaluateCandidate(state: ClaimLoopState, input: ProcessClaimsInput, options: ProcessClaimsOptions, claim: ReturnType<typeof normalizeExtractedClaim>, statement: string): number | null {
  const debaterNodes = state.allNodes.filter(n => n.speaker !== 'document');
  const { overlap: overlapVsAN, node: dupNode } = bestOverlapMatch(claim.text, debaterNodes);
  if (overlapVsAN > state.maxOverlap) state.maxOverlap = overlapVsAN;
  if (overlapVsAN >= (options.duplicateOverlapThreshold ?? 0.30)) {
    rejectClaim(state, claim.text, 'duplicate_claim', Math.round(overlapVsAN * 100), { id: dupNode?.id, text: dupNode?.text }, true);
    return null;
  }
  const overlap = wordOverlap(claim.text, statement);
  if (overlap < options.groundingOverlapThreshold) {
    rejectClaim(state, claim.text, 'low_overlap', Math.round(overlap * 100), undefined, true);
    return null;
  }
  return overlap;
}

async function processSingleClaim(state: ClaimLoopState, input: ProcessClaimsInput, options: ProcessClaimsOptions, rawClaim: RawExtractedClaim, statement: string): Promise<void> {
  const claim = normalizeExtractedClaim(rawClaim);
  if (!claim.text || claim.text.length < 10) {
    rejectClaim(state, claim.text ?? '', claim.text ? 'too_short' : 'empty');
    return;
  }
  const overlap = evaluateCandidate(state, input, options, claim, statement);
  if (overlap === null) return;
  const node = createClaimNode(claim, state, input, state.taxonomyRefIds, overlap);
  await scoreBdiNode(node, claim, statement, options);
  if (isLowMarginalValue(state, input, claim, node)) {
    rejectClaim(state, claim.text, 'low_marginal_value', Math.round(overlap * 100));
    return;
  }
  enrichClaimNode(node, claim, input, options);
  state.newNodes.push(node);
  state.allNodes.push(node);
  state.priorIds.add(node.id);
  state.commitments.asserted.push(claim.text);
  state.accepted.push({ text: claim.text, id: node.id, overlap_pct: Math.round(overlap * 100) });
  processClaimRelationships(state, input, claim, node);
}

export async function processExtractedClaims(
  input: ProcessClaimsInput,
  options: ProcessClaimsOptions,
): Promise<ProcessClaimsResult> {
  const state: ClaimLoopState = {
    newNodes: [], newEdges: [], accepted: [], rejected: [],
    commitments: { asserted: [], conceded: [], challenged: [] }, rejectionReasons: {},
    rejectedOverlapPcts: [], maxOverlap: 0, allNodes: [...input.existingNodes],
    priorIds: new Set(input.existingNodes.map(n => n.id)),
    nextNodeId: input.startNodeId, nextEdgeId: input.existingEdgeCount + 1,
    taxonomyRefIds: sanitizeTaxonomyRefs(input),
  };
  const maxClaims = options.maxClaims ?? 6;
  for (const rawClaim of input.claims.slice(0, maxClaims)) await processSingleClaim(state, input, options, rawClaim, input.statement);
  for (const rawTruncated of input.claims.slice(maxClaims)) {
    const truncated = normalizeExtractedClaim(rawTruncated);
    rejectClaim(state, truncated.text ?? '', 'truncated');
  }
  return {
    newNodes: state.newNodes, newEdges: state.newEdges, accepted: state.accepted, rejected: state.rejected,
    commitments: state.commitments, rejectionReasons: state.rejectionReasons,
    rejectedOverlapPcts: state.rejectedOverlapPcts, maxOverlapVsExisting: state.maxOverlap,
    lowValueClaimsRejected: 0,
  };
}
