// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** Stage 2 of shared debate orchestration (moved out of orchestration.ts, t/3656, which still exports it). */

import type {
  SpeakerId,
  TranscriptEntry,
  ModeratorIntervention,
  DebateAudience,
  TurnPipelineResult,
  TurnValidation,
  TurnAttempt,
  TaxonomyRef,
  TurnValidationConfig,
  HintEffectiveness,
} from './types.js';
import type { PoverResponseMeta } from './helpers.js';
import type { TurnPipelineInput } from './turnPipeline.js';
import { validateTurn, resolveTurnValidationConfig } from './turnValidator.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { analyzeHintEffectiveness, classifyHintTarget, filterActionableHints } from './turnRetryHints.js';

// ══════════════════════════════════════════════════════════
// Stage 2: Turn execution with validation retry loop
// ══════════════════════════════════════════════════════════

export interface TurnRetryCallbacks {
  runPipeline: (input: TurnPipelineInput) => Promise<TurnPipelineResult>;
  assembleResult: (result: TurnPipelineResult) => { statement: string; taxonomyRefs: TaxonomyRef[]; meta: PoverResponseMeta };
  callJudge: (prompt: string, label: string) => Promise<string>;
  callJudgeFallback?: (prompt: string, label: string) => Promise<string>;
  isAborted?: () => boolean;
}

export interface TurnRetryInput {
  pipelineInput: TurnPipelineInput;
  validationConfig?: TurnValidationConfig;
  model: string;
  speaker: SpeakerId;
  round: number;
  priorTurns: TranscriptEntry[];
  recentTurns: TranscriptEntry[];
  knownNodeIds: ReadonlySet<string>;
  policyIds: ReadonlySet<string>;
  audience?: DebateAudience;
  pendingIntervention?: ModeratorIntervention;
}

export interface TurnRetryResult {
  statement: string;
  taxonomyRefs: TaxonomyRef[];
  meta: PoverResponseMeta;
  validation: TurnValidation;
  attempts: TurnAttempt[];
  pipelineResult: TurnPipelineResult;
  aborted: boolean;
}

type ResolvedConfig = ReturnType<typeof resolveTurnValidationConfig>;
type AssembledTurn = ReturnType<TurnRetryCallbacks['assembleResult']>;
type StageDiagnostics = TurnPipelineResult['stage_diagnostics'];

/** Where the retry loop stands: the latest pipeline run, the turn made from it, and every attempt so far. */
interface RetryState {
  pipelineResult: TurnPipelineResult;
  assembled: AssembledTurn;
  attempts: TurnAttempt[];
  attemptIdx: number;
  currentInputHints: string[] | undefined; // hints that triggered the current attempt
}

interface BestAttempt {
  score: number;
  assembled: AssembledTurn;
  validation: TurnValidation;
  pipelineResult: TurnPipelineResult;
}

export async function executeTurnWithRetry(
  input: TurnRetryInput,
  callbacks: TurnRetryCallbacks,
): Promise<TurnRetryResult> {
  console.log(`[orchestration] *** executeTurnWithRetry ENTERED for ${input.speaker} round ${input.round} ***`);
  const vConfig = resolveTurnValidationConfig(input.validationConfig);
  const pipelineResult = await runFirstPipeline(input, callbacks, vConfig.maxRetries);

  if (callbacks.isAborted?.()) {
    const a = callbacks.assembleResult(pipelineResult);
    return { ...a, validation: SKIPPED_VALIDATION, attempts: [], pipelineResult, aborted: true };
  }

  const state: RetryState = { pipelineResult, assembled: callbacks.assembleResult(pipelineResult), attempts: [], attemptIdx: 0, currentInputHints: undefined };
  // Track best attempt by score to avoid regression on retry
  let best: BestAttempt | null = null;
  let validation: TurnValidation;

  for (; ;) {
    validation = await judgeAttempt(input, callbacks, vConfig, state);
    recordAttempt(state, input.model, validation);

    // Track best attempt — retries can regress if the LLM introduces new problems.
    // The score field on TurnValidation is `process_reward`; the previous
    // `orchestrationScore` lookup silently returned undefined and left bestScore
    // permanently at -1, defeating best-of-N selection.
    best = betterAttempt(best, state, validation);

    const { shouldRetry, actionableHints } = decideRetry(state, validation, best, vConfig.maxRetries);
    if (!shouldRetry || state.attemptIdx >= vConfig.maxRetries) break;

    state.attemptIdx += 1;
    state.currentInputHints = [...actionableHints];
    if (!await rerunPipeline(input, callbacks, state, actionableHints)) break;
    if (callbacks.isAborted?.()) {
      getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'orchestration', level: 'info', message: `Turn retry loop aborted after attempt ${state.attemptIdx}` });
      return finishTurn(state.assembled, validation, state, true);
    }
    state.assembled = callbacks.assembleResult(state.pipelineResult);
  }

  return finishWithBest(state, best, validation);
}

