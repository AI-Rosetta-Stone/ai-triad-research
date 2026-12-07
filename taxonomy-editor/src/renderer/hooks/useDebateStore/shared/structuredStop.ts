// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (PI D-71 (a)): every debate step that stops on a model reply with no usable JSON says which model and which step, in one place.

import { isStructuredOutputFailure, structuredStepStopLine } from '../../../utils/structuredStepFailure';
import { getConfiguredModel } from './modelConfig';

/** The stop line for `step` when `err` is a structured-output failure; otherwise `fallback` (the step's existing wording). */
export function stopLineOr(err: unknown, step: string, fallback: string): string {
  return isStructuredOutputFailure(err) ? structuredStepStopLine(getConfiguredModel(), step) : fallback;
}
