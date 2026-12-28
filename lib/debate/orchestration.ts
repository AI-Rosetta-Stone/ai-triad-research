// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Shared debate orchestration logic — extracted from useDebateStore and
 * debateEngine to eliminate dual-maintained code. Both consumers delegate
 * to these functions via callbacks for AI calls and state management.
 *
 * Follows the same pattern as turnPipeline.ts (StageGenerateFn callbacks).
 */

import type {
  SpeakerId,
  TranscriptEntry,
  ArgumentNetworkNode,
  ArgumentNetworkEdge,
  ConvergenceSignals,
  ModeratorState,
  ModeratorIntervention,
  SelectionResult,
  EngineValidationResult,
  DebateHealthScore,
  InterventionMove,
  DebatePhase,
  DebateAudience,
  ModeratorMode,
  GapInjection,
  UnansweredClaimEntry,
  DialecticalDiagnostic,
} from './types.js';

import {
  initModeratorState,
  updateModeratorState,
  computeDebateHealthScore,
  updateSliBreaches,
  computeTriggerEvaluationContext,
  formatTriggerContext,
  getConcludingResponder,
} from './moderator.js';

import { moderatorSelectionPrompt, selectReframingMetaphor } from './prompts.js';

import {
  formatArgumentNetworkContext,
  formatUnansweredClaimsHint,
  formatSpecifyHint,
} from './argumentNetwork.js';
import { effectiveCamp } from './argumentNetwork/utils.js';
import { loadProvisionalWeights } from './phaseTransitions.js';

import { parseJsonRobust, formatRecentTranscript, getMoveName } from './helpers.js';
import type { MoveAnnotation } from './helpers.js';
import type { GenerateOptions } from './aiAdapter.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { applyEngineFloor, checkModeratorDormancy } from './moderatorEngineTriggers.js';
import type { CampSlice } from './campSlice.js';
import { askModerator, fireConcludingCommit, fireCruxFocus, firePickedIntervention, firePolicyChallenge, seatLabelIn } from './moderatorInterventions.js';
import type { Debater, ModeratorTurn, SelectionDraft } from './moderatorInterventions.js';

/** Stage 2, the turn itself. */
export * from './turnRetry.js';

// ── Callback Interfaces ─────────────────────────────────

export type GenerateFn = (
  prompt: string,
  model: string,
  options: GenerateOptions,
  label: string,
) => Promise<string>;

export interface ModeratorSelectionCallbacks {
  generate: GenerateFn;
  addEntry(entry: Omit<TranscriptEntry, 'id' | 'timestamp'>): string;
  progress(phase: string, speaker?: string, message?: string): void;
  warn(context: string, err: unknown, recovery: string): void;
  formatEdgeContext(activePovers: string[]): { text: string; edges_used?: unknown[] };
  isAborted?(): boolean;
  computeEmbedding?(text: string): Promise<number[]>;
}

// ── Input / Output Types ────────────────────────────────

