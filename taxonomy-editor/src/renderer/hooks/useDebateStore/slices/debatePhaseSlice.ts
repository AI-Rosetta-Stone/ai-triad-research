// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { seatInfoFor } from '@lib/debate/seatInfo';
import { storeSeatLabel } from '../shared/storeSeatLabel';
import type { StateCreator } from 'zustand';
import { storeTopic } from '../shared/storeTopic'; // t/2797: the bound topic's domain phrase, read at call time
import type { DebateStore } from '../types';
import type { ReflectionEdit, ReflectionResult } from '../types';
import { formatGapHint } from '../shared/prompts';
import { seatSouls } from '../shared/seatSouls';
import type {
  DebateSession,
  SpeakerId,
  TranscriptEntry,
  ArgumentNetworkNode,
  ArgumentNetworkEdge,
  GapInjection,
  CrossCuttingProposal,
} from '../../../types/debate';
import { POV_KEYS } from '../../../types/debate';
import type { PovNode, CrossCuttingNode as SituationNode, GraphAttributes, Category, Pov } from '../../../types/taxonomy';
import type { ModeratorState, SelectionResult, ModeratorIntervention, InterventionMetadata, DebatePhase } from '@lib/debate/types';
import type { PoverResponseMeta, MoveAnnotation } from '@lib/debate/helpers';
import type { PhaseState, PhaseTransitionConfig, SignalContext, Signal } from '@lib/debate/types';
import type { ProcessRewardEntry, GapArgument } from '@lib/debate/types';
import type { ModeratorSelectionCallbacks, ModeratorSelectionInput, TurnRetryCallbacks, TurnRetryInput } from '@lib/debate/orchestration';
import type { TurnPipelineInput } from '@lib/debate/turnPipeline';
import { opponentNodeFields } from '@lib/debate/turnPipeline/stage-evidence';
import type { TurnAttempt, TurnValidation, TurnValidationTrail, TaxonomySuggestion } from '../../../types/debate';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { trackDebateTurn, trackDebateExtraction } from '../../../lib/analyticsEmitter';
import { triggerManualDump } from '../../../lib/flightRecorderInit';
import { generateId, nowISO, stripCodeFences, parseAIJson, formatRecentTranscript, parsePoverResponse, hashString, looksTruncated, defaultGraphAttributes } from '@lib/debate/helpers';
import { getMoveName, SUPPORT_MOVES } from '@lib/debate/helpers';
import { formatTaxonomyContext } from '../../../utils/taxonomyContext';
import { desktopPolicyOptions } from '../../../utils/desktopPolicyRank'; // t/2895: ranks the policy list as the engine does
import { formatArgumentNetworkContext, formatCommitments, formatEstablishedPoints, updateUnansweredLedger, formatConcessionCandidatesHint, computeClaimTaxonomyAttribution } from '../../../prompts/argumentNetwork';
import { formatVocabularyContextIn } from '@lib/debate/vocabularyContext';
import {
  debateResponsePrompt,
  crossRespondPrompt,
  reflectionPrompt,
  dolceComplianceRetryPrompt,
  midDebateGapPrompt,
  crossCuttingNodePrompt,
} from '../../../prompts/debate';
import { checkDolceCompliance } from '../../../utils/dolceCompliance';
import { nodeTypeFromId } from '@lib/debate/nodeIdUtils';
import { computeQbafStrengths } from '@lib/debate/qbaf';
import type { QbafNode, QbafEdge } from '@lib/debate/qbaf';
import { factCheckToBaseStrength } from '@lib/debate/argumentNetwork';
import { needsGc, pruneArgumentNetwork, GC_TRIGGER, GC_TARGET } from '@lib/debate/networkGc';
import { getDebatePhase } from '@lib/debate/types';
import { resolveTurnValidationConfig } from '@lib/debate/turnValidator';
import { computeConvergenceSignals } from '@lib/debate/convergenceSignals';
import { computeProcessReward } from '@lib/debate/processReward';
import { updateCruxTracker } from '@lib/debate/cruxResolution';
import { computeTaxonomyGapAnalysis } from '@lib/debate/taxonomyGapAnalysis';
import {
  updateModeratorState,
  MOVE_RESPONSE_CONFIG,
  DIRECT_RESPONSE_PATTERNS,
  computeDebateHealthScore,
} from '@lib/debate/moderator';
import { runModeratorSelection, executeTurnWithRetry } from '@lib/debate/orchestration';
import { pruneSessionData, pruneModeratorState } from '@lib/debate/sessionPruning';
import {
  loadProvisionalWeights,
  initPhaseState,
  evaluatePhaseTransition,
  advanceRound,
  applyTransition,
  buildSignalRegistry,
  computeSaturationScore,
  computeConvergenceScore,
  detectCruxNodes,
  buildPhaseContext,
  buildSignalTelemetry,
  initAdaptiveDiagnostics, effectiveRoundCap,
} from '@lib/debate/phaseTransitions';
import { runTurnPipeline, assemblePipelineResult } from '@lib/debate/turnPipeline';
import { evaluateLookaheadPerClaim, buildClaimAnalysis } from '@lib/debate/lookaheadGate';
import type { LookaheadDiagnostics, LookaheadGateResult, ClaimAnalysis, PerClaimResult } from '@lib/debate/lookaheadGate';
import { shouldRunGapCheck, findUnengagedHighRelevanceNodes, collectEngagedNodeIds, MAX_GAP_INJECTIONS } from '@lib/debate/gapCheck';
import { computeBeliefConfidence } from '@lib/debate/beliefConfidence';
import { computeTreePriority } from '@lib/debate/desirePriority';
import { computeOperationality } from '@lib/debate/intentionOperationality';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { usePromptConfigStore } from '../../usePromptConfigStore';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import { stopLineOr } from '../shared/structuredStop';
import { classifyAiRetry, parseRetryAfterMs } from '../../../utils/retryClassifier';
import { cosineSimilarity, scoreNodesLexical } from '../../../utils/taxonomyRelevance';
import { getConfiguredModel, getSpeakerModel } from '../shared/modelConfig';
import { generateTextWithProgress, phaseGuardedSet, summarizeTranscriptEntry, makeStageGenerate, servedTurnRecorder, routeTurnValidatorHintsIntoSuggestions, getSourceEvidenceIndex, getDocTitles } from '../shared/generation';
import { createDebateGuard, newAbortController, _abortController, claimDebateDriver, releaseDebateDriver, isPauseError, pauseMessageFor, isCancellationError } from '../shared/guards';
import { pushWarning, recordDiagnostic, recordSignalHistory, getSignalValue, movingAverageSignal, incrementGapInjectionCount, _gapInjectionCount } from '../shared/diagnostics';
import { runNeutralCheckpoint } from '../shared/neutralCheckpoint';
import { updateNarrativeSimilarity } from '../shared/narrativeVoicing';
import { enrichPolicyRefs, serializeNodeSourceMap, formatEdgeContext, formatDebaterEdgeContext, getRelevantTaxonomyContext, getAllKnownNodeIds, getSelectableNodeIds, getAllPolicyIds, findNodeMetaInStore, getTaxonomyContext } from '../shared/taxonomyContext';
import { extractClaimsAndUpdateAN, commitAnNodes, detectZeroClaims } from '../shared/argumentNetwork';
import { fixOpeningPhaseTransition, ensureEdgesLoaded, persistModeratorStateUpdate, enrichTaxonomyRefScores, buildCaveatsFromValidation, buildCrossRespondEntryMetadata, persistValidationTrail, recordLastEntryDiagnosticsAndDrift, checkNeutralMidpointCheckpoint, handleTurnPipelineError, buildInterventionTrace } from './debatePhaseSlice.helpers';
import { storeSeatKeys, type SeatKey } from '../shared/storeSeats';
import type { PovInfo } from '@lib/debate/types';
import { debateGenerateText } from '../shared/rateLimitRetry'; // t/916: short-429 retry
import { campFile, campKeysOf } from '../../useTaxonomyStore/campFiles'; // t/2674 PR1

export interface DebatePhaseSlice {
  _crossRespondLeased: () => Promise<void>; // the unguarded turn body; call `crossRespond` (runLeaseSlice, t/3917), never this
}

function resolveEngineValidation(
  modResult: _ModResult,
  intervention: _ModResult['intervention'],
  selectionResult: SelectionResult | null,
  responderPover: _AiPover,
): import('@lib/debate/types').EngineValidationResult {
  return modResult.engineValidation
    ?? (intervention
      ? { proceed: true, validated_move: intervention.move, validated_family: intervention.family, validated_target: intervention.target_debater } as import('@lib/debate/types').EngineValidationResult
      : { proceed: false, validated_move: (selectionResult?.suggested_move ?? 'PIN') as import('@lib/debate/types').InterventionMove, validated_family: 'elicitation' as import('@lib/debate/types').InterventionFamily, validated_target: responderPover } as import('@lib/debate/types').EngineValidationResult);
}

