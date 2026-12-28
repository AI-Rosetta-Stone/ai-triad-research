// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Calibration data extraction (ADR-007 file-size split, t/1686).
 *
 * `extractCalibrationData` — the pure function that reads a completed debate
 * session and computes one CalibrationDataPoint (~16 metric blocks). The
 * cohesive per-metric computations live in ./extract-metrics.ts as pure
 * helpers; this module wires them into the returned data point. No side
 * effects, no file I/O — behavior is byte-for-byte unchanged from the split.
 */

import type { DebateSession, ArgumentNetworkNode, SpeakerId, TrackedCrux, EntryDiagnostics, EntailmentRepairEvent } from '../types.js';
import type { NeutralEvaluation } from '../neutralEvaluator.js';
import { classifyClaimOutcomes, summarizeOutcomes } from '../claimOutcomes.js';
import { computeSourceAuthority } from '../sourceAuthority.js';
import type { DocMetaMap } from '../evidenceFromSummaries.js';
import type { ConflictFile } from '../taxonomyLoader.js';
import { PROMPT_VERSION } from '../prompts.js';
import { DEFAULT_ATTACK_WEIGHTS } from '../qbaf.js';
import { POLARITY_RESOLVED_THRESHOLD, SEMANTIC_RECYCLING_THRESHOLD, ATTACK_DEDUP_THRESHOLD } from '../constants.js';
import { weightedSituationScore, MID_DEBATE_WEIGHTS } from '../situationScoring.js';
import { DEFAULT_TEMPERATURE } from '../../ai-client/defaults.js';
import { sessionTopicIdOf } from '../sessionTopic.js';
import type { CampSlice } from '../campSlice.js';
import { computeAgentUtility } from '../agentUtility.js';
import type { AgentUtility } from '../agentUtility.js';
import { computeOperationalClosure } from '../operationalClosure.js';
import { restatementMetrics } from '../restatementMetrics.js';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import type { CalibrationDataPoint } from './schema.js';
import {
  computeUtilizationRates,
  computeValidationRates,
  computeAnStructuralMetrics,
  computeQbafConcordance,
  computeSituationAlignment,
  computeTopicCoherence,
  computeClarityMetrics,
  computeAffectSignals,
  computeAffectProfileByPhase,
  computeCampInsularity,
  computePeerReferencing,
  computeLocalSufficiency,
  computeCruxSemanticDivergence,
  computeFrameSurvivalMetrics,
  computeAifB5Metrics,
} from './extract-metrics.js';
import { addAll, lastOf, meanOrNull, nonEmptyOrNull, ratioOrNull, ratioOrZero, round2, round3, round3Each, sum, tally, valueOr } from './extract-math.js';

/**
 * The camps a session's camp metrics are counted by (t/2778, PA condition 3): the caller's when they are the session's own topic's, else the built-in AI
 * topic's for a session of that topic. Any other session has none in reach: its camp metrics are null and a WARN says so, never another topic's count.
 */
function calibrationCampsOf(session: DebateSession, camps: CampSlice | undefined): CampSlice | undefined {
  const topicId = sessionTopicIdOf(session);
  if (camps?.id === topicId) return camps;
  if (topicId === BUILTIN_AI_CONTEXT.id) return BUILTIN_AI_CONTEXT;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'calibration', level: 'warn',
    message: `calibration: session ${session.id} was run under topic "${topicId}" but the caller holds ${camps ? `topic "${camps.id}"` : 'no topic'}; its camp insularity is not measured`,
    data: { sessionId: session.id, sessionTopicId: topicId, callerTopicId: camps?.id },
  });
  return undefined;
}

/** The camp names the restatement marker looks for (t/2879): the built-in AI camps, or, for a debate of another topic, the camps it seated. A reader's `user` seat is not a camp. */
function restatementCampKeys(session: { topic_id?: string; active_povers?: readonly string[] }): readonly string[] {
  if (!session.topic_id || session.topic_id === BUILTIN_AI_CONTEXT.id) return BUILTIN_AI_CONTEXT.campKeys;
  return (session.active_povers ?? []).filter(p => p !== 'user');
}

// ── Shared types ─────────────────────────────────────────────

/** Closed union of all possible debate termination reasons (t/1671, t/3502, t/3585). */
export type TerminationReason =
  | 'natural_conclusion'
  | 'max_iterations'
  | 'situation_cap'
  | 'api_ceiling'
  | 'first_round_exit'
  | 'fixed_rounds_completed'
  | 'unknown';

// ── Extraction logic ────────────────────────────────────────

/**
 * Derive the termination reason from a completed debate session.
 * Pure function — no side effects. Used by extractCalibrationData and
 * runHeadlessDebate (t/3599) so the derivation is not duplicated.
 */
export function deriveTerminationReason(session: DebateSession): TerminationReason {
  const asd = stagingDiagnosticsOf(session);
  const lastAsdPhase = lastOf(asd?.phases);
  if (reachedApiCeiling(session)) return 'api_ceiling';
  if (lastAsdPhase !== undefined && lastAsdPhase.force_active !== undefined) {
    return lastAsdPhase.force_active
      // t/4753: was /Max total rounds/i — missed the three per-phase hard-cap exits
      // ("Max thesis turns…", "Max exploration turns…", "Max synthesis turns…",
      // phaseTransitions.ts:692/750/816), which fell through to situation_cap. Every
      // genuine iteration/round-cap exit_reason starts with "Max "; no other
      // force_active reason string does (health collapse, network cap, soft budget,
      // fatigue, stall) — anchored prefix match has no overlap either direction.
      ? (/^Max /i.test(lastAsdPhase.exit_reason) ? 'max_iterations' : 'situation_cap')
      : 'natural_conclusion';
  }
  if (statementCount(session) <= 1) return 'first_round_exit';
  // Only a run with no adaptive diagnostics at all was a fixed-rounds run. Legacy adaptive records
  // (phases without force_active) stay 'unknown' even when they reached synthesis (t/580 review).
  if (asd === undefined && fixedRoundsCompleted(session)) return 'fixed_rounds_completed';
  return 'unknown';
}

