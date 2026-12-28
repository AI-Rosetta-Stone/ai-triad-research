// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The four ways a moderator steps in during runModeratorSelection (moved out of orchestration.ts, t/3656): the closing
 * COMMIT, the policy challenge, the crux focus, and the move the model picks. Each fills in the SelectionDraft.
 */

import type {
  SpeakerId,
  TranscriptEntry,
  ModeratorIntervention,
  ModeratorState,
  SelectionResult,
  EngineValidationResult,
  DebateHealthScore,
  InterventionMetadata,
  InterventionMove,
} from './types.js';
import type { ModeratorSelectionInput, ModeratorSelectionCallbacks } from './orchestration.js';
import {
  validateRecommendation,
  buildIntervention,
  buildInterventionBriefInjection,
  shouldFirePolicyChallenge,
  detectCruxFocusTrigger,
  buildCruxFocusInterventionText,
  getFocusedIds,
} from './moderator.js';
import { moderatorInterventionPrompt } from './prompts.js';
import { parseJsonRobust, formatRecentTranscript } from './helpers.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { recordEnginePin } from './moderatorEngineTriggers.js';
import { inferBackend } from '../ai-client/registry.js';
import { DEFAULT_TEMPERATURE } from '../ai-client/defaults.js';
import { runPropositionalGate } from './revoiceGate.js';
import { priorCommitTexts, latestTurnOf, warnOnCommitRepeat } from './commitOpenings.js';

export type Debater = Exclude<SpeakerId, 'user'>;

/** What one moderator selection works from. */
export interface ModeratorTurn {
  input: ModeratorSelectionInput;
  callbacks: ModeratorSelectionCallbacks;
  modState: ModeratorState;
  turnCounts: Record<string, number>;
  healthScore: DebateHealthScore;
}

/** The selection as decided so far. A step that fails leaves what it had already set. */
export interface SelectionDraft {
  responder: Debater | null;
  focusPoint: string;
  addressing: string;
  agreementDetected: boolean;
  selectionResult: Partial<SelectionResult>;
  intervention?: ModeratorIntervention;
  engineValidation?: EngineValidationResult;
  interventionBriefInjection: string;
  selectionPrompt: string;
  selectionText: string;
  selectionElapsed: number;
  selectionParseError?: unknown;
}

const SLOW_BACKEND_TIMEOUT_MS = 180_000;
const DEFAULT_TIMEOUT_MS = 60_000;

