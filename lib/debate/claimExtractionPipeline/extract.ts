// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { ExtendedAIAdapter } from '../aiAdapter.js';
import type {
  SpeakerId,
  DebatePhase,
  ClaimExtractionTrace,
  ProcessRewardEntry,
  EntailmentRepairEvent,
} from '../types.js';
import { POVER_INFO, POV_KEYS } from '../types.js';
import type { PovKey } from '../types.js';

import { generateId, nowISO, parseJsonRobust, wordOverlap } from '../helpers.js';
import {
  extractClaimsPrompt,
  classifyClaimsPrompt,
  updateUnansweredLedger,
  processExtractedClaims,
  factCheckToBaseStrength,
  computeClaimTaxonomyAttribution,
  pickEntailmentSample,
} from '../argumentNetwork.js';
import type { RawExtractedClaim } from '../argumentNetwork.js';
import { computeQbafStrengths, computeQbafConvergence } from '../qbaf.js';
import { computeConvergenceSignals, boostConvergenceOnConcession, boostConvergenceFromTaxonomyEdges } from '../convergenceSignals.js';
import { detectConcessionCascade, transitionCrux, updateCruxTracker, isTerminalCruxState } from '../cruxResolution.js';
import { computeProcessReward } from '../processReward.js';
import { checkClaimExclusionBoundary, EXCLUSION_RATIO_THRESHOLD } from '../exclusionGuard.js';
import { entailmentRepairPrompt, cruxRefreshPrompt } from '../prompts.js';
import { callByUsage } from '../../ai-client/usageRegistry.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { hashString, looksTruncated, updateExtractionSummary } from './helpers.js';
import { runNliDirectionGate, buildNliNodeProp } from './nliDirectionGate.js';
import type { ClaimExtractionContext } from './context.js';

const ENTAILMENT_MAX_PER_ENTRY = 1;

interface ExtractionState {
  ctx: ClaimExtractionContext;
  speaker: Exclude<SpeakerId, 'user'>;
  entryId: string;
  taxonomyRefIds: string[];
  debaterClaims?: { claim: string; targets: string[]; steelman_of?: string }[];
  an: NonNullable<ClaimExtractionContext['session']['argument_network']>;
  trace: ClaimExtractionTrace;
  prompt: string;
  turnNumber: number;
  text: string;
  extractElapsed: number;
  claims: RawExtractedClaim[];
  claimsResult: any;
  entailmentRepairs: EntailmentRepairEvent[];
}

function createExtractionState(
  ctx: ClaimExtractionContext,
  statement: string,
  speaker: Exclude<SpeakerId, 'user'>,
  entryId: string,
  taxonomyRefIds: string[],
  debaterClaims?: { claim: string; targets: string[]; steelman_of?: string }[],
): ExtractionState {
  const an = ctx.session.argument_network!;
  const allPriorClaims = an.nodes.map(n => ({
    id: n.id, text: n.text, speaker: POVER_INFO[n.speaker as Exclude<SpeakerId, 'user'>]?.label ?? n.speaker,
  }));
  const priorClaims = allPriorClaims.slice(-30);
  const prompt = debaterClaims && debaterClaims.length > 0
    ? classifyClaimsPrompt(statement, POVER_INFO[speaker].label, debaterClaims, priorClaims, ctx.session.audience, ctx.session.phase === 'opening')
    : extractClaimsPrompt(statement, POVER_INFO[speaker].label, priorClaims, ctx.session.audience, ctx.session.topic.final, ctx.session.phase === 'opening');
  const anNodeCountBefore = an.nodes.length;
  const turnNumber = ctx.session.transcript.length;
  return {
    ctx, speaker, entryId, taxonomyRefIds, debaterClaims, an,
    trace: {
      entry_id: entryId, round: turnNumber, speaker, status: 'ok', attempt_count: 1,
      prompt_chars: prompt.length, prompt_token_estimate: Math.round(prompt.length / 4),
      response_chars: 0, response_truncated: false, model: ctx.resolveStageModel('evaluator'), response_time_ms: 0,
      candidates_proposed: 0, candidates_accepted: 0, candidates_rejected: 0, rejection_reasons: {},
      rejected_overlap_pcts: [], max_overlap_vs_existing: 0,
      an_node_count_before: anNodeCountBefore, an_node_count_after: anNodeCountBefore, an_nodes_added_ids: [],
      prompt_hash: hashString(prompt), extraction_prompt_version: debaterClaims && debaterClaims.length > 0 ? 'classify-v2-nli' : 'extract-v2-nli',
    },
    prompt, turnNumber, text: '', extractElapsed: 0, claims: [], claimsResult: undefined, entailmentRepairs: [],
  };
}