export interface ModeratorSelectionInput {
  /** The debate topic's camps (t/2880): the recent-exchange text names speakers by their seat labels. */
  camps: CampSlice;
  round: number;
  phase: DebatePhase;
  activePovers: Exclude<SpeakerId, 'user'>[];
  totalRounds: number;
  model: string;
  audience?: DebateAudience;
  /** Moderator strategy; absent means standard behavior. */
  moderatorMode?: ModeratorMode;
  /** Dialectical style — gates phase/orchestration behaviour (e.g. suppresses COMMIT in socratic). */
  dialecticalStyle?: import('./types/phase.js').DialecticalStyle;
  sourceDocSummary?: string;
  /** Final resolution text — used to anchor the moderator's interventions
   *  to the resolution's specific subjects rather than abstractions. */
  resolution?: string;
  /** Decomposition of the resolution into atomic clauses, set by
   *  runClarification. The moderator labels each intervention with the
   *  clause number it concerns. */
  resolutionClauses?: string[];
  /** Topic-drift state derived from recent convergence_signals. Surfaced to
   *  the moderator's selection prompt to bias toward REDIRECT when the
   *  debate has drifted from the resolution. */
  topicDriftState?: {
    /** Latest ArCo phase_mean across same-phase turns (0..1). */
    phaseMeanSimilarity?: number;
    /** True when phase_mean is below ARCO_DRIFT_THRESHOLD. */
    driftWarning: boolean;
    /** 1-based clause indices that have been engaged with in the last N turns. */
    coveredClauses: number[];
    /** 1-based clause indices that have NOT yet been engaged. */
    uncoveredClauses: number[];
    /** Count of recent consecutive turns with no_clause_engaged === true. */
    consecutiveOffClause: number;
  };
  transcript: ReadonlyArray<TranscriptEntry>;
  contextSummaries?: { up_to_entry_id: string; summary: string; tier?: string }[];
  argumentNetwork?: { nodes: ArgumentNetworkNode[]; edges: ArgumentNetworkEdge[] };
  convergenceSignals?: ConvergenceSignals[];
  unansweredLedger?: UnansweredClaimEntry[];
  gapInjections?: GapInjection[];
  commitments?: Record<string, { asserted?: unknown[]; conceded?: unknown[]; challenged?: unknown[] }>;
  existingModState?: ModeratorState | null;
  /** POV info lookup: poverId → { label, pov } */
  poverInfo: Record<string, { label: string; pov: string; personality?: string }>;
  /** Crux tracker from session — used by CRUX_FOCUS trigger detection. */
  cruxTracker?: ReadonlyArray<{ id: string; description: string; identified_turn: number; state: string; disagreement_type?: string; attacking_claim_ids: string[]; speakers_involved: SpeakerId[] }>;
  /** Claim text lookup for contested term extraction (AN node id → text). */
  claimTexts?: Record<string, string>;
  /** Taxonomy node embeddings for REVOICE propositional gate. */
  nodeEmbeddings?: Record<string, { vector: number[] }>;
}

export interface ModeratorSelectionResult {
  responder: Exclude<SpeakerId, 'user'>;
  focusPoint: string;
  addressing: string;
  agreementDetected: boolean;
  selectionResult: Partial<SelectionResult>;
  intervention?: ModeratorIntervention;
  engineValidation?: EngineValidationResult;
  interventionBriefInjection: string;
  /** Moderator state with health score appended but NOT yet updated for this round's intervention. Callers must call updateModeratorState() at end of round. */
  modState: ModeratorState;
  healthScore: DebateHealthScore;
  diagnostics: {
    selectionPrompt: string;
    selectionResponse: string;
    selectionElapsed: number;
    edgeContextLength: number;
    anContextLength: number;
    qbafContextLength: number;
    edgesUsed?: unknown[];
    recentScheme?: string | null;
    metaphorReframeOffered?: string | null;
  };
  /** null if the response was parsed successfully; set to the error if parsing failed */
  selectionParseError?: unknown;
  /** True if agreement was detected and a system entry was added */
  earlyReturn: boolean;
}

const DIALECTICAL_DISAGREEMENT_TYPES = new Set<DialecticalDiagnostic['disagreement_type']>([
  'empirical', 'causal', 'definitional', 'normative', 'mixed', 'unclear',
]);

/** Normalize untrusted moderator JSON into a complete, reviewable diagnostic. */
export function parseDialecticalDiagnostic(raw: unknown, fallbackCrux: string): DialecticalDiagnostic {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const optionalText = (candidate: unknown): string | null => {
    if (typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 2_000) : null;
  };
  const focusedCrux = optionalText(value.focused_crux)
    ?? (fallbackCrux.trim() || 'No focused crux identified');
  const rawType = typeof value.disagreement_type === 'string'
    ? value.disagreement_type.trim().toLowerCase()
    : 'unclear';
  const disagreementType = DIALECTICAL_DISAGREEMENT_TYPES.has(rawType as DialecticalDiagnostic['disagreement_type'])
    ? rawType as DialecticalDiagnostic['disagreement_type']
    : 'unclear';

  return {
    focused_crux: focusedCrux.slice(0, 2_000),
    disagreement_type: disagreementType,
    premise_under_examination: optionalText(value.premise_under_examination),
    distinction_or_analogy_tested: optionalText(value.distinction_or_analogy_tested),
    unresolved_outcome: optionalText(value.unresolved_outcome),
  };
}

