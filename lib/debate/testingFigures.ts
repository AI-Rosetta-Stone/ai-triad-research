// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3551: how tested an idea is, kept on the idea (`graph_attributes.testing_figures`), and the reflection suggestions that were
 * not applied (`graph_attributes.unapplied_suggestions`). Everything in the figures is derived from `debate_tested.record` and
 * `description_history`, so computing them again is safe.
 *
 * The counts say how much the idea has been USED and CHALLENGED, never that it held: the saved verdict cannot say that
 * (t/3542#16, fixed by t/3550).
 *
 * Renderer-safe: no Node imports (t/1591). All constants are stipulated (metric-provenance-register).
 */

import { DEBATE_TESTED_DEFAULTS } from './debateTested.js';
import type {
  DebateTestedEntry,
  PovNode,
  TestingCounts,
  TestingFigures,
  UnappliedSuggestion,
} from './taxonomyTypes.js';

export const TESTING_FIGURES_FORMULA_VERSION = 1;
export const UNCHALLENGED_USE_WEIGHT = 0.25;
/** Each suggestion carries a full description, so only the newest are kept on an idea. */
export const UNAPPLIED_SUGGESTIONS_CAP = 10;

/** FNV-1a, 32 bit. Only tells whether the description changed; a renderer reader needs it without Node crypto. */
export function testingDescriptionHash(description: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < description.length; i++) {
    hash = Math.imul(hash ^ description.charCodeAt(i), 0x01000193) >>> 0;
  }
  return 'fnv1a:' + hash.toString(16).padStart(8, '0');
}

/**
 * The day the current wording dates from, or null when it has only ever had its first one. A change that dropped scope restarts the
 * count; one compared and found to drop nothing keeps it (t/3553). A change nobody compared restarts it.
 */
function wordingSince(node: PovNode): string | null {
  const changes = (node.description_history ?? []).filter(h => h.source !== 'initial' && h.scope_lost !== false).map(h => h.date.slice(0, 10));
  return changes.sort().at(-1) ?? null;
}

function reflectionRewriteDates(node: PovNode): string[] {
  return (node.description_history ?? []).filter(h => h.source === 'debate_reflection').map(h => h.date.slice(0, 10)).sort();
}

/** Which of the three counts an entry belongs to; each entry is in exactly one. */
function bucketOf(entry: DebateTestedEntry): keyof TestingCounts {
  // t/3550: an old debate that did not record which claims were about the idea says nothing about how it fared.
  if ('basis' in entry && entry.basis === 'not_recorded') return 'used_unchallenged';
  if (entry.verdict === 'weakened') return 'weakened';
  const attack = entry.strongest_attack_encountered?.strength ?? 0;
  return attack >= DEBATE_TESTED_DEFAULTS.SEVERE_ATTACK_THRESHOLD ? 'challenged' : 'used_unchallenged';
}

function countEntries(entries: ReadonlyArray<DebateTestedEntry>): TestingCounts {
  const counts: TestingCounts = { used_unchallenged: 0, challenged: 0, weakened: 0 };
  for (const entry of entries) counts[bucketOf(entry)]++;
  return counts;
}

/** log2(1 + tests), tests never below 0, two decimals. */
export function standingPoints(counts: TestingCounts): number {
  const tests = counts.challenged + UNCHALLENGED_USE_WEIGHT * counts.used_unchallenged - counts.weakened;
  return Math.round(Math.log2(1 + Math.max(0, tests)) * 100) / 100;
}

export function computeTestingFigures(node: PovNode, now: Date): TestingFigures {
  const record = node.graph_attributes?.debate_tested?.record ?? [];
  const since = wordingSince(node);
  // Both sides are dated by day. A debate on the day of a rewrite does not count: it may have tested the old wording.
  const current = countEntries(since === null ? record : record.filter(e => e.date.slice(0, 10) > since));
  return {
    formula_version: TESTING_FIGURES_FORMULA_VERSION,
    computed_at: now.toISOString(),
    entries_counted: record.length,
    description_hash: testingDescriptionHash(node.description),
    current_wording: { since, ...current },
    whole_life: countEntries(record),
    reflection_rewrite_dates: reflectionRewriteDates(node),
    standing_points: standingPoints(current),
  };
}

export function testingFiguresAreStale(node: PovNode): boolean {
  const stored = node.graph_attributes?.testing_figures;
  if (!stored) return true;
  return stored.formula_version !== TESTING_FIGURES_FORMULA_VERSION
    || stored.entries_counted !== (node.graph_attributes?.debate_tested?.record.length ?? 0)
    || stored.description_hash !== testingDescriptionHash(node.description);
}

/**
 * What a reader uses: the stored figures, or fresh ones computed in memory when the stored ones are missing or stale. It cannot
 * know about a debate that was never harvested into the record (t/3559).
 */
export function readTestingFigures(node: PovNode, now: Date): TestingFigures {
  return testingFiguresAreStale(node) ? computeTestingFigures(node, now) : node.graph_attributes!.testing_figures!;
}

const withoutStamp = (f: TestingFigures): string => JSON.stringify({ ...f, computed_at: '' });

/** Stores fresh figures on the idea. Returns false, leaving the old stamp, when nothing but the stamp would change. */
export function refreshTestingFigures(node: PovNode, now: Date): boolean {
  const next = computeTestingFigures(node, now);
  const stored = node.graph_attributes?.testing_figures;
  if (stored && withoutStamp(stored) === withoutStamp(next)) return false;
  (node.graph_attributes ??= {}).testing_figures = next;
  return true;
}

/** Saves a suggestion that was not applied. One per debate: a second reflection run on a debate replaces the first. */
export function saveUnappliedSuggestion(node: PovNode, suggestion: UnappliedSuggestion): void {
  const attributes = (node.graph_attributes ??= {});
  const others = (attributes.unapplied_suggestions ?? []).filter(s => s.debate_id !== suggestion.debate_id);
  attributes.unapplied_suggestions = [...others, suggestion].slice(-UNAPPLIED_SUGGESTIONS_CAP);
}
