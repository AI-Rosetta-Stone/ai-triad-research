// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateEngineInternals } from '../internals.js';
import path from 'path';
import { type ExtendedAIAdapter } from '../../aiAdapter.js';
import { type SpeakerId, type ArgumentNetworkNode, type EntryDiagnostics, type DebatePhase, POVER_INFO, getDebatePhase, type DraftWorkProduct, type InterventionMove } from '../../types.js';
import { loadProvisionalWeights, evaluatePhaseTransition, applyTransition, advanceRound, buildPhaseContext, buildSignalTelemetry, computeSaturationScore, computeConvergenceScore } from '../../phaseTransitions.js';
import { updateConfidenceState } from '../../signalConfidence.js';
import { pruneArgumentNetwork, needsGc } from '../../networkGc.js';
import { formatCriticalQuestions, extractSpeakerVocabulary, formatVocabularyExclusion } from '../../prompts.js';
import { formatConcessionCandidatesHint } from '../../argumentNetwork.js';
import { computeStrategicHints } from '../../strategicHints.js';
import { evaluateLookahead, type LookaheadDiagnostics } from '../../lookaheadGate.js';
import { runOvergenPipeline, type OvergenDiagnostics } from '../../overgenPipeline.js';
import { formatCruxResolutionContext } from '../../cruxResolution.js';
import { formatVocabularyContext } from '../../vocabularyContext.js';
import { parseJsonRobust, formatRecentTranscript, getMoveName } from '../../helpers.js';
import { checkDraftScopeBoundary, SCOPE_BOUNDARY_THRESHOLD } from '../../exclusionGuard.js';
import { computeCampInsularityRate, isInsularityCritical, selectCrossCampNode } from '../../schemeStagnation.js';
import { nodePovFromId } from '../../nodeIdUtils.js';
import { effectiveCamp } from '../../argumentNetwork/utils.js';
import { resolveTurnValidationConfig } from '../../turnValidator.js';
import { updateModeratorState, computeDebateHealthScore, buildInterventionBriefInjection, MOVE_RESPONSE_CONFIG, DIRECT_RESPONSE_PATTERNS, updateCruxEngagement } from '../../moderator.js';
import { runModeratorSelection, executeTurnWithRetry, type ModeratorSelectionCallbacks, type ModeratorSelectionInput, type TurnRetryCallbacks, type TurnRetryInput } from '../../orchestration.js';
import { pruneSessionData, pruneModeratorState } from '../../sessionPruning.js';
import type { DriftTelemetryEntry } from '../../calibrationLogger/schema.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { embedTexts } from '../embedTexts.js';
import { runTurnPipeline, assemblePipelineResult, type TurnPipelineInput } from '../../turnPipeline.js';
import { DEFAULT_TEMPERATURE } from '../../../ai-client/defaults.js';
import { resolveStageModel, resolveModelForSpeaker, recordRateLimit, clearRateLimitBackoff, isRateLimitError } from '../modelResolution.js';
import { _rescoreSituations, buildSignalContext, recordSignalHistory, updatePeakTracker, accumulateContextManifest } from '../adaptiveStaging.js';
import { enrichTaxonomyRefs, getRelevantTaxonomyContext, formatDebaterEdgeContext, formatModeratorEdgeContext, routeTurnValidatorHints } from '../taxonomyContext.js';
import { getCommitmentContext, getEstablishedPointsContext } from '../context.js';
import {
  MIDPOINT_NEUTRAL_EVAL_ROUND_CAP,
  COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH,
  SOURCE_DOC_SUMMARY_CHAR_LIMIT,
  CONCESSION_CANDIDATE_MIN_QBAF_STRENGTH,
  RECENT_TRANSCRIPT_WINDOW_TURNS,
  PRIOR_MOVES_DIVERSITY_WINDOW,
  CROSS_POV_CITATION_ACTIVATION_ROUND,
  CROSS_POV_NODE_DIVERSITY_LIMIT,
  INSULARITY_INTERVENTION_COOLDOWN_ROUNDS,
  INSULARITY_INTERVENTION_PER_SPEAKER_CAP,
  JUDGE_TIMEOUT_MS,
  OVERGEN_TRANSCRIPT_WINDOW_TURNS,
} from '../../debateConfig.js';
import { injectPerturbation } from '../perturbation.js';
import { shouldTriggerDiversityRound, runDiversityRound } from './diversityInjection.js';
import { runProbingQuestions } from './probingQuestions.js';
import { updateNarrativeSimilarity } from './narrativeVoicing.js';
import { retrieveTalmudicReference, formatTalmudicSourceDirective, validateTalmudicReferenceResponse } from '../../talmudicReferences.js';
import type { TalmudicReferenceSelection } from '../../types.js';

// ── Phase: Cross-respond round ─────────────────────────────

function maybePruneFixedNetwork(engine: DebateEngineInternals, gcRan: { value: boolean }): void {
  const an = engine.session.argument_network;
  if (!an || gcRan.value) return;
  const w = loadProvisionalWeights();
  if (!needsGc(an.nodes.length, w.network.gc_trigger)) return;
  const gcResult = pruneArgumentNetwork(an.nodes, an.edges, w.network.gc_target);
  an.nodes = gcResult.nodes;
  an.edges = gcResult.edges;
  gcRan.value = true;
  engine.progress('debate', undefined, `Network GC: ${gcResult.before} → ${gcResult.after} nodes`);
}

async function runFixedGapAndEval(engine: DebateEngineInternals, round: number, midpointRound: number): Promise<void> {
  const gapRound = engine.config.gapInjectionRound ?? Math.ceil(engine.config.rounds / 2) + 1;
  if (gapRound > 0 && round === gapRound && engine._claimPipeline.gapInjectionCount === 0) {
    await engine._claimPipeline.runGapInjection(round, 'scheduled');
  } else if (gapRound > 0) {
    await engine._claimPipeline.runResponsiveGapCheck(round, gapRound);
  }
  if (round === midpointRound && !engine._midpointEvalDone) {
    await engine._synthesisPipeline.runNeutralCheckpoint('midpoint');
    engine._midpointEvalDone = true;
  }
}

async function runFixedProbingAndCompression(engine: DebateEngineInternals, round: number): Promise<void> {
  if (engine.config.enableProbing && engine.config.probingInterval &&
      round % engine.config.probingInterval === 0 && round < engine.config.rounds) {
    await runProbingQuestions(engine, round);
  }
  if (engine.session.transcript.length >= COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH) {
    await engine._synthesisPipeline.compressContext();
  }
}

async function runFixedRoundHooks(engine: DebateEngineInternals, round: number, midpointRound: number): Promise<void> {
  await runFixedGapAndEval(engine, round, midpointRound);
  await runFixedProbingAndCompression(engine, round);
}

async function runFixedRound(engine: DebateEngineInternals, round: number, phase: DebatePhase, midpointRound: number, gcRan: { value: boolean }): Promise<void> {
  engine.checkAborted();
  engine.progress('debate', undefined, `Cross-respond round ${round}/${engine.config.rounds} [${phase}]`, round);
  await runCrossRespondRound(engine, round, phase);
  if (engine.config.perturbation && round === engine.config.perturbation.inject_at_turn) injectPerturbation(engine, round);
  maybePruneFixedNetwork(engine, gcRan);
  engine.checkAborted();
  await runFixedRoundHooks(engine, round, midpointRound);
  engine.emitSnapshot('round_complete');
  if (shouldTriggerDiversityRound(engine, round, phase)) await runDiversityRound(engine, round + 1);
}

export async function runFixedCrossRespond(engine: DebateEngineInternals): Promise<void> {
  const midpointRound = Math.min(MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, Math.ceil(engine.config.rounds / 2));
  const gcRan = { value: false };
  let roundsCompleted = 0;
  for (let round = 1; round <= engine.config.rounds; round++) {
    await runFixedRound(engine, round, getDebatePhase(round, engine.config.rounds), midpointRound, gcRan);
    roundsCompleted = round;
  }
  engine.session.fixed_rounds_diagnostics = { rounds_configured: engine.config.rounds, rounds_completed: roundsCompleted };
}

function updateAdaptivePeakTrackers(engine: DebateEngineInternals, round: number): void {
  const statements = engine.session.transcript.filter(e => e.type === 'statement' && (e.metadata as Record<string, unknown>)?.round === round);
  const claimsThisRound = statements.reduce((sum, e) => {
    const meta = e.metadata as Record<string, unknown> | undefined;
    return sum + ((meta?.extracted_claims_accepted as number) ?? 0);
  }, 0);
  updatePeakTracker(engine, '_peak_claims_per_round', claimsThisRound);
  const lastConvSignal = (engine.session.convergence_signals ?? []).slice(-1)[0];
  if (lastConvSignal) updatePeakTracker(engine, '_peak_engagement_ratio', lastConvSignal.dialectical_engagement.ratio);
  for (const [key, val] of engine._peakTrackers) recordSignalHistory(engine, key, round, val);
}

