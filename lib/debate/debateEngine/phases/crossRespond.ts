// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateEngineInternals } from '../internals.js';
import { type SpeakerId, type DebatePhase, getDebatePhase } from '../../types.js';
import { loadProvisionalWeights, evaluatePhaseTransition, applyTransition, advanceRound, buildPhaseContext, buildSignalTelemetry, computeSaturationScore, computeConvergenceScore } from '../../phaseTransitions.js';
import { updateConfidenceState } from '../../signalConfidence.js';
import { pruneArgumentNetwork, needsGc } from '../../networkGc.js';
import { computeDebateHealthScore } from '../../moderator.js';
import { pruneSessionData, pruneModeratorState } from '../../sessionPruning.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { embedTexts } from '../embedTexts.js';
import { _rescoreSituations, buildSignalContext, recordSignalHistory, updatePeakTracker, accumulateContextManifest } from '../adaptiveStaging.js';
import { enrichTaxonomyRefs, routeTurnValidatorHints } from '../taxonomyContext.js';
import { MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH } from '../../debateConfig.js';
import { injectPerturbation } from '../perturbation.js';
import { shouldTriggerDiversityRound, runDiversityRound, maybeRunDifferenceCheck } from './diversityInjection.js';
import { runProbingQuestions } from './probingQuestions.js';
import { updateNarrativeSimilarity } from './narrativeVoicing.js';
import { relevantNodeCount } from '../../campSummaries.js';
import { runModeratorStep } from './crossRespondModerator.js';
import { buildTurnInput } from './crossRespondInput.js';
import { offerTalmudicCard, overgenStatement, takeTurn } from './crossRespondTurn.js';
import { caveatsFor, checkScopeDrift, saveTurnEntry, sourceCardOutcome, recordDialecticalDiagnostic } from './crossRespondSave.js';
import { updateFrameSimilarity, recordTurnDiagnostic, recordDriftTelemetry, countMoves } from './crossRespondRecord.js';
import { linkConfirmedRevoice, recordLookahead, startClaimChecks, updateModeratorAfterTurn } from './crossRespondClaims.js';

export { evidenceConfigFields, otherCampNodes } from './crossRespondInput.js';

// ── Phase: Cross-respond round ─────────────────────────────

type PhaseState = NonNullable<DebateEngineInternals['_phaseState']>;
type AdaptiveConfig = NonNullable<DebateEngineInternals['_adaptiveConfig']>;
type AdaptiveDiagnostics = NonNullable<DebateEngineInternals['_adaptiveDiagnostics']>;
type Signals = NonNullable<DebateEngineInternals['_signalRegistry']>;
type SignalContext = ReturnType<typeof buildSignalContext>;
type TransitionResult = ReturnType<typeof evaluatePhaseTransition>;
type Weights = ReturnType<typeof loadProvisionalWeights>;

async function checkForGaps(engine: DebateEngineInternals, round: number, totalRounds: number): Promise<void> {
  const gapRound = engine.config.gapInjectionRound ?? Math.ceil(totalRounds / 2) + 1;
  if (gapRound > 0 && round === gapRound && engine._claimPipeline.gapInjectionCount === 0) {
    await engine._claimPipeline.runGapInjection(round, 'scheduled');
  } else if (gapRound > 0) {
    await engine._claimPipeline.runResponsiveGapCheck(round, gapRound);
  }
}

/** The mid-debate steps that both loops run after a round: gap injection, neutral evaluation, probing and compression. */
export async function runMidRoundSteps(engine: DebateEngineInternals, round: number, totalRounds: number, midpointRound: number, mayProbe: boolean): Promise<void> {
  await checkForGaps(engine, round, totalRounds);

  if (round === midpointRound && !engine._midpointEvalDone) {
    await engine._synthesisPipeline.runNeutralCheckpoint('midpoint');
    engine._midpointEvalDone = true;
  }

  if (engine.config.enableProbing && engine.config.probingInterval &&
      round % engine.config.probingInterval === 0 && mayProbe) {
    await runProbingQuestions(engine, round);
  }

  if (engine.session.transcript.length >= COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH) {
    await engine._synthesisPipeline.compressContext();
  }
}