function moderatorTimeoutMs(model: string): number {
  // An estimate, so an unknown id gets the default timeout rather than throwing (t/4101).
  const backend = inferBackend(model);
  return backend === 'deepseek' ? SLOW_BACKEND_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

/** One moderator request to the model. */
export function askModerator({ input, callbacks }: ModeratorTurn, prompt: string, label: string): Promise<string> {
  return callbacks.generate(
    prompt, input.model, { temperature: DEFAULT_TEMPERATURE, timeoutMs: moderatorTimeoutMs(input.model) },
    label,
  );
}

/** A seat's label from the moderator input's seat map (the debate topic's seats); the id itself when the map has none (t/2880). */
export function seatLabelIn(poverInfo: Record<string, { label: string }>, id: string): string {
  return poverInfo[id]?.label ?? id;
}

function recentTurns({ input }: ModeratorTurn): string {
  return formatRecentTranscript(input.transcript as TranscriptEntry[], input.camps, 4, input.contextSummaries, { includeTaxonomyRefs: false });
}

function interventionPrompt(
  { input }: ModeratorTurn, validation: EngineValidationResult,
  { reason, sourceClaim, recent }: { reason: string; sourceClaim?: string; recent: string },
  ...commitContext: [priorCommits?: string[], targetRecentTurn?: string]
): string {
  return moderatorInterventionPrompt(
    validation.validated_move,
    validation.validated_family,
    seatLabelIn(input.poverInfo, validation.validated_target),
    reason,
    sourceClaim,
    recent,
    input.audience,
    input.sourceDocSummary,
    input.resolution,
    input.resolutionClauses,
    ...commitContext,
  );
}

function readText(parsed: Record<string, unknown>, fallback: string): string {
  return typeof parsed.text === 'string' ? parsed.text : String(parsed.text ?? fallback);
}

function describeIntervention(intervention: ModeratorIntervention): InterventionMetadata {
  return {
    family: intervention.family,
    move: intervention.move,
    force: intervention.force,
    burden: intervention.burden,
    target_debater: intervention.target_debater,
    trigger_reason: intervention.trigger_reason,
    source_evidence: intervention.source_evidence,
  };
}

function addInterventionEntry({ callbacks }: ModeratorTurn, content: string, addressing: SpeakerId, metadata: InterventionMetadata): void {
  callbacks.addEntry({
    type: 'intervention',
    speaker: 'moderator',
    content,
    taxonomy_refs: [],
    addressing,
    intervention_metadata: metadata,
  });
}

function briefFor({ input }: ModeratorTurn, intervention: ModeratorIntervention, responder: Debater): string {
  return buildInterventionBriefInjection(
    intervention, seatLabelIn(input.poverInfo, responder), seatLabelIn(input.poverInfo, intervention.target_debater),
  );
}

/** The closing COMMIT for the debater whose verdict is due. */
export async function fireConcludingCommit(turn: ModeratorTurn, draft: SelectionDraft, concludingTarget: SpeakerId): Promise<void> {
  const { input, modState } = turn;
  // Deterministic synthesis — skip Stage 1 LLM, fire COMMIT directly
  draft.responder = concludingTarget as Debater;
  const topicRef = input.resolution ? ` on the question: "${input.resolution}"` : '';
  draft.focusPoint = `Deliver your final verdict${topicRef}. State your answer to the original question, then your concessions, conditions for change, and sharpest remaining disagreements`;
  draft.addressing = 'all';
  draft.selectionResult = {
    responder: concludingTarget,
    addressing: 'general',
    focus_point: draft.focusPoint,
    agreement_detected: false,
    intervene: true,
    suggested_move: 'COMMIT' as InterventionMove,
    target_debater: concludingTarget,
    trigger_reasoning: 'Automatic COMMIT in synthesis phase',
  };

  const validation = draft.engineValidation = validateRecommendation(draft.selectionResult as SelectionResult, modState);
  if (!validation.proceed) return;
  try {
    await issueCommit(turn, draft, validation, concludingTarget);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'orchestration', level: 'warn', message: 'Moderator synthesis COMMIT generation failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    turn.callbacks.warn('Moderator synthesis COMMIT generation', err, 'Proceeding without COMMIT intervention');
  }
}

async function issueCommit(turn: ModeratorTurn, draft: SelectionDraft, validation: EngineValidationResult, concludingTarget: SpeakerId): Promise<void> {
  const { input, callbacks } = turn;
  const transcript = input.transcript as TranscriptEntry[];
  const recent = recentTurns(turn);
  const stage2Prompt = interventionPrompt(
    turn, validation, { reason: 'Automatic synthesis-phase COMMIT', recent },
    priorCommitTexts(transcript),
    latestTurnOf(transcript, concludingTarget),
  );
  const stage2Text = await askModerator(turn, stage2Prompt, `Round ${input.round}: Moderator COMMIT → ${input.poverInfo[concludingTarget]?.label}`);
  const interventionText = readText(parseJsonRobust(stage2Text) as Record<string, unknown>, '');
  warnOnCommitRepeat(interventionText, transcript, input.round);
  if (interventionText.trim().length === 0) return;

  draft.intervention = buildIntervention(
    validation, interventionText,
    'Automatic synthesis-phase COMMIT',
    { signal: 'concluding_phase', round: input.round },
  );
  addInterventionEntry(turn, interventionText, validation.validated_target, describeIntervention(draft.intervention));
  callbacks.progress('debate', undefined, `Moderator: COMMIT → ${input.poverInfo[concludingTarget]?.label}`);
}

/** The policy challenge, when it is due; false when it isn't. */
export async function firePolicyChallenge(turn: ModeratorTurn, draft: SelectionDraft): Promise<boolean> {
  const { modState } = turn;
  // ── Policymaker POLICY_CHALLENGE automation ──
  const policyChallengeTarget = findPolicyChallengeTarget(turn);
  if (!policyChallengeTarget) return false;

  draft.responder = policyChallengeTarget as Debater;
  draft.focusPoint = 'Address the implementation specifics: Who writes the regulation? Which agency enforces it? What is the budget? What happens when the first company challenges it in court?';
  draft.addressing = policyChallengeTarget;
  draft.selectionResult = {
    responder: policyChallengeTarget,
    addressing: policyChallengeTarget as SpeakerId,
    focus_point: draft.focusPoint,
    agreement_detected: false,
    intervene: true,
    suggested_move: 'POLICY_CHALLENGE' as InterventionMove,
    target_debater: policyChallengeTarget,
    trigger_reasoning: 'Automatic POLICY_CHALLENGE: policymaker audience, high convergence but abstract intention claims',
  };
  const validation = draft.engineValidation = validateRecommendation(draft.selectionResult as SelectionResult, modState);
  if (validation.proceed) {
    try {
      await issuePolicyChallenge(turn, draft, validation, policyChallengeTarget);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'ai.error', component: 'orchestration', level: 'warn', message: 'Moderator POLICY_CHALLENGE generation failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      turn.callbacks.warn('Moderator POLICY_CHALLENGE generation', err, 'Proceeding without POLICY_CHALLENGE intervention');
    }
  }
  return true;
}

function findPolicyChallengeTarget({ input, modState }: ModeratorTurn): SpeakerId | null {
  const { audience, phase, activePovers } = input;
  // Count argumentation rounds
  const argRoundCount = (input.transcript as TranscriptEntry[])
    .filter(e => (e.type === 'statement') && e.metadata?.debate_phase === 'argumentation')
    .length;
  const intentionNodes = (input.argumentNetwork?.nodes ?? []).filter(n => n.bdi_category === 'intention');
  return shouldFirePolicyChallenge(
    {
      audience,
      phase,
      argumentationRoundCount: Math.floor(argRoundCount / activePovers.length),
      convergenceSignals: (input.convergenceSignals ?? []).slice(-3) as { move_polarity: { ratio: number } }[],
      intentionNodes,
    },
    modState,
    activePovers,
  );
}

async function issuePolicyChallenge(turn: ModeratorTurn, draft: SelectionDraft, validation: EngineValidationResult, target: SpeakerId): Promise<void> {
  const { input, callbacks } = turn;
  const stage2Prompt = interventionPrompt(turn, validation, {
    reason: 'Automatic policymaker POLICY_CHALLENGE — debaters converging on principles without addressing implementation',
    recent: recentTurns(turn),
  });
  const stage2Text = await askModerator(turn, stage2Prompt, `Round ${input.round}: Moderator POLICY_CHALLENGE → ${input.poverInfo[target]?.label}`);
  const interventionText = readText(parseJsonRobust(stage2Text) as Record<string, unknown>, '');
  if (interventionText.trim().length === 0) return;

  draft.intervention = buildIntervention(
    validation, interventionText,
    'Automatic policymaker POLICY_CHALLENGE',
    { signal: 'policy_challenge_trigger', round: input.round },
  );
  draft.interventionBriefInjection = briefFor(turn, draft.intervention, target as Debater);
  addInterventionEntry(turn, interventionText, validation.validated_target, describeIntervention(draft.intervention));
  callbacks.progress('debate', undefined, `Moderator: POLICY_CHALLENGE → ${input.poverInfo[target]?.label}`);
}

type CruxCandidate = NonNullable<ReturnType<typeof detectCruxFocusTrigger>>;

/** The crux focus, when one is due; false when none is, or when building it failed. */
export function fireCruxFocus(turn: ModeratorTurn, draft: SelectionDraft): boolean {
  const { input, modState, callbacks } = turn;
  // ── CRUX_FOCUS automation ──
  const cruxCandidate = input.cruxTracker
    ? detectCruxFocusTrigger(input.cruxTracker, input.round, modState, input.activePovers, input.claimTexts)
    : null;
  if (!cruxCandidate) return false;
  try {
    const targetPov = cruxCandidate.speakersInvolved[0] as Debater;
    draft.responder = targetPov;
    draft.focusPoint = `Address this unresolved crux directly: ${cruxCandidate.description}`;
    draft.addressing = targetPov;
    draft.selectionResult = {
      responder: targetPov,
      addressing: targetPov as SpeakerId,
      focus_point: draft.focusPoint,
      agreement_detected: false,
      intervene: true,
      suggested_move: 'CRUX_FOCUS' as InterventionMove,
      target_debater: targetPov,
      trigger_reasoning: `CRUX_FOCUS: ${cruxCandidate.disagreementType} crux "${cruxCandidate.description}" engaged for ${cruxCandidate.roundsEngaged} rounds without resolution`,
    };
    draft.engineValidation = validateRecommendation(draft.selectionResult as SelectionResult, modState);
    if (draft.engineValidation.proceed) issueCruxFocus(turn, draft, draft.engineValidation, cruxCandidate, targetPov);
    return true;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'orchestration', level: 'warn', message: 'Moderator CRUX_FOCUS generation failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    callbacks.warn('Moderator CRUX_FOCUS generation', err, 'Proceeding without CRUX_FOCUS intervention');
    return false;
  }
}

function issueCruxFocus(turn: ModeratorTurn, draft: SelectionDraft, validation: EngineValidationResult, cruxCandidate: CruxCandidate, targetPov: Debater): void {
  const { input, modState, callbacks } = turn;
  const interventionText = buildCruxFocusInterventionText(
    cruxCandidate, seatLabelIn(input.poverInfo, targetPov),
  );
  draft.intervention = buildIntervention(
    validation, interventionText,
    `CRUX_FOCUS: ${cruxCandidate.disagreementType} crux engaged ${cruxCandidate.roundsEngaged} rounds`,
    { signal: 'crux_focus_trigger', node_id: cruxCandidate.cruxId, round: input.round },
  );
  draft.interventionBriefInjection = briefFor(turn, draft.intervention, targetPov);
  addInterventionEntry(turn, interventionText, validation.validated_target, describeIntervention(draft.intervention));
  // Track this crux as focused — fires at most once per crux.
  // getFocusedIds normalizes any {} from pre-fix saved sessions before we push.
  const existingFocused = getFocusedIds(modState);
  if (!existingFocused.includes(cruxCandidate.cruxId)) existingFocused.push(cruxCandidate.cruxId);
  modState.crux_focused_ids = existingFocused;
  callbacks.progress('debate', undefined, `Moderator: CRUX_FOCUS (${cruxCandidate.disagreementType}) → ${input.poverInfo[targetPov]?.label}`);
}

/** The intervention the model (or the engine floor) asked for, if the engine allows it. True when the user stopped the debate meanwhile. */
export async function firePickedIntervention(turn: ModeratorTurn, draft: SelectionDraft): Promise<boolean> {
  // ── Engine validation (deterministic) ──
  if (!draft.selectionResult.intervene) return false;
  const validation = draft.engineValidation = validateRecommendation(draft.selectionResult as SelectionResult, turn.modState);
  if (!validation.proceed) return false;
  recordEnginePin(draft.selectionResult, turn.modState);
  try {
    return await issuePickedIntervention(turn, draft, validation);
  } catch (stage2Err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'orchestration', level: 'warn', message: 'Moderator Stage 2 intervention generation failed', error: { name: (stage2Err as Error).name ?? 'Error', message: String(stage2Err), stack: (stage2Err as Error).stack } });
    turn.callbacks.warn('Moderator Stage 2 generation', stage2Err, 'Proceeding without intervention');
    return false;
  }
}