function countSpeakerTurns(engine: DebateEngineInternals): Record<string, number> {
  const turnCounts: Record<string, number> = {};
  for (const p of engine.config.activePovers) turnCounts[p] = 0;
  for (const e of engine.session.transcript) {
    if (e.type === 'statement' && e.speaker !== 'system' && e.speaker !== 'moderator') turnCounts[e.speaker] = (turnCounts[e.speaker] ?? 0) + 1;
  }
  return turnCounts;
}

function countRecentReferences(engine: DebateEngineInternals): number {
  const referencedIds = new Set<string>();
  for (const e of engine.session.transcript.slice(-6)) for (const ref of e.taxonomy_refs) referencedIds.add(ref.node_id);
  return referencedIds.size;
}

function countRelevantNodes(engine: DebateEngineInternals): number {
  return Math.max(1, (engine.taxonomy.accelerationist?.nodes?.length ?? 0) +
    (engine.taxonomy.safetyist?.nodes?.length ?? 0) + (engine.taxonomy.skeptic?.nodes?.length ?? 0));
}

function computeAdaptiveHealth(engine: DebateEngineInternals): ReturnType<typeof computeDebateHealthScore> {
  const recentHealthSignals = (engine.session.convergence_signals ?? []).slice(-3);
  return computeDebateHealthScore(recentHealthSignals, countSpeakerTurns(engine), countRecentReferences(engine), countRelevantNodes(engine));
}

function recordAdaptiveSignals(engine: DebateEngineInternals, round: number, state: ReturnType<typeof advanceRound>, coldStart: boolean): { satScore: number; convScore: number } {
  const ctx = buildSignalContext(engine, round);
  const w = loadProvisionalWeights();
  const satScore = computeSaturationScore(engine._signalRegistry!, ctx, coldStart);
  const convScore = computeConvergenceScore(ctx, coldStart);
  recordSignalHistory(engine, '_argumentative_saturation_score', round, satScore);
  recordSignalHistory(engine, '_convergence_score', round, convScore);
  for (const signal of engine._signalRegistry!) {
    if (!signal.enabled) continue;
    try {
      const val = Math.max(0, Math.min(1, signal.compute(ctx)));
      recordSignalHistory(engine, signal.id, round, val);
    } catch { /* telemetry — silent by design: individual signal computation is best-effort */ }
  }
  void w;
  return { satScore, convScore };
}

function evaluateAdaptiveTransition(engine: DebateEngineInternals, round: number, state: ReturnType<typeof advanceRound>) {
  const predicateStart = Date.now();
  const w = loadProvisionalWeights();
  const coldStart = state.rounds_in_phase < (
    state.current_phase === 'confrontation' ? w.phase_bounds.min_confrontation_rounds
    : state.current_phase === 'argumentation' ? w.phase_bounds.min_argumentation_rounds
    : w.phase_bounds.min_concluding_rounds
  );
  const { satScore, convScore } = recordAdaptiveSignals(engine, round, state, coldStart);
  const healthScore = computeAdaptiveHealth(engine);
  const ctx = buildSignalContext(engine, round);
  const result = evaluatePhaseTransition(state, ctx, engine._signalRegistry!, engine._adaptiveConfig!, healthScore);
  const predicateMs = Date.now() - predicateStart;
  const diag = engine._adaptiveDiagnostics!;
  diag.total_predicate_evaluations++;
  if (result.confidence_deferred) diag.confidence_deferrals++;
  if (result.veto_active) diag.vetoes_fired++;
  if (result.force_active) diag.forces_fired++;
  diag.network_size_peak = Math.max(diag.network_size_peak, ctx.network.nodeCount);
  const phaseCtx = buildPhaseContext(state, engine._adaptiveConfig!, satScore, convScore);
  diag.signal_telemetry.push(buildSignalTelemetry(state, ctx, engine._signalRegistry!, result, phaseCtx.phase_progress, predicateMs));
  state.confidence_state = updateConfidenceState(state.confidence_state ?? { consecutiveDeferrals: 0, effectiveFloor: 0.40 }, result.confidence_deferred);
  return { result, prevPhase: state.current_phase };
}

function handleAdaptiveTransition(engine: DebateEngineInternals, round: number, result: ReturnType<typeof evaluatePhaseTransition>, prevPhase: DebatePhase, tracking: { currentPhaseStartRound: number; currentPhaseExitReason: string }): void {
  const diag = engine._adaptiveDiagnostics!;
  const state = engine._phaseState!;
  diag.phases.push({
    phase: prevPhase,
    rounds: Array.from({ length: round - tracking.currentPhaseStartRound + 1 }, (_, i) => tracking.currentPhaseStartRound + i),
    exit_reason: result.reason,
    force_active: result.force_active,
  });
  tracking.currentPhaseStartRound = round + 1;
  tracking.currentPhaseExitReason = result.reason;
  engine.progress('debate', undefined, `Phase transition: ${prevPhase} → ${state.current_phase} (${result.reason})`);
  engine.addEntry({
    type: 'system', speaker: 'system', content: `[Phase transition] ${prevPhase} → ${state.current_phase}: ${result.reason}`,
    taxonomy_refs: [], metadata: { adaptive_transition: true, from_phase: prevPhase, to_phase: state.current_phase, reason: result.reason },
  });
  _rescoreSituations(engine);
}

function handleAdaptiveRegression(engine: DebateEngineInternals, round: number, result: ReturnType<typeof evaluatePhaseTransition>, tracking: { currentPhaseStartRound: number }): void {
  const diag = engine._adaptiveDiagnostics!;
  const state = engine._phaseState!;
  const cruxId = Object.keys(result.components).find(k => k.startsWith('crux_')) ?? 'unknown';
  diag.regressions.push({ from_round: round, crux_id: cruxId, threshold_after: state.argumentation_exit_threshold });
  engine.progress('debate', undefined, `Regression: synthesis → exploration (${result.reason})`);
  engine.addEntry({
    type: 'system', speaker: 'system',
    content: `[Phase regression] synthesis → exploration: ${result.reason}. Threshold ratcheted to ${(state.argumentation_exit_threshold * 100).toFixed(0)}%.`,
    taxonomy_refs: [], metadata: { adaptive_regression: true, reason: result.reason, new_threshold: state.argumentation_exit_threshold },
  });
  tracking.currentPhaseStartRound = round + 1;
}

function handleAdaptiveTermination(engine: DebateEngineInternals, round: number, result: ReturnType<typeof evaluatePhaseTransition>, tracking: { currentPhaseStartRound: number }): void {
  const diag = engine._adaptiveDiagnostics!;
  const state = engine._phaseState!;
  diag.phases.push({
    phase: state.current_phase,
    rounds: Array.from({ length: round - tracking.currentPhaseStartRound + 1 }, (_, i) => tracking.currentPhaseStartRound + i),
    exit_reason: result.reason,
    force_active: result.force_active,
  });
  engine.addEntry({
    type: 'system', speaker: 'system', content: `[Debate terminated] ${result.reason}`,
    taxonomy_refs: [], metadata: { adaptive_termination: true, reason: result.reason },
  });
}

function applyAdaptiveTransition(engine: DebateEngineInternals, round: number, transition: ReturnType<typeof evaluateAdaptiveTransition>, tracking: { currentPhaseStartRound: number; currentPhaseExitReason: string }): boolean {
  const { result, prevPhase } = transition;
  let state = engine._phaseState!;
  state = applyTransition(state, result);
  state.api_calls_used = engine.apiCallCount;
  engine._phaseState = state;
  if (engine.session.adaptive_staging) engine.session.adaptive_staging.phase_state = state;
  if (result.action === 'transition' || result.action === 'force_transition') handleAdaptiveTransition(engine, round, result, prevPhase, tracking);
  if (result.action === 'regress') handleAdaptiveRegression(engine, round, result, tracking);
  if (result.action === 'terminate') handleAdaptiveTermination(engine, round, result, tracking);
  return result.action === 'terminate';
}

function pruneAdaptiveNetwork(engine: DebateEngineInternals, round: number): void {
  const an = engine.session.argument_network!;
  const state = engine._phaseState!;
  const w = loadProvisionalWeights();
  if (!needsGc(an.nodes.length, w.network.gc_trigger) || state.gc_ran_this_phase) return;
  const gcResult = pruneArgumentNetwork(an.nodes, an.edges, w.network.gc_target);
  an.nodes = gcResult.nodes;
  an.edges = gcResult.edges;
  state.gc_ran_this_phase = true;
  engine._adaptiveDiagnostics!.gc_events.push({ round, before: gcResult.before, after: gcResult.after, pruned: gcResult.before - gcResult.after });
  engine.progress('debate', undefined, `Network GC: ${gcResult.before} → ${gcResult.after} nodes`);
}

async function runAdaptiveGapAndEval(engine: DebateEngineInternals, round: number, midpointRound: number): Promise<void> {
  const gapRound = engine.config.gapInjectionRound ?? Math.ceil(engine._adaptiveConfig!.maxTotalRounds / 2) + 1;
  if (gapRound > 0 && round === gapRound && engine._claimPipeline.gapInjectionCount === 0) {
    await engine._claimPipeline.runGapInjection(round, 'scheduled');
  } else if (gapRound > 0) {
    await engine._claimPipeline.runResponsiveGapCheck(round, gapRound);
  }
  if (round === midpointRound && !engine._midpointEvalDone) {
    await engine._synthesisPipeline.runNeutralCheckpoint('midpoint');
    engine._midpointEvalDone = true;
  }
}