// ── Shared Helper: Build Moderator Context ──────────────

function buildQbafContext(an: { nodes: ArgumentNetworkNode[]; edges: ArgumentNetworkEdge[] }, poverInfo: Record<string, { label: string }>): string {
  if (!an.nodes.some(n => n.computed_strength != null)) return '';
  const addressed = new Set(an.edges.map(e => e.target));
  const unaddressed = an.nodes
    .filter(n => n.computed_strength != null && !addressed.has(n.id))
    .sort((a, b) => (b.computed_strength ?? 0) - (a.computed_strength ?? 0))
    .slice(0, 5);
  if (unaddressed.length === 0) return '';
  return '\n\n=== STRONGEST UNADDRESSED CLAIMS (by QBAF strength) ===\n'
    + 'Prioritize these — they are well-supported but no one has responded to them yet.\n'
    + 'Claims marked [unscored] have default strength (0.5) — their actual strength is unknown pending human review.\n'
    + 'Claims marked [low-confidence] are Belief claims where AI scoring reliability is poor — weight them carefully.\n'
    + unaddressed.map(n => {
      const unscoredTag = n.scoring_method === 'unscored' ? ' [unscored]' : '';
      const bdiTag = n.bdi_category ? ` ${n.bdi_category[0].toUpperCase()}` : '';
      const confTag = n.bdi_confidence != null && n.bdi_confidence < 0.5 ? ' [low-confidence]' : '';
      return `- ${n.id} (${poverInfo[effectiveCamp(n)]?.label ?? effectiveCamp(n)},${bdiTag}, strength ${n.computed_strength!.toFixed(2)}${unscoredTag}${confTag}): ${n.text}`;
    }).join('\n');
}

function buildGapHint(gapInjections?: GapInjection[]): string {
  if (!gapInjections || gapInjections.length === 0) return '';
  const last = gapInjections[gapInjections.length - 1];
  const transcriptEntry = last.transcript_entry_id;
  if (!transcriptEntry) return '';
  return `\n\n## Identified Debate Gaps (unaddressed)\nThe following gaps were identified mid-debate but have NOT yet been substantively addressed by any debater. Prioritize steering the conversation toward these:\n- Gap injection from round ${last.round ?? '?'}: See transcript for details.\n`;
}

function findRecentScheme(an?: { edges: ArgumentNetworkEdge[] }): string | null {
  if (!an) return null;
  return an.edges
    .filter(e => e.argumentation_scheme && e.argumentation_scheme !== 'OTHER')
    .slice(-1)[0]?.argumentation_scheme ?? null;
}

function checkMetaphorReframe(
  round: number,
  transcript: ReadonlyArray<TranscriptEntry>,
  an?: { edges: ArgumentNetworkEdge[] },
  camps?: CampSlice,
): ReturnType<typeof selectReframingMetaphor> {
  if (round < 4) return null;
  const last3Moves = transcript
    .filter(e => e.speaker !== 'system' && e.speaker !== 'user' && e.speaker !== 'moderator')
    .slice(-3)
    .flatMap(e => ((e.metadata as Record<string, unknown>)?.move_types as (string | MoveAnnotation)[] ?? []))
    .map(m => getMoveName(m));
  const concedeDist = last3Moves.filter(m => m === 'CONCEDE').length;
  const distinguishDist = last3Moves.filter(m => m === 'DISTINGUISH').length;
  const isStalling = (concedeDist >= 2 && distinguishDist >= 2) || last3Moves.length === 0;
  const recentAgreement = transcript
    .filter(e => e.speaker === 'system')
    .some(e => e.content.includes('agreement'));

  if (!isStalling && !recentAgreement) return null;

  const usedSources = (an?.edges ?? [])
    .filter(e => e.argumentation_scheme === 'ARGUMENT_FROM_METAPHOR')
    .map(e => e.warrant ?? '')
    .filter(Boolean);
  return selectReframingMetaphor(usedSources, round, camps);
}

/** Build the moderator's topic-anchoring context block. Emits a section
 *  describing the resolution, its clauses, current ArCo phase mean, and which
 *  clauses are covered vs. uncovered — so the moderator can prefer REDIRECT
 *  to an unaddressed clause when the debate has drifted. */