async function generateExtractionText(state: ExtractionState, statement: string): Promise<boolean> {
  const { ctx, trace, speaker, entryId } = state;
  const extractStart = Date.now();
  try {
    state.text = await ctx.generateWithEvaluator(state.prompt, 'Claim extraction', 180_000);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'debate-engine', level: 'error', debate_id: ctx.session?.id, message: `Claim extraction adapter error for ${POVER_INFO[speaker].label}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    trace.status = 'adapter_error';
    trace.error_message = err instanceof Error ? err.message : String(err);
    trace.response_time_ms = Date.now() - extractStart;
    ctx.recordDiagnostic(entryId, { extraction_trace: trace });
    updateExtractionSummary(ctx, trace);
    const entryOnErr = ctx.session.transcript.find(e => e.id === entryId);
    if (entryOnErr) {
      if (!entryOnErr.metadata) entryOnErr.metadata = {};
      (entryOnErr.metadata as Record<string, unknown>).claim_extraction_status = 'parse_error';
      (entryOnErr.metadata as Record<string, unknown>).extracted_claims_accepted = 0;
    }
    ctx.warn(`Claim extraction for ${POVER_INFO[speaker].label}`, err, 'Skipping — argument network will be incomplete for this turn');
    return false;
  }
  state.extractElapsed = Date.now() - extractStart;
  trace.response_time_ms = state.extractElapsed;
  trace.response_chars = state.text.length;
  trace.response_truncated = looksTruncated(state.text);
  return true;
}

function parseClaimsText(state: ExtractionState): boolean {
  const { ctx, trace, speaker, entryId } = state;
  try {
    const parsed = parseJsonRobust(state.text) as { claims?: RawExtractedClaim[] };
    state.claims = parsed.claims ?? [];
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'error', debate_id: ctx.session?.id, message: `Claim extraction parse error for ${POVER_INFO[speaker].label}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    trace.status = 'parse_error';
    trace.error_message = err instanceof Error ? err.message : String(err);
    ctx.recordDiagnostic(entryId, {
      extraction_trace: trace,
      claim_extraction: { prompt: state.prompt, raw_response: state.text, response_time_ms: state.extractElapsed, claims_parsed: 0, schemes_classified: [] },
    });
    updateExtractionSummary(ctx, trace);
    ctx.warn(`Parsing claim extraction response for ${POVER_INFO[speaker].label}`, err, 'Skipping — argument network will be incomplete for this turn');
    return false;
  }
  trace.candidates_proposed = state.claims.length;
  if (state.claims.length === 0) trace.status = trace.response_truncated ? 'truncated_response' : 'empty_response';
  return true;
}

async function processClaims(state: ExtractionState, statement: string): Promise<void> {
  const { ctx, speaker, entryId, taxonomyRefIds, debaterClaims, an, turnNumber } = state;
  const overlapThreshold = (debaterClaims && debaterClaims.length > 0) ? 0.1 : 0.15;
  state.claimsResult = await processExtractedClaims(
    {
      claims: state.claims, statement, speaker, entryId, taxonomyRefIds, turnNumber,
      existingNodes: an.nodes, existingEdgeCount: an.edges.length, startNodeId: an.nodes.length + 1,
      taxonomyEdges: ctx.taxonomy.edges?.edges, knownNodeIds: ctx.getKnownNodeIds(), resolveRef: ctx.resolveRef,
      activatedSituations: ctx.getActivatedSituations().length > 0 ? ctx.getActivatedSituations() : undefined,
      audience: ctx.session.audience,
    },
    {
      groundingOverlapThreshold: overlapThreshold, isClassifyPath: !!(debaterClaims && debaterClaims.length > 0),
      colloquialTerms: ctx.config.vocabulary?.colloquialTerms, adapter: ctx.adapter,
    },
  );
  an.nodes.push(...state.claimsResult.newNodes);
  an.edges.push(...state.claimsResult.newEdges);
}

function buildEntailmentEvent(statement: string, node: any, result: { verdict?: string; explanation?: string; repaired_claim?: string | null }): EntailmentRepairEvent {
  const verdict = result.verdict as EntailmentRepairEvent['verdict'] ?? 'entailed';
  return {
    node_id: node.id, bdi_category: node.bdi_category ?? 'unknown', verdict,
    explanation: result.explanation ?? '', original_text: node.text,
    repaired_text: result.repaired_claim ?? null, overlap_pct: Math.round(wordOverlap(node.text, statement) * 100),
  };
}