export function recordRoundPeaks(engine: DebateEngineInternals, round: number): void {
  // Update peak trackers after claims extraction
  const thisRoundStatements = engine.session.transcript
    .filter(e => e.type === 'statement' && (e.metadata as Record<string, unknown>)?.round === round);
  const claimsThisRound = thisRoundStatements.reduce((sum, e) => {
    const meta = e.metadata as Record<string, unknown> | undefined;
    return sum + ((meta?.extracted_claims_accepted as number) ?? 0);
  }, 0);
  updatePeakTracker(engine, '_peak_claims_per_round', claimsThisRound);

  const lastConvSignal = (engine.session.convergence_signals ?? []).slice(-1)[0];
  if (lastConvSignal) {
    updatePeakTracker(engine, '_peak_engagement_ratio', lastConvSignal.dialectical_engagement.ratio);
  }

  // Record peak trackers into signal history so priorSignals.get() works
  for (const [key, val] of engine._peakTrackers) {
    recordSignalHistory(engine, key, round, val);
  }
}

function isColdStart(state: PhaseState, w: Weights): boolean {
  return state.rounds_in_phase < (
    state.current_phase === 'confrontation' ? w.phase_bounds.min_confrontation_rounds
    : state.current_phase === 'argumentation' ? w.phase_bounds.min_argumentation_rounds
    : w.phase_bounds.min_concluding_rounds
  );
}

function recordRoundScores(engine: DebateEngineInternals, round: number, state: PhaseState, signals: Signals, ctx: SignalContext, w: Weights): { satScore: number; convScore: number } {
  // Compute scores for telemetry
  const coldStart = isColdStart(state, w);
  const satScore = computeSaturationScore(signals, ctx, coldStart);
  const convScore = computeConvergenceScore(ctx, coldStart);

  // Record composite scores in signal history
  recordSignalHistory(engine, '_argumentative_saturation_score', round, satScore);
  recordSignalHistory(engine, '_convergence_score', round, convScore);

  // Record individual signal values
  for (const signal of signals) {
    if (!signal.enabled) continue;
    try {
      const val = Math.max(0, Math.min(1, signal.compute(ctx)));
      recordSignalHistory(engine, signal.id, round, val);
    } catch { /* telemetry — silent by design: individual signal computation is best-effort */ }
  }
  return { satScore, convScore };
}

function countStatements(engine: DebateEngineInternals): Record<string, number> {
  const turnCounts: Record<string, number> = {};
  for (const p of engine.config.activePovers) turnCounts[p] = 0;
  for (const e of engine.session.transcript) {
    if (e.type === 'statement' && e.speaker !== 'system' && e.speaker !== 'moderator') {
      turnCounts[e.speaker] = (turnCounts[e.speaker] ?? 0) + 1;
    }
  }
  return turnCounts;
}

function scoreDebateHealth(engine: DebateEngineInternals): ReturnType<typeof computeDebateHealthScore> {
  // Health score for early termination
  const recentHealthSignals = (engine.session.convergence_signals ?? []).slice(-3);
  const turnCounts = countStatements(engine);
  const referencedIds = new Set<string>();
  for (const e of engine.session.transcript.slice(-6)) {
    for (const ref of e.taxonomy_refs) referencedIds.add(ref.node_id);
  }
  return computeDebateHealthScore(recentHealthSignals, turnCounts, referencedIds.size, relevantNodeCount(engine.taxonomy));
}

/** What the evaluation of a round was made from, for the telemetry. */
interface EvaluationInputs { signals: Signals; config: AdaptiveConfig; satScore: number; convScore: number; predicateMs: number }

function recordEvaluation(diag: AdaptiveDiagnostics, state: PhaseState, ctx: SignalContext, result: TransitionResult, inputs: EvaluationInputs): void {
  const { signals, config, satScore, convScore, predicateMs } = inputs;
  // Record telemetry
  diag.total_predicate_evaluations++;
  if (result.confidence_deferred) diag.confidence_deferrals++;
  if (result.veto_active) diag.vetoes_fired++;
  if (result.force_active) diag.forces_fired++;
  diag.network_size_peak = Math.max(diag.network_size_peak, ctx.network.nodeCount);

  const phaseCtx = buildPhaseContext(state, config, satScore, convScore);
  const telemetry = buildSignalTelemetry(state, ctx, signals, result, phaseCtx.phase_progress, predicateMs);
  diag.signal_telemetry.push(telemetry);
}

