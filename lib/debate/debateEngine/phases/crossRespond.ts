// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateEngineInternals } from '../internals.js';
import { type ExtendedAIAdapter } from '../../aiAdapter.js';
import { type SpeakerId, type EntryDiagnostics, type DebatePhase, getDebatePhase, type InterventionMove } from '../../types.js';
import { loadProvisionalWeights, evaluatePhaseTransition, applyTransition, advanceRound, buildPhaseContext, buildSignalTelemetry, computeSaturationScore, computeConvergenceScore } from '../../phaseTransitions.js';
import { updateConfidenceState } from '../../signalConfidence.js';
import { pruneArgumentNetwork, needsGc } from '../../networkGc.js';
import { evaluateLookahead, type LookaheadDiagnostics } from '../../lookaheadGate.js';
import { scorePlannedClaims } from '../../planLookahead.js';
import { getMoveName } from '../../helpers.js';
import { checkDraftScopeBoundary, SCOPE_BOUNDARY_THRESHOLD } from '../../exclusionGuard.js';
import { updateModeratorState, computeDebateHealthScore, updateCruxEngagement } from '../../moderator.js';
import { pruneSessionData, pruneModeratorState } from '../../sessionPruning.js';
import type { DriftTelemetryEntry } from '../../calibrationLogger/schema.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { embedTexts } from '../embedTexts.js';
import { resolveModelForSpeaker } from '../modelResolution.js';
import { _rescoreSituations, buildSignalContext, recordSignalHistory, updatePeakTracker, accumulateContextManifest } from '../adaptiveStaging.js';
import { enrichTaxonomyRefs, routeTurnValidatorHints } from '../taxonomyContext.js';
import { MIDPOINT_NEUTRAL_EVAL_ROUND_CAP, COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH } from '../../debateConfig.js';
import { injectPerturbation } from '../perturbation.js';
import { shouldTriggerDiversityRound, runDiversityRound, maybeRunDifferenceCheck } from './diversityInjection.js';
import { runProbingQuestions } from './probingQuestions.js';
import { updateNarrativeSimilarity } from './narrativeVoicing.js';
import { validateTalmudicReferenceResponse } from '../../talmudicReferences.js';
import { relevantNodeCount } from '../../campSummaries.js';
import { runModeratorStep } from './crossRespondModerator.js';
import { buildTurnInput } from './crossRespondInput.js';
import { offerTalmudicCard, overgenStatement, takeTurn } from './crossRespondTurn.js';

export { evidenceConfigFields, otherCampNodes } from './crossRespondInput.js';