function buildTopicAnchoringBlock(
  resolution: string | undefined,
  clauses: string[] | undefined,
  drift: ModeratorSelectionInput['topicDriftState'],
): string {
  if (!resolution) return '';
  const clauseLines = (clauses && clauses.length > 0)
    ? `\nClauses:\n${clauses.map((c, i) => `  ${i + 1}. ${c}`).join('\n')}`
    : '';
  const driftLine = drift ? describeDrift(drift) : '';
  const directive = drift && (drift.driftWarning || drift.consecutiveOffClause >= 2) && drift.uncoveredClauses.length > 0
    ? `\n\nDIRECTIVE: The debate has drifted from the resolution. Strongly prefer a REDIRECT intervention targeting an uncovered clause (specifically: clause ${drift.uncoveredClauses[0]}). Do NOT simply summarize the current off-clause discussion as the new topic.`
    : '';
  return `\n=== TOPIC ANCHORING STATE ===\nResolution: "${resolution}"${clauseLines}${driftLine}${directive}\n`;
}

function describeDrift(drift: NonNullable<ModeratorSelectionInput['topicDriftState']>): string {
  const phaseMean = drift.phaseMeanSimilarity != null ? drift.phaseMeanSimilarity.toFixed(2) : 'n/a';
  const warn = drift.driftWarning ? ' [DRIFT WARNING]' : '';
  const covered = drift.coveredClauses.length > 0 ? drift.coveredClauses.join(', ') : 'none';
  const uncovered = drift.uncoveredClauses.length > 0 ? drift.uncoveredClauses.join(', ') : 'none';
  return `\nDrift state: phase_mean_similarity=${phaseMean}${warn}; clauses covered=[${covered}]; clauses uncovered=[${uncovered}]; consecutive_off_clause_turns=${drift.consecutiveOffClause}`;
}

// ── Main Orchestration Function ─────────────────────────

/** The text blocks the selection prompt is built from. */
interface SelectionContext {
  activeLabels: string[];
  recentTranscript: string;
  edgeContext: string;
  edgesUsed?: unknown[];
  anContext: string;
  qbafContext: string;
  hints: string;
  recentScheme: string | null;
  metaphorReframe: ReturnType<typeof selectReframingMetaphor>;
  triggerBlock: string;
}

export async function runModeratorSelection(
  input: ModeratorSelectionInput,
  callbacks: ModeratorSelectionCallbacks,
): Promise<ModeratorSelectionResult> {
  const { round, activePovers, transcript, camps } = input;
  const activeLabels = activePovers.map(p => input.poverInfo[p].label);
  const recentTranscript = formatRecentTranscript(
    transcript as TranscriptEntry[], camps, 8, input.contextSummaries,
    { includeTaxonomyRefs: false, maxChars: loadProvisionalWeights().network.moderator_recent_exchange_max_chars },
  );

  const modState = restoreModeratorState(input);
  const turnCounts = countTurns(input);
  const healthScore = scoreHealth(input, modState, turnCounts);
  const turn: ModeratorTurn = { input, callbacks, modState, turnCounts, healthScore };
  const context = buildSelectionContext(turn, activeLabels, recentTranscript);
  const concludingTarget = findConcludingTarget(turn);

  const draft: SelectionDraft = {
    responder: null, focusPoint: 'Continue the discussion', addressing: 'general', agreementDetected: false, selectionResult: {},
    interventionBriefInjection: '', selectionPrompt: '', selectionText: '', selectionElapsed: 0,
  };
  if (concludingTarget) {
    await fireConcludingCommit(turn, draft, concludingTarget);
  } else if (!await firePolicyChallenge(turn, draft) && !fireCruxFocus(turn, draft)) {
    const early = await selectWithModel(turn, draft, context);
    if (early) return early;
  }

  const lastSpeaker = findLastSpeaker(transcript);
  if (round >= 3 && !draft.intervention) draft.responder = findUnderrepresented(turn, lastSpeaker) ?? draft.responder;

  return {
    responder: settleResponder(input, draft, lastSpeaker),
    focusPoint: draft.focusPoint,
    addressing: draft.addressing,
    agreementDetected: draft.agreementDetected,
    selectionResult: draft.selectionResult,
    intervention: draft.intervention,
    engineValidation: draft.engineValidation,
    interventionBriefInjection: draft.interventionBriefInjection,
    modState,
    healthScore,
    diagnostics: describeSelection(draft, context),
    selectionParseError: draft.selectionParseError,
    earlyReturn: false,
  };
}