function finishWithBest(state: RetryState, best: BestAttempt | null, validation: TurnValidation): TurnRetryResult {
  // Use the best-scoring attempt, not the last one — retries can regress
  const lastScore = validation.process_reward ?? 0;
  if (best && best.score > lastScore) {
    console.log(`[orchestration] Using best attempt (score ${best.score.toFixed(2)}) instead of last attempt (score ${lastScore.toFixed(2)})`);
    return finishTurn(best.assembled, best.validation, { attempts: state.attempts, pipelineResult: best.pipelineResult }, false);
  }
  return finishTurn(state.assembled, validation, state, false);
}

function finishTurn(
  { statement, taxonomyRefs, meta }: AssembledTurn, validation: TurnValidation,
  { attempts, pipelineResult }: Pick<RetryState, 'attempts' | 'pipelineResult'>, aborted: boolean,
): TurnRetryResult {
  return { statement, taxonomyRefs, meta, validation, attempts, pipelineResult, aborted };
}

async function runFirstPipeline(input: TurnRetryInput, callbacks: TurnRetryCallbacks, maxRetries: number): Promise<TurnPipelineResult> {
  // Pipeline can throw on JSON parse failures (e.g., Brief stage malformed JSON).
  // Retry up to maxRetries times before propagating the error.
  let pipelineResult: Awaited<ReturnType<typeof callbacks.runPipeline>>;
  let pipelineError: Error | null = null;
  for (let pipelineAttempt = 0; pipelineAttempt <= maxRetries; pipelineAttempt++) {
    try {
      pipelineResult = await callbacks.runPipeline(input.pipelineInput);
      pipelineError = null;
      break;
    } catch (err) {
      pipelineError = reportFailedAttempt(err, pipelineAttempt);
      if ((err as { limitType?: string })?.limitType === 'tokens_per_day') break;
      if (pipelineAttempt < maxRetries) {
        console.warn(`[orchestration] Pipeline attempt ${pipelineAttempt + 1} failed: ${pipelineError.message.slice(0, 100)}. Retrying...`);
      }
    }
  }
  if (pipelineError || !pipelineResult!) {
    throw pipelineError ?? new Error('Pipeline failed after retries');
  }
  return pipelineResult;
}

function reportFailedAttempt(err: unknown, pipelineAttempt: number): Error {
  const pipelineError = err instanceof Error ? err : new Error(String(err));
  getGlobalRecorder()?.record({ type: 'system.error', component: 'orchestration', level: 'warn', message: `Pipeline attempt ${pipelineAttempt + 1} failed`, error: { name: pipelineError.name, message: pipelineError.message, stack: pipelineError.stack } });
  return pipelineError;
}

function judgeAttempt(input: TurnRetryInput, callbacks: TurnRetryCallbacks, vConfig: ResolvedConfig, { pipelineResult, assembled }: RetryState): Promise<TurnValidation> {
  const { statement, taxonomyRefs, meta } = assembled;
  return validateTurn({
    statement, taxonomyRefs, meta,
    phase: input.pipelineInput.phase,
    speaker: input.speaker,
    round: input.round,
    priorTurns: input.priorTurns,
    recentTurns: input.recentTurns,
    knownNodeIds: input.knownNodeIds,
    policyIds: input.policyIds,
    audience: input.audience,
    config: vConfig,
    callJudge: callbacks.callJudge,
    callJudgeFallback: callbacks.callJudgeFallback,
    pendingIntervention: input.pendingIntervention,
    citationBankValidated: isCitationBankValidated(pipelineResult.stage_diagnostics),
    evidenceContext: describeEvidence(pipelineResult.stage_diagnostics),
  });
}

// Check if citation bank validation passed (no warnings after scrub)
function isCitationBankValidated(diagnostics: StageDiagnostics): boolean {
  const draftDiagForCitation = diagnostics.find(s => s.stage === 'draft');
  const citationRes = (draftDiagForCitation as Record<string, unknown> | undefined)?.citation_resolution as
    { bank_size?: number; warnings?: string[] } | undefined;
  return citationRes != null
    && citationRes.bank_size != null && citationRes.bank_size > 0
    && (citationRes.warnings?.length ?? 0) === 0;
}