/** Scores the round, decides whether the phase ends, and saves the new phase state. */
export function evaluateRound(engine: DebateEngineInternals, round: number, state: PhaseState, w: Weights): { state: PhaseState; prevPhase: PhaseState['current_phase']; result: TransitionResult } {
  const config = engine._adaptiveConfig!;
  const signals = engine._signalRegistry!;
  const diag = engine._adaptiveDiagnostics!;
  // Build signal context and evaluate phase transition
  const predicateStart = Date.now();
  const ctx = buildSignalContext(engine, round);

  const { satScore, convScore } = recordRoundScores(engine, round, state, signals, ctx, w);

  const healthScore = scoreDebateHealth(engine);

  // Evaluate phase transition predicate
  const result = evaluatePhaseTransition(state, ctx, signals, config, healthScore);
  const predicateMs = Date.now() - predicateStart;

  recordEvaluation(diag, state, ctx, result, { signals, config, satScore, convScore, predicateMs });

  // Update confidence escalation state
  state.confidence_state = updateConfidenceState(
    state.confidence_state ?? { consecutiveDeferrals: 0, effectiveFloor: 0.40 },
    result.confidence_deferred,
  );

  // Apply transition
  const prevPhase = state.current_phase;
  state = applyTransition(state, result);
  state.api_calls_used = engine.apiCallCount;
  engine._phaseState = state;
  // Persist after each round so single-step GUI can hydrate on next invocation (t/3761).
  // adaptive_staging is guaranteed present by hydratePhaseState (debateEngine/hydrateState.ts).
  if (engine.session.adaptive_staging) {
    engine.session.adaptive_staging.phase_state = state;
  }
  return { state, prevPhase, result };
}

function recordTransition(engine: DebateEngineInternals, round: number, phaseStartRound: number, prevPhase: PhaseState['current_phase'], state: PhaseState, result: TransitionResult): void {
  const diag = engine._adaptiveDiagnostics!;
  diag.phases.push({
    phase: prevPhase,
    rounds: Array.from({ length: round - phaseStartRound + 1 }, (_, i) => phaseStartRound + i),
    exit_reason: result.reason,
    force_active: result.force_active,
  });

  engine.progress('debate', undefined,
    `Phase transition: ${prevPhase} → ${state.current_phase} (${result.reason})`);

  // Add system entry for transition
  engine.addEntry({
    type: 'system', speaker: 'system',
    content: `[Phase transition] ${prevPhase} → ${state.current_phase}: ${result.reason}`,
    taxonomy_refs: [],
    metadata: { adaptive_transition: true, from_phase: prevPhase, to_phase: state.current_phase, reason: result.reason },
  });

  // Adaptive situation re-scoring: re-score situations against emerging cruxes
  _rescoreSituations(engine);
}

function recordRegression(engine: DebateEngineInternals, round: number, state: PhaseState, result: TransitionResult): void {
  const diag = engine._adaptiveDiagnostics!;
  const cruxId = Object.keys(result.components).find(k => k.startsWith('crux_')) ?? 'unknown';
  diag.regressions.push({
    from_round: round,
    crux_id: cruxId,
    threshold_after: state.argumentation_exit_threshold,
  });

  engine.progress('debate', undefined,
    `Regression: synthesis → exploration (${result.reason})`);

  engine.addEntry({
    type: 'system', speaker: 'system',
    content: `[Phase regression] synthesis → exploration: ${result.reason}. Threshold ratcheted to ${(state.argumentation_exit_threshold * 100).toFixed(0)}%.`,
    taxonomy_refs: [],
    metadata: { adaptive_regression: true, reason: result.reason, new_threshold: state.argumentation_exit_threshold },
  });
}

function recordTermination(engine: DebateEngineInternals, round: number, phaseStartRound: number, state: PhaseState, result: TransitionResult): void {
  const diag = engine._adaptiveDiagnostics!;
  diag.phases.push({
    phase: state.current_phase,
    rounds: Array.from({ length: round - phaseStartRound + 1 }, (_, i) => phaseStartRound + i),
    exit_reason: result.reason,
    force_active: result.force_active,
  });

  engine.addEntry({
    type: 'system', speaker: 'system',
    content: `[Debate terminated] ${result.reason}`,
    taxonomy_refs: [],
    metadata: { adaptive_termination: true, reason: result.reason },
  });
}

/** Records how the round ended its phase, if it did, and returns the round the current phase started in. */
export function recordOutcome(engine: DebateEngineInternals, round: number, phaseStartRound: number, { state, prevPhase, result }: ReturnType<typeof evaluateRound>): number {
  if (result.action === 'transition' || result.action === 'force_transition') {
    recordTransition(engine, round, phaseStartRound, prevPhase, state, result);
    return round + 1;
  }
  if (result.action === 'regress') {
    recordRegression(engine, round, state, result);
    return round + 1;
  }
  if (result.action === 'terminate') recordTermination(engine, round, phaseStartRound, state, result);
  return phaseStartRound;
}

