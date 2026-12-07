// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (PI D-71 (a), Design t/1518 §3): Ollama is allowed in debates, and a local model can fail a structured step by returning JSON
// that cannot be parsed. The debate then stops with a line that names the model and the step. Its own module (not errorMessages.ts):
// many store tests mock errorMessages wholesale.

import { ActionableError } from '@lib/debate/errors';

/** True for a model reply with no usable JSON: the debate parse helper's failure ("Cannot parse JSON after all repair attempts", wording
 *  load-bearing in lib/debate/helpers.ts) or the op-ed voice's ("Voice generation returned invalid JSON", lib/oped/generate.ts). The check
 *  is on the failure, not the backend. */
export function isStructuredOutputFailure(err: unknown): boolean {
  const text = err instanceof ActionableError ? err.problem : String((err as { message?: unknown } | null)?.message ?? err);
  return /Cannot parse JSON after all repair attempts|returned invalid JSON/.test(text);
}

/** The line a stopped debate shows: names the model and the step, never the validation text or a payload. An Ollama overlay id
 *  (`ollama:<host hash>:<name>`) reads as the model's own name. */
export function structuredStepStopLine(model: string, step: string, kind: 'debate' | 'draft' = 'debate'): string {
  const shown = model.replace(/^ollama:[^:]+:/, '');
  return `${kind === 'draft' ? 'Draft' : 'Debate'} stopped: ${shown} did not return a valid ${step}. Try a larger model or another family.`;
}