function applyEntailmentRepair(node: any, result: { verdict?: string; repaired_claim?: string | null }): void {
  const verdict = result.verdict as EntailmentRepairEvent['verdict'] ?? 'entailed';
  if ((verdict === 'partial' || verdict === 'not_entailed') && result.repaired_claim) node.text = result.repaired_claim;
}

async function checkEntailmentNode(state: ExtractionState, statement: string, node: any): Promise<void> {
  const { ctx, entailmentRepairs } = state;
  try {
    const eprompt = entailmentRepairPrompt(statement, node.text);
    const eText = await ctx.generateWithEvaluator(eprompt, 'Entailment check');
    const eResult = parseJsonRobust(eText) as { verdict?: string; explanation?: string; repaired_claim?: string | null };
    entailmentRepairs.push(buildEntailmentEvent(statement, node, eResult));
    applyEntailmentRepair(node, eResult);
  } catch (eErr) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'debate-engine', level: 'warn', debate_id: ctx.session?.id, message: `Entailment check failed for ${node.id}`, error: { name: (eErr as Error).name ?? 'Error', message: String(eErr), stack: (eErr as Error).stack } });
    ctx.warn(`Entailment check for ${node.id}`, eErr, 'Skipping — claim text unchanged');
  }
}

async function runEntailmentPass(state: ExtractionState, statement: string): Promise<void> {
  const { ctx, claimsResult } = state;
  if (claimsResult.newNodes.length === 0) return;
  const sampled = pickEntailmentSample(claimsResult.newNodes, ctx.entailmentRng, ENTAILMENT_MAX_PER_ENTRY);
  for (const node of sampled) await checkEntailmentNode(state, statement, node);
}

async function embedClaimNode(adapter: ExtendedAIAdapter, node: any): Promise<void> {
  try {
    const { vector } = await adapter.computeQueryEmbedding!(node.text.slice(0, 300));
    if (vector && vector.length > 0) node.embedding = vector;
  } catch { /* telemetry — silent by design: per-node AN embedding is best-effort */ }
  if (node.attribution_text_genus) {
    try {
      const { vector } = await adapter.computeQueryEmbedding!(node.attribution_text_genus.slice(0, 300));
      if (vector && vector.length > 0) node.attribution_embedding = vector;
    } catch { /* best-effort: falls back to node.embedding for attribution */ }
  }
}

async function embedNewClaims(state: ExtractionState): Promise<void> {
  const { ctx, claimsResult } = state;
  const adapter = ctx.adapter as ExtendedAIAdapter;
  if (!adapter.computeQueryEmbedding || claimsResult.newNodes.length === 0) return;
  for (const node of claimsResult.newNodes) await embedClaimNode(adapter, node);
}

function computeAttribution(state: ExtractionState): void {
  const { ctx, speaker, claimsResult, trace } = state;
  const speakerPov = POVER_INFO[speaker as Exclude<SpeakerId, 'user'>]?.pov;
  if (!speakerPov) return;
  const allCandidateNodeIds = new Set<string>();
  for (const pov of POV_KEYS) {
    for (const n of ctx.taxonomy[pov as PovKey]?.nodes ?? []) allCandidateNodeIds.add(n.id);
  }
  const attrResult = computeClaimTaxonomyAttribution(
    claimsResult.newNodes, speakerPov, ctx.taxonomy.embeddings, allCandidateNodeIds, 3, ctx.taxonomy.syntheticStatements ?? {},
  );
  trace.attribution_attributed = attrResult.attributed;
  trace.attribution_unattributed = attrResult.unattributed;
  trace.attribution_missing_embedding = attrResult.missing_embedding;
  trace.attribution_novel_argument = attrResult.novel_argument;
  trace.attribution_decisions = attrResult.decisions;
}

function demoteOpposingNode(state: ExtractionState, opposingIds: Set<string>, node: any): void {
  if (!opposingIds.has(node.id)) return;
  node.claim_taxonomy_attribution = {
    primary_ref: '', attribution_confidence: node.claim_taxonomy_attribution?.attribution_confidence ?? 0,
    unattributed_reason: 'direction_mismatch',
  };
  const dec = state.trace.attribution_decisions?.find(d => d.claim_id === node.id);
  if (dec) {
    dec.primary_ref = null;
    dec.unattributed_reason = 'direction_mismatch';
    dec.secondary_refs_count = 0;
  }
}