// Extract evidence context so the judge knows what evidence was available
function describeEvidence(diagnostics: StageDiagnostics): string | undefined {
  const evidenceDiagForJudge = diagnostics.find(s => s.stage === 'evidence');
  const evidenceWpForJudge = evidenceDiagForJudge?.work_product as Record<string, unknown> | undefined;
  if (!evidenceWpForJudge) return undefined;
  return listEvidence(
    (evidenceWpForJudge.facts as Array<{ claim?: string; doc_id?: string }>) ?? [],
    (evidenceWpForJudge.keyPoints as Array<{ point?: string; doc_id?: string }>) ?? [],
  );
}

function listEvidence(facts: Array<{ claim?: string; doc_id?: string }>, kps: Array<{ point?: string; doc_id?: string }>): string | undefined {
  if (!(facts.length > 0 || kps.length > 0)) return undefined;
  const lines: string[] = [];
  for (const f of facts) lines.push(`- Fact: "${f.claim?.slice(0, 100)}" (${f.doc_id})`);
  for (const kp of kps) lines.push(`- Key point: "${kp.point?.slice(0, 100)}" (${kp.doc_id})`);
  return lines.join('\n');
}

function recordAttempt(state: RetryState, model: string, validation: TurnValidation): void {
  const { pipelineResult, attempts } = state;
  const rawDraft = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft')?.raw_response ?? '';
  const hintEffectiveness = compareWithPrevious(attempts[attempts.length - 1], rawDraft, validation);
  attempts.push({
    attempt: state.attemptIdx,
    model,
    prompt_delta: '',
    raw_response: rawDraft,
    response_time_ms: pipelineResult.total_time_ms,
    validation,
    stage_diagnostics: pipelineResult.stage_diagnostics,
    hint_effectiveness: hintEffectiveness,
    input_repair_hints: state.currentInputHints,
  });
}

// Analyze hint effectiveness for retry attempts (compare against previous attempt)
function compareWithPrevious(prevAttempt: TurnAttempt | undefined, rawDraft: string, validation: TurnValidation): HintEffectiveness[] | undefined {
  if (!prevAttempt) return undefined;
  const prevHints = prevAttempt.validation.repairHints ?? [];
  if (prevHints.length === 0) return undefined;
  const hintEffectiveness = analyzeHintEffectiveness(
    prevHints, prevAttempt.raw_response ?? '', rawDraft,
    prevAttempt.validation.process_reward ?? 0, validation.process_reward ?? 0, prevAttempt.validation,
  );
  const fixed = hintEffectiveness.filter(h => h.resolution === 'fixed').length;
  const ignored = hintEffectiveness.filter(h => h.resolution === 'ignored').length;
  const worse = hintEffectiveness.filter(h => h.resolution === 'made_worse').length;
  console.log(`[orchestration] Hint effectiveness: ${fixed} fixed, ${ignored} ignored, ${worse} worse out of ${hintEffectiveness.length} hints`);
  return hintEffectiveness;
}

function scoreOf(best: BestAttempt | null): number {
  return best?.score ?? -1;
}

function betterAttempt(best: BestAttempt | null, { assembled, pipelineResult }: RetryState, validation: TurnValidation): BestAttempt | null {
  const score = validation.process_reward ?? 0;
  return score > scoreOf(best) ? { score, assembled, validation, pipelineResult } : best;
}

function decideRetry(
  { attemptIdx }: RetryState, validation: TurnValidation, best: BestAttempt | null, maxRetries: number,
): { shouldRetry: boolean; actionableHints: string[] } {
  // Filter hints to those a debater can plausibly act on. Hints that demand
  // empirical evidence the corpus is unlikely to contain (cost-benefit data,
  // retrospective program-evaluation, feasibility studies) cause whack-a-mole
  // retries — the LLM swaps one unsourced claim for another with the same
  // gap. Filter those out of the retry gate; they remain on the displayed
  // validation.repairHints for transparency.
  const actionableHints = filterActionableHints(validation.repairHints ?? []);
  const hasActionableFeedback = actionableHints.length > 0;
  // Retry only when the score-based outcome says so — not on any feedback.
  // Data from 12-turn analysis showed retries improve only 8% of turns;
  // 92% of the time attempt 0 was the best. The "any feedback → retry" rule
  // caused 35 wasted pipeline runs in a single debate.
  const shouldRetry = validation.outcome === 'retry' && hasActionableFeedback;
  const currentScore = validation.process_reward ?? 0;

  getGlobalRecorder()?.record({
    type: 'turn.orchestration.retry_decision', component: 'orchestration', level: 'info',
    message: `Retry decision: ${shouldRetry ? 'RETRY' : 'ACCEPT'} (attempt=${attemptIdx}, score=${currentScore.toFixed(3)}, judge=${validation.judge_quality_score?.toFixed(2) ?? 'n/a'}, trigger=${validation.retry_trigger})`,
    data: {
      attempt: attemptIdx,
      process_reward: currentScore,
      best_score: scoreOf(best),
      stageA_score: validation.stageA_score,
      judge_quality_score: validation.judge_quality_score,
      judge_recommend: validation.judge_recommend,
      score_threshold: validation.score_threshold,
      retry_trigger: validation.retry_trigger,
      outcome: validation.outcome,
      should_retry: shouldRetry,
      max_retries: maxRetries,
      total_hints: validation.repairHints?.length ?? 0,
      actionable_hints: actionableHints.length,
      hint_texts: actionableHints.slice(0, 3),
    },
  });
  return { shouldRetry, actionableHints };
}