// ── Phase: Cross-respond round ─────────────────────────────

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

    if (engine.config.enableProbing && engine.config.probingInterval &&
        round % engine.config.probingInterval === 0 && round < engine.config.rounds) {
      await runProbingQuestions(engine, round);
    }

    if (engine.session.transcript.length >= COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH) {
      await engine._synthesisPipeline.compressContext();
    }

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
  const signals = engine._signalRegistry!;
  const diag = engine._adaptiveDiagnostics!;
  const w = loadProvisionalWeights();
  let state = engine._phaseState!;

  let round = 0;
  let terminated = false;
  let currentPhaseStartRound = 1;
  let currentPhaseExitReason = '';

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

    // Build signal context and evaluate phase transition
    const predicateStart = Date.now();
    const ctx = buildSignalContext(engine, round);

    // Compute scores for telemetry
    const coldStart = state.rounds_in_phase < (
      state.current_phase === 'confrontation' ? w.phase_bounds.min_confrontation_rounds
      : state.current_phase === 'argumentation' ? w.phase_bounds.min_argumentation_rounds
      : w.phase_bounds.min_concluding_rounds
    );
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

    // Health score for early termination
    const recentHealthSignals = (engine.session.convergence_signals ?? []).slice(-3);
    const turnCounts: Record<string, number> = {};
    for (const p of engine.config.activePovers) turnCounts[p] = 0;
    for (const e of engine.session.transcript) {
      if (e.type === 'statement' && e.speaker !== 'system' && e.speaker !== 'moderator') {
        turnCounts[e.speaker] = (turnCounts[e.speaker] ?? 0) + 1;
      }
    }
    const referencedIds = new Set<string>();
    for (const e of engine.session.transcript.slice(-6)) {
      for (const ref of e.taxonomy_refs) referencedIds.add(ref.node_id);
    }
    const healthScore = computeDebateHealthScore(recentHealthSignals, turnCounts, referencedIds.size, relevantNodeCount(engine.taxonomy));

    // Evaluate phase transition predicate
    const result = evaluatePhaseTransition(state, ctx, signals, config, healthScore);
    const predicateMs = Date.now() - predicateStart;

    // Record telemetry
    diag.total_predicate_evaluations++;
    if (result.confidence_deferred) diag.confidence_deferrals++;
    if (result.veto_active) diag.vetoes_fired++;
    if (result.force_active) diag.forces_fired++;
    diag.network_size_peak = Math.max(diag.network_size_peak, ctx.network.nodeCount);

    const phaseCtx = buildPhaseContext(state, config, satScore, convScore);
    const telemetry = buildSignalTelemetry(state, ctx, signals, result, phaseCtx.phase_progress, predicateMs);
    diag.signal_telemetry.push(telemetry);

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

    if (result.action === 'transition' || result.action === 'force_transition') {
      diag.phases.push({
        phase: prevPhase,
        rounds: Array.from({ length: round - currentPhaseStartRound + 1 }, (_, i) => currentPhaseStartRound + i),
        exit_reason: result.reason,
        force_active: result.force_active,
      });
      currentPhaseStartRound = round + 1;
      currentPhaseExitReason = result.reason;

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

    if (result.action === 'regress') {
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
      currentPhaseStartRound = round + 1;
    }

    if (result.action === 'terminate') {
      terminated = true;
      diag.phases.push({
        phase: state.current_phase,
        rounds: Array.from({ length: round - currentPhaseStartRound + 1 }, (_, i) => currentPhaseStartRound + i),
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

    // Mid-round hooks (gap injection, neutral eval, probing, compression)
    engine.checkAborted();
    const gapRound = engine.config.gapInjectionRound ?? Math.ceil(config.maxTotalRounds / 2) + 1;
    if (gapRound > 0 && round === gapRound && engine._claimPipeline.gapInjectionCount === 0) {
      await engine._claimPipeline.runGapInjection(round, 'scheduled');
    } else if (gapRound > 0) {
      await engine._claimPipeline.runResponsiveGapCheck(round, gapRound);
    }

    if (round === midpointRound && !engine._midpointEvalDone) {
      await engine._synthesisPipeline.runNeutralCheckpoint('midpoint');
      engine._midpointEvalDone = true;
    }

    if (engine.config.enableProbing && engine.config.probingInterval &&
        round % engine.config.probingInterval === 0 && !terminated) {
      await runProbingQuestions(engine, round);
    }

    if (engine.session.transcript.length >= COMPRESSION_TRIGGER_TRANSCRIPT_LENGTH) {
      await engine._synthesisPipeline.compressContext();
    }

    engine.emitSnapshot('round_complete');

    if (!terminated && shouldTriggerDiversityRound(engine, round, state.current_phase)) {
      await runDiversityRound(engine, round + 1);
    }
    if (!terminated) await maybeRunDifferenceCheck(engine, round, state.current_phase);
  }

  // Store adaptive diagnostics on session
  engine.session.adaptive_staging_diagnostics = diag;
}

type TurnResult = Awaited<ReturnType<typeof takeTurn>>;
type ModeratorResult = Awaited<ReturnType<typeof runModeratorStep>> extends { modResult: infer M } ? M : never;

function caveatsFor({ validation, pipelineResult }: TurnResult): string[] {
  // Extract caveats: all validation hints + ungrounded claims.
  // Surfaced to readers as "Caveats" alongside the statement.
  const caveats = [...(validation.repairHints ?? [])];

  // Add ungrounded claims from the evidence work product
  const evidenceDiagForCaveats = pipelineResult.stage_diagnostics.find(s => s.stage === 'evidence');
  const ungroundedClaims = (evidenceDiagForCaveats?.work_product as Record<string, unknown>)?.ungrounded_claims as
    Array<{ claim: string; reason: string }> | undefined;
  if (ungroundedClaims?.length) {
    for (const uc of ungroundedClaims) {
      caveats.push(`[Ungrounded] ${uc.claim}`);
    }
  }
  return caveats;
}

/** Checks the draft against the scope its cited nodes exclude, and adds a caveat for each overlap. */
async function checkScopeDrift(engine: DebateEngineInternals, responder: SpeakerId, statement: string, { taxonomyRefs }: TurnResult, caveats: string[]) {
  // Draft scope boundary check (t/451): flag when draft drifts into excluded scope
  const result: { warnings?: { debater: string; node_id: string; similarity: number; draft_excerpt: string }[]; check?: EntryDiagnostics['scope_drift_check'] } = {};
  const adapterForScope = engine.adapter as ExtendedAIAdapter;
  if (!adapterForScope.computeQueryEmbedding || !statement) return result;
  try {
    const { vector: draftVec } = await adapterForScope.computeQueryEmbedding(statement.slice(0, 500));
    if (draftVec?.length) {
      const refIds = taxonomyRefs.map(r => r.node_id);
      const refsWithExclusionVector = refIds.filter(id => (engine.taxonomy.embeddings[id] as { exclusion_vector?: number[] })?.exclusion_vector).length;
      const warnings = checkDraftScopeBoundary(
        draftVec, refIds, engine.taxonomy.embeddings, responder, statement,
      );
      result.check = {
        checked: true,
        refs_checked: refIds.length,
        refs_with_exclusion_vector: refsWithExclusionVector,
        warnings: warnings,
        threshold: SCOPE_BOUNDARY_THRESHOLD,
      };
      if (warnings.length > 0) {
        result.warnings = warnings;
        for (const w of warnings) {
          caveats.push(`[Scope drift] Draft may overlap excluded scope of ${w.node_id} (similarity=${w.similarity.toFixed(2)})`);
        }
        getGlobalRecorder()?.record({
          type: 'turn.scope_drift', component: 'debate-engine', level: 'warn',
          speaker: responder, debate_id: engine.session?.id,
          message: `${warnings.length} scope drift warning(s)`,
          data: { warnings },
        });
      }
    }
  } catch { /* scope check is advisory — never block turn commit */ }
  return result;
}

/** What a turn's own work adds to its saved entry. */
interface TurnToSave { statement: string; caveats: string[]; concessionCandidateIds: string[] }

function turnMetadata(engine: DebateEngineInternals, round: number, phase: DebatePhase, { focusPoint, addressing }: ModeratorResult, { meta, validation, attempts, pipelineResult }: TurnResult, concessionCandidateIds: string[]) {
  return {
    cross_respond: true,
    round,
    focus_point: focusPoint,
    addressing_label: addressing,
    move_types: meta.move_types,
    relations: meta.relations,
    disagreement_type: meta.disagreement_type,
    my_claims: meta.my_claims,
    key_assumptions: meta.key_assumptions?.length ? meta.key_assumptions : undefined,
    turn_symbols: meta.turn_symbols,
    injection_manifest: engine._lastInjectionManifest ?? undefined,
    debate_phase: phase,
    position_update: meta.position_update,
    turn_validation_outcome: validation.outcome,
    turn_validation_score: validation.process_reward,
    turn_validation_attempts: attempts.length,
    turn_validation_flagged: validation.outcome === 'accept_with_flag' ? true : undefined,
    concession_candidates_offered: concessionCandidateIds.length > 0 ? concessionCandidateIds : undefined,
    concession_considered: (meta as Record<string, unknown>)?.concession_considered as string | undefined,
    anticipated_responses: pipelineResult.plan.anticipated_responses?.length
      ? pipelineResult.plan.anticipated_responses : undefined,
    ignored_evidence_doc_ids: pipelineResult.ignoredEvidenceDocIds,
  };
}

function saveTurnEntry(engine: DebateEngineInternals, round: number, phase: DebatePhase, modResult: ModeratorResult, turnResult: TurnResult, { statement, caveats, concessionCandidateIds }: TurnToSave) {
  const { responder, addressing } = modResult;
  const { taxonomyRefs, meta, pipelineResult } = turnResult;
  return engine.addEntry({
    type: 'statement',
    speaker: responder,
    content: statement,
    taxonomy_refs: taxonomyRefs,
    policy_refs: meta.policy_refs,
    addressing: addressing as SpeakerId | 'all',
    caveats: caveats.length > 0 ? caveats : undefined,
    model: engine.config.speakerModels ? resolveModelForSpeaker(engine, responder) : undefined,
    provider_model: engine.adapter.lastProviderModel,
    metadata: turnMetadata(engine, round, phase, modResult, turnResult, concessionCandidateIds),
    degraded: pipelineResult.degraded_turn,
  });
}

type SourceCardOffer = ReturnType<typeof offerTalmudicCard>;

/** The source card that was offered and how the speaker answered it; also puts the answer on the turn's entry. */
function sourceCardOutcome({ selection, cardEntryId }: SourceCardOffer, entry: ReturnType<typeof saveTurnEntry>, { pipelineResult }: TurnResult, statement: string): import('../../types.js').DialecticalDiagnosticRecord['reference_selection'] {
  if (!selection) return undefined;
  if (!selection.selected_card) return { selected_card: undefined };
  const rawResponse = pipelineResult.draft.talmudic_reference_response;
  const validatedResponse = validateTalmudicReferenceResponse(rawResponse, selection, statement);
  (entry.metadata as Record<string, unknown>).talmudic_reference_response = validatedResponse;
  return {
    selected_card: selection.selected_card,
    response: validatedResponse,
    moderator_entry_id: cardEntryId,
    responding_entry_id: entry.id,
  };
}

function recordDialecticalDiagnostic(engine: DebateEngineInternals, round: number, { selectionResult }: ModeratorResult, moderatorEntryId: string, referenceSelection: ReturnType<typeof sourceCardOutcome>): void {
  // ── Talmudic dialectical state ────────────────────────
  const dialecticalDiag = selectionResult.dialectical_diagnostic;
  if (!dialecticalDiag) return;
  engine.session.dialectical_diagnostics ??= [];
  engine.session.dialectical_diagnostics.push({
    round,
    moderator_mode: engine.config.moderatorMode ?? 'talmudic',
    moderator_entry_id: moderatorEntryId,
    focused_crux: dialecticalDiag.focused_crux,
    disagreement_type: dialecticalDiag.disagreement_type,
    premise_under_examination: dialecticalDiag.premise_under_examination,
    distinction_or_analogy_tested: dialecticalDiag.distinction_or_analogy_tested,
    unresolved_outcome: dialecticalDiag.unresolved_outcome,
    reference_selection: referenceSelection,
  });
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
  const { taxonomyRefs, meta, validation, attempts, pipelineResult } = turnResult;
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

  // Compute per-(frame,turn) cosine similarity series for frame survival metrics — t/2045
  if (engine.session.frame_embeddings && Object.keys(engine.session.frame_embeddings).length > 0) {
    try {
      const paras = entry.content.split(/\n\n+/).filter(p => p.trim().length > 0);
      const paraVecs = paras.length > 0 ? await embedTexts(engine.adapter, paras, engine.session.id) : [];
      engine.session.frame_similarity_series ??= {};
      for (const [speakerKey, frameData] of Object.entries(engine.session.frame_embeddings)) {
        engine.session.frame_similarity_series[speakerKey] ??= frameData.frames.map(f => ({ frame: f.frame, sims: {} as Record<string, number> }));
        const series = engine.session.frame_similarity_series[speakerKey];
        for (let fi = 0; fi < frameData.frames.length; fi++) {
          const fv = frameData.frames[fi].embedding;
          let maxSim = 0;
          for (const pv of paraVecs) {
            if (pv.length !== fv.length) continue;
            let dot = 0, na = 0, nb = 0;
            for (let i = 0; i < fv.length; i++) { dot += fv[i] * pv[i]; na += fv[i] * fv[i]; nb += pv[i] * pv[i]; }
            const d = Math.sqrt(na) * Math.sqrt(nb);
            const s = d > 0 ? dot / d : 0;
            if (s > maxSim) maxSim = s;
          }
          // Only write when ≥1 paragraph was actually compared — guards empty content and full dim-mismatch
          const anyCompared = paraVecs.some(pv => pv.length === fv.length);
          if (series[fi] && anyCompared) series[fi].sims[entry.id] = maxSim;
        }
      }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Frame similarity series update failed', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
    }
  }

  // h3: similarity of this turn to the speaker's own camp narrative (drift from the opening baseline)
  await updateNarrativeSimilarity(engine, entry);

  // Accumulate context manifest for taxonomy gap analysis
  accumulateContextManifest(engine, round, responder, info.pov, taxonomyRefs.map(r => r.node_id));

  engine.session.turn_validations ||= {};
  engine.session.turn_validations[entry.id] = { attempts, final: validation };

  if (validation.clarifies_taxonomy.length > 0) {
    routeTurnValidatorHints(engine, validation, entry.id);
  }

  const draftDiag = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft');
  engine.recordDiagnostic(entry.id, {
    prompt: draftDiag?.prompt ?? '',
    raw_response: draftDiag?.raw_response ?? '',
    model: resolveModelForSpeaker(engine, responder),
    response_time_ms: pipelineResult.total_time_ms,
    taxonomy_context: taxonomyContext,
    commitment_context: commitmentContext,
    stage_diagnostics: pipelineResult.stage_diagnostics,
    edges_used: responderEdgesUsed,
    topic_alignment: pipelineResult.topicAlignmentResult
      ? {
          topic_aligned: pipelineResult.topicAlignmentResult.topic_aligned,
          repaired: pipelineResult.topicAlignmentResult.repaired || undefined,
          draft_attempt: (pipelineResult.topicAlignmentResult as Record<string, unknown>).draft_attempt as number | undefined,
          scope_used: engine.session.topic.scope ?? null,
        }
      : undefined,
    quality_gate: pipelineResult.qualityGateResult,
    scope_drift_warnings: scopeDriftWarnings,
    scope_drift_check: scopeDriftCheck,
    overgen: overgenDiagnostics,
  });

  // Drift telemetry shadow log (t/3603) — observations only, no behaviour change
  {
    const qr = pipelineResult.qualityGateResult;
    let quality_action: DriftTelemetryEntry['quality_action'];
    if (!qr) {
      quality_action = 'no_gate';
    } else if (!qr.post_repair) {
      quality_action = 'accepted';
    } else {
      quality_action =
        qr.repair_outcome === 'fixed' ? 'repair_fixed' :
        qr.repair_outcome === 'partial' ? 'repair_partial' :
        'repair_unchanged';
    }

    // Token sum: add input+output per stage; null only when zero stages have usage data
    let tokenSum = 0;
    let stagesWithUsage = 0;
    for (const d of pipelineResult.stage_diagnostics) {
      const diag = d as Record<string, unknown>;
      const inp = typeof diag.input_tokens === 'number' ? diag.input_tokens : 0;
      const out = typeof diag.output_tokens === 'number' ? diag.output_tokens : 0;
      if (typeof diag.input_tokens === 'number' || typeof diag.output_tokens === 'number') {
        stagesWithUsage++;
      }
      tokenSum += inp + out;
    }

    // crux_engaged: last convergence signal for this speaker (pushed by claimExtractionPipeline)
    const lastConvSig = engine.session.convergence_signals?.slice(-1)[0];
    const crux_engaged = lastConvSig?.crux_engagement_rate.used_this_turn ?? null;

    const entry: DriftTelemetryEntry = {
      round,
      speaker: responder,
      quality_action,
      topic_aligned: pipelineResult.topicAlignmentResult?.topic_aligned ?? null,
      alignment_repair_triggered: pipelineResult.topicAlignmentResult?.repaired ?? false,
      crux_engaged,
      tokens_total: stagesWithUsage > 0 ? tokenSum : null,
      latency_ms_total: pipelineResult.total_time_ms,
      topical_state: null,   // populated by CL's t/3630 estimator when it ships
      topical_drift_score: null,
    };
    (engine.session.drift_telemetry ??= []).push(entry);
  }

  // Track move types and disagreement types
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

  // Track situation citation rate (t/192)
  engine.updateSituationCitations(taxonomyRefs);

  // Extract claims
  engine.checkAborted();
  const anNodesBefore = engine.session.argument_network!.nodes.length;
  await engine._claimPipeline.extractClaims(statement, responder, entry.id, taxonomyRefs.map(r => r.node_id), meta.my_claims);
  const newNodes = engine.session.argument_network!.nodes.slice(anNodesBefore);

  // Conditional AN linkage: if debater confirmed a REVOICE, add the
  // revoiced text as a linked node with a revoice_of edge.
  if (activeIntervention?.move === 'REVOICE' || activeIntervention?.move === 'CHECK') {
    const revoiceResp = (meta as Record<string, unknown>).revoice_response as { accurate?: boolean } | undefined;
    if (revoiceResp?.accurate === true && activeIntervention.original_claim_text && activeIntervention.text) {
      const an = engine.session.argument_network!;
      const revoiceNodeId = `revoice-${an.nodes.length}`;
      const revoiceNode: import('../../types.js').ArgumentNetworkNode = {
        id: revoiceNodeId,
        text: activeIntervention.text,
        speaker: 'system' as import('../../types.js').SpeakerId,
        source_entry_id: entry.id,
        taxonomy_refs: [],
        turn_number: round,
      };
      const originalNodeId = an.nodes.find(n => n.text === activeIntervention!.original_claim_text)?.id;
      if (originalNodeId) {
        an.nodes.push(revoiceNode);
        an.edges.push({
          id: `${revoiceNodeId}-revoice-${originalNodeId}`,
          source: revoiceNodeId,
          target: originalNodeId,
          type: 'revoice_of',
          weight: 1.0,
        });
        getGlobalRecorder()?.record({
          type: 'debate.moderate', component: 'revoice-linkage', level: 'info',
          message: `REVOICE confirmed: linked ${revoiceNodeId} → ${originalNodeId}`,
        });
      }
    }
  }

  // Lookahead gate: evaluate move quality of extracted claims (t/21)
  if (newNodes.length > 0) {
    const lookaheadStart = Date.now();
    try {
      const anNow = engine.session.argument_network!;
      const existingNodes = anNow.nodes.slice(0, anNodesBefore);
      const existingEdges = anNow.edges.filter(e => {
        const newIds = new Set(newNodes.map(n => n.id));
        return !newIds.has(e.source) && !newIds.has(e.target);
      });
      const tentativeEdges = anNow.edges.filter(e => {
        const newIds = new Set(newNodes.map(n => n.id));
        return newIds.has(e.source) || newIds.has(e.target);
      });
      const gateResult = evaluateLookahead({
        speaker: responder,
        topicId: engine.topic.id,
        existingNodes,
        existingEdges,
        tentativeClaims: newNodes.map(n => ({ text: n.text, base_strength: n.base_strength ?? 0.5 })),
        tentativeEdges,
        cruxes: engine.session.crux_tracker,
      });
      const lookaheadDiag: LookaheadDiagnostics = {
        stage: 'lookahead',
        first_attempt: gateResult,
        regen_triggered: false,
        final_pass: gateResult.pass,
        elapsed_ms: Date.now() - lookaheadStart,
        // t/3056: the same score taken from the plan, on the same pre-turn network. Recorded only.
        plan: scorePlannedClaims(pipelineResult.plan?.planned_claims, { speaker: responder, topicId: engine.topic.id, existingNodes, existingEdges, cruxes: engine.session.crux_tracker }),
      };
      engine.recordDiagnostic(entry.id, { lookahead: lookaheadDiag });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: engine.session?.id, message: 'Lookahead gate failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      engine.warn('Lookahead gate', err, 'Lookahead evaluation skipped — does not affect debate flow');
    }
  }

  // Post-extraction interventions (non-blocking)
  if (newNodes.length > 0) {
    engine._claimPipeline.validateSteelmans(newNodes, responder).catch(err => engine.warn('Steelman validation', String(err), 'Steelman check skipped'));
    // t/1781: non-awaited (latency stays off the turn path) but tracked so the
    // completion path can settle it before the calibration extract. .catch()
    // makes the tracked promise resolve on failure (no unhandled rejection).
    engine._pendingClaimVerifications.push(engine._claimPipeline.verifyPreciseClaims(newNodes).catch(err => { engine.warn('Precise claims', String(err), 'Precision check skipped'); }));
  }

  // Position drift detection (non-blocking)
  engine._claimPipeline.trackPositionDrift(responder, statement, round).catch(err => engine.warn('Position drift', String(err), 'Drift tracking skipped'));
  engine._claimPipeline.trackPerClaimDrift(responder, round).catch(err => engine.warn('Per-claim drift', String(err), 'Per-claim drift tracking skipped'));

  // Post-turn summarization (DT-2)
  engine.summarizeEntry(entry).catch(err => engine.warn('Summarization', String(err), 'Entry summarization skipped'));

  // ── Update active moderator state for next round ──
  if (engine.session.crux_tracker && engine.session.crux_tracker.length > 0) {
    updateCruxEngagement(engine._moderatorState!, engine.session.crux_tracker as unknown as ReadonlyArray<{ id: string; speakers_involved: SpeakerId[]; attacking_claim_ids: string[] }>, engine.config.activePovers, an!.nodes);
  }
  const validationResult = activeIntervention
    ? { proceed: true, validated_move: activeIntervention.move, validated_family: activeIntervention.family, validated_target: activeIntervention.target_debater } as import('../../types.js').EngineValidationResult
    : { proceed: false, validated_move: 'PIN' as InterventionMove, validated_family: 'elicitation' as import('../../types.js').InterventionFamily, validated_target: responder } as import('../../types.js').EngineValidationResult;
  updateModeratorState(engine._moderatorState!, activeIntervention, validationResult, round, phase);
  engine.session.moderator_state = engine._moderatorState!;

  pruneSessionData(engine.session);
  pruneModeratorState(engine._moderatorState!);
}