function recordNliGateResult(state: ExtractionState, opposingIds: Set<string>, nliCounts: ReturnType<typeof runNliDirectionGate>['counts']): void {
  const { ctx, speaker, trace } = state;
  getGlobalRecorder()?.record({
    type: 'an.nli_direction_gate', component: 'debate-engine', level: 'info', speaker, debate_id: ctx.session?.id,
    message: `NLI gate: ${opposingIds.size} demoted`, data: { ...nliCounts },
  });
  if (opposingIds.size === 0) return;
  const nliDemoted = opposingIds.size;
  trace.attribution_attributed = (trace.attribution_attributed ?? 0) - nliDemoted;
  trace.attribution_unattributed = (trace.attribution_unattributed ?? 0) + nliDemoted;
  trace.attribution_novel_argument = (trace.attribution_novel_argument ?? 0) + nliDemoted;
}

function applyNliDirectionGate(state: ExtractionState): void {
  const { ctx, speaker, claimsResult } = state;
  const speakerPov = POVER_INFO[speaker as Exclude<SpeakerId, 'user'>]?.pov;
  if (!speakerPov) return;
  const povNodes = ctx.taxonomy[speakerPov as PovKey]?.nodes ?? [];
  const nodeTextById = new Map(povNodes.map(n => [n.id, buildNliNodeProp(n.label, n.description)]));
  const { opposingIds, counts: nliCounts } = runNliDirectionGate(claimsResult.newNodes, nodeTextById, speakerPov);
  recordNliGateResult(state, opposingIds, nliCounts);
  for (const node of claimsResult.newNodes) demoteOpposingNode(state, opposingIds, node);
}

function applyTaxonomyAttribution(state: ExtractionState): void {
  const { speaker, claimsResult } = state;
  if (claimsResult.newNodes.length === 0) return;
  computeAttribution(state);
  applyNliDirectionGate(state);
  if (state.taxonomyRefIds.length === 0) {
    console.warn(`[attribution.no-statement-refs] speaker=${speaker} entry=${state.entryId} — no taxonomy_refs on parent statement`);
  }
}

function applyExclusionGuard(state: ExtractionState): void {
  const { ctx, speaker, claimsResult, trace } = state;
  const nodesWithEmbeddingAndRef = claimsResult.newNodes.filter((n: any) => n.embedding && n.claim_taxonomy_attribution?.primary_ref);
  const refsWithExclusionVec = new Set(
    nodesWithEmbeddingAndRef.map((n: any) => n.claim_taxonomy_attribution!.primary_ref!)
      .filter((ref: any) => (ctx.taxonomy.embeddings[ref] as { exclusion_vector?: number[] })?.exclusion_vector),
  ).size;
  const exclusionViolations = checkClaimExclusionBoundary(claimsResult.newNodes, ctx.taxonomy.embeddings);
  trace.exclusion_guard = {
    checked: nodesWithEmbeddingAndRef.length, refs_with_exclusion_vector: refsWithExclusionVec,
    violations: exclusionViolations, threshold: EXCLUSION_RATIO_THRESHOLD,
  };
  if (exclusionViolations.length === 0) return;
  trace.exclusion_violations = exclusionViolations;
  getGlobalRecorder()?.record({
    type: 'an.exclusion_violation', component: 'debate-engine', level: 'warn', speaker, debate_id: ctx.session?.id,
    message: `${exclusionViolations.length} claim(s) flagged in exclusion zone`, data: { violations: exclusionViolations },
  });
}

function updateCommitmentsAndTrace(state: ExtractionState): void {
  const { ctx, speaker, claimsResult, trace, an } = state;
  const commits = ctx.session.commitments![speaker];
  commits.asserted.push(...claimsResult.commitments.asserted);
  commits.conceded.push(...claimsResult.commitments.conceded);
  commits.challenged.push(...claimsResult.commitments.challenged);
  trace.candidates_accepted = claimsResult.accepted.length;
  trace.candidates_rejected = claimsResult.rejected.length;
  trace.rejection_reasons = claimsResult.rejectionReasons;
  trace.rejected_overlap_pcts = claimsResult.rejectedOverlapPcts;
  trace.max_overlap_vs_existing = claimsResult.maxOverlapVsExisting;
  ctx.session.diagnostics!.overview.claims_accepted += claimsResult.accepted.length;
  ctx.session.diagnostics!.overview.claims_rejected += claimsResult.rejected.length;
  trace.an_node_count_after = an.nodes.length;
  trace.an_nodes_added_ids = claimsResult.accepted.map((a: any) => a.id);
  if (claimsResult.accepted.length === 0 && trace.status === 'ok') trace.status = 'no_new_nodes';
}

