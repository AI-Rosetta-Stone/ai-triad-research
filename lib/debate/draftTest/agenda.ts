// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The order a Test my draft agenda starts in (t/3791), counted in code with no model score (t/3777#3). Browser-safe.

import type { DraftPart } from './types.js';

/** Viewpoints objecting or asking a condition, then outright objections. An unsorted part counts none. */
function weight(part: DraftPart): [number, number] {
  const answers = Object.values(part.sort ?? {});
  return [answers.filter(a => a !== 'none').length, answers.filter(a => a === 'objection').length];
}

/**
 * Every part id: more viewpoints objecting first, then an objection before a condition, then the draft's order.
 * No part is left out, whatever the sort said (t/3770#6): only the author takes one off the agenda.
 */
export function initialAgenda(parts: readonly DraftPart[]): string[] {
  return parts
    .map((part, i) => ({ id: part.id, i, w: weight(part) }))
    .sort((a, b) => b.w[0] - a.w[0] || b.w[1] - a.w[1] || a.i - b.i)
    .map(x => x.id);
}