async function runAdaptiveProbingAndDiversity(engine: DebateEngineInternals, round: number, terminated: boolean): Promise<void> {
  if (engine.config.enableProbing && engine.config.probingInterval && round % engine.config.probingInterval === 0 && !terminated) {
    await runProbingQuestions(engine, round);
  }
  if (engine.session.transcript.length >= COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH) await engine._synthesisPipeline.compressContext();
  engine.emitSnapshot('round_complete');
  if (!terminated && shouldTriggerDiversityRound(engine, round, engine._phaseState!.current_phase)) await runDiversityRound(engine, round + 1);
}

async function runAdaptiveHooks(engine: DebateEngineInternals, round: number, midpointRound: number, terminated: boolean): Promise<void> {
  pruneAdaptiveNetwork(engine, round);
  engine.checkAborted();
  await runAdaptiveGapAndEval(engine, round, midpointRound);
  await runAdaptiveProbingAndDiversity(engine, round, terminated);
}

export async function runAdaptiveCrossRespond(engine: DebateEngineInternals): Promise<void> {
  const config = engine._adaptiveConfig!;
  let state = engine._phaseState!;
  let round = 0;
  let terminated = false;
  const tracking = { currentPhaseStartRound: 1, currentPhaseExitReason: '' };
  const midpointRound = Math.min(MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, Math.ceil(config.maxTotalRounds / 2));
  while (!terminated) {
    engine.checkAborted();
    round++;
    state = advanceRound(state);
    state.api_calls_used = engine.apiCallCount;
    engine._phaseState = state;
    engine.progress('debate', undefined, `Round ${round} [${state.current_phase}] (adaptive)`, round);
    await runCrossRespondRound(engine, round, state.current_phase);
    if (engine.config.perturbation && round === engine.config.perturbation.inject_at_turn) injectPerturbation(engine, round);
    updateAdaptivePeakTrackers(engine, round);
    const transition = evaluateAdaptiveTransition(engine, round, state);
    terminated = applyAdaptiveTransition(engine, round, transition, tracking);
    state = engine._phaseState!;
    await runAdaptiveHooks(engine, round, midpointRound, terminated);
  }
  engine.session.adaptive_staging_diagnostics = engine._adaptiveDiagnostics!;
}

interface RoundContext {
  engine: DebateEngineInternals;
  round: number;
  phase: DebatePhase;
  [key: string]: any;
}

function buildSelectionCallbacks(engine: DebateEngineInternals, moderatorModel: string): ModeratorSelectionCallbacks {
  return {
    generate: async (prompt, _model, options, label) => engine.generateWithModel(prompt, label, moderatorModel, options?.timeoutMs, engine.config.temperature ?? DEFAULT_TEMPERATURE),
    addEntry: (entry) => engine.addEntry(entry).id,
    progress: (ph, speaker, message) => engine.progress(ph, speaker, message),
    warn: (context, err, recovery) => engine.warn(context, err, recovery),
    formatEdgeContext: () => {
      const result = formatModeratorEdgeContext(engine);
      return { text: result.text, edges_used: result.edges_used };
    },
    computeEmbedding: engine.adapter.computeQueryEmbedding
      ? async (text: string) => {
        const { vector } = await engine.adapter.computeQueryEmbedding!(text);
        return vector;
      }
      : undefined,
  };
}

function buildSelectionInput(engine: DebateEngineInternals, round: number, phase: DebatePhase, moderatorModel: string, sourceDocSummary: string | undefined): ModeratorSelectionInput {
  return {
    round, phase, activePovers: engine.config.activePovers, totalRounds: engine.config.rounds, model: moderatorModel,
    audience: engine.config.audience, sourceDocSummary, resolution: engine.session.topic.final,
    resolutionClauses: engine.session.topic.clauses, topicDriftState: engine._topicPipeline.computeTopicDriftState(),
    transcript: engine.session.transcript, contextSummaries: engine.session.context_summaries,
    argumentNetwork: engine.session.argument_network ?? undefined, convergenceSignals: engine.session.convergence_signals,
    unansweredLedger: engine.session.unanswered_claims_ledger, gapInjections: engine.session.gap_injections,
    commitments: engine.session.commitments, existingModState: engine._moderatorState,
    poverInfo: POVER_INFO as Record<string, { label: string; pov: string; personality?: string }>,
    cruxTracker: engine.session.crux_tracker as unknown as ModeratorSelectionInput['cruxTracker'],
    claimTexts: engine.session.argument_network
      ? Object.fromEntries(engine.session.argument_network.nodes.map(n => [n.id, n.text])) : undefined,
    nodeEmbeddings: engine.taxonomy.embeddings as Record<string, { vector: number[] }> | undefined,
    moderatorMode: engine.config.moderatorMode as import('../../types.js').ModeratorMode | undefined,
    dialecticalStyle: engine.config.dialecticalStyle,
  };
}

function buildInterventionRecommendation(ctx: RoundContext): Record<string, unknown> {
  const { selectionResult, intervention: activeIntervention, engineValidation } = ctx.modResult;
  return {
    drift_detected: selectionResult.drift_detected ?? false,
    drift_reasoning: selectionResult.trigger_reasoning ?? null,
    intervention_recommended: selectionResult.intervene ?? false,
    intervention_source: selectionResult.intervene ? (selectionResult.trigger_source ?? 'moderator') : null,
    intervention_move: activeIntervention?.move ?? engineValidation?.validated_move ?? null,
    intervention_validated: !!activeIntervention,
  };
}

function buildInterventionTrace(ctx: RoundContext): Record<string, unknown> {
  return {
    ...buildInterventionRecommendation(ctx),
    suppressed_reason: ctx.modResult.engineValidation?.suppressed_reason ?? null,
    suppression_explanation: ctx.modResult.engineValidation?.suppression_explanation ?? null,
  };
}

function buildModeratorTrace(ctx: RoundContext): Record<string, unknown> {
  const { modResult, phase } = ctx;
  const { responder, focusPoint, addressing, agreementDetected, healthScore, diagnostics } = modResult;
  return {
    selected: responder, focus_point: focusPoint, addressing, debate_phase: phase,
    agreement_detected: agreementDetected, recent_scheme: diagnostics.recentScheme ?? null,
    critical_questions: diagnostics.recentScheme ? (formatCriticalQuestions(diagnostics.recentScheme) || null) : null,
    metaphor_reframe_offered: diagnostics.metaphorReframeOffered ?? null, metaphor_reframe_used: false,
    ...buildInterventionTrace(ctx),
    health_score: healthScore.value, budget_remaining: modResult.modState.budget_remaining,
    argument_network_snapshot: buildAnSnapshot(ctx),
    edge_context_length: diagnostics.edgeContextLength, an_context_length: diagnostics.anContextLength,
    qbaf_context_length: diagnostics.qbafContextLength,
  };
}

function buildAnSnapshot(ctx: RoundContext): Record<string, unknown> | null {
  const an = ctx.engine.session.argument_network;
  if (!an) return null;
  return {
    total_claims: an.nodes.length, total_edges: an.edges.length,
    unaddressed_claims: an.nodes.filter(n => !an.edges.some(e => e.target === n.id)).length,
    strongest_unaddressed: an.nodes.filter(n => n.computed_strength != null && !an.edges.some(e => e.target === n.id))
      .sort((a, b) => (b.computed_strength ?? 0) - (a.computed_strength ?? 0)).slice(0, 3)
      .map(n => ({ id: n.id, speaker: n.speaker, strength: n.computed_strength, text: n.text.slice(0, 100) })),
  };
}

function recordModeratorDeliberation(ctx: RoundContext): void {
  const { engine, modResult, round } = ctx;
  const { responder, focusPoint, addressing, diagnostics } = modResult;
  const modEntry = engine.addEntry({
    type: 'system', speaker: 'system',
    content: `[Round ${round}] Moderator: ${POVER_INFO[responder as keyof typeof POVER_INFO]?.label ?? responder} → ${addressing} on: ${focusPoint}${modResult.intervention ? ` [${modResult.intervention.move}]` : ''}`,
    taxonomy_refs: [], metadata: { moderator_trace: buildModeratorTrace(ctx) },
  });
  engine.recordDiagnostic(modEntry.id, {
    prompt: diagnostics.selectionPrompt, raw_response: diagnostics.selectionResponse,
    model: engine.config.model, response_time_ms: diagnostics.selectionElapsed,
    edges_used: diagnostics.edgesUsed as { source: string; target: string; type: string; confidence: number }[] | undefined,
  });
  ctx.modEntry = modEntry;
}

function recordMissingSuppression(ctx: RoundContext): void {
  const { engine, modResult } = ctx;
  const { selectionResult, intervention: activeIntervention, engineValidation } = modResult;
  if ((selectionResult.intervene ?? false) && !activeIntervention && !engineValidation?.suppressed_reason) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debate-engine', level: 'error', debate_id: engine.session?.id,
      message: 'Intervention recommended but neither executed nor suppressed — missing suppression reason',
      data: { round: ctx.round, selectionResult },
    });
  }
}