/**
 * t/580: a debate without adaptive staging (fixed rounds, e.g. the quick profile) writes no
 * adaptive diagnostics, so its end was labelled 'unknown'. The fixed loop has no early exit, so it
 * completed when it ran every configured round. New sessions record that in
 * fixed_rounds_diagnostics; older sessions without it count as completed when they reached the
 * synthesis (a 'concluding' entry), which only happens after the loop finishes.
 */
function fixedRoundsCompleted(session: DebateSession): boolean {
  const frd = session.fixed_rounds_diagnostics;
  if (frd) return frd.rounds_configured > 0 && frd.rounds_completed >= frd.rounds_configured;
  return session.transcript.some((e: { type: string }) => e.type === 'concluding');
}

/**
 * Extract calibration data from a completed debate session.
 * Pure function — no side effects, no file I/O. One exception: a WARN when the session's camps are not in reach (calibrationCampsOf).
 */
export function extractCalibrationData(
  session: DebateSession,
  origin: string,
  config: {
    argumentationExitThreshold?: number;
    relevanceThreshold?: number;
    draftTemperature?: number;
    attackWeights?: [number, number, number];
    argumentativeSaturationWeights?: Record<string, number>;
    recentWindow?: number;
    gcTrigger?: number;
    polarityResolvedThreshold?: number;
    maxNodesCap?: number;
    semanticRecyclingThreshold?: number;
    clusterMinSimilarity?: number;
    duplicateSimilarityThreshold?: number;
    fireConfidenceThreshold?: number;
    cohesionClearTheme?: number;
    kpDivisor?: number;
    budgetHardMultiplier?: number;
    situationMaxNodes?: number;
    explorationSummary?: import('../explorationSummary.js').ExplorationSummary;
    docMeta?: DocMetaMap;
    insularityInterventions?: { speaker: string; round: number; injected_node_id: string; target_camp: string }[];
    conflicts?: readonly ConflictFile[];
    /** The caller's topic: the engine's, or the store's the session is saved in. */
    camps?: CampSlice;
  } = {},
): CalibrationDataPoint {
  const now = new Date().toISOString();

  const finalEval = usableFinalEvaluation(session);

  // ── Utilization rates from context injection manifests ──
  const { totalUtil, totalPrimaryUtil, utilCount } = computeUtilizationRates(session);

  // ── Validation error/warning rates ──
  const { totalTurns, structuralErrors, repetitionWarnings } = computeValidationRates(session);

  const an = session.argument_network;
  const { nodes: anNodes, edges: anEdges } = networkOf(session);
  const diagEntries = diagnosticEntriesOf(session);
  const atTransition = signalsAtLastTelemetry(session);

  // ── Round count ── (still needed by affect signals below; also derived inside deriveTerminationReason)
  const rounds = statementCount(session);

  // ── Parameter 8: Crux resolution divergence (semantic matching, t/1853) ──
  // crux_tracker on the session is an array of crux entries (not an object with .cruxes).
  // Engine and evaluator cruxes are matched by embedding similarity, never by list
  // position (the positional walk confounded status disagreement with list-order
  // disagreement — t/1846 §E defect 2). Symmetric diagnostic; neither side privileged.
  const engineCruxes = engineCruxesOf(session);
  const { cruxDivergenceRate, cruxMatchStats } = computeCruxSemanticDivergence(
    engineCruxes,
    finalEval?.cruxes ?? [],
    an,
  );

  // ── Parameters 11-14: AN-structural metrics ──
  const { taxonomyMappedRatio, nearMissDups, borderlineSurvival, avgBranchCohesion } =
    computeAnStructuralMetrics(session, an);

  // ── Situation effectiveness — crux alignment ──
  const { sitNodesInjected, sitNodesReferenced, sitCruxAlignment } = computeSituationAlignment(session, finalEval);

  const agentUtilities = agentUtilitiesOf(session);

  // ── Clarity metrics (Wachsmuth: Clarity, t/1120) ──
  const { clarityMSL, clarityLD, clarityJD } = computeClarityMetrics(session, an);

  // ── Affect signals (Wachsmuth: Emotional Appeal, t/1121) ──
  const { affectIntensityMean, affectIntensityVariance, affectAppropMean } = computeAffectSignals(session, rounds);
  const affectProfileByPhase = computeAffectProfileByPhase(session, rounds);

  // ── Source authority (Wachsmuth: Credibility, t/1122) ──
  // Fall back to session-stamped provenance (t/1769) when the caller didn't pass
  // docMeta — the renderer/main-save and server write paths don't have FS-derived
  // doc titles, so without this fallback source_authority/recency come out null.
  const srcAuth = computeSourceAuthority(anNodes, valueOr(config.docMeta, session.doc_meta));

  // ── Camp insularity (BEA: Reflective User Engagement, t/1117) ──
  const speakers = speakersOf(session);
  const { campInsularityRate, campInsularityMax } = computeCampInsularity(session, speakers, calibrationCampsOf(session, config.camps));

  // ── Peer referencing rate (Marandi: peer-referencing ↔ diversity, t/1279) ──
  // Fraction of speaker turns with ≥1 cross-POV dialectical edge in the AN.
  const { peerRefPerSpeaker, peerRefValues, peerReferencingRate } = computePeerReferencing(session, speakers);

  // ── Local sufficiency (Wachsmuth: Local Sufficiency, t/1341) ──
  const { localSufficiencyMean, unsupportedClaimRate, localSufficiencyBySpeaker } =
    computeLocalSufficiency(session, an, anEdges);

  return {
    schema_version: 1,
    debate_id: session.id,
    timestamp: now,
    origin,
    model: debateModelOf(session),
    rounds,

    // Preregistration-by-artifact provenance (t/1672). prompt_version is pure (imported
    // constant); config_revision + working_tree_state are placeholders here and get stamped
    // with real runtime values by appendCalibrationLog (the I/O funnel) — extractor stays pure.
    prompt_version: PROMPT_VERSION,
    config_revision: '',
    working_tree_state: 'unknown',
    ...modelProvenance(session),

    argumentative_saturation_at_transition: atTransition.argumentativeSaturation,
    argumentation_exit_threshold: valueOr(config.argumentationExitThreshold, 0.65),
    ...evaluatorVerdict(finalEval),

    avg_utilization_rate: ratioOrNull(totalUtil, utilCount),
    avg_primary_utilization: ratioOrNull(totalPrimaryUtil, utilCount),
    relevance_threshold: valueOr(config.relevanceThreshold, 0.45),

    // ── QBAF concordance with synthesis preferences ──
    qbaf_preference_concordance: computeQbafConcordance(session, an),
    attack_weights: valueOr(config.attackWeights, [DEFAULT_ATTACK_WEIGHTS.rebut, DEFAULT_ATTACK_WEIGHTS.undercut, DEFAULT_ATTACK_WEIGHTS.undermine]),

    structural_error_rate: ratioOrZero(structuralErrors, totalTurns),
    repetition_rate: ratioOrZero(repetitionWarnings, totalTurns),
    draft_temperature: valueOr(config.draftTemperature, DEFAULT_TEMPERATURE),

    argumentative_saturation_signals_at_transition: atTransition.signals,
    argumentative_saturation_weights: valueOr(config.argumentativeSaturationWeights, {
      recycling_pressure: 0.30, crux_maturity: 0.25, concession_plateau: 0.15,
      engagement_fatigue: 0.15, pragmatic_convergence: 0.05, scheme_stagnation: 0.10,
    }),

    claims_forgotten_rate: claimsForgottenRate(session, anNodes.length),
    recent_window: valueOr(config.recentWindow, 8),

    // ── Parameter 7: GC metrics ──
    an_nodes_at_synthesis: anNodes.length,
    gc_runs: gcRunsOf(session),
    gc_trigger: valueOr(config.gcTrigger, 175),

    crux_resolution_divergence_rate: cruxDivergenceRate,
    crux_match_stats: cruxMatchStats,
    // ── Crux undecided rate (t/1676) ──
    // Share of tracked cruxes that terminated in the `undecided` verdict — surfaced but never
    // adjudicated (cap reached, or never cross-engaged). Reads the LITERAL `state` set by the
    // debate-end finalization sweep (not re-derived). Provenance: STIPULATED at introduction;
    // promotes to derived only after CL's AC#2 golden-set absorption (t/1669).
    crux_undecided_rate: ratioOrNull(engineCruxes.filter(c => c.state === 'undecided').length, engineCruxes.length),
    counterfactual_type_distribution: counterfactualTypes(engineCruxes),
    // t/1288: the four *_threshold / cluster_min_similarity fields below are constant echoes (no caller sets
    // them), not the live values. calibrationEchoGuard.test.ts fails if one becomes an applied optimizer
    // parameter while it is still echoed; pass the live value first (see liveRelevanceThreshold, t/1260).
    polarity_resolved_threshold: valueOr(config.polarityResolvedThreshold, POLARITY_RESOLVED_THRESHOLD),

    relevance_score_variance: relevanceVariance(session),
    max_nodes_cap: valueOr(config.maxNodesCap, 50),

    recycling_novelty_agreement: recyclingAgreement(session),
    semantic_recycling_threshold: valueOr(config.semanticRecyclingThreshold, SEMANTIC_RECYCLING_THRESHOLD),

    taxonomy_mapped_ratio: taxonomyMappedRatio,
    cluster_min_similarity: valueOr(config.clusterMinSimilarity, 0.55),

    near_miss_duplicate_count: nearMissDups,
    duplicate_similarity_threshold: valueOr(config.duplicateSimilarityThreshold, ATTACK_DEDUP_THRESHOLD),

    borderline_claim_survival_rate: borderlineSurvival,
    fire_confidence_threshold: valueOr(config.fireConfidenceThreshold, 0.7),

    avg_branch_cohesion: avgBranchCohesion,
    cohesion_clear_theme: valueOr(config.cohesionClearTheme, 0.60),

    claims_per_1k_words: claimsPer1kWords(session, anNodes.length),
    kp_divisor: valueOr(config.kpDivisor, 500),

    hit_api_ceiling: reachedApiCeiling(session),
    // ── Termination reason (t/1671, t/3502) — delegated to shared pure function ──
    termination_reason: deriveTerminationReason(session),
    convergence_score_at_termination: atTransition.convergenceScore,
    total_api_calls: totalApiCalls(session),
    budget_hard_multiplier: valueOr(config.budgetHardMultiplier, 15),

    situation_nodes_injected: sitNodesInjected,
    situation_nodes_referenced: sitNodesReferenced,
    situation_crux_alignment: sitCruxAlignment,
    situation_reference_rate: ratioOrNull(sitNodesReferenced, sitNodesInjected),
    situation_max_nodes: situationMaxNodes(config),
    situation_component_scores: situationComponentScores(session),

    agent_utilities: agentUtilities,
    low_value_claims_rejected: lowValueClaimsRejected(session),
    // Topic coherence per speaker: mean embedding similarity of each speaker's claims to crux centroid
    topic_coherence_per_speaker: computeTopicCoherence(session, an),
    concession_asymmetry_per_speaker: agentUtilities
      ? Object.fromEntries(Object.entries(agentUtilities).map(([k, v]) => [k, v.concession_asymmetry]))
      : null,
    concession_cascades: concessionCascades(session),

    ...topicCritiqueMetrics(session),
    lineage_effectiveness: lineageEffectiveness(session),

    ...sycophancyMetrics(session),
    ...qbafSolverMetrics(session),

    claim_outcome_summary: anNodes.length > 0 ? summarizeOutcomes(classifyClaimOutcomes(anNodes, anEdges)) : null,

    ...confidenceMetrics(session),

    // Process reward series + summary stats
    ...processRewardMetrics(session),

    ...topicScopeMetrics(session),
    topic_alignment_rate: topicAlignmentShare(session, 'topic_aligned'),
    scope_extraction_populated: scopeExtractionPopulated(session),
    // Fraction of turns that triggered a regen (repaired=true). Higher means more drafts needed repair — does NOT penalize successful repairs vs never-needed ones for TopicHealthScore purposes.
    draft_repair_rate: topicAlignmentShare(session, 'repaired'),
    taxonomy_demotion_rate: taxonomyDemotionRate(session),
    demoted_node_reference_rate: demotedNodeReferenceRate(session),
    moderator_drift_intervention_rate: moderatorDriftRate(session),

    ...promptSizeMetrics(diagEntries),
    ...groundingMetrics(diagEntries),

    max_component_chars: maxComponentChars(diagEntries),

    ...extractionCoverageMetrics(diagEntries),
    ...extractionQualityMetrics(anNodes, diagEntries),

    // ── Clarity metrics (Wachsmuth: Clarity, t/1120) ──
    clarity_mean_sentence_length: round2(clarityMSL),
    clarity_lexical_diversity: round3(clarityLD),
    clarity_jargon_density: round3(clarityJD),

    // ── Affect signals (Wachsmuth: Emotional Appeal, t/1121) ──
    affect_intensity_mean: round3(affectIntensityMean),
    affect_intensity_variance: round3(affectIntensityVariance),
    affect_appropriateness: round3(affectAppropMean),
    affect_profile_by_phase: affectProfileByPhase,

    // ── Source authority (Wachsmuth: Credibility, t/1122) ──
    source_authority_mean: round3(srcAuth.source_authority_mean),
    source_recency_mean: round3(srcAuth.source_recency_mean),
    evidence_breadth_per_claim: round2(srcAuth.evidence_breadth_per_claim),

    // ── Camp insularity (BEA: Reflective User Engagement, t/1117) ──
    camp_insularity_rate: round3(campInsularityRate),
    camp_insularity_max: round3(campInsularityMax),
    insularity_interventions: engagedInterventions(session, config.insularityInterventions),

    // ── Peer referencing (Marandi: peer-referencing ↔ diversity, t/1279) ──
    peer_referencing_rate: round3(peerReferencingRate),
    peer_referencing_per_speaker: round3Each(anNodes.length > 0 && peerRefValues.length > 0 ? peerRefPerSpeaker : null),

    // ── Local sufficiency (Wachsmuth: Local Sufficiency, t/1341) ──
    local_sufficiency_mean: round3(localSufficiencyMean),
    unsupported_claim_rate: round3(unsupportedClaimRate),
    local_sufficiency_by_speaker: round3Each(localSufficiencyBySpeaker),

    ...restatementRates(session),
    ...operationalClosureMetrics(session),
    ...explorationSeeding(config.explorationSummary),
    ...frameSurvivalMetrics(session, finalEval),

    // ── Drift telemetry shadow log (t/3603) ──────────────────
    drift_telemetry_series: nonEmptyOrNull(session.drift_telemetry),

    // ── AIF B5 metrics (t/3715) ─────────────────────────────
    aif_b5_metrics: anNodes.length > 0 && config.conflicts
      ? computeAifB5Metrics(anNodes, config.conflicts, session.convergence_signals)
      : null,
  };
}

