// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The moderator's step of a cross-respond round (t/3273, moved out of crossRespond.ts).

import type { DebateEngineInternals } from '../internals.js';
import { seatInfoFor, seatLabelFor } from '../../seatInfo.js';
import { type DebatePhase } from '../../types.js';
import { formatCriticalQuestions } from '../../prompts.js';
import { runModeratorSelection, type ModeratorSelectionCallbacks, type ModeratorSelectionInput } from '../../orchestration.js';
import { getGlobalRecorder } from '../../../flight-recorder/index.js';
import { DEFAULT_TEMPERATURE } from '../../../ai-client/defaults.js';
import { resolveStageModel } from '../modelResolution.js';
import { formatModeratorEdgeContext } from '../taxonomyContext.js';
import { SOURCE_DOC_SUMMARY_CHAR_LIMIT } from '../../debateConfig.js';

export type ModeratorResult = Awaited<ReturnType<typeof runModeratorSelection>>;

function moderatorCallbacks(engine: DebateEngineInternals, moderatorModel: string): ModeratorSelectionCallbacks {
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

function moderatorInput(engine: DebateEngineInternals, round: number, phase: DebatePhase, moderatorModel: string): ModeratorSelectionInput {
  const sourceDocSummary = engine.session.document_analysis?.claims_summary
    ?? (engine.session.source_content ? engine.session.source_content.slice(0, SOURCE_DOC_SUMMARY_CHAR_LIMIT) : undefined);

  return {
    camps: engine.topic,
    round,
    phase,
    activePovers: engine.config.activePovers,
    totalRounds: engine.config.rounds,
    model: moderatorModel,
    audience: engine.config.audience,
    sourceDocSummary,
    resolution: engine.session.topic.final,
    resolutionClauses: engine.session.topic.clauses,
    topicDriftState: engine._topicPipeline.computeTopicDriftState(),
    transcript: engine.session.transcript,
    contextSummaries: engine.session.context_summaries,
    argumentNetwork: engine.session.argument_network ?? undefined,
    convergenceSignals: engine.session.convergence_signals,
    unansweredLedger: engine.session.unanswered_claims_ledger,
    gapInjections: engine.session.gap_injections,
    commitments: engine.session.commitments,
    existingModState: engine._moderatorState,
    poverInfo: seatInfoFor(engine.topic),   // t/2878: the topic's seats
    cruxTracker: engine.session.crux_tracker as unknown as ModeratorSelectionInput['cruxTracker'],
    claimTexts: engine.session.argument_network
      ? Object.fromEntries(engine.session.argument_network.nodes.map(n => [n.id, n.text]))
      : undefined,
    nodeEmbeddings: engine.taxonomy.embeddings as Record<string, { vector: number[] }> | undefined,
    moderatorMode: engine.config.moderatorMode as import('../../types.js').ModeratorMode | undefined,
    dialecticalStyle: engine.config.dialecticalStyle,
  };
}

/** What the moderator said about drift and whether to step in. */
function recommendationTrace({ selectionResult }: ModeratorResult) {
  return {
    drift_detected: selectionResult.drift_detected ?? false,
    drift_reasoning: selectionResult.trigger_reasoning ?? null,
    intervention_recommended: selectionResult.intervene ?? false,
    intervention_source: selectionResult.intervene ? (selectionResult.trigger_source ?? 'moderator') : null,
  };
}

/** What became of that recommendation. */
function interventionTrace(modResult: ModeratorResult) {
  const activeIntervention = modResult.intervention;
  return {
    intervention_move: activeIntervention?.move ?? modResult.engineValidation?.validated_move ?? null,
    intervention_validated: !!activeIntervention,
    suppressed_reason: modResult.engineValidation?.suppressed_reason ?? null,
    suppression_explanation: modResult.engineValidation?.suppression_explanation ?? null,
  };
}

function networkSnapshot(engine: DebateEngineInternals) {
  const an = engine.session.argument_network;
  return an ? {
    total_claims: an.nodes.length,
    total_edges: an.edges.length,
    unaddressed_claims: an.nodes.filter(n => !an.edges.some(e => e.target === n.id)).length,
    strongest_unaddressed: an.nodes
      .filter(n => n.computed_strength != null && !an.edges.some(e => e.target === n.id))
      .sort((a, b) => (b.computed_strength ?? 0) - (a.computed_strength ?? 0))
      .slice(0, 3)
      .map(n => ({ id: n.id, speaker: n.speaker, strength: n.computed_strength, text: n.text.slice(0, 100) })),
  } : null;
}

function moderatorTrace(engine: DebateEngineInternals, phase: DebatePhase, modResult: ModeratorResult) {
  const { responder, focusPoint, addressing, agreementDetected, healthScore, diagnostics } = modResult;
  return {
    selected: responder,
    focus_point: focusPoint,
    addressing,
    debate_phase: phase,
    agreement_detected: agreementDetected,
    recent_scheme: diagnostics.recentScheme ?? null,
    critical_questions: diagnostics.recentScheme ? (formatCriticalQuestions(diagnostics.recentScheme) || null) : null,
    metaphor_reframe_offered: diagnostics.metaphorReframeOffered ?? null,
    metaphor_reframe_used: false,
    ...recommendationTrace(modResult),
    ...interventionTrace(modResult),
    health_score: healthScore.value,
    budget_remaining: modResult.modState.budget_remaining,
    argument_network_snapshot: networkSnapshot(engine),
    edge_context_length: diagnostics.edgeContextLength,
    an_context_length: diagnostics.anContextLength,
    qbaf_context_length: diagnostics.qbafContextLength,
  };
}

/** Records the moderator's deliberation; returns the entry, which the turn's Talmudic record points back to. */
function recordModeratorEntry(engine: DebateEngineInternals, round: number, phase: DebatePhase, modResult: ModeratorResult) {
  const { responder, focusPoint, addressing, intervention: activeIntervention, diagnostics } = modResult;
  // Record moderator deliberation as a system entry with full diagnostics
  const modEntry = engine.addEntry({
    type: 'system',
    speaker: 'system',
    content: `[Round ${round}] Moderator: ${seatLabelFor(engine.topic, responder)} → ${addressing} on: ${focusPoint}${activeIntervention ? ` [${activeIntervention.move}]` : ''}`,
    taxonomy_refs: [],
    metadata: {
      moderator_trace: moderatorTrace(engine, phase, modResult),
    },
  });
  engine.recordDiagnostic(modEntry.id, {
    prompt: diagnostics.selectionPrompt,
    raw_response: diagnostics.selectionResponse,
    model: engine.config.model,
    response_time_ms: diagnostics.selectionElapsed,
    edges_used: diagnostics.edgesUsed as { source: string; target: string; type: string; confidence: number }[] | undefined,
  });
  return modEntry;
}

function reportMissingSuppression(engine: DebateEngineInternals, round: number, modResult: ModeratorResult): void {
  const { selectionResult, intervention: activeIntervention } = modResult;
  if ((selectionResult.intervene ?? false) && !activeIntervention && !modResult.engineValidation?.suppressed_reason) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debate-engine', level: 'error',
      debate_id: engine.session?.id,
      message: 'Intervention recommended but neither executed nor suppressed — missing suppression reason',
      data: { round, selectionResult },
    });
  }
}

/** The moderator's part of a round: who answers whom on what, and whether to intervene. */
export async function runModeratorStep(engine: DebateEngineInternals, round: number, phase: DebatePhase) {
  const moderatorModel = resolveStageModel(engine, 'moderator');
  const modResult = await runModeratorSelection(moderatorInput(engine, round, phase, moderatorModel), moderatorCallbacks(engine, moderatorModel));
  engine._moderatorState = modResult.modState;

  const modEntry = recordModeratorEntry(engine, round, phase, modResult);
  const dialecticalDiag = modResult.selectionResult.dialectical_diagnostic;
  if (dialecticalDiag) {
    const modTrace = (modEntry.metadata as Record<string, unknown>)?.moderator_trace as Record<string, unknown> | undefined;
    if (modTrace) modTrace.dialectical_diagnostic = dialecticalDiag;
  }

  reportMissingSuppression(engine, round, modResult);
  return { modResult, modEntry };
}
