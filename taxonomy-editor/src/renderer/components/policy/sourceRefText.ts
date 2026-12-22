// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1377: a source reference reads as a line in words, not badges.

import type { SourceReference } from '../../../../../lib/sourceIndex/types';

const POV_FULL: Record<string, string> = {
  accelerationist: 'Accelerationist',
  safetyist: 'Safetyist',
  skeptic: 'Skeptic',
  situations: 'Situations',
};

// t/1377 (Design t/1365#1 item 2): a reference reads as a line in words, e.g. 'Opposes this position (Accelerationist view), Introduction'.
const STANCE_PHRASES: Record<string, string> = {
  strongly_aligned: 'Strongly supports this position',
  aligned: 'Supports this position',
  neutral: 'Mentions this position',
  qualifies: 'Qualifies this position',
  disputes: 'Opposes this position',
};

/** The reference line: stance in words, the perspective it comes from, and where in the document ('Introduction'). */
export function referenceLine(ref: SourceReference): string {
  const stance = STANCE_PHRASES[ref.stance] ?? ref.stance ?? ''; // t/2775: a source index that does not carry a stance has none, never the word 'null'
  const pov = POV_FULL[ref.pov];
  const view = pov ? (ref.pov === 'situations' ? ' (Situations)' : ` (${pov} view)`) : ref.pov ? ` (${ref.pov})` : '';
  return `${stance}${view}${ref.excerptContext ? `, ${ref.excerptContext}` : ''}`;
}
