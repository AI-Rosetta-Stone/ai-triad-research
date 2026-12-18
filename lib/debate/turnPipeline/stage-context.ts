// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: what runTurnPipeline's LLM stages share, passed to each stage explicitly so its reads and writes show in its signature
// (Debate Engine, p/396#64). A stage writes only `stageDiags` (one diagnostic per attempt) and the progress step, through `nextStep`.

import type { StageDiagnostics, PromptComponentChars, TurnStageConfig } from '../types.js';
import type { StagePromptInput } from '../prompts.js';
import type { TurnPipelineInput, StageGenerateFn, StageProgressFn, EnvelopeGenerateFn } from './types.js';

/** The per-stage temperatures, every one set (the pipeline's defaults overlaid with the turn's). */
export type StageTemperatures = Required<TurnStageConfig>;

/** A stage attempt's `retry_trigger` diagnostic: an orchestration re-run, a stage retry, or the first attempt. */
export function retryTrigger(isOuterRetry: boolean, attempt: number): 'orchestration-rerun' | 'stage-retry' | 'initial' {
  return isOuterRetry ? 'orchestration-rerun' : attempt > 0 ? 'stage-retry' : 'initial';
}

/** The round the draft-quality check prompts show when the caller passes none (a renderer caller that has not been given the round yet). */
export const UNKNOWN_ROUND_DEFAULT = 3;

/**
 * The round DRAFT validation (`validateDraftStage`) is run at, for every turn. It used to be read from a `stageInput.round` that was never set, so it was always 3: rounds 1 and 2 are held to the round-3 rules and the
 * stricter round 4+ and round 6+ rules never apply. Kept as it was, named, until the real round goes into validation as its own change with its own calibration (t/2575, TL ruling option 1).
 */
export const DRAFT_VALIDATION_ROUND = 3;

/** Rounds 1 to this one are exempt from the claim-specificity rule (t/2576, TL ruling c; eval: 3 error turns at round 1 and about 60% fewer first-attempt retries at rounds 1 to 2). Every other rule still runs at DRAFT_VALIDATION_ROUND. */
export const CLAIM_SPECIFICITY_EXEMPT_THROUGH_ROUND = 2;

export interface StageRun {
  input: TurnPipelineInput;
  stageInput: StagePromptInput;
  generate: StageGenerateFn;
  envelopeGenerate?: EnvelopeGenerateFn;
  onProgress?: StageProgressFn;
  /** An orchestration re-run (repair hints given): no stage retries, and the diagnostics say so. */
  isOuterRetry: boolean;
  maxStageRetries: number;
  promptComponentChars: PromptComponentChars;
  totalStages: number;
  /** The next progress step number. Called only inside `onProgress?.(...)`, so the step advances only when progress is reported. */
  nextStep: () => number;
  /** The current progress step, without advancing it (a sub-step such as a micro-fix reports under its stage's step). */
  currentStep: () => number;
  /** Written: each stage appends one diagnostic per attempt. */
  stageDiags: StageDiagnostics[];
}
