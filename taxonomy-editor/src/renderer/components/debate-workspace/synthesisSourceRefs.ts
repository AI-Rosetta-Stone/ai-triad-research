// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1200 (t/1196 design): the taxonomy nodes a transcript statement drew on, for the Sources drawer.
// What the drawer may say is limited by this data: `taxonomy_refs` are the nodes the debater was given and cited as
// relevant, so the drawer shows what an argument drew on, never that its sentence appears in a document.

import type { TranscriptEntry, TaxonomyRef } from '@lib/debate/types';

/** The drawer shows at most this many nodes at once (TL condition, p/11#181: at most 5 node fetches on open). */
export const MAX_SOURCE_NODES = 5;

export interface StatementRefs {
  /** The statement the refs belong to (its text and speaker head the drawer). */
  entryId: string;
  statement: TranscriptEntry;
  /** Highest relevance score first; refs without a score keep their order after the scored ones. Length <= MAX_SOURCE_NODES. */
  shown: TaxonomyRef[];
  /** The refs beyond `shown`, in the same order; fetched only when the reader asks for them. */
  rest: TaxonomyRef[];
  /** `rest.length`. */
  more: number;
}

function byScoreDesc(a: { r: TaxonomyRef; i: number }, b: { r: TaxonomyRef; i: number }): number {
  const sa = typeof a.r.relevance_score === 'number' ? a.r.relevance_score : -Infinity;
  const sb = typeof b.r.relevance_score === 'number' ? b.r.relevance_score : -Infinity;
  return sb === sa ? a.i - b.i : sb - sa;
}

/**
 * The refs of the statement `entryId`, or null when there is no statement to open: no id, or no such entry in the loaded
 * transcript. Null means no link at all (nothing implied). A statement with no refs is NOT null: the drawer opens and
 * says so (Design t/1203#2 section 4), with `shown: []`. Duplicate node ids collapse to the first one.
 */
export function refsForStatement(transcript: readonly TranscriptEntry[] | undefined, entryId: string | undefined): StatementRefs | null {
  if (!entryId || !transcript) return null;
  const entry = transcript.find(e => e.id === entryId);
  const refs = Array.isArray(entry?.taxonomy_refs) ? entry.taxonomy_refs : [];
  const seen = new Set<string>();
  const unique = refs.filter(r => {
    if (!r || typeof r.node_id !== 'string' || !r.node_id || seen.has(r.node_id)) return false;
    seen.add(r.node_id);
    return true;
  });
  if (!entry) return null;
  const sorted = unique.map((r, i) => ({ r, i })).sort(byScoreDesc).map(x => x.r);
  return { entryId, statement: entry, shown: sorted.slice(0, MAX_SOURCE_NODES), rest: sorted.slice(MAX_SOURCE_NODES), more: Math.max(0, sorted.length - MAX_SOURCE_NODES) };
}
