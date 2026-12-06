// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What each planned move means, in plain words, for the tooltip on a move chip (How view, Planned moves). These are for readers,
// not prompts: the wording the debaters are given lives in lib/debate/prompts. The ten canonical names are the ones in lib/debate.

const MOVE_EXPLANATIONS: Record<string, string> = {
  'DISTINGUISH': 'Draws a line between two things the other side is treating as the same.',
  'COUNTEREXAMPLE': 'Offers a specific case that does not fit the other side’s general claim.',
  'CONCEDE-AND-PIVOT': 'Grants a fair point, then shows why it does not change the conclusion.',
  'REFRAME': 'Changes the way the issue is framed, because the current framing hides what matters.',
  'EMPIRICAL CHALLENGE': 'Disputes the facts behind a claim: the data is wrong, out of date, or not enough.',
  'EXTEND': 'Builds on a point already made on your own side, adding more evidence or reasoning.',
  'UNDERCUT': 'Attacks the link between the other side’s evidence and their conclusion, not the evidence itself.',
  'SPECIFY': 'Asks the other side what would prove their claim wrong, to name the crux and narrow the disagreement.',
  'INTEGRATE': 'Combines points from different perspectives into one position, often with conditions.',
  'BURDEN-SHIFT': 'Argues that the other side must prove their claim, rather than that you must disprove it.',
};

/** One-sentence plain explanation of a move, or undefined for a name outside the ten (the chip then has no tooltip). */
export function moveExplanation(move: string): string | undefined {
  const key = move.trim().toUpperCase().replace(/[_\s-]+/g, ' ');
  return MOVE_EXPLANATIONS[key] ?? MOVE_EXPLANATIONS[key.replace(/ /g, '-')];
}