function updateQbafConvergenceTracker(state: ExtractionState, strengths: Map<string, number>): void {
  const { ctx, turnNumber } = state;
  if (!ctx.session.convergence_tracker) return;
  for (const issue of ctx.session.convergence_tracker.issues) {
    const qbafConv = computeQbafConvergence(issue.claim_ids, strengths);
    if (qbafConv !== undefined) {
      issue.qbaf_strength = qbafConv;
      issue.convergence = qbafConv;
      issue.history.push({ turn: turnNumber, value: qbafConv });
    }
  }
  ctx.session.convergence_tracker.last_updated_turn = turnNumber;
}

function snapshotQbafTimeline(state: ExtractionState): Record<string, number> {
  const { ctx, an, turnNumber } = state;
  if (!ctx.session.qbaf_timeline) ctx.session.qbaf_timeline = [];
  const strengths: Record<string, number> = {};
  const bdiBd: Record<string, import('../types.js').BdiSubScores> = {};
  for (const node of an.nodes) {
    if (node.computed_strength != null) strengths[node.id] = node.computed_strength;
    if (node.bdi_sub_scores) bdiBd[node.id] = node.bdi_sub_scores;
  }
  ctx.session.qbaf_timeline.push({ turn: turnNumber, strengths, bdi_breakdown: Object.keys(bdiBd).length > 0 ? bdiBd : undefined });
  return strengths;
}

function storeQbafNetDelta(state: ExtractionState, strengths: Record<string, number>): void {
  const { ctx, entryId } = state;
  const prevSnapshot = ctx.session.qbaf_timeline!.length >= 2
    ? ctx.session.qbaf_timeline![ctx.session.qbaf_timeline!.length - 2].strengths : {};
  let netDelta = 0;
  for (const [id, strength] of Object.entries(strengths)) netDelta += strength - (prevSnapshot[id] ?? 0);
  const entry = ctx.session.transcript.find(e => e.id === entryId);
  if (entry) {
    if (!entry.metadata) entry.metadata = {};
    entry.metadata.qbaf_net_delta = netDelta;
  }
}

function recordQbafResult(state: ExtractionState, result: ReturnType<typeof computeQbafStrengths>, nodeCount: number, edgeCount: number): void {
  const { ctx } = state;
  ctx.session.last_qbaf_result = { iterations: result.iterations, converged: result.converged, oscillationDetected: result.oscillationDetected, dampingLevel: result.dampingLevel };
  ctx.session.max_qbaf_damping_level = Math.max(ctx.session.max_qbaf_damping_level ?? 0, result.dampingLevel ?? 0);
  ctx.session.qbaf_runs_total = (ctx.session.qbaf_runs_total ?? 0) + 1;
  if ((result.dampingLevel ?? 0) > 0) ctx.session.qbaf_runs_oscillated = (ctx.session.qbaf_runs_oscillated ?? 0) + 1;
  if (result.converged) return;
  console.warn(`[qbaf-non-convergence] iterations=${result.iterations} oscillation=${result.oscillationDetected} damping=${result.dampingLevel} nodes=${nodeCount} edges=${edgeCount}`);
  getGlobalRecorder()?.record({
    type: 'qbaf.non_convergence', component: 'debate-engine', level: 'warn', debate_id: ctx.session?.id,
    message: `QBAF non-convergence: ${result.iterations} iterations, damping level ${result.dampingLevel}`,
    data: { iterations: result.iterations, oscillationDetected: result.oscillationDetected, dampingLevel: result.dampingLevel, nodes: nodeCount, edges: edgeCount },
  });
}

function recomputeQbaf(state: ExtractionState): void {
  const { ctx, an } = state;
  if (!an.nodes.some(n => n.base_strength != null)) return;
  const qbafNodes = an.nodes.filter(n => n.base_strength != null).map(n => ({ id: n.id, base_strength: n.base_strength! }));
  const qbafEdges = an.edges.map(e => ({ source: e.source, target: e.target, type: e.type, weight: e.weight ?? 0.5, attack_type: e.attack_type }));
  const result = computeQbafStrengths(qbafNodes, qbafEdges);
  recordQbafResult(state, result, qbafNodes.length, qbafEdges.length);
  for (const node of an.nodes) {
    const strength = result.strengths.get(node.id);
    if (strength !== undefined && Number.isFinite(strength)) node.computed_strength = strength;
  }
  updateQbafConvergenceTracker(state, result.strengths);
  storeQbafNetDelta(state, snapshotQbafTimeline(state));
}