// Initialize or restore moderator state
function restoreModeratorState({ existingModState, totalRounds, activePovers, round, phase }: ModeratorSelectionInput): ModeratorState {
  const modState: ModeratorState = existingModState
    ? { ...existingModState }
    : initModeratorState(totalRounds, activePovers);
  modState.round = round;
  modState.phase = phase;
  return modState;
}

// Compute turn counts
function countTurns({ activePovers, transcript, poverInfo }: ModeratorSelectionInput): Record<string, number> {
  const turnCounts: Record<string, number> = {};
  for (const p of activePovers) turnCounts[p] = 0;
  for (const e of transcript) {
    if (isTurn(e) && e.speaker !== 'system' && e.speaker !== 'moderator') {
      const key = turnCounts[e.speaker] != null ? e.speaker : poverInfo[e.speaker]?.label;
      if (key != null && turnCounts[key] != null) turnCounts[key]++;
    }
  }
  return turnCounts;
}

// Compute debate health score
function scoreHealth({ convergenceSignals, transcript, argumentNetwork: an }: ModeratorSelectionInput, modState: ModeratorState, turnCounts: Record<string, number>): DebateHealthScore {
  const recentSignals = (convergenceSignals ?? []).slice(-3);
  const citedNodeIds = new Set(
    (transcript as TranscriptEntry[]).flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id)),
  );
  const relevantNodeCount = Math.max(an?.nodes?.length ?? 1, 1);
  const healthScore = computeDebateHealthScore(recentSignals, turnCounts, citedNodeIds.size, relevantNodeCount);
  if (modState.health_history.length > 0) {
    const prev = modState.health_history[modState.health_history.length - 1];
    healthScore.trend = healthScore.value - prev.value;
  }
  healthScore.consecutive_decline = modState.consecutive_decline;
  modState.health_history.push(healthScore);
  updateSliBreaches(healthScore, modState);
  return healthScore;
}

// Build context blocks
function buildSelectionContext({ input, callbacks, modState, turnCounts }: ModeratorTurn, activeLabels: string[], recentTranscript: string): SelectionContext {
  const { argumentNetwork: an, round } = input;
  const { text: edgeContext, edges_used: edgesUsed } = callbacks.formatEdgeContext(activeLabels);
  const anContext = describeNetwork(an, input.poverInfo);
  const qbafContext = an ? buildQbafContext(an, input.poverInfo) : '';
  const ledgerHint = formatUnansweredClaimsHint(input.unansweredLedger ?? [], round);
  const specifyHint = an ? formatSpecifyHint(an.nodes, an.edges) : '';
  const gapHint = buildGapHint(input.gapInjections);
  const recentScheme = findRecentScheme(an);
  const metaphorReframe = checkMetaphorReframe(round, input.transcript, an, input.camps);

  const triggerCtx = computeTriggerEvaluationContext(modState, turnCounts);
  const triggerBlock = formatTriggerContext(triggerCtx);
  return { activeLabels, recentTranscript, edgeContext, edgesUsed, anContext, qbafContext, hints: ledgerHint + specifyHint + gapHint, recentScheme, metaphorReframe, triggerBlock };
}

function describeNetwork(an: ModeratorSelectionInput['argumentNetwork'], poverInfo: ModeratorSelectionInput['poverInfo']): string {
  if (!an || an.nodes.length === 0) return '';
  const netCfg = loadProvisionalWeights().network;
  return formatArgumentNetworkContext(
    an.nodes.map(n => ({ id: n.id, text: n.text, speaker: poverInfo[n.speaker]?.label || n.speaker, computed_strength: n.computed_strength })),
    an.edges,
    { recent: netCfg.moderator_context_recent_claims, strongest: netCfg.moderator_context_strongest_claims, unaddressed: netCfg.moderator_context_unaddressed_claims },
  );
}

