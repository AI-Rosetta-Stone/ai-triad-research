// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The output side of the synthesis evidence base (t/2332, Comp-Linguist p/183#225): which sources a synthesis NAMES in its disagreement and crux
 * items, so the pass rule is code: unlisted named = 0, and the named-share over baseline without gaming (list everything and name everything).
 * Pure; no model call. The rules are Comp-Linguist's and are read before the PR leaves draft:
 *
 *  1. UNLISTED is judged against ALL document titles of the corpus (the caller passes every title of the evidence index and doc meta), not only the
 *     listed ones: a corpus title that appears in an item and is not on the list is an unlisted source named. Otherwise only inventions would count.
 *  2. A title matches only as the FULL title, normalised (case, punctuation, quotes) and word-bounded. A title with fewer than two words never counts
 *     as named (too easily a common word). A text that holds a 3-word run of a title but not the whole title is reported as AMBIGUOUS, never as named.
 *  3. A verdict is named only when its finding (or a fragment of at least 6 consecutive words of it) appears; a bare verdict word ('false') proves
 *     nothing, so a finding of fewer than 3 words is never named. A finding of 3 to 5 words is named only by the whole finding. When no verdict has a finding of 6 words or more, verdict naming
 *     is reported as NOT MEASURABLE.
 *  (Comp-Linguist p/183#227) The UNLISTED check needs a title of 3 or more words (a two-word title that is also a common phrase would trip it by chance); the LISTED
 *  check stays at 2. Every matched title string is returned per item so each nonzero case can be read by hand. A crux's resolvability is its linked disagreement's
 *  (`disagreement_ref`), so the headline (items resolvable_by_evidence, either kind) and the all-items control are both reported.
 *  4. Counts come per item and per synthesis: listed named, unlisted named, distinct listed named, the listed sources never named.
 */

import type { SynthesisEvidenceBase } from './synthesisEvidenceBase.js';

export interface NamedItem {
  kind: 'disagreement' | 'crux';
  index: number;
  /** The item's resolvability when it has one (a disagreement's; a crux has none). */
  resolvability?: string;
  /** doc_ids of listed sources the item names. */
  listedNamed: string[];
  /** The matched titles of those (to read by hand). */
  listedTitles: string[];
  /** Titles of corpus documents NOT on the list that the item names (must be 0). */
  unlistedNamed: string[];
  /** Titles with a 3-word run in the text but not the whole title: not counted as named. */
  ambiguous: string[];
  /** How many listed verdicts the item names by finding text. */
  verdictsNamed: number;
}

/** The counts over a set of items. */
export interface NamedSummary {
  /** How many items. */
  n: number;
  listedNamed: number;
  unlistedNamed: number;
  distinctListedNamed: number;
  ambiguous: number;
  verdictsNamed: number;
  /** Items that name at least one listed source. */
  itemsNamingListed: number;
}

export interface NamedEvidenceReport {
  items: NamedItem[];
  /** HEADLINE (Comp-Linguist p/183#227): the items whose resolvability is resolvable_by_evidence, either kind. */
  resolvableByEvidence: NamedSummary;
  /** The control: every item (does the synthesis name sources everywhere, or only where evidence could settle it). */
  allItems: NamedSummary;
  /** Sum over items (a source named by two items counts twice). */
  listedNamed: number;
  unlistedNamed: number;
  /** Distinct listed sources named anywhere in the synthesis. */
  distinctListedNamed: number;
  /** Listed sources no item names. */
  listedNeverNamed: string[];
  ambiguous: number;
  verdictsNamed: number;
  /** False when no listed verdict has a finding of at least 6 words: verdict naming cannot be measured (rule 3). */
  verdictNamingMeasurable: boolean;
}

/** Case, punctuation and quotes folded away; words separated by one space; padded with spaces so a whole-word search is a substring search. */
export function normaliseForNaming(s: string): string {
  const folded = s.toLowerCase().replace(/[‘’“”'"`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return folded ? ` ${folded} ` : ' ';
}

const wordsOf = (normalised: string): string[] => normalised.trim().split(' ').filter(Boolean);

function containsRun(text: string, words: string[], run: number): boolean {
  if (words.length < run) return false;
  for (let i = 0; i + run <= words.length; i++) if (text.includes(` ${words.slice(i, i + run).join(' ')} `)) return true;
  return false;
}

function titleIsNamed(text: string, title: string): boolean {
  const n = normaliseForNaming(title);
  return wordsOf(n).length >= 2 && text.includes(n);
}
/** The unlisted check needs three words or more (a two-word common phrase would trip it by chance). */
function titleIsNamedForUnlisted(text: string, title: string): boolean {
  return wordsOf(normaliseForNaming(title)).length >= 3 && titleIsNamed(text, title);
}
function titleIsAmbiguous(text: string, title: string): boolean {
  const w = wordsOf(normaliseForNaming(title));
  return w.length >= 3 && !titleIsNamed(text, title) && containsRun(text, w, 3);
}

function verdictIsNamed(text: string, finding: string): boolean {
  const n = normaliseForNaming(finding);
  const w = wordsOf(n);
  if (w.length < 3) return false; // a one- or two-word finding is the verdict word itself: proves nothing
  return w.length < 6 ? text.includes(n) : text.includes(n) || containsRun(text, w, 6);
}

const textOf = (...parts: unknown[]): string => parts.filter((p): p is string => typeof p === 'string').join(' ');

interface ItemText { kind: 'disagreement' | 'crux'; index: number; resolvability?: string; text: string }

function itemsOf(synthesis: Record<string, unknown>): ItemText[] {
  const out: ItemText[] = [];
  const dis = Array.isArray(synthesis.areas_of_disagreement) ? synthesis.areas_of_disagreement as Record<string, unknown>[] : [];
  dis.forEach((d, i) => {
    const stances = Array.isArray(d?.positions) ? (d.positions as { stance?: unknown }[]).map((p) => p?.stance) : [];
    out.push({ kind: 'disagreement', index: i, ...(typeof d?.resolvability === 'string' ? { resolvability: d.resolvability } : {}), text: textOf(d?.point, ...stances) });
  });
  const cruxes = Array.isArray(synthesis.cruxes) ? synthesis.cruxes as Record<string, unknown>[] : [];
  cruxes.forEach((c, i) => {
    const ref = typeof c?.disagreement_ref === 'number' ? c.disagreement_ref : Number.NaN;
    const linked = Number.isInteger(ref) ? dis[ref - 1]?.resolvability : undefined;
    out.push({ kind: 'crux', index: i, ...(typeof linked === 'string' ? { resolvability: linked } : {}), text: textOf(c?.question, c?.if_yes, c?.if_no) });
  });
  return out;
}

/**
 * Which sources and verdicts a synthesis names. `allTitles`: EVERY document title of the corpus (evidence index doc ids -> doc_meta titles), for the
 * unlisted check; the listed sources' own titles are matched from `base`.
 */
export function namedEvidence(synthesis: Record<string, unknown>, base: SynthesisEvidenceBase | undefined, allTitles: readonly string[]): NamedEvidenceReport {
  const listed = base?.sources ?? [];
  const listedTitles = new Set(listed.map((s) => s.title));
  const unlistedPool = [...new Set(allTitles)].filter((t) => !listedTitles.has(t));
  const findings = (base?.verdicts ?? []).map((v) => v.finding).filter((f) => f.length > 0);
  const items: NamedItem[] = itemsOf(synthesis).map((it) => {
    const text = normaliseForNaming(it.text);
    return {
      kind: it.kind, index: it.index, ...(it.resolvability ? { resolvability: it.resolvability } : {}),
      listedNamed: listed.filter((s) => titleIsNamed(text, s.title)).map((s) => s.doc_id),
      listedTitles: listed.filter((s) => titleIsNamed(text, s.title)).map((s) => s.title),
      unlistedNamed: unlistedPool.filter((t) => titleIsNamedForUnlisted(text, t)),
      ambiguous: [...new Set([...listed.map((s) => s.title), ...unlistedPool])].filter((t) => titleIsAmbiguous(text, t)),
      verdictsNamed: findings.filter((f) => verdictIsNamed(text, f)).length,
    };
  });
  const summarise = (subset: NamedItem[]): NamedSummary => ({
    n: subset.length,
    listedNamed: subset.reduce((n, i) => n + i.listedNamed.length, 0),
    unlistedNamed: subset.reduce((n, i) => n + i.unlistedNamed.length, 0),
    distinctListedNamed: new Set(subset.flatMap((i) => i.listedNamed)).size,
    ambiguous: subset.reduce((n, i) => n + i.ambiguous.length, 0),
    verdictsNamed: subset.reduce((n, i) => n + i.verdictsNamed, 0),
    itemsNamingListed: subset.filter((i) => i.listedNamed.length > 0).length,
  });
  const distinct = new Set(items.flatMap((i) => i.listedNamed));
  return {
    items,
    resolvableByEvidence: summarise(items.filter((i) => i.resolvability === 'resolvable_by_evidence')),
    allItems: summarise(items),
    listedNamed: items.reduce((n, i) => n + i.listedNamed.length, 0),
    unlistedNamed: items.reduce((n, i) => n + i.unlistedNamed.length, 0),
    distinctListedNamed: distinct.size,
    listedNeverNamed: listed.map((s) => s.doc_id).filter((id) => !distinct.has(id)),
    ambiguous: items.reduce((n, i) => n + i.ambiguous.length, 0),
    verdictsNamed: items.reduce((n, i) => n + i.verdictsNamed, 0),
    verdictNamingMeasurable: findings.some((f) => wordsOf(normaliseForNaming(f)).length >= 6),
  };
}