type TranscriptEntry = DebateSession['transcript'][number];
type ExtractConfig = NonNullable<Parameters<typeof extractCalibrationData>[2]>;
type EngineCrux = { id?: string; state?: string; status?: string; description?: string };

// ── Reads from the session ──────────────────────────────────

function stagingDiagnosticsOf(session: DebateSession) {
  return (session as any).adaptive_staging_diagnostics as {
    signal_telemetry?: {
      round: number;
      phase: string;
      composite?: { argumentative_saturation_score?: number; convergence_score?: number };
      signals?: Record<string, number>;
    }[];
    phases?: { phase: string; rounds: number[]; exit_reason: string; force_active?: boolean }[];
    gc_events?: unknown;
  } | undefined;
}

function statementCount(session: DebateSession): number {
  return session.transcript.filter((e: { type: string }) => e.type === 'statement').length;
}

// ── API ceiling flag — also needed at line hit_api_ceiling output field ──
function reachedApiCeiling(session: DebateSession): boolean {
  return session.transcript.some((e: { content: string }) =>
    typeof e.content === 'string' && e.content.includes('API hard ceiling hit'),
  );
}

function networkOf(session: DebateSession): Pick<NonNullable<DebateSession['argument_network']>, 'nodes' | 'edges'> {
  return { nodes: session.argument_network?.nodes ?? [], edges: session.argument_network?.edges ?? [] };
}