function recordModeratorDialecticalState(ctx: RoundContext): void {
  const { engine, modResult, modEntry } = ctx;
  const { selectionResult } = modResult;
  const dialecticalDiag = selectionResult.dialectical_diagnostic;
  if (dialecticalDiag) {
    const modTrace = (modEntry.metadata as Record<string, unknown>)?.moderator_trace as Record<string, unknown> | undefined;
    if (modTrace) modTrace.dialectical_diagnostic = dialecticalDiag;
  }
  recordMissingSuppression(ctx);
}

async function selectRoundModerator(ctx: RoundContext): Promise<void> {
  const { engine, round, phase } = ctx;
  const sourceDocSummary = engine.session.document_analysis?.claims_summary
    ?? (engine.session.source_content ? engine.session.source_content.slice(0, SOURCE_DOC_SUMMARY_CHAR_LIMIT) : undefined);
  const moderatorModel = resolveStageModel(engine, 'moderator');
  ctx.modResult = await runModeratorSelection(
    buildSelectionInput(engine, round, phase, moderatorModel, sourceDocSummary),
    buildSelectionCallbacks(engine, moderatorModel),
  );
  engine._moderatorState = ctx.modResult.modState;
  recordModeratorDeliberation(ctx);
  recordModeratorDialecticalState(ctx);
}

function buildConcessionState(ctx: RoundContext): { hint: string; candidateIds: string[] } {
  const { engine, modResult } = ctx;
  const responder = modResult.responder;
  const concessionAN = engine.session.argument_network;
  const priorConceded = engine.session.commitments?.[responder]?.conceded ?? [];
  const hint = concessionAN ? formatConcessionCandidatesHint(concessionAN.nodes, concessionAN.edges, responder, priorConceded) : '';
  const candidateIds = hint ? concessionAN!.nodes
    .filter(n => effectiveCamp(n) !== responder)
    .filter(n => (n.computed_strength ?? n.base_strength ?? 0) >= CONCESSION_CANDIDATE_MIN_QBAF_STRENGTH)
    .filter(n => !concessionAN!.edges.some(e => e.type === 'attacks' && e.source && concessionAN!.nodes.find(x => x.id === e.source)?.speaker === responder && e.target === n.id))
    .filter(n => !priorConceded.includes(n.id) && !priorConceded.includes(n.text))
    .sort((a, b) => (b.computed_strength ?? 0) - (a.computed_strength ?? 0)).slice(0, 2).map(n => n.id) : [];
  return { hint, candidateIds };
}

function buildMoveHistory(ctx: RoundContext): { priorMoves: string[]; turnsSinceLastConcession: number } {
  const responder = ctx.modResult.responder;
  const debaterTurns = ctx.engine.session.transcript.filter(e => e.speaker === responder && (e.type === 'opening' || e.type === 'statement'));
  const priorMoves = debaterTurns.filter(e => e.metadata)
    .flatMap(e => ((e.metadata as Record<string, unknown>)?.move_types as (string | import('../../helpers.js').MoveAnnotation)[]) ?? [])
    .map(m => getMoveName(m)).slice(-PRIOR_MOVES_DIVERSITY_WINDOW);
  let turnsSinceLastConcession = debaterTurns.length;
  for (let i = debaterTurns.length - 1; i >= 0; i--) {
    const moves = ((debaterTurns[i].metadata as Record<string, unknown>)?.move_types as (string | import('../../helpers.js').MoveAnnotation)[]) ?? [];
    if (moves.some(m => getMoveName(m).includes('CONCEDE'))) {
      turnsSinceLastConcession = debaterTurns.length - 1 - i;
      break;
    }
  }
  return { priorMoves, turnsSinceLastConcession };
}

function buildCrossPovNodeIds(ctx: RoundContext, priorRefsEarly: string[], pov: string): string[] | undefined {
  const { engine, round } = ctx;
  if (round < CROSS_POV_CITATION_ACTIVATION_ROUND) return undefined;
  const taxMap = engine.taxonomy as unknown as Record<string, { nodes?: { id: string }[] } | undefined>;
  return Object.entries(taxMap).filter(([key]) => key !== pov && key !== 'policyRegistry')
    .flatMap(([, file]) => file?.nodes?.map(n => n.id) ?? [])
    .filter(id => !priorRefsEarly.includes(id)).sort(() => Math.random() - 0.5).slice(0, CROSS_POV_NODE_DIVERSITY_LIMIT);
}

function isInsularityEligible(ctx: RoundContext, allSpeakerRefs: string[]): boolean {
  const { engine, modResult } = ctx;
  const responder = modResult.responder;
  const pov = ctx.info.pov;
  const insRate = computeCampInsularityRate(allSpeakerRefs, pov);
  const campSpecificCount = allSpeakerRefs.filter(id => {
    const p = nodePovFromId(id);
    return p && p !== 'situations' && p !== 'conflicts';
  }).length;
  if (insRate == null || !isInsularityCritical(insRate, campSpecificCount)) return false;
  const speakerInterventions = engine._insularityInterventions.filter(i => i.speaker === responder);
  const lastRoundForSpeaker = speakerInterventions.length > 0 ? Math.max(...speakerInterventions.map(i => i.round)) : -Infinity;
  return ctx.round - lastRoundForSpeaker >= INSULARITY_INTERVENTION_COOLDOWN_ROUNDS && speakerInterventions.length < INSULARITY_INTERVENTION_PER_SPEAKER_CAP;
}

function injectCrossCamp(ctx: RoundContext, allSpeakerRefs: string[]): string {
  const { engine, modResult, round } = ctx;
  const allCampNodes = Object.entries(engine.taxonomy as unknown as Record<string, { nodes?: { id: string; label: string; description?: string }[] } | undefined>)
    .filter(([key]) => key !== ctx.info.pov && key !== 'policyRegistry' && key !== 'situations' && key !== 'embeddings' && key !== 'lineageCategories')
    .flatMap(([, file]) => file?.nodes ?? []);
  const injection = selectCrossCampNode(ctx.info.pov, allSpeakerRefs, allCampNodes, engine._lastRelevanceScores ?? undefined);
  if (!injection) return '';
  engine._insularityInterventions.push({ speaker: modResult.responder, round, injected_node_id: injection.node_id, target_camp: injection.target_camp });
  ctx.availablePovNodeIds.push(injection.node_id);
  getGlobalRecorder()?.record({
    type: 'turn.insularity_intervention', component: 'debate-engine', level: 'info', debate_id: engine.session?.id,
    message: `Insularity intervention: injected ${injection.node_id} (${injection.target_camp}) for ${modResult.responder}`,
    data: { speaker: modResult.responder, round, ...injection },
  });
  return `\n\n=== CROSS-CAMP PERSPECTIVE ===\nThe following perspective from the ${injection.target_camp} camp may offer a productive contrast to your current line of reasoning. Consider engaging with it:\n- [${injection.node_id}] ${injection.node_label}`;
}

function applyInsularity(ctx: RoundContext): string {
  const { engine, modResult } = ctx;
  if (!engine.config.enableInsularityIntervention) return '';
  const allSpeakerRefs = engine.session.transcript.filter(e => e.speaker === modResult.responder && e.type !== 'opening')
    .flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id));
  return isInsularityEligible(ctx, allSpeakerRefs) ? injectCrossCamp(ctx, allSpeakerRefs) : '';
}

function getPriorFlaggedHints(ctx: RoundContext): string[] | undefined {
  const { engine, modResult } = ctx;
  if (!engine.session.turn_validations) return undefined;
  const priorSpeakerEntries = engine.session.transcript.filter(e => e.speaker === modResult.responder && e.type !== 'opening');
  const lastEntry = priorSpeakerEntries[priorSpeakerEntries.length - 1];
  if (!lastEntry) return undefined;
  const trail = engine.session.turn_validations[lastEntry.id];
  return trail?.final?.outcome === 'accept_with_flag' && trail.final.repairHints?.length ? trail.final.repairHints : undefined;
}

function getLastOpponentStatement(ctx: RoundContext): string | undefined {
  const { engine, modResult } = ctx;
  const entry = engine.session.transcript.filter(e => e.speaker !== modResult.responder && e.speaker !== 'system' && e.speaker !== 'user' && e.type !== 'opening').slice(-1)[0];
  return entry ? (typeof entry.content === 'string' ? entry.content : JSON.stringify(entry.content)) : undefined;
}

function buildStrategicHints(ctx: RoundContext) {
  const { engine, modResult, round } = ctx;
  const an = engine.session.argument_network;
  const result = an && engine.session.commitments
    ? computeStrategicHints(modResult.responder, an.nodes, an.edges, engine.session.commitments, round) : undefined;
  if (result && result.dropped > 0) console.log(`[strategic-hints] Dropped ${result.dropped} hint(s) due to char budget`);
  return result?.hints;
}

function getPriorIgnoredDocIds(ctx: RoundContext): string[] | undefined {
  const { engine, modResult } = ctx;
  const prior = engine.session.transcript.filter(e => e.speaker === modResult.responder && e.type === 'statement').slice(-1)[0];
  return (prior?.metadata as Record<string, unknown> | undefined)?.ignored_evidence_doc_ids as string[] | undefined;
}

