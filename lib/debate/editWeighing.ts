// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3553 (D-296): what an edit to an idea removes and adds, and how its strength weighs against how tested and how recently
 * changed the idea is. Used by the review screen and the past-edit review.
 *
 * The result is ADVICE (t/3542#15): it labels an edit and decides what Approve All includes. It never rejects or rewrites one.
 * Approve All takes only an edit that is recommended, whose scope was checked and mostly kept (t/3553#4).
 * The model states only the strength; the sum is done here.
 *
 * Renderer-safe: no Node imports. The caller injects the embedder. All constants are stipulated (metric-provenance-register).
 */

import { readTestingFigures } from './testingFigures.js';
import type { ReflectionStrength } from './reflectionChange.js';
import type { PovNode } from './taxonomyTypes.js';

export const EDIT_WEIGHING = {
  /** An old "Encompasses" entry is kept when some new entry is at least this similar (all-MiniLM-L6-v2 cosine). */
  ENTRY_KEPT_SIMILARITY: 0.55,
  STRENGTH_POINTS: { slightly_improve: 1, missed_something: 2, partly_wrong: 4, wrong: 8 } satisfies Record<ReflectionStrength, number>,
  RECENT_REWRITE_DAYS: 90,
  RECENT_REWRITE_CAP: 2,
  /** A slight improvement this many points short or less is the reviewer's call. */
  REVIEWER_CALL_SHORTFALL: 1,
} as const;

export type EmbedTexts = (texts: string[]) => Promise<number[][]>;

export type ScopeDirection = 'unchanged' | 'more_general' | 'more_specific' | 'replaced';

export type ScopeComparison =
  /** The old text has no "Encompasses" list, so nothing can be compared. Show it; silence is not a pass. */
  | { checked: false }
  | {
    checked: true;
    direction: ScopeDirection;
    /** Old entries with no counterpart in the new text, and new entries with none in the old. */
    lost: string[];
    added: string[];
    /** 0 nothing lost, 1 some lost, 2 most lost. */
    size: 0 | 1 | 2;
  };

/** The entries of a description's "Encompasses:" line, split as `analyses/t3542/checks.py` splits them. */
export function encompassesEntries(description: string): string[] {
  const line = /Encompasses:\s*([\s\S]+?)(?:\n|Excludes:|$)/i.exec(description)?.[1];
  if (!line) return [];
  return line.split(/,\s*(?:and\s+)?|;\s*/).map(e => e.replace(/^[ .]+|[ .]+$/g, '')).filter(Boolean);
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
}

/** The entries of `from` that no entry of `against` comes close to. */
function unmatched(from: string[], fromVectors: number[][], againstVectors: number[][]): string[] {
  return from.filter((_, i) => !againstVectors.some(v => cosine(fromVectors[i], v) >= EDIT_WEIGHING.ENTRY_KEPT_SIMILARITY));
}

function directionOf(lost: number, added: number): ScopeDirection {
  if (lost === 0) return added === 0 ? 'unchanged' : 'more_general';
  return added === 0 ? 'more_specific' : 'replaced';
}

function sizeOf(lost: number, of: number): 0 | 1 | 2 {
  if (lost === 0) return 0;
  return lost * 2 > of ? 2 : 1;
}

export interface RewordedPair {
  from: string;
  to: string;
}

const sameWords = (entry: string): string => entry.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The index of the vector most like this one, if any reaches the threshold that counts an entry as kept. */
function closest(vector: number[], among: number[][]): number | null {
  const scores = among.map(v => cosine(vector, v));
  const best = scores.indexOf(Math.max(...scores));
  return scores[best] >= EDIT_WEIGHING.ENTRY_KEPT_SIMILARITY ? best : null;
}

/**
 * The entries whose words changed but that `compareScope` counts as neither lost nor added. Similarity can pair two different things
 * (t/3563#8), so these are shown for judgement, not treated as unchanged.
 */
export async function rewordedPairs(oldDescription: string, newDescription: string, embed: EmbedTexts): Promise<RewordedPair[]> {
  const before = encompassesEntries(oldDescription);
  const after = encompassesEntries(newDescription);
  const unchanged = new Set(before.map(sameWords).filter(w => after.map(sameWords).includes(w)));
  const changed = (entry: string): boolean => !unchanged.has(sameWords(entry));
  if (!before.some(changed) && !after.some(changed)) return [];
  const vectors = await embed([...before, ...after]);
  const beforeVectors = vectors.slice(0, before.length);
  const afterVectors = vectors.slice(before.length);
  const pairs: RewordedPair[] = [];
  for (const [i, from] of before.entries()) {
    const at = changed(from) ? closest(beforeVectors[i], afterVectors) : null;
    if (at !== null) pairs.push({ from, to: after[at] });
  }
  // A new entry no pair shows yet: two entries split from one, say.
  for (const [i, to] of after.entries()) {
    const at = changed(to) && !pairs.some(p => p.to === to) ? closest(afterVectors[i], beforeVectors) : null;
    if (at !== null) pairs.push({ from: before[at], to });
  }
  return pairs;
}

/** A new text that drops the whole list has lost every entry. An embedder failure is the caller's to handle: it throws. */
export async function compareScope(oldDescription: string, newDescription: string, embed: EmbedTexts): Promise<ScopeComparison> {
  const before = encompassesEntries(oldDescription);
  if (before.length === 0) return { checked: false };
  const after = encompassesEntries(newDescription);
  const vectors = after.length === 0 ? [] : await embed([...before, ...after]);
  const beforeVectors = vectors.slice(0, before.length);
  const afterVectors = vectors.slice(before.length);
  const lost = after.length === 0 ? before : unmatched(before, beforeVectors, afterVectors);
  const added = unmatched(after, afterVectors, beforeVectors);
  return { checked: true, direction: directionOf(lost.length, added.length), lost, added, size: sizeOf(lost.length, before.length) };
}

export type EditAdvice =
  | 'recommended'
  | 'your_call'
  | 'not_now'
  /** The debate found something real and the idea has earned not being rewritten for it: add a linked idea instead. */
  | 'new_item'
  /** No strength was stated, so there is no sum. Never in Approve All. */
  | 'not_weighed';

export interface EditWeighing {
  advice: EditAdvice;
  /** The strength in points, or null when none was stated. */
  points: number | null;
  /** standing + recent_rewrites + size. */
  needed: number;
  standing: number;
  recent_rewrites: number;
  size: 0 | 1 | 2;
  scope_checked: boolean;
  /** Warn: most of the idea's scope goes. Such an edit is never in Approve All, whatever the sum says. */
  // With `scope_checked` false the screen says "scope not checked", and the advice is at most `your_call`.
  loses_most_scope: boolean;
  in_approve_all: boolean;
}

export function recentRewrites(dates: readonly string[], now: Date): number {
  const from = new Date(now.getTime() - EDIT_WEIGHING.RECENT_REWRITE_DAYS * 86_400_000).toISOString().slice(0, 10);
  return Math.min(EDIT_WEIGHING.RECENT_REWRITE_CAP, dates.filter(d => d >= from).length);
}

/** An edit whose scope could not be compared is never recommended (t/3553#4). */
function capUnchecked(advice: EditAdvice, scopeChecked: boolean): EditAdvice {
  return advice === 'recommended' && !scopeChecked ? 'your_call' : advice;
}

function adviceFor(strength: ReflectionStrength | null, needed: number): EditAdvice {
  if (strength === null) return 'not_weighed';
  const shortfall = needed - EDIT_WEIGHING.STRENGTH_POINTS[strength];
  if (shortfall <= 0) return 'recommended';
  if (strength === 'missed_something') return 'new_item';
  // A new idea cannot repair a wrong one, so a short "partly wrong" or "wrong" always goes to the reviewer.
  if (strength !== 'slightly_improve') return 'your_call';
  return shortfall <= EDIT_WEIGHING.REVIEWER_CALL_SHORTFALL ? 'your_call' : 'not_now';
}

export function weighEdit(node: PovNode, strength: ReflectionStrength | null, scope: ScopeComparison, now: Date): EditWeighing {
  const figures = readTestingFigures(node, now);
  const size = scope.checked ? scope.size : 0;
  const recent = recentRewrites(figures.reflection_rewrite_dates, now);
  const needed = Math.round((figures.standing_points + recent + size) * 100) / 100;
  const advice = capUnchecked(adviceFor(strength, needed), scope.checked);
  const losesMost = size === 2;
  return {
    advice,
    points: strength === null ? null : EDIT_WEIGHING.STRENGTH_POINTS[strength],
    needed,
    standing: figures.standing_points,
    recent_rewrites: recent,
    size,
    scope_checked: scope.checked,
    loses_most_scope: losesMost,
    in_approve_all: !losesMost && advice === 'recommended',   // an unchecked scope was capped above
  };
}