/** Run the pipeline again for the stages the hints target; false when it failed (already reported). */
async function rerunPipeline(input: TurnRetryInput, callbacks: TurnRetryCallbacks, state: RetryState, actionableHints: string[]): Promise<boolean> {
  try {
    const previous = state.pipelineResult;
    const { citeHints, freezeDraft } = chooseFrozenDraft(previous, actionableHints, state.attemptIdx);

    // Save diagnostics for frozen stages — the retry pipeline skips them,
    // so their entries would otherwise be lost from stage_diagnostics.
    const frozenStageIds = new Set<string>(['brief', 'plan', 'evidence', 'micro-fix']);
    if (freezeDraft) frozenStageIds.add('draft');
    const carriedDiags = previous.stage_diagnostics.filter(
      s => frozenStageIds.has(s.stage),
    );
    const pipelineResult = await callbacks.runPipeline({
      ...input.pipelineInput,
      repairHints: freezeDraft ? citeHints : actionableHints,
      frozenBrief: previous.brief,
      frozenPlan: previous.plan,
      frozenDraft: freezeDraft ? previous.draft : undefined,
      frozenEvidenceBlock: previous.evidenceBlock,
    });
    state.pipelineResult = pipelineResult;
    // Carry forward frozen stage diagnostics so the full pipeline trace is preserved
    pipelineResult.stage_diagnostics = [...carriedDiags, ...pipelineResult.stage_diagnostics];
    return true;
  } catch (err) {
    // Pipeline parse failure on retry — treat as failed attempt, break with current validation
    getGlobalRecorder()?.record({ type: 'system.error', component: 'orchestration', level: 'warn', message: `Pipeline retry ${state.attemptIdx} failed`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.warn(`[orchestration] Pipeline retry ${state.attemptIdx} failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    return false;
  }
}

function chooseFrozenDraft(previous: TurnPipelineResult, actionableHints: string[], attemptIdx: number): { citeHints: string[]; freezeDraft: boolean } {
  // Determine which stages can be frozen based on hint targets.
  // If all actionable hints target cite, freeze Brief + Plan + Draft.
  // Otherwise, freeze Brief + Plan, re-run Draft + Cite.
  // Only pass hints for stages that will actually re-run — prevents
  // stale draft corrections from leaking into cite-only retries.
  const citeHints = actionableHints.filter(h => classifyHintTarget(h) === 'cite');
  const draftHints = actionableHints.filter(h => classifyHintTarget(h) !== 'cite');
  const isCiteOnly = draftHints.length === 0;

  // Preserve micro-fixed drafts across retries (t/316): when a micro-fix
  // succeeded and the retry is NOT triggered by draft-structural hints,
  // freeze the draft so the retry only re-runs cite.
  const hadSuccessfulMicroFix = previous.stage_diagnostics.some(
    d => d.stage === 'micro-fix' && (d.work_product as Record<string, unknown>)?.success === true,
  );
  const hasRealDraftHints = actionableHints.some(h => classifyHintTarget(h) === 'draft');
  const preserveMicroFix = hadSuccessfulMicroFix && !hasRealDraftHints;

  if (preserveMicroFix) {
    getGlobalRecorder()?.record({
      type: 'turn.micro-fix-preserved', component: 'orchestration', level: 'info',
      message: 'Preserving micro-fixed draft across outer retry — retry trigger is not draft-structural',
      data: { attempt: attemptIdx, hint_targets: actionableHints.map(h => classifyHintTarget(h)) },
    });
  }
  return { citeHints, freezeDraft: isCiteOnly || preserveMicroFix };
}

const SKIPPED_VALIDATION: TurnValidation = {
  outcome: 'skipped',
  process_reward: 1,
  dimensions: {
    schema: { pass: true, issues: [] },
    grounding: { pass: true, issues: [] },
    advancement: { pass: true, signals: [] },
    clarifies: { pass: true, signals: [] },
  },
  repairHints: [],
  clarifies_taxonomy: [],
  judge_used: false,
};