async function cacheCurrentTurnEmbedding(state: ExtractionState, cached: Record<string, number[]>): Promise<void> {
  const { ctx, entryId } = state;
  const adapter = ctx.adapter as ExtendedAIAdapter;
  const currentEntry = ctx.session.transcript.find(e => e.id === entryId);
  if (!currentEntry || cached[entryId]) return;
  try {
    const { vector } = await adapter.computeQueryEmbedding!(currentEntry.content.slice(0, 1000));
    if (vector && vector.length > 0) cached[entryId] = vector;
  } catch { /* telemetry — silent by design: turn embedding is best-effort */ }
}

async function prepareTurnEmbeddings(state: ExtractionState): Promise<Map<string, number[]> | undefined> {
  const { ctx, entryId } = state;
  const cached = ctx.session.turn_embeddings ?? {};
  const adapter = ctx.adapter as ExtendedAIAdapter;
  if (!adapter.computeQueryEmbedding) return undefined;
  await cacheCurrentTurnEmbedding(state, cached);
  const recentIds = new Set(ctx.session.transcript.slice(-30).map(e => e.id));
  for (const key of Object.keys(cached)) if (!recentIds.has(key)) delete cached[key];
  ctx.session.turn_embeddings = cached;
  return Object.keys(cached).length > 0 ? new Map(Object.entries(cached)) : undefined;
}

async function recordConvergenceSignals(state: ExtractionState): Promise<any> {
  const { ctx, speaker, entryId, an } = state;
  const turnEmbeddings = await prepareTurnEmbeddings(state);
  const precomputedStrengths = new Map<string, number>();
  for (const node of an.nodes) if (node.computed_strength != null) precomputedStrengths.set(node.id, node.computed_strength);
  const sig = computeConvergenceSignals(
    entryId, speaker, ctx.session.transcript, an.nodes, an.edges, ctx.session.convergence_signals ?? [],
    turnEmbeddings, precomputedStrengths, ctx.session.topic?.embedding, ctx.session.topic?.clause_embeddings, ctx.session.crux_tracker,
  );
  if (!ctx.session.convergence_signals) ctx.session.convergence_signals = [];
  ctx.session.convergence_signals.push(sig);
  return sig;
}

function boostConcession(state: ExtractionState, sig: any): void {
  const { ctx, speaker, entryId, an, turnNumber } = state;
  if (sig.concession_opportunity.outcome !== 'taken' || !ctx.session.convergence_tracker) return;
  const cruxIds = ctx.session.crux_tracker ? new Set(ctx.session.crux_tracker.flatMap(c => c.attacking_claim_ids)) : undefined;
  const boostedIds = boostConvergenceOnConcession(ctx.session.convergence_tracker, sig, entryId, speaker, an.nodes, an.edges, turnNumber, cruxIds);
  if (boostedIds.length === 0) return;
  getGlobalRecorder()?.record({
    type: 'debate.signal', component: 'debate-engine', level: 'info', debate_id: ctx.session?.id,
    message: `Concession convergence boost: ${boostedIds.length} issue(s) boosted for ${speaker}`,
    data: { boosted_issue_ids: boostedIds, speaker },
  });
}

function boostTaxonomyConvergence(state: ExtractionState): void {
  const { ctx, an, turnNumber } = state;
  if (!ctx.session.convergence_tracker || !ctx.taxonomy.edges?.edges) return;
  const boostedIds = boostConvergenceFromTaxonomyEdges(ctx.session.convergence_tracker, ctx.taxonomy.edges.edges, an.nodes, turnNumber);
  if (boostedIds.length === 0) return;
  getGlobalRecorder()?.record({
    type: 'debate.signal', component: 'debate-engine', level: 'info', debate_id: ctx.session?.id,
    message: `Taxonomy CONVERGES_WITH boost: ${boostedIds.length} issue(s) boosted`,
    data: { boosted_issue_ids: boostedIds },
  });
}

function boostConvergence(state: ExtractionState, sig: any): void {
  boostConcession(state, sig);
  boostTaxonomyConvergence(state);
}