function prepareRoundContext(ctx: RoundContext): void {
  const { engine, modResult } = ctx;
  const responder = modResult.responder;
  ctx.info = engine.getSoulForSpeaker(responder);
  engine.progress('debate', responder, `${ctx.info.label} responding (round ${ctx.round})`);
  const priorRefsEarly = engine.session.transcript.filter(e => e.speaker === responder && e.type !== 'opening').slice(-2)
    .flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id));
  ctx.priorRefsEarly = priorRefsEarly;
  ctx.taxonomyContext = '';
  ctx.commitmentContext = getCommitmentContext(engine, responder);
  ctx.establishedPoints = getEstablishedPointsContext(engine, responder);
  const edge = formatDebaterEdgeContext(engine, ctx.info.pov);
  ctx.debaterEdgeContext = edge.text;
  ctx.responderEdgesUsed = edge.edges_used;
  const concession = buildConcessionState(ctx);
  ctx.concessionHint = concession.hint;
  ctx.concessionCandidateIds = concession.candidateIds;
  ctx.updatedTranscript = formatRecentTranscript(engine.session.transcript, RECENT_TRANSCRIPT_WINDOW_TURNS, engine.session.context_summaries);
  const moves = buildMoveHistory(ctx);
  ctx.priorMoves = moves.priorMoves;
  ctx.turnsSinceLastConcession = moves.turnsSinceLastConcession;
  const taxMap = engine.taxonomy as unknown as Record<string, { nodes?: { id: string }[] } | undefined>;
  ctx.availablePovNodeIds = [
    ...(taxMap[ctx.info.pov]?.nodes?.map(n => n.id) ?? []),
    ...(taxMap.situations?.nodes?.map(n => n.id) ?? []),
  ];
  ctx.crossPovNodeIds = buildCrossPovNodeIds(ctx, priorRefsEarly, ctx.info.pov);
  ctx.insularityInjection = applyInsularity(ctx);
  ctx.priorFlaggedHints = getPriorFlaggedHints(ctx);
  ctx.lastOpponentStatement = getLastOpponentStatement(ctx);
  ctx.strategicHints = buildStrategicHints(ctx);
  ctx.priorIgnoredDocIds = getPriorIgnoredDocIds(ctx);
}

function buildAdaptivePhaseInput(ctx: RoundContext): Record<string, unknown> {
  const { engine, round } = ctx;
  if (!engine._phaseState || !engine._adaptiveConfig) return {};
  const w = loadProvisionalWeights();
  const coldStart = engine._phaseState.rounds_in_phase < (
    engine._phaseState.current_phase === 'confrontation' ? w.phase_bounds.min_confrontation_rounds
    : engine._phaseState.current_phase === 'argumentation' ? w.phase_bounds.min_argumentation_rounds
    : w.phase_bounds.min_concluding_rounds
  );
  const satScore = engine._signalRegistry ? computeSaturationScore(engine._signalRegistry, buildSignalContext(engine, round), coldStart) : 0;
  const convScore = engine._signalRegistry ? computeConvergenceScore(buildSignalContext(engine, round), coldStart) : 0;
  const pc = buildPhaseContext(engine._phaseState, engine._adaptiveConfig, satScore, convScore);
  return { phaseContext: { rationale: pc.rationale, phase_progress: pc.phase_progress, approaching_transition: pc.approaching_transition } };
}

function buildPendingIntervention(ctx: RoundContext): Record<string, unknown> {
  const active = ctx.modResult.intervention;
  if (!active) return {};
  return {
    pendingIntervention: {
      move: active.move, family: active.family, targetDebater: active.target_debater,
      responseField: MOVE_RESPONSE_CONFIG[active.move as InterventionMove]?.field ?? undefined,
      responseSchema: MOVE_RESPONSE_CONFIG[active.move as InterventionMove]?.schema ?? undefined,
      directResponsePattern: DIRECT_RESPONSE_PATTERNS[active.move as InterventionMove] ?? undefined,
      isTargeted: active.target_debater === ctx.modResult.responder,
    },
  };
}

function buildScopeAndSourceContext(ctx: RoundContext): Record<string, unknown> {
  const { engine } = ctx;
  return {
    useBackgroundPrompt: engine.config.useBackgroundPrompt,
    topicScope: engine.session.topic.scope ?? undefined,
    topicStructure: engine.session.topic_structure ?? undefined,
    salienceBeacon: engine.config.salienceBeacon ?? false,
    sourceContent: engine.session.document_analysis ? undefined : engine.config.sourceContent,
    documentAnalysis: engine.session.document_analysis,
    audience: engine.config.audience,
  };
}

function buildPromptContexts(ctx: RoundContext): Record<string, unknown> {
  const { engine, modResult, info } = ctx;
  const active = modResult.intervention;
  const turnVocabContext = engine.config.vocabulary ? '\n' + formatVocabularyContext({ pov: info.pov, ...engine.config.vocabulary }) : '';
  const interventionInjection = active ? buildInterventionBriefInjection(active) : '';
  const vocabTerms = extractSpeakerVocabulary(engine.session.transcript, modResult.responder);
  return {
    taxonomyContext: ctx.taxonomyContext + turnVocabContext + interventionInjection + ctx.insularityInjection,
    priorCruxContext: engine._priorCruxContext || undefined,
    currentCruxContext: engine.session.crux_tracker?.length ? formatCruxResolutionContext(engine.session.crux_tracker) : undefined,
    explorationPriming: engine._explorationPriming || undefined,
    ...buildScopeAndSourceContext(ctx),
    vocabularyExclusion: formatVocabularyExclusion(vocabTerms),
  };
}

function buildModelAndEvidenceConfig(ctx: RoundContext): Record<string, unknown> {
  const { engine, modResult } = ctx;
  return {
    model: resolveModelForSpeaker(engine, modResult.responder),
    briefModel: engine.config.stageModels?.brief,
    planModel: engine.config.stageModels?.plan,
    draftModel: engine.config.stageModels?.draft,
    citeModel: engine.config.stageModels?.cite,
    ...buildPendingIntervention(ctx),
    lastOpponentStatement: ctx.lastOpponentStatement,
    strategicHints: ctx.strategicHints?.length ? ctx.strategicHints : undefined,
    sourceEvidenceIndex: engine.sourceEvidenceIndex,
    docTitles: engine.docTitles as unknown as import('../../evidenceFromSummaries.js').DocTitleMap | undefined,
    ignoredEvidenceDocIds: ctx.priorIgnoredDocIds,
    suppressedHints: engine.getSuppressedHints(),
    ...(engine.config.temperature != null ? {
      stageTemperatures: {
        brief_temperature: engine.config.temperature, plan_temperature: engine.config.temperature,
        draft_temperature: engine.config.temperature, cite_temperature: engine.config.temperature,
      },
    } : {}),
    ...buildAdaptivePhaseInput(ctx),
  };
}

function buildPipelineInput(ctx: RoundContext): TurnPipelineInput {
  const { engine, modResult, phase, info } = ctx;
  return {
    label: info.label, pov: info.pov, soul: info, personality: info.personality,
    opponentSouls: Object.fromEntries(engine.config.activePovers.filter(id => id !== modResult.responder && (id as string) !== 'user')
      .map(id => [id, engine.getSoulForSpeaker(id)])),
    topic: engine.session.topic.final, background: engine.session.topic.background || undefined,
    commitmentContext: ctx.commitmentContext, establishedPoints: ctx.establishedPoints,
    edgeContext: ctx.debaterEdgeContext, concessionHint: ctx.concessionHint, recentTranscript: ctx.updatedTranscript,
    focusPoint: modResult.focusPoint, addressing: modResult.addressing, phase,
    priorMoves: ctx.priorMoves, turnsSinceLastConcession: ctx.turnsSinceLastConcession,
    priorRefs: ctx.priorRefsEarly, availablePovNodeIds: ctx.availablePovNodeIds,
    availablePolicyIds: [...engine.getPolicyIds()], crossPovNodeIds: ctx.crossPovNodeIds,
    priorFlaggedHints: ctx.priorFlaggedHints,
    ...buildPromptContexts(ctx),
    ...buildModelAndEvidenceConfig(ctx),
    taxonomyContext: ctx.taxonomyContext + (engine.config.vocabulary ? '\n' + formatVocabularyContext({ pov: info.pov, ...engine.config.vocabulary }) : '') + (modResult.intervention ? buildInterventionBriefInjection(modResult.intervention) : '') + ctx.insularityInjection,
    model: resolveModelForSpeaker(engine, modResult.responder),
  };
}