function diagnosticEntriesOf(session: DebateSession): Record<string, EntryDiagnostics> {
  return session.diagnostics?.entries ?? {};
}

function stageDiagnosticsOf<T>(diagEntries: Record<string, EntryDiagnostics>): T[] {
  return Object.values(diagEntries).flatMap(entryDiag => (entryDiag as { stage_diagnostics?: T[] }).stage_diagnostics ?? []);
}

function injectionManifestOf<T>(entry: TranscriptEntry): T | undefined {
  return (entry.metadata as Record<string, unknown>)?.injection_manifest as T | undefined;
}

function referencedNodeIds(entry: TranscriptEntry): Set<string> {
  return new Set((entry.taxonomy_refs ?? []).map((r: { node_id: string }) => r.node_id));
}

function engineCruxesOf(session: DebateSession): EngineCrux[] {
  const rawCruxTracker = (session as any).crux_tracker;
  return Array.isArray(rawCruxTracker) ? rawCruxTracker as EngineCrux[] : [];
}

function speakersOf(session: DebateSession): Set<string> {
  const speakers = new Set<string>();
  for (const entry of session.transcript ?? []) {
    if (entry.type !== 'opening' && entry.type !== 'statement') continue;
    speakers.add(entry.speaker);
  }
  return speakers;
}

function debateModelOf(session: DebateSession): string {
  return (session as any).debate_model ?? (session as any).config?.model ?? (session as any).model ?? 'unknown';
}

function totalApiCalls(session: DebateSession): number {
  return session.diagnostics?.overview?.total_ai_calls ?? 0;
}