/** The debater whose closing COMMIT is due, if the debate is closing. */
function findConcludingTarget({ input, modState }: ModeratorTurn): SpeakerId | null {
  const { activePovers } = input;
  // ── Synthesis COMMIT automation ──
  // Suppressed for socratic: aporia phase has no consensus telos, so forced COMMIT moves are wrong.
  if (input.phase !== 'concluding' || input.dialecticalStyle === 'socratic') return null;
  const concludingTarget = getConcludingResponder(modState, activePovers, input.transcript as TranscriptEntry[]);

  const commitReceivedBy = [...new Set(modState.intervention_history.filter(h => h.move === 'COMMIT').map(h => h.target))];
  getGlobalRecorder()?.record({
    type: 'debate.closure_eligible', component: 'orchestration', level: 'info',
    message: `closure_eligible: ${commitReceivedBy.length}/${activePovers.length} povers committed`,
    data: {
      commit_received_by: commitReceivedBy,
      total_povers: activePovers.length,
      eligible: concludingTarget === null,
    },
  });
  return concludingTarget;
}

// ── Stage 1: Enhanced moderator selection ──
/** Let the model pick the debater, and an intervention. Returns a result only when the round ends here: agreement, or stopped by the user. */
async function selectWithModel(turn: ModeratorTurn, draft: SelectionDraft, context: SelectionContext): Promise<ModeratorSelectionResult | null> {
  const { input, callbacks, modState, healthScore } = turn;
  const { round, activePovers, poverInfo } = input;
  draft.selectionPrompt = buildSelectionPrompt(input, context);

  const selectionStart = Date.now();
  draft.selectionText = await askModerator(turn, draft.selectionPrompt, `Round ${round}: Moderator selection`);
  draft.selectionElapsed = Date.now() - selectionStart;

  if (callbacks.isAborted?.()) {
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'orchestration', level: 'info', message: `Round ${round}: Moderator selection aborted after generate` });
    return buildEarlyReturn(modState, healthScore, activePovers[0], poverInfo);
  }

  try {
    readSelection(turn, draft);
    if (draft.agreementDetected) return endOnAgreement(turn, draft, context);
    applyFloor(turn, draft);
    const stopped = await firePickedIntervention(turn, draft);
    return stopped ? buildEarlyReturn(modState, healthScore, activePovers[0], poverInfo) : null;
  } catch (err) {
    draft.selectionParseError = err;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'orchestration', level: 'warn', message: 'Moderator selection parse failed — falling back to least-recently-spoken', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    callbacks.warn('Parsing moderator selection', err, 'Falling back to least-recently-spoken debater');
    return null;
  }
}

function buildSelectionPrompt(input: ModeratorSelectionInput, context: SelectionContext): string {
  const topicAnchoringBlock = buildTopicAnchoringBlock(input.resolution, input.resolutionClauses, input.topicDriftState);
  return moderatorSelectionPrompt(
    input.camps,
    context.recentTranscript, context.activeLabels,
    context.edgeContext + context.anContext + context.qbafContext + context.hints,
    context.triggerBlock,
    context.recentScheme ?? undefined, context.metaphorReframe, input.phase, input.audience,
    input.sourceDocSummary,
    topicAnchoringBlock,
    input.moderatorMode,
  );
}

function readSelection({ input }: ModeratorTurn, draft: SelectionDraft): void {
  const { activePovers, poverInfo } = input;
  const parsed = parseJsonRobust(draft.selectionText) as Record<string, unknown>;
  const labelMap: Record<string, Debater> = {};
  for (const p of activePovers) {
    labelMap[p] = p;
    labelMap[poverInfo[p].label.toLowerCase()] = p;
    labelMap[poverInfo[p].label] = p;
  }
  draft.responder = labelMap[String(parsed.responder ?? '').toLowerCase()] ?? null;
  draft.focusPoint = (parsed.focus_point as string) ?? draft.focusPoint;
  draft.addressing = (parsed.addressing as string) ?? 'general';
  draft.agreementDetected = !!parsed.agreement_detected;
  if (draft.agreementDetected) draft.agreementDetected = passesAgreementGate(input);

  draft.selectionResult = {
    responder: draft.responder ?? activePovers[0],
    addressing: draft.addressing as SpeakerId | 'general',
    focus_point: draft.focusPoint,
    agreement_detected: draft.agreementDetected,
    drift_detected: !!parsed.drift_detected,
    intervene: !!parsed.intervene,
    suggested_move: parsed.suggested_move as InterventionMove | undefined,
    target_debater: labelMap[String(parsed.target_debater ?? '').toLowerCase()] ?? undefined,
    trigger_reasoning: parsed.trigger_reasoning as string | undefined,
    trigger_evidence: parsed.trigger_evidence as SelectionResult['trigger_evidence'] | undefined,
    dialectical_diagnostic: readDiagnostic(input.moderatorMode, parsed.dialectical_diagnostic, draft.focusPoint),
  };
}