function injectTalmudicCard(ctx: RoundContext): void {
  const { engine, modResult, pipelineInput, info } = ctx;
  const dialecticalDiag = modResult.selectionResult.dialectical_diagnostic;
  if (!dialecticalDiag || !engine._talmudicCorpus) return;
  const usedCardIds = new Set<string>((engine.session.dialectical_diagnostics ?? [])
    .map(d => d.reference_selection?.selected_card?.id).filter((id): id is string => !!id));
  ctx.talmudicSelection = retrieveTalmudicReference({
    corpus: engine._talmudicCorpus, resolution: engine.session.topic.final, diagnostic: dialecticalDiag,
    recentScheme: modResult.diagnostics.recentScheme ?? null, usedCardIds, minScore: engine.config.talmudicReferences?.minScore,
  });
  if (!ctx.talmudicSelection.selected_card) return;
  const directive = formatTalmudicSourceDirective(ctx.talmudicSelection, info.label);
  const cardEntry = engine.addEntry({ type: 'system', speaker: 'system', content: directive, taxonomy_refs: [] });
  ctx.talmudicCardEntryId = cardEntry.id;
  pipelineInput.talmudicReferenceDirective = directive;
  pipelineInput.talmudicReferenceCardId = ctx.talmudicSelection.selected_card.id;
}

function makeEnvelopeGenerate(engine: DebateEngineInternals) {
  return engine.adapter.generate
    ? async (request: import('../../cacheTypes.js').GenerateRequest, label: string) => {
        await engine.throttle();
        engine.progress('generating', undefined, label);
        const start = Date.now();
        try {
          const resp = await engine.adapter.generate!(request);
          engine.lastApiCallTime = Date.now();
          engine.apiCallCount++;
          engine.totalResponseTimeMs += Date.now() - start;
          clearRateLimitBackoff(engine);
          return resp;
        } catch (err) {
          engine.lastApiCallTime = Date.now();
          if (isRateLimitError(err)) recordRateLimit(engine);
          throw err;
        }
      }
    : undefined;
}

function buildRetryInput(ctx: RoundContext, vConfig: ReturnType<typeof resolveTurnValidationConfig>): TurnRetryInput {
  const { engine, modResult, round } = ctx;
  return {
    pipelineInput: ctx.pipelineInput, validationConfig: engine.config.turnValidation,
    model: resolveModelForSpeaker(engine, modResult.responder), speaker: modResult.responder, round,
    priorTurns: engine.session.transcript.filter(e => e.speaker === modResult.responder && e.type !== 'opening').slice(-2),
    recentTurns: engine.session.transcript.filter(e => e.speaker !== 'system' && e.speaker !== 'user').slice(-2),
    knownNodeIds: engine.getKnownNodeIds(), policyIds: engine.getPolicyIds(), audience: engine.config.audience,
    pendingIntervention: modResult.intervention,
  };
}

async function executeRoundTurn(ctx: RoundContext): Promise<void> {
  const { engine, modResult, phase } = ctx;
  const knownIds = engine.getKnownNodeIds();
  const vConfig = resolveTurnValidationConfig(engine.config.turnValidation);
  const boundStageGenerate = engine.stageGenerate.bind(engine);
  ctx.pipelineInput.preCheckModel = vConfig.preCheckModel;
  ctx.pipelineInput.skipPreCheck = vConfig.skipPreCheck;
  const preCheckGenerate = !vConfig.skipPreCheck ? boundStageGenerate : undefined;
  const retryCallbacks: TurnRetryCallbacks = {
    runPipeline: (input) => runTurnPipeline(input, boundStageGenerate,
      (_stage, label) => engine.progress('generating', modResult.responder, label), makeEnvelopeGenerate(engine), preCheckGenerate),
    assembleResult: (result) => assemblePipelineResult(result, knownIds),
    callJudge: (p, l) => engine.generateWithModel(p, l, vConfig.judgeModel, JUDGE_TIMEOUT_MS),
    callJudgeFallback: engine.config.model !== vConfig.judgeModel
      ? (p, l) => engine.generateWithModel(p, l, engine.config.model, JUDGE_TIMEOUT_MS) : undefined,
  };
  engine.checkAborted();
  getGlobalRecorder()?.setEventContext({
    debate_id: engine.session.id, run_id: engine.session.run_id, speaker: modResult.responder,
    phase, round: ctx.round, turn_index: engine.session.transcript.length,
  });
  ctx.turnResult = await engine.executeWithModelFailover(modResult.responder, async (model) => {
    ctx.pipelineInput.model = model;
    const retryInput = buildRetryInput(ctx, vConfig);
    retryInput.model = model;
    return executeTurnWithRetry(retryInput, retryCallbacks);
  });
  enrichTaxonomyRefs(engine, ctx.turnResult.taxonomyRefs);
}

function makeOvergenDraftFn(ctx: RoundContext, prompt: string, model: string, temperature: number) {
  const { engine, modResult } = ctx;
  return async () => {
    const raw = await engine.stageGenerate(prompt, model, { temperature }, `${modResult.responder} overgen-draft`);
    const parsed = parseJsonRobust(raw) as Record<string, unknown>;
    return {
      statement: (parsed.statement as string) ?? '', turn_symbols: Array.isArray(parsed.turn_symbols) ? parsed.turn_symbols : [],
      claim_sketches: Array.isArray(parsed.claim_sketches) ? parsed.claim_sketches : [],
      key_assumptions: Array.isArray(parsed.key_assumptions) ? parsed.key_assumptions : [],
      disagreement_type: (parsed.disagreement_type as string) ?? '',
    } as DraftWorkProduct;
  };
}

function recordOvergenOutcome(ctx: RoundContext, result: any): void {
  const { engine, modResult } = ctx;
  ctx.overgenDiagnostics = result.diagnostics;
  if (result.coherence_gate_miss) engine._overgenCoherenceGateMiss = true;
  ctx.turnResult.statement = result.draft.statement;
  getGlobalRecorder()?.record({
    type: 'system.info', component: 'overgen-pipeline', level: 'info', speaker: modResult.responder, debate_id: engine.session?.id,
    message: `Over-gen pipeline complete: ${result.diagnostics.claims_pooled} pooled → ${result.diagnostics.claims_after_dedup} deduped → ${result.diagnostics.claims_selected} selected`,
    data: result.diagnostics as unknown as Record<string, unknown>,
  });
}

function handleOvergenFailure(ctx: RoundContext, err: unknown): void {
  const { engine, modResult } = ctx;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'overgen-pipeline', level: 'warn', debate_id: engine.session?.id, speaker: modResult.responder,
    message: 'Over-gen pipeline failed — using original draft',
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
}

function buildOvergenOptions(ctx: RoundContext, poverInfo: any) {
  const { engine, modResult } = ctx;
  return {
    speaker: modResult.responder, existingNodes: engine.session.argument_network?.nodes ?? [],
    existingEdges: engine.session.argument_network?.edges ?? [], cruxes: engine.session.crux_tracker,
    label: poverInfo.label, pov: poverInfo.pov, topic: engine.session.topic.final,
    recentTranscript: formatRecentTranscript(engine.session.transcript, OVERGEN_TRANSCRIPT_WINDOW_TURNS, engine.session.context_summaries),
    audience: engine.config.audience,
    currentCruxContext: engine.session.crux_tracker?.length
      ? engine.session.crux_tracker.map(c => `- ${c.description} [${c.state}]`).join('\n') : undefined,
    topicScope: engine.session.topic.scope,
  };
}

async function callOvergenPipeline(ctx: RoundContext): Promise<void> {
  const { engine, modResult } = ctx;
  const draftPromptText = ctx.pipelineResult.stage_diagnostics.find((s: any) => s.stage === 'draft')?.prompt;
  if (!draftPromptText) return;
  const draftModel = engine.config.stageModels?.draft ?? resolveModelForSpeaker(engine, modResult.responder);
  const draftTemp = engine.config.temperature ?? DEFAULT_TEMPERATURE;
  const poverInfo = engine.getSoulForSpeaker(modResult.responder);
  const result = await runOvergenPipeline(
    makeOvergenDraftFn(ctx, draftPromptText, draftModel, draftTemp),
    async (prompt: string) => engine.stageGenerate(prompt, draftModel, { temperature: draftTemp }, `${modResult.responder} overgen-rewrite`),
    engine.config.embedFn!,
    buildOvergenOptions(ctx, poverInfo),
  );
  recordOvergenOutcome(ctx, result);
}

async function applyOvergen(ctx: RoundContext): Promise<void> {
  const { engine } = ctx;
  if (!engine.config.experiment_overgen_select_rewrite || !engine.config.embedFn) return;
  try {
    await callOvergenPipeline(ctx);
  } catch (err) {
    handleOvergenFailure(ctx, err);
  }
}

function collectCaveats(ctx: RoundContext): string[] {
  const caveats = [...(ctx.turnResult.validation.repairHints ?? [])];
  const evidenceDiag = ctx.pipelineResult.stage_diagnostics.find((s: any) => s.stage === 'evidence');
  const ungroundedClaims = (evidenceDiag?.work_product as Record<string, unknown>)?.ungrounded_claims as Array<{ claim: string; reason: string }> | undefined;
  if (ungroundedClaims?.length) for (const uc of ungroundedClaims) caveats.push(`[Ungrounded] ${uc.claim}`);
  return caveats;
}