export const createDebatePhaseSlice: StateCreator<DebateStore, [], [], DebatePhaseSlice> = (set, get) => ({
  _crossRespondLeased: async () => {

    const { activeDebate, addTranscriptEntry, saveDebate } = get();
    if (!activeDebate) { recordNoActiveDebate(); return; }
    if (!claimDebateDriver()) {
      set({ debateError: 'Another window is already running this debate.' });
      recordDriverClaimDenied(activeDebate);
      return;
    }
    recordCrossRespondEntered(activeDebate);

    // Guard: if openings completed but abort guard prevented phase transition, fix it now
    fixOpeningPhaseTransition(activeDebate, get);

    newAbortController();
    const isStillValid = createDebateGuard(get);
    set({ debateError: null, debateWarnings: [] });

    // Lazy-load edges for moderator context
    await ensureEdgesLoaded();

    const model = getConfiguredModel();
    const topic = activeDebate.topic.final;
    const aiPovers = storeSeatKeys().filter((p) => activeDebate.active_povers.includes(p));

    if (aiPovers.length < 2) {
      releaseDebateDriver();
      set({ debateError: 'Need at least 2 AI debaters for cross-response' });
      recordTooFewDebaters(activeDebate, aiPovers.length);
      return;
    }

    const recentTranscript = formatRecentTranscript(activeDebate.transcript, storeTopic(), 8, activeDebate.context_summaries);
    const poverLabels = aiPovers.map((p) => storeSeatLabel(p));

    // Bypass moderator when debate is already terminated/closed — pick missing debater directly
    if (await runPostTerminationTurn(activeDebate, aiPovers, topic, model, get, set, isStillValid, addTranscriptEntry, saveDebate)) return;

    // Step 1: Active moderator — delegate to shared orchestration
    set({ debateGenerating: 'system' as SpeakerId, debateActivity: 'Moderator selection...', debateStepStartedAt: Date.now() });

    const { crossRespondRound, phase, totalRoundsForPhase } = computeRoundAndPhase(activeDebate, aiPovers, get, set);

    const selectionCallbacks = buildSelectionCallbacks(model, set, addTranscriptEntry, isStillValid);
    const selectionInput = buildSelectionInput(activeDebate, aiPovers, model, crossRespondRound, phase, totalRoundsForPhase);

    const modResult = await runModeratorStep(selectionInput, selectionCallbacks, activeDebate, crossRespondRound, phase, isStillValid, get, set, saveDebate);
    if (!modResult) return;

    const responderPover = modResult.responder;
    const focusPoint = modResult.focusPoint;
    const addressingLabel = modResult.addressing;
    const intervention = modResult.intervention;
    const interventionBriefInjection = modResult.interventionBriefInjection;
    const healthScore = modResult.healthScore;
    const selectionResult = modResult.selectionResult as SelectionResult | null;

    // Update moderator state after selection/intervention
    const modState = modResult.modState;
    const engineValidation = resolveEngineValidation(modResult, intervention, selectionResult, responderPover);
    updateModeratorState(modState, intervention, engineValidation, crossRespondRound, phase);
    recordModeratorDecision(activeDebate, responderPover, intervention, modState, healthScore);

    // Persist moderator state on the session
    persistModeratorStateUpdate(get, set, modState);

    const moderatorTrace = buildModeratorTrace(activeDebate, aiPovers, responderPover, focusPoint, modResult, modState, engineValidation, selectionResult, healthScore);

    // Step 2: Generate the cross-response
    const turn = await buildTurnPipelineContext(responderPover, activeDebate, topic, model, intervention, interventionBriefInjection, focusPoint, addressingLabel, phase, get, set, crossRespondRound);
    const { info } = turn;

    try {
      const turnResult = await runTurnWithValidation(turn, { model, responderPover, crossRespondRound, intervention }, get, set, isStillValid);
      if (turnResult.aborted) {
        recordAbortedPostTurn(activeDebate, crossRespondRound, responderPover);
        releaseDebateDriver(); return;
      }
      await applyTurnResult(turnResult, turn, { activeDebate, model, responderPover, crossRespondRound, focusPoint, addressingLabel, moderatorTrace }, get, set, addTranscriptEntry);
    } catch (err) {
      // User cancel / model switch (t/2508) — bail quietly, no error toast (helper logged info).
      if (isCancellationError(err)) { releaseDebateDriver(); set({ debateGenerating: null, debateActivity: null }); return; }
      getGlobalRecorder()?.record(pipelineCatchRecord(activeDebate, crossRespondRound, err));
      handleTurnPipelineError(get, set, addTranscriptEntry, activeDebate, info, responderPover, crossRespondRound, err);
    }

    await finishCrossRespondRound(activeDebate, responderPover, crossRespondRound, aiPovers, get, set, addTranscriptEntry, saveDebate);
  },
});



// ── crossRespond decomposition helpers (t/1848): behavior-preserving extraction ──
export type _Set = Parameters<StateCreator<DebateStore, [], [], DebatePhaseSlice>>[0];
export type _Get = Parameters<StateCreator<DebateStore, [], [], DebatePhaseSlice>>[1];
export type _AiPover = SeatKey;
export type _AddEntry = DebateStore['addTranscriptEntry'];
export type _SaveDebate = DebateStore['saveDebate'];
export type _PoverInfo = PovInfo;
type _ModResult = Awaited<ReturnType<typeof runModeratorSelection>>;

// ── _crossRespondLeased decomposition helpers (t/1574): behavior-preserving extraction ──
// Bodies moved verbatim from the former single function; the pipeline catch (with its inline
// ADR-003 record) stays in _crossRespondLeased.
type _TurnCtx = Awaited<ReturnType<typeof buildTurnPipelineContext>>;
type _TurnResult = Awaited<ReturnType<typeof executeTurnWithRetry>>;