function readDiagnostic(moderatorMode: ModeratorMode | undefined, raw: unknown, focusPoint: string): DialecticalDiagnostic | undefined {
  return (moderatorMode === 'talmudic' || moderatorMode === 'socratic')
    ? parseDialecticalDiagnostic(raw, focusPoint)
    : undefined;
}

// Deterministic agreement gate: override LLM when structural conditions aren't met.
// Concession on a sub-point != full position convergence.
function passesAgreementGate(input: ModeratorSelectionInput): boolean {
  const message = findTooEarly(input) ?? findWrongPhase(input) ?? findTooFewConcessions(input) ?? findOutstandingClaims(input);
  if (message === null) return true;
  getGlobalRecorder()?.record({ type: 'debate.moderate', component: 'agreement-gate', level: 'info', message });
  return false;
}

// Gate 1: too early — positions aren't developed enough for genuine convergence
function findTooEarly({ transcript, activePovers }: ModeratorSelectionInput): string | null {
  const MIN_ROUNDS_FOR_AGREEMENT = 4;
  const statementsCount = (transcript as TranscriptEntry[])
    .filter(e => e.type === 'statement').length;
  const roundsCompleted = Math.floor(statementsCount / Math.max(1, activePovers.length));
  return roundsCompleted < MIN_ROUNDS_FOR_AGREEMENT
    ? `Agreement overridden: too early (round ${roundsCompleted} < ${MIN_ROUNDS_FOR_AGREEMENT})`
    : null;
}

// Gate 2: phase guard — agreement only valid during concluding phase
function findWrongPhase({ phase }: ModeratorSelectionInput): string | null {
  return phase !== 'concluding' ? `Agreement overridden: phase is '${phase}', not 'concluding'` : null;
}

// Gate 3: commitment-store check — require concessions from 2+ debaters
function findTooFewConcessions({ commitments, activePovers }: ModeratorSelectionInput): string | null {
  if (!commitments) return null;
  const poversWithConcessions = activePovers.filter(p => {
    const c = commitments[p];
    return c && Array.isArray(c.conceded) && c.conceded.length > 0;
  });
  return poversWithConcessions.length < 2
    ? `Agreement overridden: only ${poversWithConcessions.length} debater(s) have conceded (need 2+)`
    : null;
}

// Gate 4: unanswered claims — can't agree while questions are outstanding
function findOutstandingClaims({ unansweredLedger }: ModeratorSelectionInput): string | null {
  const outstanding = (unansweredLedger ?? []).filter(u => u.addressed_round == null);
  return outstanding.length > 0
    ? `Agreement overridden: ${outstanding.length} unanswered claim(s) outstanding`
    : null;
}

function endOnAgreement({ input, callbacks, modState, healthScore }: ModeratorTurn, draft: SelectionDraft, context: SelectionContext): ModeratorSelectionResult {
  const { round, phase } = input;
  const { focusPoint, addressing, selectionResult } = draft;
  const responder = draft.responder ?? input.activePovers[0];
  callbacks.addEntry({
    type: 'system',
    speaker: 'system',
    content: `[Round ${round}] Moderator detected broad agreement. ${focusPoint ? `Focus: ${focusPoint}` : ''}`,
    taxonomy_refs: [],
  });

  updateModeratorState(modState, undefined, {
    proceed: false,
    validated_move: selectionResult.suggested_move ?? ('PIN' as InterventionMove),
    validated_family: 'elicitation',
    validated_target: responder,
  }, round, phase);

  return {
    responder,
    focusPoint,
    addressing,
    agreementDetected: true,
    selectionResult,
    interventionBriefInjection: '',
    modState,
    healthScore,
    diagnostics: describeSelection(draft, context),
    earlyReturn: true,
  };
}