function modelProvenance(session: DebateSession) {
  return {
    // Same-evaluator comparison window key (t/1846); omitted on sessions that predate the pin.
    ...(session.evaluator_model_id ? { evaluator_model_id: session.evaluator_model_id } : {}),

    // Multi-provider model tracking (t/4040); omitted on single-model rows and pre-t/4040 sessions.
    ...(session.initial_speaker_models ? { speaker_models: session.initial_speaker_models } : {}),
    ...(session.speaker_model_failovers ? { speaker_model_failovers: session.speaker_model_failovers } : {}),
    ...(session.model_pool ? { model_pool: session.model_pool } : {}),
    ...(session.model_api_id ? { model_api_id: session.model_api_id } : {}),
    ...(session.failover_tracking ? { failover_tracking: session.failover_tracking } : {}),
  };
}

// ── Neutral evaluator metrics ──
// An evaluation marked evaluation_invalid (truncated/salvaged/unparseable response,
// t/1846) is treated as ABSENT here: every evaluator-derived metric below reads null,
// never a fake 0-crux / fabricated-engaging value. Display paths still show the raw one.
function usableFinalEvaluation(session: DebateSession): NeutralEvaluation | undefined {
  const finalEvalRaw = (session.neutral_evaluations ?? [])
    .find((e: NeutralEvaluation) => e.checkpoint === 'final');
  return finalEvalRaw && finalEvalRaw.evaluation_invalid !== true
    ? finalEvalRaw
    : undefined;
}

function evaluatorVerdict(finalEval: NeutralEvaluation | undefined) {
  const statuses = (finalEval?.cruxes ?? []).map((c: { status: string }) => c.status);
  return {
    engaging_real_disagreement: finalEval?.overall_assessment.debate_is_engaging_real_disagreement ?? null,
    crux_addressed_ratio: ratioOrNull(statuses.filter(s => s === 'addressed').length, statuses.length),
    // Observation-class 3-way tally (t/1796). Additive: does NOT alter cruxRatio above.
    // Match the ratio's null-handling — omitted (undefined) whenever cruxRatio is null
    // (no finalEval, or no cruxes to tally), so the two never disagree.
    ...(statuses.length > 0 ? { crux_status_counts: tally(['addressed', 'partially_addressed', 'unaddressed'], statuses) } : {}),
  };
}

// ── Saturation signals at transition ──
// Read from adaptive_staging_diagnostics.signal_telemetry (the actual session structure)
function signalsAtLastTelemetry(session: DebateSession) {
  // Find the last entry before phase changed (closest to transition)
  const last = lastOf(stagingDiagnosticsOf(session)?.signal_telemetry);
  return {
    argumentativeSaturation: last?.composite?.argumentative_saturation_score ?? null,
    convergenceScore: last?.composite?.convergence_score ?? null,
    signals: last?.signals ?? null,
  };
}

// ── Parameter 6: Compression window — claims forgotten rate ──
function claimsForgottenRate(session: DebateSession, totalClaims: number): number | null {
  const ledger = session.unanswered_claims_ledger ?? [];
  const forgottenClaims = ledger.filter((c: { addressed_round?: number }) => !c.addressed_round).length;
  return ratioOrNull(forgottenClaims, totalClaims);
}

function gcRunsOf(session: DebateSession): number {
  const gcEvents = stagingDiagnosticsOf(session)?.gc_events;
  if (typeof gcEvents === 'number') return gcEvents;
  return Array.isArray(gcEvents) ? gcEvents.length : 0;
}

// ── Counterfactual type distribution (RATIO 2024, t/1115) ──
function counterfactualTypes(engineCruxes: readonly EngineCrux[]) {
  if (engineCruxes.length === 0) return null;
  return tally(['interventional', 'backtracking', 'normative', 'none'], engineCruxes.map(c => (c as Record<string, unknown>).counterfactual_type));
}

// ── Parameter 9: Node cap — relevance score variance ──
function relevanceVariance(session: DebateSession): number | null {
  const allRelevanceScores: number[] = [];
  for (const entry of session.transcript) {
    const manifest = injectionManifestOf<{ node_scores?: number[] }>(entry);
    if (manifest?.node_scores) {
      allRelevanceScores.push(...manifest.node_scores);
    }
  }
  if (allRelevanceScores.length <= 2) return null;
  const mean = sum(allRelevanceScores) / allRelevanceScores.length;
  return allRelevanceScores.reduce((s, v) => s + (v - mean) ** 2, 0) / allRelevanceScores.length;
}

// ── Parameter 10: Recycling/novelty agreement ──
function recyclingAgreement(session: DebateSession): number | null {
  const statements = session.transcript.filter(entry => entry.type === 'statement');
  const agreements = statements.filter(entry => {
    const meta = entry.metadata as Record<string, unknown> | undefined;
    const recycled = meta?.recycling_detected === true;
    const noNewRefs = meta?.no_new_refs === true;
    return recycled === noNewRefs;
  }).length;
  return ratioOrNull(agreements, statements.length);
}

// ── Parameter 15: Extraction density — claims per source document or transcript length ──
function claimsPer1kWords(session: DebateSession, claims: number): number | null {
  if (claims === 0) return null;
  const docAnalysis = (session as any).document_analysis as { word_count?: number } | undefined;
  // Document-sourced: claims per 1k source words
  if (docAnalysis?.word_count) return (claims / docAnalysis.word_count) * 1000;
  // Topic-sourced: claims per 1k transcript words (measures extraction density from debate text)
  const transcriptWords = session.transcript
    .filter((e: { type: string }) => e.type === 'opening' || e.type === 'statement')
    .reduce((total: number, e: { content: string }) => total + (e.content?.split(/\s+/).length ?? 0), 0);
  return transcriptWords > 0 ? (claims / transcriptWords) * 1000 : null;
}

function situationMaxNodes(config: ExtractConfig): number {
  return config.explorationSummary?.recommended_config?.situation_cap ?? config.situationMaxNodes ?? 8;
}

function situationComponentScores(session: DebateSession): CalibrationDataPoint['situation_component_scores'] {
  const scoreMap = session.situation_score_map;
  if (!scoreMap || Object.keys(scoreMap).length === 0) return null;
  const referencedSitIds = new Set(
    session.transcript.flatMap(e => e.taxonomy_refs ?? []).map(r => r.node_id).filter(id => id.startsWith('sit-')),
  );
  return Object.entries(scoreMap).map(([node_id, comp]) => ({
    node_id,
    composite: weightedSituationScore(comp, MID_DEBATE_WEIGHTS),
    referenced: referencedSitIds.has(node_id),
    relevance: comp.relevance,
    diversity: comp.diversity,
    freshness: comp.freshness,
    bdi_entropy: comp.bdi_entropy,
    conflict_openness: comp.conflict_openness,
  }));
}