/** The system.error record for the turn pipeline catch (the record() call itself stays inline in the catch, ADR-003). */
function pipelineCatchRecord(activeDebate: DebateSession, crossRespondRound: number, err: unknown) {
  return { type: 'system.error' as const, component: 'debate-store', level: 'error' as const, debate_id: activeDebate.id, message: `_crossRespondLeased pipeline catch R${crossRespondRound}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack?.slice(0, 500) } };
}

function recordNoActiveDebate(): void {
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', message: 'crossRespond called with no activeDebate — exiting' });
}

function recordDriverClaimDenied(activeDebate: DebateSession): void {
  getGlobalRecorder()?.record({ type: 'lifecycle', component: 'debate-store', level: 'warn', debate_id: activeDebate.id, message: 'Debate driver claim denied — another window owns it' });
}

function recordCrossRespondEntered(activeDebate: DebateSession): void {
  getGlobalRecorder()?.record({ type: 'debate.round', component: 'debate-store', level: 'debug', debate_id: activeDebate?.id, message: 'crossRespond entered', data: { protocol_id: activeDebate?.protocol_id, phase: activeDebate?.phase, transcript_length: activeDebate?.transcript.length, adaptive_phase: activeDebate?.adaptive_staging?.phase_state?.current_phase } });
}

function recordTooFewDebaters(activeDebate: DebateSession, aiPoverCount: number): void {
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', debate_id: activeDebate.id, message: 'crossRespond exiting — fewer than 2 AI debaters', data: { aiPovers: aiPoverCount } });
}

function buildSelectionCallbacks(model: string, set: _Set, addTranscriptEntry: _AddEntry, isStillValid: () => boolean): ModeratorSelectionCallbacks {
  return {
    generate: async (prompt, _model, _options, label) => {
      const { text } = await generateTextWithProgress(prompt, model, label, set);
      return text;
    },
    addEntry: (entry) => addTranscriptEntry(entry),
    progress: (_phase, _speaker, message) => set({ debateActivity: message ?? null }),
    warn: (context, err, _recovery) => console.warn(`[Moderator] ${context}:`, err),
    formatEdgeContext: (activeLabels) => ({ text: formatEdgeContext(activeLabels) }),
    isAborted: () => !isStillValid(),
  };
}

function summarizeSourceDoc(activeDebate: DebateSession): string | undefined {
  return activeDebate.document_analysis?.claims_summary
    ?? (activeDebate.source_content ? activeDebate.source_content.slice(0, 2000) : undefined);
}

function buildSelectionInput(activeDebate: DebateSession, aiPovers: _AiPover[], model: string, crossRespondRound: number, phase: DebatePhase, totalRoundsForPhase: number): ModeratorSelectionInput {
  return {
    camps: storeTopic(),
    round: crossRespondRound,
    phase,
    activePovers: aiPovers,
    totalRounds: totalRoundsForPhase * 3,
    model,
    audience: activeDebate.audience,
    sourceDocSummary: summarizeSourceDoc(activeDebate),
    transcript: activeDebate.transcript,
    contextSummaries: activeDebate.context_summaries,
    argumentNetwork: activeDebate.argument_network ?? undefined,
    convergenceSignals: activeDebate.convergence_signals,
    unansweredLedger: activeDebate.unanswered_claims_ledger,
    gapInjections: activeDebate.gap_injections,
    commitments: activeDebate.commitments,
    existingModState: activeDebate.moderator_state,
    poverInfo: seatInfoFor(storeTopic()),
  };
}

function recordModeratorDecision(activeDebate: DebateSession, responderPover: _ModResult['responder'], intervention: _ModResult['intervention'], modState: ModeratorState, healthScore: _ModResult['healthScore']): void {
  getGlobalRecorder()?.record({ type: 'debate.moderate', component: 'moderator', level: 'info', debate_id: activeDebate.id, message: intervention ? `Moderator intervention: ${intervention.move}` : `Moderator selected: ${responderPover}`, data: { responder: responderPover, intervention_move: intervention?.move ?? null, budget_remaining: modState.budget_remaining, health_score: healthScore?.value, health_trend: healthScore?.trend } });
}

function recentOwnTurns(transcript: DebateSession['transcript'], speaker: string) {
  return transcript.filter(e => e.speaker === speaker && e.type !== 'opening').slice(-2);
}

function recentDebateTurns(transcript: DebateSession['transcript']) {
  return transcript.filter(e => e.speaker !== 'system' && e.speaker !== 'user').slice(-2);
}

/** t/3823: a debate on the author's draft checks its turns with its own model, never a helper from another company. */
const draftOwnModel = (debate: DebateSession | null, fallback: string): string | undefined =>
  debate?.use === 'test_draft' || debate?.draft_test ? debate.debate_model || fallback : undefined;

/** Per-turn validation + retry loop: builds the retry callbacks and input, then runs the turn. */
async function runTurnWithValidation(turn: _TurnCtx, base: { model: string; responderPover: _ModResult['responder']; crossRespondRound: number; intervention: _ModResult['intervention'] }, get: _Get, set: _Set, isStillValid: () => boolean): Promise<_TurnResult> {
  const { stageGenerate, pipelineInput } = turn;
  const activeSnapshot = get().activeDebate;
  const vConfig = resolveTurnValidationConfig(undefined);
  const transcript = activeSnapshot?.transcript ?? [];
  const judgeModel = draftOwnModel(activeSnapshot, base.model) ?? vConfig.judgeModel;

  const retryCallbacks: TurnRetryCallbacks = {
    runPipeline: (input) => runTurnPipeline(
      input, stageGenerate,
      (_stage, label) => set({ debateActivity: label }),
    ),
    assembleResult: (result) => assemblePipelineResult(result, getAllKnownNodeIds(), undefined, getAllPolicyIds()),
    callJudge: async (jp: string, label: string) => {
      const r = await generateTextWithProgress(jp, judgeModel, label, set);
      return r.text;
    },
    isAborted: () => !isStillValid(),
  };

  const retryInput: TurnRetryInput = {
    pipelineInput,
    model: base.model,
    speaker: base.responderPover,
    round: base.crossRespondRound,
    priorTurns: recentOwnTurns(transcript, base.responderPover),
    recentTurns: recentDebateTurns(transcript),
    knownNodeIds: getAllKnownNodeIds(),
    policyIds: getAllPolicyIds(),
    audience: get().audience,
    pendingIntervention: base.intervention,
  };

  return executeTurnWithRetry(retryInput, retryCallbacks);
}

function recordAbortedPostTurn(activeDebate: DebateSession, crossRespondRound: number, responderPover: _ModResult['responder']): void {
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'crossRespond aborted post-turn — debate terminated during pipeline', data: { round: crossRespondRound, speaker: responderPover } });
}

/** A finished (not aborted) turn: add the statement, track it, persist the validation trail, record diagnostics and run the midpoint and gap checks. */
async function applyTurnResult(
  turnResult: _TurnResult,
  turn: _TurnCtx,
  run: { activeDebate: DebateSession; model: string; responderPover: _ModResult['responder']; crossRespondRound: number; focusPoint: _ModResult['focusPoint']; addressingLabel: _ModResult['addressing']; moderatorTrace: Record<string, unknown> },
  get: _Get, set: _Set, addTranscriptEntry: _AddEntry,
): Promise<void> {
  const { info, ctx, taxonomyBlock, commitBlock, concessionCandidateIds, pipelineInput, stageGenerate } = turn;
  const { activeDebate, model, responderPover, crossRespondRound, focusPoint, addressingLabel, moderatorTrace } = run;
  const { statement, taxonomyRefs, meta, validation, attempts, pipelineResult } = turnResult;

  // Enrich taxonomy refs with relevance scores from context injection
  enrichTaxonomyRefScores(ctx, taxonomyRefs);

  // Serialize source tracking for diagnostics display
  const relevanceSources = serializeNodeSourceMap(ctx.nodeSourceMap, taxonomyRefs);

  // Extract caveats: quality hints only, plus ungrounded claims from evidence stage
  const caveats = buildCaveatsFromValidation(validation, pipelineResult);

  addTranscriptEntry({
    type: 'statement',
    speaker: responderPover,
    content: statement,
    taxonomy_refs: taxonomyRefs,
    policy_refs: enrichPolicyRefs(meta.policy_refs, pipelineResult.draft as unknown as Record<string, unknown>),
    addressing: 'all',
    caveats,
    metadata: buildCrossRespondEntryMetadata(
      crossRespondRound, focusPoint, addressingLabel, moderatorTrace, meta as PoverResponseMeta & Record<string, unknown>,
      relevanceSources, validation, attempts, concessionCandidateIds, ctx,
    ),
  });

  trackDebateTurn(activeDebate.id, crossRespondRound, responderPover);

  // Persist validation trail + route clarifies_taxonomy hints
  persistValidationTrail(get, set, validation, attempts, get().activeDebate?.transcript.slice(-1)[0]?.id);

  await recordLastEntryDiagnosticsAndDrift(
    get().activeDebate?.transcript.slice(-1)[0],
    get, set, addTranscriptEntry, pipelineResult, model, taxonomyBlock, commitBlock,
    statement, responderPover, crossRespondRound, info, activeDebate,
    stageGenerate, pipelineInput, taxonomyRefs, meta,
  );
  // ── Neutral evaluation: midpoint checkpoint ──
  checkNeutralMidpointCheckpoint(get, set as any, addTranscriptEntry, crossRespondRound, activeDebate);

  await runGapInjectionCheck(get, set, addTranscriptEntry, activeDebate);
}

/** Post-turn tail: round records, post-round processing, release the driver and save. */
async function finishCrossRespondRound(activeDebate: DebateSession, responderPover: _ModResult['responder'], crossRespondRound: number, aiPovers: _AiPover[], get: _Get, set: _Set, addTranscriptEntry: _AddEntry, saveDebate: _SaveDebate): Promise<void> {
  getGlobalRecorder()?.record({ type: 'debate.round', component: 'debate-store', level: 'debug', debate_id: activeDebate.id, message: `Cross-respond turn complete, entering post-processing`, data: { round: crossRespondRound, speaker: responderPover, transcript_length: get().activeDebate?.transcript.length } });

  runPostRoundProcessing(get, set, addTranscriptEntry, aiPovers, crossRespondRound);

  // Auto-probing disabled — probing questions are available on demand via requestProbingQuestions()

  releaseDebateDriver();
  set({ debateGenerating: null });
  getGlobalRecorder()?.record({ type: 'debate.round', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: `Cross-respond round ${crossRespondRound} end` , data: { round: crossRespondRound } });
  await saveDebate('crossRespond:end');
}

// ── runPostRoundProcessing phase helpers (t/1848) ────────────────────
// runPostRoundProcessing was a single 73-complexity adaptive-staging hot-path.
// Its phases are extracted here as helpers (bodies moved verbatim; see ADR-007
// split pattern). ADR-003 record() calls stay inline in every catch. The
// adaptive_staging guard lives in runPostRoundProcessing; evaluateAdaptiveStaging
// runs only when it holds, so `!` non-null assertions there are sound.

function buildConcessionOpportunityCtx(lastConvSignal: any) {
  const co = lastConvSignal?.concession_opportunity;
  return { outcome: co?.outcome ?? 'none', strong_attacks_faced: co?.strong_attacks_faced ?? 0 };
}

function buildArgRedundancyCtx(signal: any) {
  const ar = signal?.argument_redundancy;
  return { avg_self_overlap: ar?.avg_self_overlap ?? 0, semantic_max_similarity: ar?.semantic_max_similarity };
}

function buildConvergenceSignalsCtx(lastConvSignal: any): SignalContext['convergenceSignals'] {
  return {
    argument_redundancy: buildArgRedundancyCtx(lastConvSignal),
    dialectical_engagement: { ratio: lastConvSignal?.dialectical_engagement?.ratio ?? 1 },
    position_drift: { drift: lastConvSignal?.position_drift?.drift ?? 0 },
    concession_opportunity: buildConcessionOpportunityCtx(lastConvSignal),
  };
}

/** Assemble the SignalContext from session data; also returns last-round claim count + last convergence signal. */
function buildPhaseSignalContext(
  postDebate: DebateSession,
  advanced: PhaseState,
  aiPovers: _AiPover[],
  crossRespondRound: number,
  an: { nodes: any[]; edges: any[] },
  recentConvSignals: any[],
): { signalCtx: SignalContext; lastClaimsAccepted: number; lastConvSignal: any } {
  const lastConvSignal = recentConvSignals.length > 0 ? recentConvSignals[recentConvSignals.length - 1] : null;
  const allStatements = postDebate.transcript
    .filter(e => e.type === 'statement' || e.type === 'opening')
    .map(e => {
      const meta = e.metadata as Record<string, unknown> | undefined;
      return {
        round: (meta?.round as number) ?? 0,
        speaker: e.speaker,
        text: e.content,
        extraction_status: 'ok' as const,
        claims_accepted: (meta?.extracted_claims_accepted as number) ?? 0,
        claims_rejected: 0,
        category_validity_ratio: 1.0,
      };
    });
  const lastRoundStatements = allStatements.filter(s => s.round === crossRespondRound);
  const lastClaimsAccepted = lastRoundStatements.reduce((sum, s) => sum + s.claims_accepted, 0);

  const signalCtx: SignalContext = {
    network: {
      nodes: an.nodes.map(n => ({
        id: n.id, speaker: n.speaker,
        computed_strength: n.computed_strength ?? 0.5,
        base_strength: n.base_strength,
        base_strength_category: n.bdi_category,
        argumentation_scheme: (an.edges.find(e => e.source === n.id))?.argumentation_scheme,
        taxonomy_refs: n.taxonomy_refs.map((id: unknown) => ({
          node_id: typeof id === 'string' ? id : (id as unknown as { node_id: string }).node_id,
          relevance: 'medium',
        })),
        turn_number: n.turn_number,
      })),
      edges: an.edges.filter(e => e.type === 'supports' || e.type === 'attacks').map(e => ({
        id: e.id, source: e.source, target: e.target, type: e.type as 'supports' | 'attacks',
        attack_type: e.attack_type, weight: e.weight ?? 0.5,
        scheme: e.scheme, argumentation_scheme: e.argumentation_scheme,
      })),
      nodeCount: an.nodes.length,
    },
    transcript: {
      currentRound: crossRespondRound,
      roundsInPhase: advanced.rounds_in_phase,
      activePovsCount: aiPovers.length,
      lastNRounds: (n: number) => {
        const maxRound = crossRespondRound;
        const minRound = Math.max(1, maxRound - n + 1);
        return allStatements.filter(s => s.round >= minRound && s.round <= maxRound);
      },
    },
    priorSignals: {
      get: (signalId: string, roundsBack: number) => getSignalValue(signalId, roundsBack),
      movingAverage: (signalId: string, windowSize: number) => movingAverageSignal(signalId, windowSize),
    },
    convergenceSignals: buildConvergenceSignalsCtx(lastConvSignal),
    processRewards: (postDebate.process_rewards ?? []).slice(-12).map(pr => ({
      round: pr.round, score: pr.score,
    })),
    phase: {
      current: advanced.current_phase,
      allPovsResponded: true,
      cruxNodes: detectCruxNodes(
        an.nodes.map(n => ({ id: n.id, speaker: n.speaker, computed_strength: n.computed_strength ?? 0.5, taxonomy_refs: [], turn_number: n.turn_number })),
        an.edges.filter(e => e.type === 'supports' || e.type === 'attacks').map(e => ({ id: e.id, source: e.source, target: e.target, type: e.type as 'supports' | 'attacks', weight: e.weight ?? 0.5 })),
      ),
      cruxResolution: (postDebate.crux_tracker ?? []).map(c => ({ id: c.id, state: c.state, support_polarity: c.support_polarity })),
      priorCruxClusters: advanced.prior_crux_clusters,
      regressionCount: advanced.regression_count,
      argumentationExitThreshold: advanced.argumentation_exit_threshold,
      concludingExitThreshold: advanced.concluding_exit_threshold,
    },
    extraction: {
      lastRoundStatus: 'ok',
      lastRoundClaimsAccepted: lastClaimsAccepted,
      lastRoundCategoryValidityRatio: 1.0,
    },
  };
  return { signalCtx, lastClaimsAccepted, lastConvSignal };
}

function sumPovNodeCounts(taxState: ReturnType<typeof useTaxonomyStore.getState>): number {
  return campKeysOf(taxState).reduce((sum, k) => sum + (campFile(taxState, k)?.nodes?.length ?? 0), 0);
}

/** Sum POV taxonomy nodes across camps (floored at 1) for the health-score denominator. */
function computeRelevantNodeCount(): number {
  return Math.max(1, sumPovNodeCounts(useTaxonomyStore.getState()));
}

/** Health score for early termination — per-speaker turn balance, recent taxonomy coverage, convergence. */
function computeAsHealthScore(postDebate: DebateSession, aiPovers: _AiPover[], recentConvSignals: any[]) {
  const turnCounts: Record<string, number> = {};
  for (const p of aiPovers) turnCounts[p] = 0;
  for (const e of postDebate.transcript) {
    if (e.type === 'statement' && e.speaker !== 'system' && e.speaker !== 'moderator') {
      turnCounts[e.speaker] = (turnCounts[e.speaker] ?? 0) + 1;
    }
  }
  const referencedIds = new Set<string>();
  for (const e of postDebate.transcript.slice(-6)) {
    for (const ref of e.taxonomy_refs) referencedIds.add(ref.node_id);
  }
  return computeDebateHealthScore(recentConvSignals.slice(-3), turnCounts, referencedIds.size, computeRelevantNodeCount());
}

function recordPeakTrackers(crossRespondRound: number, lastConvSignal: any, lastClaimsAccepted: number): void {
  if (lastConvSignal) {
    const peakEngagement = getSignalValue('_peak_engagement_ratio', 0) ?? 0;
    const currentEngagement = lastConvSignal.dialectical_engagement?.ratio ?? 0;
    if (currentEngagement > peakEngagement) {
      recordSignalHistory('_peak_engagement_ratio', crossRespondRound, currentEngagement);
    }
  }
  const peakClaims = getSignalValue('_peak_claims_per_round', 0) ?? 0;
  if (lastClaimsAccepted > peakClaims) {
    recordSignalHistory('_peak_claims_per_round', crossRespondRound, lastClaimsAccepted);
  }
}

function recordIndividualSignalValues(postDebate: DebateSession, signals: Signal[], signalCtx: SignalContext, crossRespondRound: number): void {
  for (const signal of signals) {
    if (!signal.enabled) continue;
    try {
      const val = Math.max(0, Math.min(1, signal.compute(signalCtx)));
      recordSignalHistory(signal.id, crossRespondRound, val);
    } catch (e) { getGlobalRecorder()?.record({ type: 'system.error', debate_id: postDebate.id, component: 'debate-store', level: 'warn', message: 'Phase signal computation failed', error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack } }); }
  }
}

/** Record signal-history entries (saturation/convergence, peak trackers, per-signal values) + per-round telemetry. */
function recordPhaseSignals(
  postDebate: DebateSession, signals: Signal[], signalCtx: SignalContext, advanced: PhaseState,
  crossRespondRound: number, lastConvSignal: any, lastClaimsAccepted: number,
  satScore: number, convScore: number, asHealthScore: ReturnType<typeof computeAsHealthScore>, result: any, config: PhaseTransitionConfig,
): void {
  recordSignalHistory('_argumentative_saturation_score', crossRespondRound, satScore);
  recordSignalHistory('_convergence_score', crossRespondRound, convScore);
  recordPeakTrackers(crossRespondRound, lastConvSignal, lastClaimsAccepted);
  recordIndividualSignalValues(postDebate, signals, signalCtx, crossRespondRound);

  // Flight recorder telemetry — per-round state snapshot for diagnostics
  getGlobalRecorder()?.record({
    type: 'debate.round', component: 'adaptive-staging', level: 'info',
    debate_id: postDebate.id,
    message: `Phase evaluation: ${advanced.current_phase} R${crossRespondRound}`,
    data: {
      round: crossRespondRound, phase: advanced.current_phase,
      rounds_in_phase: advanced.rounds_in_phase,
      total_rounds_elapsed: advanced.total_rounds_elapsed,
      saturation_score: satScore, convergence_score: convScore,
      argumentation_exit_threshold: advanced.argumentation_exit_threshold,
      concluding_exit_threshold: advanced.concluding_exit_threshold,
      health_score: asHealthScore, action: result.action,
      reason: result.reason, confidence_deferred: result.confidence_deferred,
      network_nodes: signalCtx.network.nodeCount,
      network_edges: signalCtx.network.edgeCount,
      api_calls_used: advanced.api_calls_used,
      maxTotalRounds: config.maxTotalRounds,
      transcript_length: postDebate.transcript.length,
    },
  });
}

function applyNonStepTransitionEntries(
  addTranscriptEntry: _AddEntry, prevPhase: string, newState: PhaseState, result: any,
): void {
  if (result.action === 'transition' || result.action === 'force_transition') {
    addTranscriptEntry({
      type: 'system', speaker: 'system',
      content: `[Phase transition] ${prevPhase} → ${newState.current_phase}: ${result.reason}`,
      taxonomy_refs: [],
      metadata: { adaptive_transition: true, from_phase: prevPhase, to_phase: newState.current_phase, reason: result.reason },
    });
  } else if (result.action === 'regress') {
    addTranscriptEntry({
      type: 'system', speaker: 'system',
      content: `[Phase regression] concluding → argumentation: ${result.reason}. Threshold ratcheted to ${(newState.argumentation_exit_threshold * 100).toFixed(0)}%.`,
      taxonomy_refs: [],
      metadata: { adaptive_regression: true, reason: result.reason, new_threshold: newState.argumentation_exit_threshold },
    });
  } else if (result.action === 'terminate') {
    addTranscriptEntry({
      type: 'system', speaker: 'system',
      content: `[Adaptive termination] ${result.reason}`,
      taxonomy_refs: [],
      metadata: { adaptive_termination: true, reason: result.reason },
    });
    newState.current_phase = 'terminated';
  }
}

/** Apply the phase-transition result (transcript entries + persist UI fields); skipped in step mode. */
function applyPhaseTransitionResult(
  get: _Get, set: _Set, addTranscriptEntry: _AddEntry,
  advanced: PhaseState, result: any, config: PhaseTransitionConfig, isStepMode: boolean | undefined, speakers: number,
): void {
  const prevPhase = advanced.current_phase;
  const newState = isStepMode ? advanced : applyTransition(advanced, result);

  if (!isStepMode) {
    applyNonStepTransitionEntries(addTranscriptEntry, prevPhase, newState, result);
  }

  // Persist updated phase state + UI convenience fields
  const freshPostDebate = get().activeDebate;
  if (freshPostDebate?.adaptive_staging) {
    freshPostDebate.adaptive_staging.phase_state = newState;
    // Write UI-facing fields for PhaseProgressBar
    const asObj = freshPostDebate.adaptive_staging as Record<string, unknown>;
    asObj.current_phase = newState.current_phase;
    asObj.rounds_in_phase = newState.rounds_in_phase;
    asObj.phase_progress = newState.total_rounds_elapsed / effectiveRoundCap(config, speakers); // t/3937: the engine's cap, not the preset
    asObj.approaching_transition = result.action === 'transition' || result.action === 'force_transition';
    asObj.rationale = result.reason;
    set({ activeDebate: { ...freshPostDebate } });
  }
}

function recordPhaseTransitionEntry(
  diag: ReturnType<typeof initAdaptiveDiagnostics>, result: any, advanced: PhaseState,
  crossRespondRound: number, currentPhaseStartRound: number,
): void {
  if (result.action === 'transition' || result.action === 'force_transition' || result.action === 'terminate') {
    diag.phases.push({
      phase: advanced.current_phase,
      rounds: Array.from({ length: crossRespondRound - currentPhaseStartRound + 1 }, (_, i) => currentPhaseStartRound + i),
      exit_reason: result.reason,
      force_active: result.force_active,
    });
  } else if (result.action === 'regress') {
    diag.regressions.push({ from_round: crossRespondRound, crux_id: 'unknown', threshold_after: advanced.argumentation_exit_threshold });
  }
}

function accumulateAdaptiveDiagnostics(
  postDebate: DebateSession, result: any, advanced: PhaseState, config: PhaseTransitionConfig,
  crossRespondRound: number, signalCtx: SignalContext, signals: Signal[], satScore: number, convScore: number,
): void {
  if (!postDebate.adaptive_staging_diagnostics) {
    postDebate.adaptive_staging_diagnostics = initAdaptiveDiagnostics();
  }
  const diag = postDebate.adaptive_staging_diagnostics;
  const currentPhaseStartRound = diag.phases.length > 0
    ? Math.max(...diag.phases[diag.phases.length - 1].rounds) + 1
    : 1;
  diag.total_predicate_evaluations++;
  if (result.confidence_deferred) diag.confidence_deferrals++;
  if (result.veto_active) diag.vetoes_fired++;
  if (result.force_active) diag.forces_fired++;
  diag.network_size_peak = Math.max(diag.network_size_peak, signalCtx.network.nodeCount);
  const phaseCtx = buildPhaseContext(advanced, config, satScore, convScore);
  diag.signal_telemetry.push(buildSignalTelemetry(advanced, signalCtx, signals, result, phaseCtx.phase_progress, 0));
  // `advanced.current_phase` is the phase we're exiting (the transition is applied below).
  recordPhaseTransitionEntry(diag, result, advanced, crossRespondRound, currentPhaseStartRound);
}

/** Evaluate + apply the adaptive-staging phase transition for one completed round. */
function evaluateAdaptiveStaging(get: _Get, set: _Set, addTranscriptEntry: _AddEntry, aiPovers: _AiPover[], crossRespondRound: number, postDebate: DebateSession): void {
  const asState = postDebate.adaptive_staging!.phase_state!;
  const weights = loadProvisionalWeights();
  const pacingPreset = weights.pacing_presets[postDebate.adaptive_staging!.pacing] ?? weights.pacing_presets.moderate;
  const config: PhaseTransitionConfig = {
    useAdaptiveStaging: true,
    maxTotalRounds: pacingPreset.maxTotalRounds,
    pacing: postDebate.adaptive_staging!.pacing,
    dialecticalStyle: 'adversarial',
    argumentationExitThreshold: asState.argumentation_exit_threshold,
    concludingExitThreshold: asState.concluding_exit_threshold,
    allowEarlyTermination: true,
    phaseBoundsOverride: postDebate.adaptive_staging!.phase_bounds_override,
  };

  // Advance round counter
  const advanced = advanceRound(asState);
  advanced.api_calls_used = (advanced.api_calls_used ?? 0) + 1;

  // Build signal context from session data
  const an = postDebate.argument_network ?? { nodes: [], edges: [] };
  const recentConvSignals = postDebate.convergence_signals ?? [];
  const { signalCtx, lastClaimsAccepted, lastConvSignal } = buildPhaseSignalContext(postDebate, advanced, aiPovers, crossRespondRound, an, recentConvSignals);

  const signals = buildSignalRegistry();
  const asHealthScore = computeAsHealthScore(postDebate, aiPovers, recentConvSignals);

  const result = evaluatePhaseTransition(advanced, signalCtx, signals, config, asHealthScore);
  getGlobalRecorder()?.record({ type: 'debate.round', component: 'adaptive-staging', level: 'debug', debate_id: postDebate.id, message: `Phase evaluation computed`, data: { round: crossRespondRound, action: result.action, reason: result.reason } });

  // Compute and record signal scores for history tracking
  const coldStart = advanced.rounds_in_phase < 2;
  const satScore = computeSaturationScore(signals, signalCtx, coldStart);
  const convScore = computeConvergenceScore(signalCtx, coldStart);
  recordPhaseSignals(postDebate, signals, signalCtx, advanced, crossRespondRound, lastConvSignal, lastClaimsAccepted, satScore, convScore, asHealthScore, result, config);

  // Accumulate adaptive_staging_diagnostics for the GUI per-round path (t/2423). The engine
  // batch loop (runAdaptiveCrossRespond) writes `diag` once at loop end, but GUI debates run
  // round-by-round through this function — so without accumulating here, the session never
  // carries adaptive_staging_diagnostics and termination_reason / convergence_score_at_termination
  // stay unpopulated on live sessions. Mutations land on postDebate, which applyPhaseTransitionResult
  // writes back in the same set().
  accumulateAdaptiveDiagnostics(postDebate, result, advanced, config, crossRespondRound, signalCtx, signals, satScore, convScore);

  // Apply transition (skipped in step mode — user controls phase manually)
  applyPhaseTransitionResult(get, set, addTranscriptEntry, advanced, result, config, postDebate.adaptive_staging!.step_mode, aiPovers.length);
}

function runPostRoundProcessing(get: _Get, set: _Set, addTranscriptEntry: _AddEntry, aiPovers: _AiPover[], crossRespondRound: number): void {
  const postDebate = get().activeDebate;
  if (!postDebate) return;
  try {
    pruneSessionData(postDebate);
    if (postDebate.moderator_state) pruneModeratorState(postDebate.moderator_state);

    // ── Adaptive staging: evaluate phase transition after each round ──
    if (postDebate.adaptive_staging?.enabled && postDebate.adaptive_staging.phase_state) {
      evaluateAdaptiveStaging(get, set, addTranscriptEntry, aiPovers, crossRespondRound, postDebate);
    } else {
      set({ activeDebate: { ...postDebate } });
    }
  } catch (postErr) {
    console.error('[crossRespond] Post-processing failed:', postErr);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'error', debate_id: postDebate.id, message: 'Cross-respond post-processing failed', data: { error: String(postErr), stack: (postErr as Error).stack?.slice(0, 500) } });
  }
}

async function computeGapTrigger(
  gapDebate: DebateSession, gapRound: number, currentRound: number,
): Promise<{ triggerType: 'scheduled' | 'responsive' | null; focusNodes: { id: string; label: string; description: string }[] | undefined }> {
  if (currentRound === gapRound && _gapInjectionCount === 0) {
    return { triggerType: 'scheduled', focusNodes: undefined };
  }
  if (!shouldRunGapCheck(currentRound, gapRound, _gapInjectionCount)) {
    return { triggerType: null, focusNodes: undefined };
  }
  const anNodes = gapDebate.argument_network?.nodes ?? [];
  const engagedIds = collectEngagedNodeIds(
    anNodes.map(n => ({ taxonomy_refs: (n.taxonomy_refs ?? []).map(id => ({ node_id: typeof id === 'string' ? id : (id as unknown as { node_id: string }).node_id })) })),
    gapDebate.transcript.map(e => ({ taxonomy_refs: (e.taxonomy_refs ?? []).map(r => ({ node_id: r.node_id })) })),
  );
  const allTaxNodes: { id: string; label: string; description: string }[] = [];
  for (const pov of campKeysOf(useTaxonomyStore.getState())) {
    const ctx = getTaxonomyContext(pov);
    for (const n of ctx.povNodes) {
      allTaxNodes.push({ id: n.id, label: n.label, description: n.description });
    }
  }
  const recentText = formatRecentTranscript(gapDebate.transcript, storeTopic(), 8, gapDebate.context_summaries);
  const query = `${gapDebate.topic.final}\n\n${recentText}`.slice(0, 500);
  const scores = scoreNodesLexical(query, allTaxNodes, []);
  const unengaged = findUnengagedHighRelevanceNodes(allTaxNodes, engagedIds, scores);
  if (unengaged.length > 0) {
    return { triggerType: 'responsive', focusNodes: unengaged.slice(0, 5) };
  }
  return { triggerType: null, focusNodes: undefined };
}

type GapFocusNode = { id: string; label: string; description: string };

/** One "[id] label (category) — pov" line per taxonomy node, in POV order. */
function buildGapSummaryLines(): string[] {
  const lines: string[] = [];
  for (const pov of campKeysOf(useTaxonomyStore.getState())) {
    for (const n of getTaxonomyContext(pov).povNodes) {
      lines.push(`[${n.id}] ${n.label} (${n.category ?? 'unknown'}) — ${pov}`);
    }
  }
  return lines;
}

function formatGapEntryContent(triggerType: 'scheduled' | 'responsive', gapArgs: GapArgument[]): string {
  const header = triggerType === 'scheduled' ? 'Mid-Debate Gap Analysis' : 'Responsive Gap Analysis';
  const gapContent = gapArgs.map((g, i) => `**Gap ${i + 1} (${g.gap_type}):** ${g.argument}\n*Why missing:* ${g.why_missing}`).join('\n\n');
  return `## ${header}\n\n${gapContent}`;
}

/** Adds the injection to the CURRENT active debate (re-read, since the generation awaited); a cleared debate is left alone. */
function appendGapInjection(get: _Get, set: _Set, injection: GapInjection): void {
  const freshGapDebate = get().activeDebate;
  if (!freshGapDebate) return;
  const existing = freshGapDebate.gap_injections ?? [];
  set({ activeDebate: { ...freshGapDebate, gap_injections: [...existing, injection] }, gapInjections: [...existing, injection] });
}

function recordGapInjectionEvent(activeDebate: DebateSession, triggerType: string, currentRound: number, gapArgs: GapArgument[], focusNodes: GapFocusNode[] | undefined): void {
  getGlobalRecorder()?.record({ type: 'state.change', debate_id: activeDebate?.id, component: 'gap-injection', level: 'info', message: `gap.${triggerType}`, data: { round: currentRound, args: gapArgs.length, focus: focusNodes?.length ?? 0, total_injections: _gapInjectionCount } });
}

export async function executeGapInjection(
  gapDebate: DebateSession, triggerType: 'scheduled' | 'responsive',
  focusNodes: GapFocusNode[] | undefined,
  currentRound: number, get: _Get, set: _Set, addTranscriptEntry: _AddEntry, activeDebate: DebateSession,
): Promise<void> {
  const gapModel = getConfiguredModel();
  const gapTranscript = formatRecentTranscript(gapDebate.transcript, storeTopic(), 20, gapDebate.context_summaries);
  const anTexts = (gapDebate.argument_network?.nodes || []).map(n => n.text);
  const gapPrompt = midDebateGapPrompt(storeTopic(), gapDebate.topic.final, gapTranscript, buildGapSummaryLines().slice(0, 80).join('\n'), anTexts, focusNodes);
  const { text: gapText } = await debateGenerateText('mid-debate gap analysis', gapPrompt, gapModel);
  const gapArgs = parseAIJson<{ gap_arguments: GapArgument[] }>(gapText)?.gap_arguments ?? [];
  if (gapArgs.length === 0) return;
  const gapEntryId = addTranscriptEntry({
    type: 'system', speaker: 'system',
    content: formatGapEntryContent(triggerType, gapArgs),
    taxonomy_refs: [],
    metadata: { gap_analysis: true, gap_arguments: gapArgs, trigger: triggerType, focus_nodes: focusNodes?.map(n => n.id) },
  });
  incrementGapInjectionCount();
  appendGapInjection(get, set, {
    round: currentRound, arguments: gapArgs, transcript_entry_id: gapEntryId, responses: [], trigger: triggerType,
    ...(focusNodes && { focus_nodes: focusNodes.map(n => n.id) }),
  });
  recordDiagnostic(get, set, gapEntryId, { prompt: gapPrompt, raw_response: gapText, model: gapModel });
  recordGapInjectionEvent(activeDebate, triggerType, currentRound, gapArgs, focusNodes);
}

async function runGapInjectionCheck(get: _Get, set: _Set, addTranscriptEntry: _AddEntry, activeDebate: DebateSession): Promise<void> {
  try {
    const gapDebate = get().activeDebate;
    if (gapDebate) {
      const totalRounds = get().initialCrossRespondRounds || 5;
      const gapRound = Math.ceil(totalRounds / 2) + 1;
      const currentRound = gapDebate.transcript.filter(e => e.type === 'statement').length;
      const { triggerType, focusNodes } = await computeGapTrigger(gapDebate, gapRound, currentRound);
      if (triggerType) {
        await executeGapInjection(gapDebate, triggerType, focusNodes, currentRound, get, set, addTranscriptEntry, activeDebate);
      }
    }
  } catch (gapErr) {
    getGlobalRecorder()?.record({
      type: 'system.error', debate_id: activeDebate?.id, component: 'debate-store', level: 'warn',
      message: 'Gap injection analysis failed',
      error: { name: (gapErr as Error).name ?? 'Error', message: String(gapErr), stack: (gapErr as Error).stack },
    });
    console.warn('[Gap Injection] Gap analysis failed (non-blocking):', gapErr);
    pushWarning(get, set, 'Gap analysis skipped this turn');
  }
}

function computeRoundAndPhase(activeDebate: DebateSession, aiPovers: _AiPover[], get: _Get, set: _Set): { crossRespondRound: number; phase: DebatePhase; totalRoundsForPhase: number } {
    const crossRespondRound = activeDebate.transcript.filter(e => e.type === 'statement').length + 1;
    const adaptiveStaging = activeDebate.adaptive_staging;
    let totalRoundsForPhase: number;
    let phase: DebatePhase;
    if (adaptiveStaging?.enabled) {
      const weights = loadProvisionalWeights();
      const pacingPreset = weights.pacing_presets[adaptiveStaging.pacing] ?? weights.pacing_presets.moderate;
      const config: PhaseTransitionConfig = {
        useAdaptiveStaging: true,
        maxTotalRounds: pacingPreset.maxTotalRounds,
        pacing: adaptiveStaging.pacing,
        dialecticalStyle: 'adversarial',
        argumentationExitThreshold: pacingPreset.argumentationExit,
        concludingExitThreshold: pacingPreset.concludingExit,
        allowEarlyTermination: true,
        phaseBoundsOverride: adaptiveStaging.phase_bounds_override,
      };
      totalRoundsForPhase = effectiveRoundCap(config, aiPovers.length); // t/3937: the engine's cap, in turns
      if (!adaptiveStaging.phase_state) { // initialize phase state on first round
        adaptiveStaging.phase_state = initPhaseState(config);
        set({ activeDebate: { ...activeDebate } });
      }
      phase = adaptiveStaging.phase_state.current_phase;
    } else {
      totalRoundsForPhase = get().initialCrossRespondRounds || 5;
      phase = getDebatePhase(crossRespondRound, totalRoundsForPhase * 3);
    }
    getGlobalRecorder()?.record({ type: 'debate.round', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: `Cross-respond round ${crossRespondRound} start`, data: { round: crossRespondRound, phase, speakers: aiPovers } });
  return { crossRespondRound, phase, totalRoundsForPhase };
}

// ── runPostTerminationTurn phase helpers (t/1848) ────────────────────
// runPostTerminationTurn was a single 55-complexity terminated-debate final-statement
// fast path. Its phases are extracted here as helpers (bodies moved verbatim; see
// ADR-007 split pattern). Control flow uses early returns; the two `return true`
// exit points (debate-switched abort + normal completion) are preserved.

/** True when the debate is already terminated/closed (eligible for a final-statement fast path). */
function isPostTerminationEligible(activeDebate: DebateSession): boolean {
  return !!(activeDebate.phase === 'closed'
    || (activeDebate as unknown as Record<string, unknown>).adaptive_staging
      && ((activeDebate as unknown as Record<string, unknown>).adaptive_staging as Record<string, unknown>)?.phase_state
      && ((activeDebate as unknown as Record<string, unknown>).adaptive_staging as Record<string, unknown> & { phase_state: { current_phase: string } }).phase_state.current_phase === 'terminated');
}

/** POVers who have not spoken in the last round (walking the transcript back to the last phase/round marker). */
function findLastRoundMissingResponders(activeDebate: DebateSession, aiPovers: _AiPover[]): _AiPover[] {
  const lastRoundSpeakers = new Set<string>();
  for (let j = activeDebate.transcript.length - 1; j >= 0; j--) {
    const e = activeDebate.transcript[j];
    if ((e.type as string) === 'statement') lastRoundSpeakers.add(e.speaker);
    else if (e.type === 'system' && /\[Phase|Moderator|Round/.test(e.content)) break;
    else if ((e.type as string) !== 'statement' && e.type !== 'system') break;
  }
  return aiPovers.filter(p => !lastRoundSpeakers.has(p));
}

/** Turns since the responder last played a CONCEDE move (its total turn count if never). */
function countTurnsSinceLastConcession(activeDebate: DebateSession, responderPover: _AiPover): number {
  const ptDebaterTurns = activeDebate.transcript
    .filter(e => e.speaker === responderPover && ((e.type as string) === 'statement' || e.type === 'opening'));
  let ptTurnsSinceLastConcession = ptDebaterTurns.length;
  for (let i = ptDebaterTurns.length - 1; i >= 0; i--) {
    const moves = ((ptDebaterTurns[i].metadata as Record<string, unknown>)?.move_types as (string | MoveAnnotation)[]) ?? [];
    if (moves.some(m => getMoveName(m).includes('CONCEDE'))) {
      ptTurnsSinceLastConcession = ptDebaterTurns.length - 1 - i;
      break;
    }
  }
  return ptTurnsSinceLastConcession;
}

/** Per-stage model overrides for a debate (undefined when unset). */
function resolveStageModels(activeDebate: DebateSession) {
  return {
    briefModel: activeDebate.stage_models?.brief || undefined,
    planModel: activeDebate.stage_models?.plan || undefined,
    citeModel: activeDebate.stage_models?.cite || undefined,
  };
}

function buildPtConcessionHint(activeDebate: DebateSession, responderPover: _AiPover): { concessionHint: string; priorConceded: string[] } {
  const priorConceded = activeDebate.commitments?.[responderPover]?.conceded ?? [];
  const concessionAN = activeDebate.argument_network;
  const concessionHint = concessionAN
    ? formatConcessionCandidatesHint(concessionAN.nodes, concessionAN.edges, responderPover, priorConceded)
    : '';
  return { concessionHint, priorConceded };
}

/** Build the prompt-context blocks for a responder's post-termination turn. */
async function buildPostTerminationContextBlocks(
  activeDebate: DebateSession,
  responderPover: _AiPover,
  info: _PoverInfo,
  ctx: Awaited<ReturnType<typeof getRelevantTaxonomyContext>>,
  get: _Get,
): Promise<{ commitBlock: string; establishedBlock: string; edgeBlock: string; concessionHint: string; taxonomyBlock: string }> {
  const speakerClaims = (activeDebate.argument_network?.nodes || []).filter(n => n.speaker === responderPover);
  const commitBlock = formatCommitments(
    activeDebate.commitments?.[responderPover] || { asserted: [], conceded: [], challenged: [] },
    speakerClaims,
  );
  const allANNodes = (activeDebate.argument_network?.nodes || []).map(n => ({
    id: n.id, text: n.text, speaker: storeSeatLabel(n.speaker),
  }));
  const establishedBlock = formatEstablishedPoints(allANNodes, info.label, storeTopic(), 10);
  const edgeBlock = formatDebaterEdgeContext(info.pov);
  const { concessionHint } = buildPtConcessionHint(activeDebate, responderPover);
  const crVocab = get().vocabularyTerms;
  const crVocabBlock = crVocab
    ? '\n' + formatVocabularyContextIn(storeTopic(), { pov: info.pov, standardizedTerms: crVocab.standardized, colloquialTerms: crVocab.colloquial })
    : '';
  const taxonomyBlock = formatTaxonomyContext(ctx, info.pov, undefined, { ...await desktopPolicyOptions(activeDebate, ctx), camps: storeTopic() }) + crVocabBlock;
  return { commitBlock, establishedBlock, edgeBlock, concessionHint, taxonomyBlock };
}

/** Assemble the TurnPipelineInput for a responder's post-termination final statement. */
export async function buildPostTerminationPipelineInput(
  activeDebate: DebateSession,
  responderPover: _AiPover,
  info: _PoverInfo,
  topic: string,
  model: string,
  currentTranscript: string,
  ctx: Awaited<ReturnType<typeof getRelevantTaxonomyContext>>,
  phase: DebatePhase,
  focusPoint: string,
  addressingLabel: string,
  get: _Get,
  round: number,
): Promise<{ pipelineInput: TurnPipelineInput; taxonomyBlock: string; commitBlock: string }> {
  const { commitBlock, establishedBlock, edgeBlock, concessionHint, taxonomyBlock } = await buildPostTerminationContextBlocks(activeDebate, responderPover, info, ctx, get);
  const crDocAnalysis = activeDebate.document_analysis;
  const priorMoves = activeDebate.transcript
    .filter(e => e.speaker === responderPover && e.metadata)
    .flatMap(e => {
      const mt = (e.metadata as Record<string, unknown>)?.move_types;
      return Array.isArray(mt) ? mt.map(m => getMoveName(m)) : [];
    })
    .slice(-6);
  const priorRefs = activeDebate.transcript
    .filter(e => e.speaker === responderPover && e.type !== 'opening')
    .slice(-2)
    .flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id));
  const availablePovNodeIds = [...getSelectableNodeIds()]; // t/4355: offer selectable ids only
  const debaterGapHint = formatGapHint(activeDebate.gap_injections);
  const [evidenceIndex, docTitles] = await Promise.all([getSourceEvidenceIndex(), getDocTitles()]);
  const ptTurnsSinceLastConcession = countTurnsSinceLastConcession(activeDebate, responderPover);
  const stageModels = resolveStageModels(activeDebate);

  const pipelineInput: TurnPipelineInput = {
    label: info.label,
    pov: info.pov,
    personality: info.personality,
    ...seatSouls(activeDebate, responderPover), // t/3975: soul + opponentSouls
    camps: storeTopic(),
    topic,
    domainPhrase: storeTopic().domainPhrase,
    taxonomyContext: taxonomyBlock,
    commitmentContext: commitBlock,
    establishedPoints: establishedBlock,
    edgeContext: edgeBlock,
    concessionHint: concessionHint + debaterGapHint,
    recentTranscript: currentTranscript,
    focusPoint,
    addressing: addressingLabel,
    phase,
    round, // t/2577: as in buildTurnPipelineContext
    priorMoves,
    priorRefs,
    availablePovNodeIds,
    turnsSinceLastConcession: ptTurnsSinceLastConcession,
    pendingIntervention: undefined,
    sourceContent: crDocAnalysis ? undefined : (activeDebate.source_content || undefined),
    documentAnalysis: crDocAnalysis,
    audience: activeDebate.audience,
    model: getSpeakerModel(activeDebate, responderPover, model),
    briefModel: stageModels.briefModel,
    planModel: stageModels.planModel,
    citeModel: stageModels.citeModel,
    sourceEvidenceIndex: evidenceIndex as TurnPipelineInput['sourceEvidenceIndex'],
    docTitles: docTitles as TurnPipelineInput['docTitles'],
    background: activeDebate.topic?.background || undefined,
  };
  return { pipelineInput, taxonomyBlock, commitBlock };
}