async function checkScopeDrift(ctx: RoundContext, caveats: string[]): Promise<void> {
  const { engine, modResult, turnResult } = ctx;
  const adapter = engine.adapter as ExtendedAIAdapter;
  if (!adapter.computeQueryEmbedding || !turnResult.statement) return;
  try {
    const { vector: draftVec } = await adapter.computeQueryEmbedding(turnResult.statement.slice(0, 500));
    if (!draftVec?.length) return;
    const refIds = turnResult.taxonomyRefs.map((r: any) => r.node_id);
    const refsWithExclusionVector = refIds.filter((id: string) => (engine.taxonomy.embeddings[id] as { exclusion_vector?: number[] })?.exclusion_vector).length;
    const warnings = checkDraftScopeBoundary(draftVec, refIds, engine.taxonomy.embeddings, modResult.responder, turnResult.statement);
    ctx.scopeDriftCheck = { checked: true, refs_checked: refIds.length, refs_with_exclusion_vector: refsWithExclusionVector, warnings, threshold: SCOPE_BOUNDARY_THRESHOLD };
    if (warnings.length === 0) return;
    ctx.scopeDriftWarnings = warnings;
    for (const w of warnings) caveats.push(`[Scope drift] Draft may overlap excluded scope of ${w.node_id} (similarity=${w.similarity.toFixed(2)})`);
    getGlobalRecorder()?.record({
      type: 'turn.scope_drift', component: 'debate-engine', level: 'warn', speaker: modResult.responder, debate_id: engine.session?.id,
      message: `${warnings.length} scope drift warning(s)`, data: { warnings },
    });
  } catch { /* scope check is advisory — never block turn commit */ }
}

function buildStatementMetadata(ctx: RoundContext): Record<string, unknown> {
  const { modResult, turnResult, pipelineResult, phase, round } = ctx;
  const { meta, validation, attempts } = turnResult;
  return {
    cross_respond: true, round, focus_point: modResult.focusPoint, addressing_label: modResult.addressing,
    move_types: meta.move_types, disagreement_type: meta.disagreement_type, my_claims: meta.my_claims,
    key_assumptions: meta.key_assumptions?.length ? meta.key_assumptions : undefined,
    turn_symbols: meta.turn_symbols, injection_manifest: ctx.engine._lastInjectionManifest ?? undefined,
    debate_phase: phase, position_update: meta.position_update,
    turn_validation_outcome: validation.outcome, turn_validation_score: validation.process_reward,
    turn_validation_attempts: attempts.length, turn_validation_flagged: validation.outcome === 'accept_with_flag' ? true : undefined,
    concession_candidates_offered: ctx.concessionCandidateIds.length > 0 ? ctx.concessionCandidateIds : undefined,
    concession_considered: (meta as Record<string, unknown>)?.concession_considered as string | undefined,
    anticipated_responses: pipelineResult.plan.anticipated_responses?.length ? pipelineResult.plan.anticipated_responses : undefined,
    ignored_evidence_doc_ids: pipelineResult.ignoredEvidenceDocIds,
  };
}

async function addStatementEntry(ctx: RoundContext): Promise<void> {
  const { engine, modResult, turnResult } = ctx;
  const caveats = collectCaveats(ctx);
  await checkScopeDrift(ctx, caveats);
  ctx.entry = engine.addEntry({
    type: 'statement', speaker: modResult.responder, content: turnResult.statement,
    taxonomy_refs: turnResult.taxonomyRefs, policy_refs: turnResult.meta.policy_refs,
    addressing: modResult.addressing as SpeakerId | 'all', caveats: caveats.length > 0 ? caveats : undefined,
    model: engine.config.speakerModels ? resolveModelForSpeaker(engine, modResult.responder) : undefined,
    provider_model: engine.adapter.lastProviderModel,
    metadata: buildStatementMetadata(ctx), degraded: ctx.pipelineResult.degraded_turn,
  });
}

function recordDialecticalState(ctx: RoundContext): void {
  const { engine, modResult, entry, pipelineResult, talmudicSelection } = ctx;
  const diag = modResult.selectionResult.dialectical_diagnostic;
  if (!diag) return;
  let referenceSelection: import('../../types.js').DialecticalDiagnosticRecord['reference_selection'];
  if (talmudicSelection?.selected_card) {
    const validatedResponse = validateTalmudicReferenceResponse(pipelineResult.draft.talmudic_reference_response, talmudicSelection, entry.content);
    (entry.metadata as Record<string, unknown>).talmudic_reference_response = validatedResponse;
    referenceSelection = {
      selected_card: talmudicSelection.selected_card, response: validatedResponse,
      moderator_entry_id: ctx.talmudicCardEntryId, responding_entry_id: entry.id,
    };
  } else if (talmudicSelection) {
    referenceSelection = { selected_card: undefined };
  }
  engine.session.dialectical_diagnostics ??= [];
  engine.session.dialectical_diagnostics.push({
    round: ctx.round, moderator_mode: engine.config.moderatorMode ?? 'talmudic', moderator_entry_id: ctx.modEntry.id,
    focused_crux: diag.focused_crux, disagreement_type: diag.disagreement_type,
    premise_under_examination: diag.premise_under_examination, distinction_or_analogy_tested: diag.distinction_or_analogy_tested,
    unresolved_outcome: diag.unresolved_outcome, reference_selection: referenceSelection,
  });
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d > 0 ? dot / d : 0;
}

function computeMaxFrameSimilarity(fv: number[], paraVecs: number[][]): number {
  let maxSim = 0;
  for (const pv of paraVecs) {
    if (pv.length !== fv.length) continue;
    maxSim = Math.max(maxSim, cosineSimilarity(fv, pv));
  }
  return maxSim;
}

function updateSpeakerFrameSeries(ctx: RoundContext, speakerKey: string, frameData: any, paraVecs: number[][]): void {
  const { engine, entry } = ctx;
  engine.session.frame_similarity_series![speakerKey] ??= frameData.frames.map((f: any) => ({ frame: f.frame, sims: {} as Record<string, number> }));
  const series = engine.session.frame_similarity_series![speakerKey];
  for (let fi = 0; fi < frameData.frames.length; fi++) {
    const fv = frameData.frames[fi].embedding;
    const anyCompared = paraVecs.some((pv: number[]) => pv.length === fv.length);
    if (series[fi] && anyCompared) series[fi].sims[entry.id] = computeMaxFrameSimilarity(fv, paraVecs);
  }
}

