// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// How many AI calls a run of some parts can take at most (t/3795), for the count shown before a run. Browser-safe.

import { ATTEMPTS, MAX_ROUNDS, MAX_ROUNDS_FIXED } from './runPart.js';
import type { DraftTest } from './types.js';

const CAMPS = 3;
/** After a part's rounds: one summary call and one check call (t/3793), each retried like a debater's reply. */
const AFTER_ROUNDS = 2;

/**
 * The most calls these parts can take, retries included. A part where nobody objects takes far fewer. Ids that are not
 * parts of this draft are not counted.
 */
export function draftCallCeiling(test: DraftTest, partIds: readonly string[]): number {
  return test.parts
    .filter(p => partIds.includes(p.id))
    .reduce((sum, p) => sum + ATTEMPTS * (CAMPS * (p.fixed ? MAX_ROUNDS_FIXED : MAX_ROUNDS) + AFTER_ROUNDS), 0);
}