/** Record per-entry diagnostics for a completed post-termination turn. */
function recordPostTerminationDiagnostics(
  get: _Get, set: _Set, lastEntryId: string,
  pipelineResult: Awaited<ReturnType<typeof runTurnPipeline>>,
  model: string, taxonomyBlock: string, commitBlock: string,
): void {
  const draftDiag = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft');
  const topicAlignDiagTerm = pipelineResult.topicAlignmentResult
    ? {
      topic_aligned: pipelineResult.topicAlignmentResult.topic_aligned,
      repaired: pipelineResult.topicAlignmentResult.repaired || undefined,
      draft_attempt: pipelineResult.topicAlignmentResult.draft_attempt,
      scope_used: get().activeDebate?.topic?.scope ?? null,
    }
    : undefined;
  recordDiagnostic(get, set, lastEntryId, {
    prompt: draftDiag?.raw_response ?? pipelineResult.final_text,
    raw_response: pipelineResult.final_text,
    model,
    taxonomy_context: taxonomyBlock,
    commitment_context: commitBlock || undefined,
    stage_diagnostics: pipelineResult.stage_diagnostics,
    topic_alignment: topicAlignDiagTerm,
    quality_gate: pipelineResult.qualityGateResult,
  });
}

function enrichPtTaxonomyRefs(ctx: Awaited<ReturnType<typeof getRelevantTaxonomyContext>>, taxonomyRefs: { node_id: string; relevance_score?: number }[]): void {
  if (ctx.nodeScores) {
    for (const ref of taxonomyRefs) {
      const score = ctx.nodeScores.get(ref.node_id);
      if (score != null) ref.relevance_score = score;
    }
  }
}