async function updateFrameSimilaritySeries(ctx: RoundContext): Promise<void> {
  const { engine, entry } = ctx;
  if (!engine.session.frame_embeddings || Object.keys(engine.session.frame_embeddings).length === 0) return;
  try {
    const paras = entry.content.split(/\n\n+/).filter((p: string) => p.trim().length > 0);
    const paraVecs = paras.length > 0 ? await embedTexts(engine.adapter, paras, engine.session.id) : [];
    engine.session.frame_similarity_series ??= {};
    for (const [speakerKey, frameData] of Object.entries(engine.session.frame_embeddings)) {
      updateSpeakerFrameSeries(ctx, speakerKey, frameData, paraVecs);
    }
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Frame similarity series update failed', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}

function buildTopicAlignmentDiagnostic(ctx: RoundContext) {
  const { engine, pipelineResult } = ctx;
  const result = pipelineResult.topicAlignmentResult;
  if (!result) return undefined;
  return {
    topic_aligned: result.topic_aligned, repaired: result.repaired || undefined,
    draft_attempt: (result as Record<string, unknown>).draft_attempt as number | undefined,
    scope_used: engine.session.topic.scope ?? null,
  };
}

function recordTurnArtifacts(ctx: RoundContext): void {
  const { engine, modResult, turnResult, pipelineResult, entry } = ctx;
  engine.session.turn_validations ||= {};
  engine.session.turn_validations[entry.id] = { attempts: turnResult.attempts, final: turnResult.validation };
  if (turnResult.validation.clarifies_taxonomy.length > 0) routeTurnValidatorHints(engine, turnResult.validation, entry.id);
  const draftDiag = pipelineResult.stage_diagnostics.find((s: any) => s.stage === 'draft');
  engine.recordDiagnostic(entry.id, {
    prompt: draftDiag?.prompt ?? '', raw_response: draftDiag?.raw_response ?? '',
    model: resolveModelForSpeaker(engine, modResult.responder), response_time_ms: pipelineResult.total_time_ms,
    taxonomy_context: ctx.taxonomyContext, commitment_context: ctx.commitmentContext,
    stage_diagnostics: pipelineResult.stage_diagnostics, edges_used: ctx.responderEdgesUsed,
    topic_alignment: buildTopicAlignmentDiagnostic(ctx), quality_gate: pipelineResult.qualityGateResult,
    scope_drift_warnings: ctx.scopeDriftWarnings, scope_drift_check: ctx.scopeDriftCheck, overgen: ctx.overgenDiagnostics,
  });
}

function getQualityAction(result: RoundContext['pipelineResult']['qualityGateResult']): DriftTelemetryEntry['quality_action'] {
  if (!result) return 'no_gate';
  if (!result.post_repair) return 'accepted';
  return result.repair_outcome === 'fixed' ? 'repair_fixed' : result.repair_outcome === 'partial' ? 'repair_partial' : 'repair_unchanged';
}

function sumStageTokens(stageDiags: any[]): { total: number | null } {
  let tokenSum = 0;
  let stagesWithUsage = 0;
  for (const d of stageDiags) {
    const inp = typeof d.input_tokens === 'number' ? d.input_tokens : 0;
    const out = typeof d.output_tokens === 'number' ? d.output_tokens : 0;
    if (typeof d.input_tokens === 'number' || typeof d.output_tokens === 'number') stagesWithUsage++;
    tokenSum += inp + out;
  }
  return { total: stagesWithUsage > 0 ? tokenSum : null };
}

function recordDriftTelemetry(ctx: RoundContext): void {
  const { engine, modResult, pipelineResult, round } = ctx;
  const lastConvSig = engine.session.convergence_signals?.slice(-1)[0];
  const entry: DriftTelemetryEntry = {
    round, speaker: modResult.responder, quality_action: getQualityAction(pipelineResult.qualityGateResult),
    topic_aligned: pipelineResult.topicAlignmentResult?.topic_aligned ?? null,
    alignment_repair_triggered: pipelineResult.topicAlignmentResult?.repaired ?? false,
    crux_engaged: lastConvSig?.crux_engagement_rate.used_this_turn ?? null,
    tokens_total: sumStageTokens(pipelineResult.stage_diagnostics).total,
    latency_ms_total: pipelineResult.total_time_ms, topical_state: null, topical_drift_score: null,
  };
  (engine.session.drift_telemetry ??= []).push(entry);
}

function trackMoveAndSituation(ctx: RoundContext): void {
  const { engine, turnResult } = ctx;
  const meta = turnResult.meta;
  if (meta.move_types) {
    for (const m of meta.move_types) {
      const name = getMoveName(m);
      engine.session.diagnostics!.overview.move_type_counts[name] = (engine.session.diagnostics!.overview.move_type_counts[name] ?? 0) + 1;
    }
  }
  if (meta.disagreement_type) {
    engine.session.diagnostics!.overview.disagreement_type_counts[meta.disagreement_type] =
      (engine.session.diagnostics!.overview.disagreement_type_counts[meta.disagreement_type] ?? 0) + 1;
  }
  engine.updateSituationCitations(turnResult.taxonomyRefs);
}

function isRevoiceConfirmed(ctx: RoundContext): boolean {
  const { modResult, turnResult } = ctx;
  const active = modResult.intervention;
  if (active?.move !== 'REVOICE' && active?.move !== 'CHECK') return false;
  const response = (turnResult.meta as Record<string, unknown>).revoice_response as { accurate?: boolean } | undefined;
  return response?.accurate === true && !!active.original_claim_text && !!active.text;
}

function linkRevoice(ctx: RoundContext): void {
  const { engine, modResult, turnResult, round, entry } = ctx;
  if (!isRevoiceConfirmed(ctx)) return;
  const active = modResult.intervention;
  const an = engine.session.argument_network!;
  const originalNodeId = an.nodes.find(n => n.text === active.original_claim_text)?.id;
  if (!originalNodeId) return;
  const revoiceNodeId = `revoice-${an.nodes.length}`;
  an.nodes.push({
    id: revoiceNodeId, text: active.text, speaker: 'system' as import('../../types.js').SpeakerId,
    source_entry_id: entry.id, taxonomy_refs: [], turn_number: round,
  });
  an.edges.push({ id: `${revoiceNodeId}-revoice-${originalNodeId}`, source: revoiceNodeId, target: originalNodeId, type: 'revoice_of', weight: 1.0 });
  getGlobalRecorder()?.record({ type: 'debate.moderate', component: 'revoice-linkage', level: 'info', message: `REVOICE confirmed: linked ${revoiceNodeId} → ${originalNodeId}` });
}

function evaluateLookaheadGate(ctx: RoundContext, newNodes: ArgumentNetworkNode[], anNodesBefore: number): void {
  const { engine, modResult, entry } = ctx;
  if (newNodes.length === 0) return;
  const start = Date.now();
  try {
    const anNow = engine.session.argument_network!;
    const gateResult = evaluateLookahead({
      speaker: modResult.responder,
      existingNodes: anNow.nodes.slice(0, anNodesBefore),
      existingEdges: anNow.edges.filter(e => !new Set(newNodes.map(n => n.id)).has(e.source) && !new Set(newNodes.map(n => n.id)).has(e.target)),
      tentativeClaims: newNodes.map(n => ({ text: n.text, base_strength: n.base_strength ?? 0.5 })),
      tentativeEdges: anNow.edges.filter(e => {
        const ids = new Set(newNodes.map(n => n.id));
        return ids.has(e.source) || ids.has(e.target);
      }),
      cruxes: engine.session.crux_tracker,
    });
    const diag: LookaheadDiagnostics = { stage: 'lookahead', first_attempt: gateResult, regen_triggered: false, final_pass: gateResult.pass, elapsed_ms: Date.now() - start };
    engine.recordDiagnostic(entry.id, { lookahead: diag });
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Lookahead gate failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    engine.warn('Lookahead gate', err, 'Lookahead evaluation skipped — does not affect debate flow');
  }
}

function schedulePostExtraction(ctx: RoundContext, newNodes: ArgumentNetworkNode[]): void {
  const { engine, modResult, turnResult, round, entry } = ctx;
  if (newNodes.length > 0) {
    engine._claimPipeline.validateSteelmans(newNodes, modResult.responder).catch(err => engine.warn('Steelman validation', String(err), 'Steelman check skipped'));
    engine._pendingClaimVerifications.push(engine._claimPipeline.verifyPreciseClaims(newNodes).catch(err => { engine.warn('Precise claims', String(err), 'Precision check skipped'); }));
  }
  engine._claimPipeline.trackPositionDrift(modResult.responder, turnResult.statement, round).catch(err => engine.warn('Position drift', String(err), 'Drift tracking skipped'));
  engine._claimPipeline.trackPerClaimDrift(modResult.responder, round).catch(err => engine.warn('Per-claim drift', String(err), 'Per-claim drift tracking skipped'));
  engine.summarizeEntry(entry).catch(err => engine.warn('Summarization', String(err), 'Entry summarization skipped'));
}

function finalizeRound(ctx: RoundContext): void {
  const { engine, modResult, round, phase } = ctx;
  const active = modResult.intervention;
  if (engine.session.crux_tracker && engine.session.crux_tracker.length > 0) {
    updateCruxEngagement(engine._moderatorState!, engine.session.crux_tracker as unknown as ReadonlyArray<{ id: string; speakers_involved: SpeakerId[]; attacking_claim_ids: string[] }>, engine.config.activePovers, engine.session.argument_network!.nodes);
  }
  const validationResult = active
    ? { proceed: true, validated_move: active.move, validated_family: active.family, validated_target: active.target_debater } as import('../../types.js').EngineValidationResult
    : { proceed: false, validated_move: 'PIN' as InterventionMove, validated_family: 'elicitation' as import('../../types.js').InterventionFamily, validated_target: modResult.responder } as import('../../types.js').EngineValidationResult;
  updateModeratorState(engine._moderatorState!, active, validationResult, round, phase);
  engine.session.moderator_state = engine._moderatorState!;
  pruneSessionData(engine.session);
  pruneModeratorState(engine._moderatorState!);
}

async function extractRoundClaims(ctx: RoundContext): Promise<void> {
  const { engine, modResult, turnResult, entry, round } = ctx;
  engine.checkAborted();
  const anNodesBefore = engine.session.argument_network!.nodes.length;
  await engine._claimPipeline.extractClaims(turnResult.statement, modResult.responder, entry.id, turnResult.taxonomyRefs.map((r: any) => r.node_id), turnResult.meta.my_claims);
  const newNodes = engine.session.argument_network!.nodes.slice(anNodesBefore);
  linkRevoice(ctx);
  evaluateLookaheadGate(ctx, newNodes, anNodesBefore);
  schedulePostExtraction(ctx, newNodes);
}

export async function runCrossRespondRound(engine: DebateEngineInternals, round: number, phase: DebatePhase = 'argumentation'): Promise<void> {
  const ctx: RoundContext = { engine, round, phase };
  engine.checkAborted();
  await selectRoundModerator(ctx);
  prepareRoundContext(ctx);
  ctx.taxonomyContext = await getRelevantTaxonomyContext(engine, ctx.info.pov, ctx.priorRefsEarly);
  ctx.pipelineInput = buildPipelineInput(ctx);
  injectTalmudicCard(ctx);
  await executeRoundTurn(ctx);
  ctx.pipelineResult = ctx.turnResult.pipelineResult;
  await applyOvergen(ctx);
  engine.updateHintStreaks(modResultResponder(ctx), ctx.turnResult.validation.repairHints ?? []);
  await addStatementEntry(ctx);
  recordDialecticalState(ctx);
  await updateFrameSimilaritySeries(ctx);
  await updateNarrativeSimilarity(engine, ctx.entry);
  accumulateContextManifest(engine, round, modResultResponder(ctx), ctx.info.pov, ctx.turnResult.taxonomyRefs.map((r: any) => r.node_id));
  recordTurnArtifacts(ctx);
  recordDriftTelemetry(ctx);
  trackMoveAndSituation(ctx);
  await extractRoundClaims(ctx);
  finalizeRound(ctx);
}

function modResultResponder(ctx: RoundContext): SpeakerId {
  return ctx.modResult.responder;
}