// ── Engine floor + dormancy check (t/3513) — see moderatorEngineTriggers.ts ──
function applyFloor({ input, modState }: ModeratorTurn, draft: SelectionDraft): void {
  const { round, phase, moderatorMode, poverInfo } = input;
  draft.selectionResult = applyEngineFloor(draft.selectionResult, {
    round, phase, moderatorMode, dialecticalStyle: input.dialecticalStyle,
    responder: draft.selectionResult.responder ?? input.activePovers[0],
    convergenceSignals: input.convergenceSignals ?? [], unansweredLedger: input.unansweredLedger ?? [],
    modState, labelOf: id => seatLabelIn(poverInfo, id),
  });
  checkModeratorDormancy(modState, phase);
}

function describeSelection(draft: SelectionDraft, { edgeContext, anContext, qbafContext, edgesUsed, recentScheme, metaphorReframe }: SelectionContext): ModeratorSelectionResult['diagnostics'] {
  return {
    selectionPrompt: draft.selectionPrompt, selectionResponse: draft.selectionText, selectionElapsed: draft.selectionElapsed,
    edgeContextLength: edgeContext.length, anContextLength: anContext.length,
    qbafContextLength: qbafContext.length, edgesUsed,
    recentScheme, metaphorReframeOffered: metaphorReframe?.source ?? null,
  };
}

function findLastSpeaker(transcript: ReadonlyArray<TranscriptEntry>): Debater | undefined {
  const lastSpeakerEntry = [...transcript].reverse().find(
    (e) => isTurn(e) && isDebater(e.speaker),
  );
  return lastSpeakerEntry?.speaker as Debater | undefined;
}

function isTurn({ type }: TranscriptEntry): boolean {
  return type === 'statement' || type === 'opening';
}

function isDebater(speaker: TranscriptEntry['speaker']): boolean {
  return speaker !== 'user' && speaker !== 'system' && speaker !== 'moderator';
}

// Participation floor: force-select any speaker below 50% of mean turn count after round 3
function findUnderrepresented({ input, turnCounts }: ModeratorTurn, lastSpeaker: Debater | undefined): Debater | undefined {
  const counts = input.activePovers.map(p => turnCounts[p] ?? 0);
  const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
  const threshold = Math.max(1, Math.floor(mean * 0.5));
  return input.activePovers
    .find(p => (turnCounts[p] ?? 0) < threshold && p !== lastSpeaker);
}

// Enforce turn alternation: never select the last speaker
function settleResponder({ activePovers, transcript }: ModeratorSelectionInput, { responder, intervention }: SelectionDraft, lastSpeaker: Debater | undefined): Debater {
  if (responder && activePovers.includes(responder) && (responder !== lastSpeaker || intervention)) return responder;
  const alternatives = activePovers.filter(p => p !== lastSpeaker);
  if (alternatives.length === 0) return activePovers[0];
  // Pick least-recently-spoken
  const lastSpoke = new Map<string, number>();
  transcript.forEach((e, i) => {
    if (isDebater(e.speaker)) lastSpoke.set(e.speaker, i);
  });
  return alternatives.reduce((best, p) =>
    (lastSpoke.get(p) ?? -1) < (lastSpoke.get(best) ?? -1) ? p : best,
  );
}

function buildEarlyReturn(
  modState: ModeratorState,
  healthScore: DebateHealthScore,
  fallbackResponder: Exclude<SpeakerId, 'user'>,
  _poverInfo: Record<string, { label: string }>,
): ModeratorSelectionResult {
  return {
    responder: fallbackResponder,
    focusPoint: '',
    addressing: 'general',
    agreementDetected: false,
    selectionResult: {},
    interventionBriefInjection: '',
    modState,
    healthScore,
    diagnostics: {
      selectionPrompt: '', selectionResponse: '', selectionElapsed: 0,
      edgeContextLength: 0, anContextLength: 0, qbafContextLength: 0,
    },
    earlyReturn: true,
  };
}