async function runPostTerminationTurn(activeDebate: DebateSession, aiPovers: _AiPover[], topic: string, model: string, get: _Get, set: _Set, isStillValid: () => boolean, addTranscriptEntry: _AddEntry, saveDebate: _SaveDebate): Promise<boolean> {
  if (!isPostTerminationEligible(activeDebate)) return false;
  // Find debaters who haven't spoken in the last round
  const missingPovers = findLastRoundMissingResponders(activeDebate, aiPovers);
  if (missingPovers.length === 0) return false;

  // Use the first missing pover and jump straight to step 2 (response generation)
  const responderPover = missingPovers[0];
  const crossRespondRound = activeDebate.transcript.filter(e => e.type === 'statement').length + 1;
  const phase = 'concluding';
  const focusPoint = 'Give your final statement on this debate.';
  const addressingLabel = 'all';
  set({ debateGenerating: responderPover, debateActivity: `${storeSeatLabel(responderPover)} is preparing...`, debateStepStartedAt: Date.now() });

  const info = seatSouls(activeDebate, responderPover).soul; // t/3975
  const currentTranscript = formatRecentTranscript(get().activeDebate!.transcript, storeTopic(), 8, get().activeDebate!.context_summaries);
  const ctx = await getRelevantTaxonomyContext(info.pov, topic, currentTranscript);
  const { pipelineInput, taxonomyBlock, commitBlock } = await buildPostTerminationPipelineInput(activeDebate, responderPover, info, topic, model, currentTranscript, ctx, phase, focusPoint, addressingLabel, get, crossRespondRound);

  const stageGenerate = makeStageGenerate(set as (partial: Record<string, unknown>) => void, getSpeakerModel(activeDebate, responderPover, model), servedTurnRecorder(get, set, responderPover));
  const pipelineResult = await runTurnPipeline(pipelineInput, stageGenerate);
  if (!isStillValid()) { releaseDebateDriver(); set({ debateGenerating: null }); getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'debate.ended', data: { reason: 'debate_switched' } }); return true; }

  const { statement, taxonomyRefs, meta } = parsePoverResponse(pipelineResult.final_text ?? '');
  enrichPtTaxonomyRefs(ctx, taxonomyRefs);
  const relevanceSources = serializeNodeSourceMap(ctx.nodeSourceMap, taxonomyRefs);
  addTranscriptEntry({
    type: 'statement',
    speaker: responderPover,
    content: statement,
    taxonomy_refs: taxonomyRefs,
    policy_refs: meta.policy_refs,
    addressing: addressingLabel,
    metadata: { ...meta, round: crossRespondRound, moderator_trace: { selected: info.label, selection_reason: 'post_termination_final_statement' }, relevance_sources: relevanceSources, injection_manifest: ctx.injectionManifest },
  });
  const lastEntry = get().activeDebate?.transcript.slice(-1)[0];
  if (lastEntry) {
    recordPostTerminationDiagnostics(get, set, lastEntry.id, pipelineResult, model, taxonomyBlock, commitBlock);
    void extractClaimsAndUpdateAN(statement, responderPover, lastEntry.id, taxonomyRefs.map(r => r.node_id), get, set, meta.my_claims);
    await summarizeTranscriptEntry(lastEntry.id, statement, info.label, model, get, set);
  }
  releaseDebateDriver();
  set({ debateGenerating: null });
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'debate.ended', data: { reason: 'post_termination_complete' } });
  await saveDebate('crossRespond:postTermination');
  return true;
}