function applyCruxVerdicts(state: ExtractionState, verdicts: { id: string; verdict: string; reason: string }[] | undefined): number {
  const { ctx, turnNumber } = state;
  if (!verdicts) return 0;
  let transitioned = 0;
  for (const v of verdicts) {
    if (v.verdict !== 'resolved' && v.verdict !== 'superseded') continue;
    const idx = ctx.session.crux_tracker!.findIndex(c => c.id === v.id);
    if (idx < 0) continue;
    ctx.session.crux_tracker![idx] = transitionCrux(ctx.session.crux_tracker![idx], 'resolved', turnNumber, `${v.verdict} by concession cascade: ${v.reason}`);
    transitioned++;
  }
  return transitioned;
}

function recordCruxRefreshResult(ctx: ClaimExtractionContext, cascade: any, refreshData: any, transitioned: number): void {
  getGlobalRecorder()?.record({
    type: 'debate.crux_refresh', component: 'debate-engine', level: 'info', debate_id: ctx.session?.id,
    message: `Crux refresh after cascade: ${transitioned} transitioned, ${refreshData?.emerging_cruxes?.length ?? 0} emerging`,
    data: {
      cascade_concessions: cascade.concessions.length, verdicts: refreshData?.crux_verdicts ?? [],
      emerging: refreshData?.emerging_cruxes ?? [], transitioned,
    },
  });
}

function handleCruxRefreshError(ctx: ClaimExtractionContext, err: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: ctx.session?.id,
    message: `Crux refresh failed: ${String(err)}`,
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
}

async function refreshCruxAfterCascade(state: ExtractionState): Promise<void> {
  const { ctx } = state;
  if (!ctx.session.convergence_signals || !ctx.session.crux_tracker) return;
  const activeCruxes = ctx.session.crux_tracker.filter(c => !isTerminalCruxState(c.state));
  if (activeCruxes.length === 0) return;
  const cascade = detectConcessionCascade(ctx.session.convergence_signals);
  if (!cascade.detected) return;
  const recentConcessions = cascade.concessions.map(c => {
    const entry = ctx.session.transcript.find(e => e.id === c.entry_id);
    return { speaker: c.speaker, conceded_text: entry?.content?.slice(0, 300) ?? '' };
  });
  const recentTranscript = ctx.session.transcript.slice(-6).map(e => `[${e.speaker}]: ${e.content?.slice(0, 200) ?? ''}`).join('\n');
  const refreshPrompt = cruxRefreshPrompt(
    activeCruxes.map(c => ({ id: c.id, description: c.description, polarity: c.support_polarity, disagreement_type: c.disagreement_type })),
    recentConcessions, recentTranscript, (ctx.session.topic as { text?: string })?.text ?? '',
  );
  try {
    const cruxModel = ctx.resolveStageModel('crux');
    const refreshRaw = ctx.config.usageDeps
      ? (await callByUsage('debate.crux-refresh', { prompt: refreshPrompt }, ctx.config.usageDeps, { model: cruxModel })).text
      : await ctx.adapter.generateText(refreshPrompt, cruxModel, { timeoutMs: 15_000 });
    const refreshData = parseJsonRobust(refreshRaw) as {
      crux_verdicts?: { id: string; verdict: string; reason: string }[];
      emerging_cruxes?: { description: string; speakers_involved: string[]; disagreement_type: string; reason: string }[];
    };
    const transitioned = applyCruxVerdicts(state, refreshData?.crux_verdicts);
    recordCruxRefreshResult(ctx, cascade, refreshData, transitioned);
  } catch (err) {
    handleCruxRefreshError(ctx, err);
  }
}

function getMoveContext(state: ExtractionState) {
  const { ctx, speaker, entryId } = state;
  const currentEntry = ctx.session.transcript.find(e => e.id === entryId);
  const entryMeta = currentEntry?.metadata as Record<string, unknown> | undefined;
  const moveTypes = (entryMeta?.move_types as (string | import('../helpers.js').MoveAnnotation)[]) ?? [];
  const phase = ((entryMeta?.debate_phase as string) ?? 'argumentation') as DebatePhase;
  const priorSpeakerEntry = ctx.session.transcript.filter(e => e.speaker === speaker && e.type === 'statement').slice(-2)[0];
  const priorMeta = priorSpeakerEntry?.metadata as Record<string, unknown> | undefined;
  const priorMoves = (priorMeta?.move_types as (string | import('../helpers.js').MoveAnnotation)[]) ?? [];
  return { currentEntry, moveTypes, phase, priorMoves };
}