// ── Anti-exploit metrics ──
// Low-value claims rejected is tracked in argument_network diagnostics
function lowValueClaimsRejected(session: DebateSession): number {
  return ((session as any).argument_network_diagnostics?.rejectionReasons?.low_marginal_value as number) ?? 0;
}

// ── Agent utilities ──
function agentUtilitiesOf(session: DebateSession): Record<string, AgentUtility> | null {
  const an = session.argument_network;
  if (!an) return null;
  const speakers = [...new Set(an.nodes.map((n: ArgumentNetworkNode) => n.speaker).filter((s): s is SpeakerId => s !== 'system' && s !== 'document'))];
  if (speakers.length === 0) return null;
  const cruxes = (session as any).crux_tracker as TrackedCrux[] | undefined;
  const agentUtilities: Record<string, AgentUtility> = {};
  for (const sp of speakers) {
    agentUtilities[sp] = computeAgentUtility(sp, an.nodes, an.edges, sessionTopicIdOf(session), cruxes ?? []);
  }
  return agentUtilities;
}

// ── Premature concession cascading ──
// Detect sequential concessions by different agents within a 2-turn window.
function concessionCascades(session: DebateSession): number {
  // Find turns where concession was used
  const concessionTurns = (session.convergence_signals ?? [])
    .map((signal, index) => ({ speaker: signal.speaker as string, index, used: signal.concession_opportunity?.concession_used }))
    .filter(turn => turn.used);
  // Check for cascades: different speaker concedes within 2 entries of a prior concession
  return concessionTurns.filter((curr, i) => {
    if (i === 0) return false;
    const prev = concessionTurns[i - 1];
    return curr.speaker !== prev.speaker && (curr.index - prev.index) <= 2;
  }).length;
}

// ── Topic quality ───────────────────────────────────────────

function topicCritiqueMetrics(session: DebateSession) {
  const critique = session.topic.critique;
  return {
    topic_wisdom_total: critique?.composite_score ?? null,
    topic_reframed: critique?.reframe_applied ?? false,
    topic_weakest: weakestTopicParts(critique),
    lineage_frame: critique?.lineage_frame ?? null,
  };
}

function weakestTopicParts(critique: DebateSession['topic']['critique']): string[] {
  if (!critique) return [];
  const { structural_score: ss, frame_score: frame } = critique;
  const weak: string[] = (['crux_density', 'evidence_coverage', 'bdi_heterogeneity', 'abstraction_level', 'situation_activation'] as const).filter(k => ss[k] === 0);
  if (frame) weak.push(...(['conditionality', 'mechanism', 'stakeholder', 'tension', 'scope'] as const).filter(k => frame[k] === 0));
  return weak;
}

function topicScopeMetrics(session: DebateSession) {
  const scope = session.topic.scope;
  return {
    topic_scope_extracted: !!scope,
    topic_scope_confidence: scope?.constraint_confidence ?? null,
    topic_scope_disciplines: scope?.relevant_disciplines.length ?? null,
    topic_scope_off_topics: scope?.off_scope_topics.length ?? null,
    topic_scope_drift_sigs: scope?.drift_signatures.length ?? null,
  };
}

function scopeExtractionPopulated(session: DebateSession): number | null {
  const s = session.topic?.scope;
  if (!s) return null;
  const fields = [
    s.core_proposition,
    s.relevant_disciplines?.length,
    s.key_tensions?.length,
    s.off_scope_topics?.length,
    s.drift_signatures?.length,
    s.example_ceiling,
  ];
  return round3(fields.filter(v => v != null && v !== '' && v !== 0).length / fields.length);
}

/** Of the turns whose fit to the topic was checked, the share where this result is true. */
function topicAlignmentShare(session: DebateSession, result: 'topic_aligned' | 'repaired'): number | null {
  const diagEntries = diagnosticEntriesOf(session);
  const entries = session.transcript?.filter(e => diagEntries[e.id]?.topic_alignment) ?? [];
  const hits = entries.filter(e => diagEntries[e.id]!.topic_alignment![result]).length;
  return round3(ratioOrNull(hits, entries.length));
}

// ── Lineage ─────────────────────────────────────────────────

function lineageNodeIds(session: DebateSession) {
  const allBoosted = new Set<string>();
  const allPromoted = new Set<string>();
  const allInjected = new Set<string>();
  const allReferenced = new Set<string>();

  for (const entry of session.transcript) {
    if (entry.type !== 'opening' && entry.type !== 'statement') continue;
    const manifest = injectionManifestOf<{
      lineage_boost?: { boostedNodeIds?: string[]; promotedNodeIds?: string[] };
      povNodeIds?: string[];
    }>(entry);
    if (!manifest) continue;

    addAll(allReferenced, referencedNodeIds(entry));
    addAll(allInjected, manifest.povNodeIds);
    addAll(allBoosted, manifest.lineage_boost?.boostedNodeIds);
    addAll(allPromoted, manifest.lineage_boost?.promotedNodeIds);
  }
  return { allBoosted, allPromoted, allInjected, allReferenced };
}

function lineageEffectiveness(session: DebateSession): CalibrationDataPoint['lineage_effectiveness'] {
  const { allBoosted, allPromoted, allInjected, allReferenced } = lineageNodeIds(session);
  if (allBoosted.size === 0) return null;

  const promotedReferenced = [...allPromoted].filter(id => allReferenced.has(id)).length;
  const promotedRefRate = ratioOrZero(promotedReferenced, allPromoted.size);
  const baselineRefRate = ratioOrZero(allReferenced.size, allInjected.size);

  return {
    boosted_node_count: allBoosted.size,
    promoted_node_count: allPromoted.size,
    promoted_referenced_count: promotedReferenced,
    promoted_reference_rate: Math.round(promotedRefRate * 1000) / 1000,
    baseline_reference_rate: Math.round(baselineRefRate * 1000) / 1000,
  };
}