// ── buildTurnPipelineContext helpers ─────────────────────────────────────────

function buildSpeakerAndNetworkData(activeDebate: DebateSession, responderPover: _AiPover) {
  const anNodes = activeDebate.argument_network?.nodes || [];
  const speakerClaims = anNodes.filter(n => n.speaker === responderPover);
  const allANNodes = anNodes.map(n => ({
    id: n.id, text: n.text,
    speaker: storeSeatLabel(n.speaker),
  }));
  const commitmentRecord = activeDebate.commitments?.[responderPover] || { asserted: [], conceded: [], challenged: [] };
  const priorConceded = commitmentRecord.conceded ?? [];
  return { speakerClaims, allANNodes, commitmentRecord, priorConceded };
}

function resolveTopicFields(activeDebate: DebateSession) {
  return {
    background: activeDebate.topic?.background || undefined,
    topicScope: activeDebate.topic?.scope ?? undefined,
  };
}

function resolveSourceContent(crDocAnalysis: DebateSession['document_analysis'], activeDebate: DebateSession): string | undefined {
  return crDocAnalysis ? undefined : (activeDebate.source_content || undefined);
}

export async function buildTurnPipelineContext(responderPover: _ModResult['responder'], activeDebate: DebateSession, topic: string, model: string, intervention: _ModResult['intervention'], interventionBriefInjection: _ModResult['interventionBriefInjection'], focusPoint: _ModResult['focusPoint'], addressingLabel: _ModResult['addressing'], phase: DebatePhase, get: _Get, set: _Set, round?: number) {
  set({ debateGenerating: responderPover, debateActivity: `${storeSeatLabel(responderPover)} is preparing...`, debateStepStartedAt: Date.now() });

  const crSouls = seatSouls(activeDebate, responderPover); // t/3975
  const info = crSouls.soul;
  const currentTranscript = formatRecentTranscript(get().activeDebate!.transcript, storeTopic(), 8, get().activeDebate!.context_summaries);
  const ctx = await getRelevantTaxonomyContext(info.pov, topic, currentTranscript);
  const { speakerClaims, allANNodes, commitmentRecord, priorConceded } = buildSpeakerAndNetworkData(activeDebate, responderPover);
  const commitBlock = formatCommitments(commitmentRecord, speakerClaims);
  const establishedBlock = formatEstablishedPoints(allANNodes, info.label, storeTopic(), 10);
  const edgeBlock = formatDebaterEdgeContext(info.pov);

  const concessionAN = activeDebate.argument_network;
  const concessionHint = concessionAN
    ? formatConcessionCandidatesHint(concessionAN.nodes, concessionAN.edges, responderPover, priorConceded)
    : '';
  const concessionCandidateIds = concessionHint
    ? concessionAN!.nodes
        .filter(n => n.speaker !== responderPover)
        .filter(n => (n.computed_strength ?? n.base_strength ?? 0) >= 0.65)
        .filter(n => !concessionAN!.edges.some(e => e.type === 'attacks' && concessionAN!.nodes.find(x => x.id === e.source)?.speaker === responderPover && e.target === n.id))
        .filter(n => !priorConceded.includes(n.id) && !priorConceded.includes(n.text))
        .sort((a, b) => (b.computed_strength ?? 0) - (a.computed_strength ?? 0))
        .slice(0, 2)
        .map(n => n.id)
    : [];

  const crVocab = get().vocabularyTerms;
  const crVocabBlock = crVocab
    ? '\n' + formatVocabularyContextIn(storeTopic(), { pov: info.pov, standardizedTerms: crVocab.standardized, colloquialTerms: crVocab.colloquial })
    : '';
  const taxonomyBlock = formatTaxonomyContext(ctx, info.pov, undefined, { ...await desktopPolicyOptions(activeDebate, ctx), camps: storeTopic() }) + crVocabBlock;
  const crDocAnalysis = activeDebate.document_analysis;

  const priorMoves = activeDebate.transcript
    .filter(e => e.speaker === responderPover && e.metadata)
    .flatMap(e => {
      const mt = (e.metadata as Record<string, unknown>)?.move_types;
      return Array.isArray(mt) ? mt.map(m => getMoveName(m)) : [];
    })
    .slice(-6);

  const priorRefs = activeDebate.transcript
    .filter(e => e.speaker === responderPover && e.type !== 'opening')
    .slice(-2)
    .flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id));

  const availablePovNodeIds = [...getSelectableNodeIds()]; // t/4355: offer selectable ids only
  const debaterGapHint = formatGapHint(activeDebate.gap_injections);
  const pendingInterventionData = intervention ? (() => {
    const moveConfig = MOVE_RESPONSE_CONFIG[intervention.move as keyof typeof MOVE_RESPONSE_CONFIG];
    const targetLabel = storeSeatLabel(intervention.target_debater);
    const isTargeted = targetLabel.toLowerCase() === info.label.toLowerCase();
    return {
      move: intervention.move,
      family: intervention.family,
      targetDebater: targetLabel,
      responseField: moveConfig?.field ?? undefined,
      responseSchema: moveConfig?.schema ?? undefined,
      directResponsePattern: DIRECT_RESPONSE_PATTERNS[intervention.move as keyof typeof DIRECT_RESPONSE_PATTERNS] ?? undefined,
      isTargeted,
    };
  })() : undefined;

  const [evidenceIndex, docTitles] = await Promise.all([getSourceEvidenceIndex(), getDocTitles()]);

  const lastOpponentEntry = (activeDebate.transcript ?? [])
    .filter(e => e.speaker !== responderPover && e.speaker !== 'system' && e.speaker !== 'user' && e.type !== 'opening')
    .slice(-1)[0];
  const lastOpponentStatement = lastOpponentEntry
    ? (typeof lastOpponentEntry.content === 'string' ? lastOpponentEntry.content : JSON.stringify(lastOpponentEntry.content))
    : undefined;

  const crTurnsSinceLastConcession = countTurnsSinceLastConcession(activeDebate, responderPover);
  const { background, topicScope } = resolveTopicFields(activeDebate);

  const pipelineInput: TurnPipelineInput = {
    label: info.label,
    pov: info.pov,
    personality: info.personality,
    ...crSouls, // t/3975: soul + opponentSouls
    camps: storeTopic(),
    topic,
    domainPhrase: storeTopic().domainPhrase,
    taxonomyContext: taxonomyBlock,
    commitmentContext: commitBlock,
    establishedPoints: establishedBlock,
    edgeContext: edgeBlock,
    concessionHint: concessionHint + debaterGapHint + interventionBriefInjection,
    recentTranscript: currentTranscript,
    focusPoint,
    addressing: addressingLabel,
    phase,
    round, // t/2577: the draft-quality check prompts show the real round (t/2575), not the default 3
    priorMoves,
    priorRefs,
    availablePovNodeIds,
    turnsSinceLastConcession: crTurnsSinceLastConcession,
    pendingIntervention: pendingInterventionData,
    sourceContent: resolveSourceContent(crDocAnalysis, activeDebate),
    documentAnalysis: crDocAnalysis,
    audience: activeDebate.audience,
    model: getSpeakerModel(activeDebate, responderPover, model),
    ...resolveStageModels(activeDebate),
    sourceEvidenceIndex: evidenceIndex as TurnPipelineInput['sourceEvidenceIndex'],
    docTitles: docTitles as TurnPipelineInput['docTitles'],
    background,
    topicScope,
    preCheckModel: draftOwnModel(activeDebate, model) ?? resolveTurnValidationConfig(undefined).preCheckModel,
    lastOpponentStatement,
    ...opponentNodeFields(lastOpponentEntry), // t/2360 (t/2330): the nodes the opponent's last statement rests on, so the desktop app reads the same metric the engine does
  };

  const stageGenerate = makeStageGenerate(set as (partial: Record<string, unknown>) => void, getSpeakerModel(activeDebate, responderPover, model), servedTurnRecorder(get, set, responderPover));
  return { info, ctx, taxonomyBlock, commitBlock, concessionCandidateIds, pipelineInput, stageGenerate };
}

