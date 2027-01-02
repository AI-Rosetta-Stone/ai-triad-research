// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964, t/4021: when a draft test may say nothing was objected to. One rule, for the draft's own page and the debate
// list, so the two can't drift. Browser-safe.

import type { TranscriptEntry } from '../types/session.js';
import { draftPositions } from './positions.js';
import type { DraftPart, DraftTest } from './types.js';

/** Read, then edited: what was found is about other wording. */
export const editedSinceRead = (part: DraftPart): boolean =>
  part.state === 'done' && part.debated_text !== undefined && part.debated_text !== part.text;

/**
 * Every section set to be read, or already read, was heard from every reader as it is worded now, and none objected. A
 * lost or unread answer, opposition the list left out, or an earlier result all mean we can't say so.
 */
export function heardNoObjection(draft: DraftTest, camps: readonly string[], transcript: readonly TranscriptEntry[]): boolean {
  const read = draft.parts.filter(p => draft.agenda.includes(p.id) || p.state === 'done');
  return read.length > 0 && !draft.parts.some(editedSinceRead) && read.every(part => {
    const positions = draftPositions(part, transcript);
    return part.state === 'done' && !part.earlier?.some(e => e.result) && !part.unlisted_opposition?.length && camps.every(c => positions[c] === 'none');
  });
}
