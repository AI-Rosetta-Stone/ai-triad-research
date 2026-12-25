// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Whether a sentence with a figure reads as a proposed limit or a what-if (t/3394). A label only: nothing is left out on it, because the
 * cue words also turn up in real claims. The cues are Comp-Linguist's, from their 60 hand labels (t/3396); they are not a tested classifier.
 */

export type FigureLabel = 'likely_proposal' | 'likely_hypothetical';

/** A sentence that names where the figure comes from, or dates it, states it as fact whatever else it says. */
const CLAIM = /\b(?:found|finds|reports|reported|documented|data shows?|study|studies|survey|according to)\b/i;
const DATED = /\b(?:19|20)\d\d\b/;
const PAST = /\b\w{3,}ed\b/;

const CUES: readonly [FigureLabel, RegExp][] = [
  ['likely_proposal', /\b(?:must|should|shall|mandat\w*|requir\w*|at least|threshold|exceed\w*|within (?:a |an )?\d+[- ](?:day|week|month)s?|such as a)\b/i],
  ['likely_hypothetical', /\b(?:if|might|could|can|imagine|suppose|a \d+-(?:person|year-old))\b/i],
];

export function labelSentence(sentence: string): { label?: FigureLabel; cue?: string } {
  if (CLAIM.test(sentence) || (DATED.test(sentence) && PAST.test(sentence))) return {};
  for (const [label, pattern] of CUES) {
    const found = pattern.exec(sentence);
    if (found) return { label, cue: found[0].toLowerCase() };
  }
  return {};
}