// ── buildModeratorTrace / runModeratorStep helpers ──────────────────────────

function buildCandidateScores(
  anNodes: NonNullable<DebateSession['argument_network']>['nodes'],
  aiPovers: _AiPover[],
  lastSpeaker: Exclude<SpeakerId, 'user'> | undefined,
) {
  return aiPovers
    .filter(p => p !== lastSpeaker)
    .map((p, i) => {
      const poverClaims = anNodes.filter(n => n.speaker === p);
      const scoredClaims = poverClaims.filter(n => n.computed_strength != null);
      const avgStrength = scoredClaims.length > 0
        ? scoredClaims.reduce((sum, n) => sum + n.computed_strength!, 0) / scoredClaims.length
        : null;
      return { debater: storeSeatLabel(p), computed_strength: avgStrength, claim_count: poverClaims.length, scored_count: scoredClaims.length, rank: i + 1 };
    });
}

function buildCommitmentSnapshot(
  aiPovers: _AiPover[],
  commitments: DebateSession['commitments'],
): Record<string, unknown> {
  return Object.fromEntries(
    aiPovers.map(p => [
      storeSeatLabel(p),
      {
        asserted: (commitments?.[p]?.asserted ?? []).length,
        conceded: (commitments?.[p]?.conceded ?? []).length,
        challenged: (commitments?.[p]?.challenged ?? []).length,
      },
    ])
  );
}

