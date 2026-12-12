// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The output budget of a synthesis phase and what happens when a reply is still cut off (TL ruling, t/1895).
 *
 * The bug: the renderer sent no budget, Claude's provider default of 8,192 output tokens (thinking included) applied, Phase 1 and Phase 2 of one
 * real debate stopped mid-string, the parsers salvaged what arrived, Phase 3 ran on an empty disagreement list and wrote fallback text into the
 * reader fields. Rulings: every phase gets 24,576 output tokens including thinking; a reply that stops at the limit is asked again ONCE at twice
 * the budget, capped by the model's own ceiling; still cut means the phase FAILS VISIBLY (an error, so Phase 3 never runs on a truncated list).
 *
 * The model's output ceiling is the registry's `maxOutputTokens` (ai-models.json, t/1899, t/1902). A model with no limit there gets no explicit budget
 * (today's behaviour, with a WARN once per model) and a cut-off reply still fails visibly.
 */

import { ActionableError } from './errors.js';
import { getModelCapabilities, type ModelRegistry } from '../ai-client/registry.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

/** Output tokens, thinking included, for each synthesis phase (TL, t/1895). */
export const SYNTHESIS_OUTPUT_TOKENS = 24_576;
/** The retry asks for this many times the first budget. */
export const SYNTHESIS_RETRY_FACTOR = 2;

export interface SynthesisBudget {
  /** The budget of the first call. */
  first: number;
  /** The budget of the one retry; equal to `first` when the ceiling leaves no room (then there is no retry). */
  retry: number;
}

/** Models already reported as having no output limit in the registry, so the WARN is once per model, not once per call (t/1902). */
const warnedNoLimit = new Set<string>();
/** Test seam: forget which models were reported. */
export function resetNoLimitWarnings(): void { warnedNoLimit.clear(); }

/** The output ceiling the registry gives a model (`maxOutputTokens`, t/1899), or undefined when it has none or no registry was supplied. */
function registryCeiling(model: string, registry: ModelRegistry | undefined): number | undefined {
  if (!registry) return undefined;
  const ceiling = getModelCapabilities(registry, model).maxOutputTokens;
  return typeof ceiling === 'number' && ceiling > 0 ? ceiling : undefined;
}

/**
 * The budget for a model, from the registry's per-model output limit (ai-models.json capabilityDefaults / modelCapabilities, t/1899, t/1902), or null
 * when the model has no limit there or no model or registry was given: the call then carries no explicit budget, as before. A model with no
 * limit is reported once with a WARN so the gap in the registry is visible.
 */
export function synthesisBudgetFor(model: string | undefined, registry?: ModelRegistry): SynthesisBudget | null {
  if (!model) return null;
  const ceiling = registryCeiling(model, registry);
  if (ceiling === undefined) {
    if (!warnedNoLimit.has(model)) {
      warnedNoLimit.add(model);
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'synthesis-budget', level: 'warn',
        message: `Synthesis budget: model '${model}' has no maxOutputTokens in the registry${registry ? '' : ' (no registry was supplied)'}, so its synthesis phases carry no explicit output budget; add maxOutputTokens to its capabilities in ai-models.json`,
      });
    }
    return null;
  }
  const first = Math.min(SYNTHESIS_OUTPUT_TOKENS, ceiling);
  return { first, retry: Math.min(first * SYNTHESIS_RETRY_FACTOR, ceiling) };
}

/** One model reply: the text, and why it stopped when the caller knows. */
export interface PhaseReply { text: string; stopReason?: string }

/** One call of the model. `maxTokens` is absent when the model's ceiling is unknown. */
export type PhaseCall = (prompt: string, label: string, maxTokens?: number) => Promise<string | PhaseReply>;

export type PhaseWarn = (context: string, problem: string, nextStep: string) => void;

export interface PhaseOutcome {
  text: string;
  /** The stop reason of the reply that was kept, when the call reported one. */
  stopReason?: string;
  /** Calls made: 1, or 2 after a cut-off. */
  attempts: number;
  /** The budget the kept reply was asked with, absent when none was sent. */
  maxTokens?: number;
}

const normalise = (r: string | PhaseReply): PhaseReply => (typeof r === 'string' ? { text: r } : r);

function cutOffError(label: string, budgets: number[]): ActionableError {
  return new ActionableError({
    goal: `Run ${label}`,
    problem: budgets.length === 0
      ? `${label}: the reply was cut off at the model's output limit and no larger budget is known for this model, so the data after the cut is missing`
      : `${label}: the reply was cut off at the output limit after ${budgets.join(' and ')} tokens, so the data after the cut is missing`,
    location: 'synthesisBudget.callWithTruncationRetry',
    nextSteps: ['Run the synthesis again', 'Choose a model with a larger output limit', 'A truncated list is never passed on to the next phase'],
  });
}

/**
 * Calls the model with the phase budget. A reply that stops at `max_tokens` is asked again once at the retry budget; a reply that is still cut
 * (or one that is cut when no retry budget exists) throws, so the caller never parses a truncated list as if it were the whole answer.
 */
export async function callWithTruncationRetry(call: PhaseCall, prompt: string, label: string, budget: SynthesisBudget | null, warn?: PhaseWarn): Promise<PhaseOutcome> {
  const first = normalise(await call(prompt, label, budget?.first));
  if (first.stopReason !== 'max_tokens') return { text: first.text, stopReason: first.stopReason, attempts: 1, maxTokens: budget?.first };
  if (!budget || budget.retry <= budget.first) throw cutOffError(label, budget ? [budget.first] : []);
  warn?.(label, `the reply was cut off at ${budget.first} output tokens`, `Asking again once with ${budget.retry} tokens`);
  const second = normalise(await call(prompt, `${label} (retry, ${budget.retry} tokens)`, budget.retry));
  if (second.stopReason === 'max_tokens') throw cutOffError(label, [budget.first, budget.retry]);
  return { text: second.text, stopReason: second.stopReason, attempts: 2, maxTokens: budget.retry };
}
