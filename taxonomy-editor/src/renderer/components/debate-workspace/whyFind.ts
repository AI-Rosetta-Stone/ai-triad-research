// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1699 (docs/ux/debate-why-tab.md §4): in-debate find reaches the Why tab: each node's label and each reference's reasoning text, in the order the tab
// renders them (camps in sub-tab order, groups Beliefs..Other, rows by reference count). A row holding a match opens; the camp holding the current match
// is selected. Keys let the counter (synthesisFind.ts) and the tab's highlighter agree.

import { countOccurrences } from './utils';
import { groupsOf, type WhyState } from './whyGrounding';

export interface WhyFindText { key: string; text: string; camp: string; nodeId: string }

export const whyLabelKey = (camp: string, nodeId: string): string => `why.${camp}.${nodeId}.l`;
export const whyRefKey = (camp: string, nodeId: string, i: number): string => `why.${camp}.${nodeId}.r${i}`;

/** Searchable strings in render order. A node's label is searched only when the taxonomy loaded and knows it (the tab shows no label otherwise). */
export function whyFindTexts(why: WhyState): WhyFindText[] {
  if (why.status !== 'ready') return [];
  const out: WhyFindText[] = [];
  for (const c of why.camps) {
    for (const g of groupsOf(c.nodes)) {
      for (const n of g.nodes) {
        if (why.taxonomyLoaded && n.labelKnown) out.push({ key: whyLabelKey(c.camp.id, n.id), text: n.label, camp: c.camp.id, nodeId: n.id });
        n.refs.forEach((r, i) => { if (r.relevance) out.push({ key: whyRefKey(c.camp.id, n.id, i), text: r.relevance, camp: c.camp.id, nodeId: n.id }); });
      }
    }
  }
  return out;
}

/** The camp's rows that hold a match for the query (these open while a find is active). */
export function whyRowsWithMatch(why: WhyState, query: string, camp: string): Set<string> {
  const rows = new Set<string>();
  if (!query) return rows;
  for (const t of whyFindTexts(why)) if (t.camp === camp && countOccurrences(t.text, query) > 0) rows.add(t.nodeId);
  return rows;
}

/** The camp holding match number `current`, or null when that match is not in the Why tab. */
export function whyCampAt(why: WhyState, query: string, current: number, offsets: ReadonlyMap<string, number>): string | null {
  if (!query || current < 0) return null;
  for (const t of whyFindTexts(why)) {
    const start = offsets.get(t.key);
    if (start !== undefined && current >= start && current < start + countOccurrences(t.text, query)) return t.camp;
  }
  return null;
}
