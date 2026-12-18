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