async function issuePickedIntervention(turn: ModeratorTurn, draft: SelectionDraft, validation: EngineValidationResult): Promise<boolean> {
  const { input, callbacks } = turn;
  const { trigger_reasoning: reasoning, trigger_evidence: evidence } = draft.selectionResult;
  const stage2Prompt = interventionPrompt(turn, validation, { reason: reasoning ?? '', sourceClaim: evidence?.source_claim, recent: recentTurns(turn) });
  const stage2Text = await askModerator(turn, stage2Prompt, `Round ${input.round}: Moderator intervention (${validation.validated_move})`);

  if (callbacks.isAborted?.()) {
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'orchestration', level: 'info', message: `Round ${input.round}: Moderator intervention aborted after generate` });
    return true;
  }

  const stage2Parsed = parseJsonRobust(stage2Text) as Record<string, unknown>;
  const originalClaimText = typeof stage2Parsed.original_claim_text === 'string' ? stage2Parsed.original_claim_text : '';
  const checked = await checkRevoicing(turn, validation, readText(stage2Parsed, stage2Text), originalClaimText);
  if (checked.text.trim().length === 0) return false;

  const intervention = draft.intervention = buildIntervention(
    checked.validation, checked.text,
    reasoning ?? 'Engine-validated intervention',
    describeTrigger(evidence),
    stage2Parsed.original_claim_text as string | undefined,
  );
  const responder = draft.responder = validation.validated_target as Debater;
  draft.interventionBriefInjection = briefFor(turn, intervention, responder);
  addInterventionEntry(turn, checked.text, intervention.target_debater as SpeakerId, {
    ...describeIntervention(intervention),
    prerequisite_applied: intervention.prerequisite_applied,
    original_claim_text: intervention.original_claim_text,
  });
  callbacks.progress('debate', undefined,
    `Moderator: ${intervention.move} → ${input.poverInfo[responder]?.label}`);
  return false;
}