// ── Sycophancy, solver, confidence and process rewards ──────

function sycophancyMetrics(session: DebateSession) {
  return {
    sycophancy_guard_fired: (session.transcript ?? []).some(e => e.type === 'system' && e.content.includes('[Sycophancy guard]')),
    max_sycophancy_score: (session.per_claim_drift ?? []).reduce((max, s) => Math.max(max, s.sycophancy_score), 0),
    claims_abandoned_rate: claimsAbandonedRate(session),
  };
}

function claimsAbandonedRate(session: DebateSession): number {
  const snapshots = session.per_claim_drift ?? [];
  // Use latest snapshot per speaker
  const bySpeaker = new Map<string, typeof snapshots[0]>();
  for (const s of snapshots) bySpeaker.set(s.speaker, s);
  let total = 0, abandoned = 0;
  for (const s of bySpeaker.values()) {
    total += s.claims.length;
    abandoned += s.claims.filter(c => c.status === 'abandoned').length;
  }
  return ratioOrZero(abandoned, total);
}

function qbafSolverMetrics(session: DebateSession) {
  const oscillated = session.qbaf_runs_oscillated ?? 0;
  return {
    qbaf_oscillation_detected: oscillated > 0,
    qbaf_iterations: session.last_qbaf_result?.iterations ?? 0,
    qbaf_damping_level: session.max_qbaf_damping_level ?? 0,
    qbaf_oscillation_rate: ratioOrZero(oscillated, session.qbaf_runs_total ?? 0),
  };
}

function confidenceMetrics(session: DebateSession) {
  const telemetry = session.adaptive_staging_diagnostics?.signal_telemetry ?? [];
  return {
    confidence_deferrals: session.adaptive_staging_diagnostics?.confidence_deferrals ?? 0,
    confidence_escalations: telemetry.filter(escalatedOnLowFloor).length,
    confidence_bottleneck: confidenceBottleneck(telemetry),
  };
}

function escalatedOnLowFloor(t: { confidence?: { global?: number }; predicate_result?: { components?: Record<string, number> } }): boolean {
  if (t.confidence?.global === undefined) return false;
  const ef = t.predicate_result?.components?.effective_floor;
  return ef !== undefined && ef < 0.40;
}

function confidenceBottleneck(telemetry: readonly { confidence?: { extraction?: number; stability?: number } }[]): 'none' | 'extraction' | 'stability' {
  let extLow = 0, stabLow = 0;
  for (const { confidence: conf } of telemetry) {
    if (!conf) continue;
    const extraction = conf.extraction ?? 1;
    const stability = conf.stability ?? 1;
    if (extraction < stability) extLow++;
    else if (stability < extraction) stabLow++;
  }
  if (extLow === 0 && stabLow === 0) return 'none';
  return extLow >= stabLow ? 'extraction' : 'stability';
}

function processRewardMetrics(session: DebateSession) {
  const prs = session.process_rewards;
  if (!prs || prs.length === 0) {
    return { process_reward_series: null, process_reward_mean: null, process_reward_stddev: null, process_reward_min: null };
  }
  const mean = prs.reduce((s, pr) => s + pr.score, 0) / prs.length;
  const variance = prs.reduce((s, pr) => s + (pr.score - mean) ** 2, 0) / prs.length;
  return {
    process_reward_series: prs.map(pr => ({
      round: pr.round,
      speaker: pr.speaker,
      score: pr.score,
      components: pr.components,
    })),
    process_reward_mean: mean,
    process_reward_stddev: Math.sqrt(variance),
    process_reward_min: Math.min(...prs.map(pr => pr.score)),
  };
}

// ── Scope filter and moderator ──────────────────────────────

function demotedNodesOf(entry: TranscriptEntry): { nodeId: string }[] {
  const manifest = injectionManifestOf<{ scope_filter_trace?: { demoted?: { nodeId: string }[] } }>(entry);
  return manifest?.scope_filter_trace?.demoted ?? [];
}

function taxonomyDemotionRate(session: DebateSession): number | null {
  let totalInjected = 0;
  let totalDemoted = 0;
  for (const e of session.transcript ?? []) {
    totalInjected += injectionManifestOf<{ povNodeIds?: string[] }>(e)?.povNodeIds?.length ?? 0;
    totalDemoted += demotedNodesOf(e).length;
  }
  return round3(ratioOrNull(totalDemoted, totalInjected));
}

function demotedNodeReferenceRate(session: DebateSession): number | null {
  const allDemoted = new Set<string>();
  const referencedDemoted = new Set<string>();
  for (const e of session.transcript ?? []) {
    const demoted = demotedNodesOf(e).map(d => d.nodeId);
    const refs = referencedNodeIds(e);
    addAll(allDemoted, demoted);
    addAll(referencedDemoted, demoted.filter(id => refs.has(id)));
  }
  return round3(ratioOrNull(referencedDemoted.size, allDemoted.size));
}

function moderatorDriftRate(session: DebateSession): number | null {
  const traces = (session.transcript ?? [])
    .map(e => (e.metadata as Record<string, unknown>)?.moderator_trace as Record<string, unknown> | null | undefined)
    .filter(trace => trace != null);
  return round3(ratioOrNull(traces.filter(trace => trace!.drift_detected).length, traces.length));
}

// ── Reads from the per-entry diagnostics ────────────────────

// ── Prompt size tracking (t/219) ──
function promptSizeMetrics(diagEntries: Record<string, EntryDiagnostics>) {
  const stagePrompts = stageDiagnosticsOf<{ prompt?: string }>(diagEntries).map(sd => sd.prompt?.length);
  const extractionPrompts = Object.values(diagEntries).map(entryDiag => (entryDiag as { extraction_trace?: { prompt_chars?: number } }).extraction_trace?.prompt_chars);
  const promptSizes = [...stagePrompts, ...extractionPrompts].filter((size): size is number => !!size);
  return {
    max_prompt_chars: promptSizes.length > 0 ? Math.max(...promptSizes) : null,
    mean_prompt_chars: promptSizes.length > 0 ? Math.round(sum(promptSizes) / promptSizes.length) : null,
  };
}