function computeReward(state: ExtractionState, sig: any, turnValidation: any, context: ReturnType<typeof getMoveContext>) {
  const { ctx } = state;
  return computeProcessReward({
    convergenceSignals: sig, turnValidation, phase: context.phase, moveCount: context.moveTypes.length,
    priorMoveCount: context.priorMoves.length > 0 ? context.priorMoves.length : undefined,
    taxonomyRefCount: context.currentEntry?.taxonomy_refs?.length ?? 0,
    activeCruxCount: ctx.session.crux_tracker ? ctx.session.crux_tracker.filter(c => !isTerminalCruxState(c.state)).length : 0,
  });
}

function recordProcessReward(state: ExtractionState, sig: any): void {
  const { ctx, speaker, entryId } = state;
  const turnValidation = ctx.session.turn_validations?.[entryId]?.final;
  if (!turnValidation) return;
  const context = getMoveContext(state);
  const pr = computeReward(state, sig, turnValidation, context);
  const prEntry: ProcessRewardEntry = { entry_id: entryId, round: sig.round, speaker, phase: context.phase, score: pr.score, components: pr.components };
  if (!ctx.session.process_rewards) ctx.session.process_rewards = [];
  ctx.session.process_rewards.push(prEntry);
}

async function computeConvergenceAndRewards(state: ExtractionState): Promise<void> {
  const { ctx } = state;
  try {
    const sig = await recordConvergenceSignals(state);
    boostConvergence(state, sig);
    await refreshCruxAfterCascade(state);
    recordProcessReward(state, sig);
  } catch (convErr) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: ctx.session?.id, message: 'Convergence signal/process-reward computation failed', error: { name: (convErr as Error).name ?? 'Error', message: String(convErr), stack: (convErr as Error).stack } });
    console.warn('[Convergence] Signal/process-reward computation failed (non-blocking):', convErr);
  }
}

function finalizeExtraction(state: ExtractionState): void {
  const { ctx, entryId, claimsResult, trace, an, turnNumber } = state;
  ctx.recordDiagnostic(entryId, {
    extracted_claims: { accepted: claimsResult.accepted, rejected: claimsResult.rejected },
    claim_extraction: {
      prompt: state.prompt, raw_response: state.text, response_time_ms: state.extractElapsed,
      claims_parsed: state.claims.length,
      schemes_classified: state.claims.flatMap(c => c.responds_to ?? []).filter(r => r.argumentation_scheme).map(r => r.argumentation_scheme!),
    },
    extraction_trace: trace,
    entailment_repairs: state.entailmentRepairs.length > 0 ? state.entailmentRepairs : undefined,
  });
  updateExtractionSummary(ctx, trace);
  const entryOnSuccess = ctx.session.transcript.find(e => e.id === entryId);
  if (entryOnSuccess) {
    if (!entryOnSuccess.metadata) entryOnSuccess.metadata = {};
    const confStatus: 'ok' | 'truncated' | 'parse_error' =
      (trace.status === 'ok' || trace.status === 'no_new_nodes') ? 'ok'
      : trace.status === 'truncated_response' ? 'truncated' : 'parse_error';
    (entryOnSuccess.metadata as Record<string, unknown>).claim_extraction_status = confStatus;
    (entryOnSuccess.metadata as Record<string, unknown>).extracted_claims_accepted = trace.candidates_accepted;
  }
  ctx.session.unanswered_claims_ledger = updateUnansweredLedger(ctx.session.unanswered_claims_ledger ?? [], an.nodes, an.edges, turnNumber);
  ctx.session.crux_tracker = updateCruxTracker(ctx.session.crux_tracker, an.nodes, an.edges, ctx.session.commitments ?? {}, turnNumber);
}

export async function extractClaims(
  ctx: ClaimExtractionContext,
  statement: string,
  speaker: Exclude<SpeakerId, 'user'>,
  entryId: string,
  taxonomyRefIds: string[],
  debaterClaims?: { claim: string; targets: string[]; steelman_of?: string }[],
): Promise<void> {
  const state = createExtractionState(ctx, statement, speaker, entryId, taxonomyRefIds, debaterClaims);
  if (!await generateExtractionText(state, statement)) return;
  if (!parseClaimsText(state)) return;
  await processClaims(state, statement);
  await runEntailmentPass(state, statement);
  await embedNewClaims(state);
  applyTaxonomyAttribution(state);
  applyExclusionGuard(state);
  updateCommitmentsAndTrace(state);
  recomputeQbaf(state);
  await computeConvergenceAndRewards(state);
  finalizeExtraction(state);
}