function describeTrigger(evidence: SelectionResult['trigger_evidence'] | undefined): ModeratorIntervention['source_evidence'] {
  return {
    signal: evidence?.signal_name,
    claim: evidence?.source_claim,
    round: evidence?.source_round ?? undefined,
  };
}

interface CheckedText { validation: EngineValidationResult; text: string }

// REVOICE propositional gate: validate that revoiced text preserves
// propositional content before allowing the intervention through.
async function checkRevoicing(turn: ModeratorTurn, validation: EngineValidationResult, text: string, originalClaimText: string): Promise<CheckedText> {
  let checked: CheckedText = { validation, text };
  if (validation.validated_move !== 'REVOICE' || !text.trim()) return checked;
  if (!originalClaimText || !turn.callbacks.computeEmbedding || !turn.input.nodeEmbeddings) return checked;
  try {
    const gateResult = await compareMeaning(turn, originalClaimText, text);
    if (!gateResult.passed) {
      // Downgrade to CHECK: "I want to make sure I understand your point..."
      checked = {
        validation: {
          ...validation,
          validated_move: 'CHECK' as InterventionMove,
          validated_family: 'repair' as import('./types.js').InterventionFamily,
        },
        text: `I want to make sure I understand your point — ${originalClaimText}`,
      };
      reportDowngrade(turn, gateResult);
    }
  } catch (gateErr) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'revoice-gate', level: 'warn', message: 'REVOICE gate failed — proceeding without gate', error: { name: (gateErr as Error).name ?? 'Error', message: String(gateErr), stack: (gateErr as Error).stack } });
  }
  return checked;
}

