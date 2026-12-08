// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (HLD t/1524 §3.3, SO condition 3): the glossary matcher and the layer merge, both Debate Engine's (t/1527, lib/debate), re-exported here.

import { normalizeGlossaryTerm } from '@lib/debate/debateGlossary';
import { findGlossaryMatches } from '@lib/debate/glossaryMatcher';
import type { DebateGlossaryEntry } from './types';

export { findGlossaryMatches };
export type { GlossaryMatch } from '@lib/debate/glossaryMatcher';

/** The normalised key under which an admin entry replaces or suppresses a generated one (SO condition 3, 8). */
export const normTerm = normalizeGlossaryTerm;

/** The one merge of the generated and admin layers (Debate Engine, lib/debate/glossaryLayers.ts; the server uses the same function). */
export { mergeGlossaryLayers } from '@lib/debate/glossaryLayers';

/** The turns where an entry's forms occur, for the editor's 'Appears in' line. `texts` is one string per turn index. */
export function turnsMentioning(texts: readonly { turn: number; text: string }[], term: string, aliases: string[]): number[] {
  const probe: DebateGlossaryEntry = {
    id: 'probe', term, aliases, kind: 'text', origin: 'admin', source_turns: [], updated_at: '',
  };
  return texts.filter(t => findGlossaryMatches(t.text, [probe]).length > 0).map(t => t.turn);
}
