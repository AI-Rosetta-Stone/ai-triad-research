// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (HLD t/1524 §3.3, SO condition 3): the glossary matcher and the layer merge. The matcher is Debate Engine's (t/1527, lib/debate/glossaryMatcher.ts), re-exported here.

import { normalizeGlossaryTerm } from '@lib/debate/debateGlossary';
import { findGlossaryMatches } from '@lib/debate/glossaryMatcher';
import type { DebateGlossaryEntry } from './types';

export { findGlossaryMatches };
export type { GlossaryMatch } from '@lib/debate/glossaryMatcher';

/** The normalised key under which an admin entry replaces or suppresses a generated one (SO condition 3, 8). */
export const normTerm = normalizeGlossaryTerm;

/**
 * Merge the generated layer (session.glossary) with the admin layer (HLD §3.1): an admin entry replaces the generated entry
 * with the same normalised TERM (never via an admin alias); `suppressed` hides it and is itself never marked.
 */
export function mergeGlossaryLayers(
  generated: readonly DebateGlossaryEntry[] | undefined,
  admin: readonly DebateGlossaryEntry[] | undefined,
): DebateGlossaryEntry[] {
  const adminList = admin ?? [];
  // A suppress marker may be termless ({ id, suppressed: true }, the public projection): it hides the generated entry with that id.
  const replaced = new Set(adminList.filter(a => typeof a.term === 'string').map(a => normTerm(a.term)));
  const hiddenIds = new Set(adminList.filter(a => a.suppressed && typeof a.term !== 'string').map(a => a.id));
  const out = (generated ?? []).filter(g => !replaced.has(normTerm(g.term)) && !hiddenIds.has(g.id));
  for (const a of adminList) if (!a.suppressed && typeof a.term === 'string') out.push(a);
  return out;
}

/** The turns where an entry's forms occur, for the editor's 'Appears in' line. `texts` is one string per turn index. */
export function turnsMentioning(texts: readonly { turn: number; text: string }[], term: string, aliases: string[]): number[] {
  const probe: DebateGlossaryEntry = {
    id: 'probe', term, aliases, kind: 'text', origin: 'admin', source_turns: [], updated_at: '',
  };
  return texts.filter(t => findGlossaryMatches(t.text, [probe]).length > 0).map(t => t.turn);
}