export function pruneNetworkOncePerPhase(engine: DebateEngineInternals, round: number, state: PhaseState, w: Weights): void {
  const diag = engine._adaptiveDiagnostics!;
  // Network GC check
  const an = engine.session.argument_network!;
  if (needsGc(an.nodes.length, w.network.gc_trigger) && !state.gc_ran_this_phase) {
    const gcResult = pruneArgumentNetwork(an.nodes, an.edges, w.network.gc_target);
    an.nodes = gcResult.nodes;
    an.edges = gcResult.edges;
    state.gc_ran_this_phase = true;
    diag.gc_events.push({
      round, before: gcResult.before,
      after: gcResult.after, pruned: gcResult.before - gcResult.after,
    });
    engine.progress('debate', undefined,
      `Network GC: ${gcResult.before} → ${gcResult.after} nodes`);
  }
}

export async function runFixedCrossRespond(engine: DebateEngineInternals): Promise<void> {
  const midpointRound = Math.min(MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, Math.ceil(engine.config.rounds / 2));
  const w = loadProvisionalWeights();
  let gcRan = false;
  let roundsCompleted = 0;

  for (let round = 1; round <= engine.config.rounds; round++) {
    engine.checkAborted();
    const phase = getDebatePhase(round, engine.config.rounds);
    engine.progress('debate', undefined, `Cross-respond round ${round}/${engine.config.rounds} [${phase}]`, round);
    await runCrossRespondRound(engine, round, phase);

    // Perturbation injection (evaluation/benchmark only)
    if (engine.config.perturbation && round === engine.config.perturbation.inject_at_turn) {
      injectPerturbation(engine, round);
    }

    // Network GC — same topology-aware pruning as adaptive mode
    const an = engine.session.argument_network;
    if (an && !gcRan && needsGc(an.nodes.length, w.network.gc_trigger)) {
      const gcResult = pruneArgumentNetwork(an.nodes, an.edges, w.network.gc_target);
      an.nodes = gcResult.nodes;
      an.edges = gcResult.edges;
      gcRan = true;
      engine.progress('debate', undefined,
        `Network GC: ${gcResult.before} → ${gcResult.after} nodes`);
    }

    engine.checkAborted();
    await runMidRoundSteps(engine, round, engine.config.rounds, midpointRound, round < engine.config.rounds);

    engine.emitSnapshot('round_complete');

    if (shouldTriggerDiversityRound(engine, round, phase)) {
      await runDiversityRound(engine, round + 1);
    }
    await maybeRunDifferenceCheck(engine, round, phase);
    roundsCompleted = round;
  }

  // t/580: the fixed loop writes no adaptive diagnostics, so record what it ran for deriveTerminationReason.
  engine.session.fixed_rounds_diagnostics = { rounds_configured: engine.config.rounds, rounds_completed: roundsCompleted };
}

export async function runAdaptiveCrossRespond(engine: DebateEngineInternals): Promise<void> {
  const config = engine._adaptiveConfig!;
  const diag = engine._adaptiveDiagnostics!;
  const w = loadProvisionalWeights();
  let state = engine._phaseState!;

  let round = 0;
  let terminated = false;
  let currentPhaseStartRound = 1;

  const midpointRound = Math.min(MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, Math.ceil(config.maxTotalRounds / 2));

  while (!terminated) {
    engine.checkAborted();
    round++;
    state = advanceRound(state);
    state.api_calls_used = engine.apiCallCount;
    engine._phaseState = state;

    const phase = state.current_phase;
    engine.progress('debate', undefined,
      `Round ${round} [${phase}] (adaptive)`, round);

    // Run the cross-respond round
    await runCrossRespondRound(engine, round, phase);

    // Perturbation injection (evaluation/benchmark only)
    if (engine.config.perturbation && round === engine.config.perturbation.inject_at_turn) {
      injectPerturbation(engine, round);
    }

    recordRoundPeaks(engine, round);

    const evaluation = evaluateRound(engine, round, state, w);
    state = evaluation.state;
    currentPhaseStartRound = recordOutcome(engine, round, currentPhaseStartRound, evaluation);
    terminated = evaluation.result.action === 'terminate';

    pruneNetworkOncePerPhase(engine, round, state, w);

    // Mid-round hooks (gap injection, neutral eval, probing, compression)
    engine.checkAborted();
    await runMidRoundSteps(engine, round, config.maxTotalRounds, midpointRound, !terminated);

    engine.emitSnapshot('round_complete');

    if (!terminated && shouldTriggerDiversityRound(engine, round, state.current_phase)) {
      await runDiversityRound(engine, round + 1);
    }
    if (!terminated) await maybeRunDifferenceCheck(engine, round, state.current_phase);
  }

  // Store adaptive diagnostics on session
  engine.session.adaptive_staging_diagnostics = diag;
}