// ── Grounding confidence (t/281) ──
function groundingMetrics(diagEntries: Record<string, EntryDiagnostics>) {
  const groundingConfidences = stageDiagnosticsOf<{ stage: string; work_product: Record<string, unknown> }>(diagEntries)
    .filter(sd => sd.stage === 'cite')
    .map(sd => sd.work_product?.grounding_confidence)
    .filter((confidence): confidence is number => typeof confidence === 'number');
  return {
    avg_grounding_confidence: meanOrNull(groundingConfidences),
    min_grounding_confidence: groundingConfidences.length > 0
      ? Math.min(...groundingConfidences)
      : null,
  };
}

// ── Per-component prompt breakdown (t/221) ──
function maxComponentChars(diagEntries: Record<string, EntryDiagnostics>): CalibrationDataPoint['max_component_chars'] {
  const components = ['taxonomy_chars', 'transcript_chars', 'hints_chars', 'edge_chars', 'commitment_chars', 'an_summary_chars'] as const;
  let max: CalibrationDataPoint['max_component_chars'] = null;
  for (const { prompt_component_chars: cc } of stageDiagnosticsOf<{ prompt_component_chars?: Record<typeof components[number], number> }>(diagEntries)) {
    if (!cc) continue;
    if (!max) { max = { ...cc }; continue; }
    for (const component of components) max[component] = Math.max(max[component], cc[component]);
  }
  return max;
}

// ── Extraction coverage (t/391) ──
function extractionCoverageMetrics(diagEntries: Record<string, EntryDiagnostics>) {
  const coverageSamples: number[] = [];
  for (const entryDiag of Object.values(diagEntries)) {
    if (entryDiag.extraction_coverage) coverageSamples.push(entryDiag.extraction_coverage.coverage_rate);
  }
  return {
    extraction_coverage_rate: round3(meanOrNull(coverageSamples)),
    extraction_coverage_samples: coverageSamples.length,
  };
}

// ── Extraction quality (t/379, t/380) ──
function extractionQualityMetrics(anNodes: readonly ArgumentNetworkNode[], diagEntries: Record<string, EntryDiagnostics>) {
  const confidences = anNodes
    .map((n: ArgumentNetworkNode) => n.extraction_confidence)
    .filter((c): c is number => c != null);
  const allRepairs: EntailmentRepairEvent[] = Object.values(diagEntries).flatMap(entryDiag => entryDiag.entailment_repairs ?? []);

  return {
    mean_extraction_confidence: round3(meanOrNull(confidences)),
    low_confidence_claims_rate: round3(ratioOrNull(confidences.filter(c => c < 0.6).length, confidences.length)),
    entailment_pass_rate: round3(ratioOrNull(allRepairs.filter(r => r.verdict === 'entailed').length, allRepairs.length)),
    entailment_repair_rate: round3(ratioOrNull(allRepairs.filter(r => r.repaired_text != null).length, allRepairs.length)),
    entailment_sampling_coverage: round3(ratioOrNull(allRepairs.length, anNodes.length)),
  };
}

// ── Camps, restatement, closure, exploration and frames ─────

function engagedInterventions(session: DebateSession, interventions: ExtractConfig['insularityInterventions']): CalibrationDataPoint['insularity_interventions'] {
  if (!interventions?.length) return null;
  return interventions.map(iv => {
    const engaged = session.transcript.some(e =>
      e.speaker === iv.speaker
      && e.type !== 'opening'
      && ((e.metadata as Record<string, unknown>)?.round as number ?? 0) > iv.round
      && (e.taxonomy_refs ?? []).some(r => r.node_id === iv.injected_node_id),
    );
    return { ...iv, engaged };
  });
}

// ── Restatement (t/2345): crude, stipulated; a measure only, nothing gates on it ──
function restatementRates(session: DebateSession) {
  const r = restatementMetrics(session.transcript, restatementCampKeys(session));
  return r.sentences > 0
    ? { cross_camp_restatement_rate: Math.round(r.cross_camp_restatement_rate * 100) / 100, unattributed_restatement_rate: Math.round(r.unattributed_restatement_rate * 100) / 100 }
    : { cross_camp_restatement_rate: null, unattributed_restatement_rate: null };
}

// ── Operational closure (autopoiesis, t/1537) ──
function operationalClosureMetrics(session: DebateSession) {
  const { nodes, edges } = networkOf(session);
  const oc = computeOperationalClosure(nodes, edges);
  return {
    operational_closure_rate: oc.debateMean,
    operational_closure_per_speaker: Object.keys(oc.perSpeaker).length > 0 ? oc.perSpeaker : null,
  };
}

// ── Exploration seeding ──
function explorationSeeding(summary: ExtractConfig['explorationSummary']) {
  return summary ? {
    exploration_source_id: summary.source_debate_id,
    exploration_source_model: summary.source_model,
    seeded_crux_count: summary.cruxes.length,
    seeded_effective_situation_count: summary.effective_situations.length,
    seeded_ineffective_situation_count: summary.ineffective_situations.length,
    seeded_an_node_count: summary.argument_sketch.nodes.length,
  } : {};
}

// ── Frame survival (t/2045) ──
function frameSurvivalMetrics(session: DebateSession, finalEval: NeutralEvaluation | undefined) {
  const fs = computeFrameSurvivalMetrics(session, finalEval, session.argument_network);
  return {
    frames_declared_per_speaker: Object.keys(fs.framesDeclaredPerSpeaker).length > 0 ? fs.framesDeclaredPerSpeaker : undefined,
    frame_persistence_per_speaker: Object.keys(fs.framePersistencePerSpeaker).length > 0 ? fs.framePersistencePerSpeaker : undefined,
    frame_engagement_per_speaker: Object.keys(fs.frameEngagementPerSpeaker).length > 0 ? fs.frameEngagementPerSpeaker : undefined,
    frame_crux_alignment: fs.frameCruxAlignment,
    frame_reframe_targeted_count: fs.frameReframeTargetedCount,
    frame_survival: fs.frameSurvival,
  };
}
