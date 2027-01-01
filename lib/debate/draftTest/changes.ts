// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Undoing an author's change to a section's text (t/3962#5). Browser-safe.

import type { DraftChange, DraftPart } from './types.js';

/**
 * Whether undoing `change` may also put `answer_before` back on its problem: the problem is still listed, and the part
 * has not been debated again from the start since, so the id means the same problem.
 */
export function restoresAnswer(part: DraftPart, change: DraftChange): boolean {
  return !!change.problem_id && (change.run ?? 0) === (part.run ?? 0) && !!part.problems?.some(p => p.id === change.problem_id);
}