export async function runCrossRespondRound(engine: DebateEngineInternals, round: number, phase: DebatePhase = 'argumentation'): Promise<void> {
  engine.checkAborted();

  const { modResult, modEntry } = await runModeratorStep(engine, round, phase);
  const { responder, intervention: activeIntervention } = modResult;
  const an = engine.session.argument_network;

  // Generate response
  const info = engine.getSoulForSpeaker(responder);
  engine.progress('debate', responder, `${info.label} responding (round ${round})`);

  const { pipelineInput, taxonomyContext, commitmentContext, responderEdgesUsed, concessionCandidateIds } = await buildTurnInput(engine, round, phase, modResult, info);

  // ── Talmudic source card injection (requires pipelineInput + info to be defined) ──
  const sourceCard = offerTalmudicCard(engine, modResult, info.label, pipelineInput);

  // ── Cross-respond with per-turn validation + retry loop ──
  const turnResult = await takeTurn(engine, round, phase, modResult, pipelineInput);
  const { taxonomyRefs, meta, validation, attempts } = turnResult;
  enrichTaxonomyRefs(engine, taxonomyRefs);

  // ── Over-generate/select/rewrite pipeline (t/1581) ──
  const { statement, diagnostics: overgenDiagnostics } = await overgenStatement(engine, responder, turnResult);

  // Update per-speaker hint streaks for hopeless hint suppression.
  // Uses the final validation's repairHints — these are the hints that persisted
  // through all retry attempts (i.e., the model couldn't fix them).
  engine.updateHintStreaks(responder, validation.repairHints ?? []);

  const caveats = caveatsFor(turnResult);

  const { warnings: scopeDriftWarnings, check: scopeDriftCheck } = await checkScopeDrift(engine, responder, statement, turnResult, caveats);

  const entry = saveTurnEntry(engine, round, phase, modResult, turnResult, { statement, caveats, concessionCandidateIds });

  // ── Talmudic reference response + dialectical diagnostic record ──
  recordDialecticalDiagnostic(engine, round, modResult, modEntry.id, sourceCardOutcome(sourceCard, entry, turnResult, statement));

  await updateFrameSimilarity(engine, entry);

  // h3: similarity of this turn to the speaker's own camp narrative (drift from the opening baseline)
  await updateNarrativeSimilarity(engine, entry);

  // Accumulate context manifest for taxonomy gap analysis
  accumulateContextManifest(engine, round, responder, info.pov, taxonomyRefs.map(r => r.node_id));

  engine.session.turn_validations ||= {};
  engine.session.turn_validations[entry.id] = { attempts, final: validation };

  if (validation.clarifies_taxonomy.length > 0) {
    routeTurnValidatorHints(engine, validation, entry.id);
  }

  recordTurnDiagnostic(engine, responder, entry.id, turnResult, { taxonomyContext, commitmentContext, responderEdgesUsed, scopeDriftWarnings, scopeDriftCheck, overgenDiagnostics, statement });

  recordDriftTelemetry(engine, round, responder, turnResult);

  countMoves(engine, turnResult);

  // Track situation citation rate (t/192)
  engine.updateSituationCitations(taxonomyRefs);

  // Extract claims
  engine.checkAborted();
  const anNodesBefore = engine.session.argument_network!.nodes.length;
  await engine._claimPipeline.extractClaims(statement, responder, entry.id, taxonomyRefs.map(r => r.node_id), meta.my_claims);
  const newNodes = engine.session.argument_network!.nodes.slice(anNodesBefore);

  linkConfirmedRevoice(engine, round, entry.id, activeIntervention, turnResult);

  recordLookahead(engine, responder, entry.id, turnResult, anNodesBefore, newNodes);

  startClaimChecks(engine, round, responder, statement, newNodes);

  // Post-turn summarization (DT-2)
  engine.summarizeEntry(entry).catch(err => engine.warn('Summarization', String(err), 'Entry summarization skipped'));

  updateModeratorAfterTurn(engine, round, phase, modResult, an);

  pruneSessionData(engine.session);
  pruneModeratorState(engine._moderatorState!);
}