function resolveLastSpeakerLabel(lastSpeaker: Exclude<SpeakerId, 'user'> | undefined): string | null {
  if (!lastSpeaker) return null;
  return storeSeatLabel(lastSpeaker);
}

function resolveConvergenceScore(activeDebate: DebateSession): number | null {
  return activeDebate.convergence_tracker?.issues?.[0]?.convergence ?? null;
}

function shouldRetryModerator(retryable: boolean, err: unknown, modPass: number, cooldownMs: number, remainingMs: number, maxRetries: number, retryCap: number): boolean {
  return retryable && !isPauseError(err) && modPass < maxRetries && cooldownMs <= remainingMs && cooldownMs <= retryCap;
}

function handleModeratorTerminalError(err: unknown, activeDebate: DebateSession, get: _Get, set: _Set): null {
  getGlobalRecorder()?.record({
    type: 'system.error',
    debate_id: activeDebate?.id,
    component: 'debate-store',
    level: 'error',
    message: 'Cross-respond moderator selection failed',
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
  releaseDebateDriver();
  set({ debateProgress: null });
  if (isPauseError(err)) { // the daily limit or a billing failure (t/1554)
    set({ debateError: pauseMessageFor(err), dailyLimitPaused: true, debateGenerating: null });
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'debate.paused', data: { reason: 'daily_token_limit' } });
  } else {
    set({ debateError: stopLineOr(err, 'choice of who responds', `Cross-respond selection failed: ${mapErrorToUserMessage(err, { kind: 'ai' })}`), debateRetryAction: 'crossRespond', debateGenerating: null });
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'debate.ended', data: { reason: 'error', error: String(err) } });
  }
  return null;
}

async function handleModeratorAgreementEarly(
  activeDebate: DebateSession, crossRespondRound: number, phase: DebatePhase,
  modResult: Awaited<ReturnType<typeof runModeratorSelection>>,
  get: _Get, set: _Set, saveDebate: _SaveDebate,
): Promise<null> {
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'Agreement detected — skipping debater turn', data: { round: crossRespondRound, phase, focus: modResult.focusPoint } });
  const freshDebate = get().activeDebate;
  if (freshDebate) {
    set({ activeDebate: { ...freshDebate, moderator_state: modResult.modState } });
  }
  releaseDebateDriver();
  set({ debateGenerating: null });
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'debate.ended', data: { reason: 'agreement_detected', round: crossRespondRound } });
  await saveDebate('crossRespond:agreement');
  return null;
}

function buildModeratorTrace(activeDebate: DebateSession, aiPovers: _AiPover[], responderPover: _ModResult['responder'], focusPoint: _ModResult['focusPoint'], modResult: _ModResult, modState: ModeratorState, engineValidation: import('@lib/debate/types').EngineValidationResult, selectionResult: SelectionResult | null, healthScore: _ModResult['healthScore']): Record<string, unknown> {
  const anNodes = activeDebate.argument_network?.nodes ?? [];
  const lastSpeakerEntry = [...activeDebate.transcript].reverse().find(
    (e) => (e.type === 'statement' || e.type === 'opening') && e.speaker !== 'user' && e.speaker !== 'system',
  );
  const lastSpeaker = lastSpeakerEntry?.speaker as Exclude<SpeakerId, 'user'> | undefined;
  return {
    selected: storeSeatLabel(responderPover),
    excluded_last_speaker: resolveLastSpeakerLabel(lastSpeaker),
    candidates: buildCandidateScores(anNodes, aiPovers, lastSpeaker),
    convergence_score: resolveConvergenceScore(activeDebate),
    convergence_triggered: false,
    commitment_snapshot: buildCommitmentSnapshot(aiPovers, activeDebate.commitments),
    selection_reason: 'moderator_ai_selection',
    focus_point: focusPoint,
    selection_prompt: modResult.diagnostics.selectionPrompt,
    selection_response: modResult.diagnostics.selectionResponse,
    health_score: healthScore.value,
    health_components: healthScore.components,
    health_trend: healthScore.trend,
    ...buildInterventionTrace(selectionResult, engineValidation),
    budget_remaining: modState.budget_remaining,
    budget_total: modState.budget_total,
    cooldown_rounds_left: Math.max(0, modState.required_gap - modState.rounds_since_last_intervention),
    burden_per_debater: { ...modState.burden_per_debater },
  };
}

// t/3053: bounded backoff around moderator selection.
const MAX_MOD_RETRIES = 2;
const MOD_RETRY_BUDGET_MS = 2 * 60 * 1000;
const MOD_RETRY_CAP_MS = 30_000;

/** The selection finished but the debate was switched or ended meanwhile: stop the round. */
function abortAfterModerator(activeDebate: DebateSession, set: _Set): null {
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'crossRespond aborted post-moderator — debate no longer valid' });
  releaseDebateDriver(); set({ debateProgress: null }); return null;
}

/** What to do about a failed selection call: it was cancelled, it is terminal, or it is worth another pass after `cooldownMs`. */
function classifyModeratorFailure(err: unknown, modPass: number, modStartedAt: number): 'cancelled' | 'terminal' | { cooldownMs: number } {
  if (isCancellationError(err)) return 'cancelled';
  const { retryable } = classifyAiRetry(err);
  const cooldownMs = parseRetryAfterMs(err) ?? 5000;
  const remainingMs = MOD_RETRY_BUDGET_MS - (Date.now() - modStartedAt);
  return shouldRetryModerator(retryable, err, modPass, cooldownMs, remainingMs, MAX_MOD_RETRIES, MOD_RETRY_CAP_MS) ? { cooldownMs } : 'terminal';
}

// Exported for its characterization test (t/1574).
export async function runModeratorStep(selectionInput: ModeratorSelectionInput, selectionCallbacks: ModeratorSelectionCallbacks, activeDebate: DebateSession, crossRespondRound: number, phase: DebatePhase, isStillValid: () => boolean, get: _Get, set: _Set, saveDebate: _SaveDebate): Promise<_ModResult | null> {
  const modStartedAt = Date.now();
  let modResult!: Awaited<ReturnType<typeof runModeratorSelection>>;
  for (let modPass = 0; ; modPass++) {
    try {
      modResult = await runModeratorSelection(selectionInput, selectionCallbacks);
      if (!isStillValid()) return abortAfterModerator(activeDebate, set);
      set({ debateProgress: null });
      break;
    } catch (err) {
      const failure = classifyModeratorFailure(err, modPass, modStartedAt);
      if (failure === 'cancelled') { releaseDebateDriver(); set({ debateGenerating: null, debateActivity: null, debateProgress: null }); return null; }
      if (failure === 'terminal') return handleModeratorTerminalError(err, activeDebate, get, set);
      getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', debate_id: activeDebate.id, message: 'Cross-respond moderator selection rate-limited — backing off', data: { round: crossRespondRound, attempt: modPass + 1, retry_in_ms: failure.cooldownMs } });
      set({ debateProgress: { attempt: modPass + 1, maxRetries: MAX_MOD_RETRIES, backoffSeconds: Math.ceil(failure.cooldownMs / 1000), phase: 'retry' } });
      await new Promise(resolve => setTimeout(resolve, failure.cooldownMs));
      if (!isStillValid()) { releaseDebateDriver(); set({ debateGenerating: null, debateProgress: null }); return null; }
    }
  }
  if (modResult.earlyReturn && modResult.agreementDetected) {
    return handleModeratorAgreementEarly(activeDebate, crossRespondRound, phase, modResult, get, set, saveDebate);
  }
  return modResult;
}