function reportDowngrade({ callbacks }: ModeratorTurn, gateResult: ReturnType<typeof runPropositionalGate>): void {
  callbacks.progress('debate', undefined,
    `Moderator: REVOICE gate failed (${gateResult.entity_preservation.missing_entities.concat(gateResult.entity_preservation.missing_thresholds).join(', ') || 'anchor mismatch'}), downgrading to CHECK`);
}

async function compareMeaning({ input, callbacks }: ModeratorTurn, originalText: string, revoicedText: string): Promise<ReturnType<typeof runPropositionalGate>> {
  const [origVec, revoicedVec] = await Promise.all([
    callbacks.computeEmbedding!(originalText.slice(0, 300)),
    callbacks.computeEmbedding!(revoicedText.slice(0, 300)),
  ]);
  const gateResult = runPropositionalGate({
    originalText,
    revoicedText,
    originalEmbedding: origVec,
    revoicedEmbedding: revoicedVec,
    taxonomyEmbeddings: input.nodeEmbeddings!,
    anNodes: input.argumentNetwork?.nodes ?? [],
    currentRound: input.round,
  });
  getGlobalRecorder()?.record({
    type: 'debate.moderate', component: 'revoice-gate', level: 'info',
    message: `REVOICE gate ${gateResult.passed ? 'passed' : 'failed'}: anchor=${gateResult.anchor_source}, overlap=${gateResult.taxonomy_overlap.overlap_count}/3`,
    data: gateResult,
  });
  return gateResult;
}
