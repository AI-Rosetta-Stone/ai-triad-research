// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1347: a taxonomy node's confidence_history / priority_history / operationality_history is meant to be an array of
 * entries, but 26 nodes in the data carry ONE entry object instead (all dated 2026-06-11). `for (const h of history)`
 * threw 'e is not iterable' and the Diagnostics window fell to its ErrorBoundary on hosted. Read these fields through
 * `normalizeWeightHistory`, never iterate them raw.
 *
 * Rule: an array passes (non-object elements dropped); a single object with a `date` or `value` key becomes [obj];
 * anything else (null, undefined, a string, a number, any other object) becomes []. The data itself is repaired
 * separately (a data mutation); this stays as the reader's guard.
 */

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { WeightHistoryEntry } from '../../../../types/taxonomy';

const isEntryLike = (v: unknown): v is WeightHistoryEntry => !!v && typeof v === 'object' && !Array.isArray(v);

export function normalizeWeightHistory(raw: unknown): WeightHistoryEntry[] {
  if (Array.isArray(raw)) return raw.filter(isEntryLike);
  if (isEntryLike(raw) && ('date' in raw || 'value' in raw)) return [raw];
  return [];
}

/** True when the field is present but is not an array, i.e. it had to be normalized (absent is not malformed). */
export function needsHistoryNormalizing(raw: unknown): boolean {
  return raw != null && !Array.isArray(raw);
}

let lastWarnedCount = 0;

/** One WARN per load (not per call): records how many nodes had a malformed history field, again only if that count
 *  changes (a different taxonomy was loaded). Fallback rule: a fallback is logged with the reason it was taken. */
export function warnNormalizedHistory(count: number): void {
  if (count === 0 || count === lastWarnedCount) return;
  lastWarnedCount = count;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ArgumentNetworkTab', level: 'warn',
    message: `${count} taxonomy node(s) hold a confidence/priority/operationality history that is not an array; normalized to an array (t/1347)`,
    error: { name: 'MalformedHistory', message: String(count), stack: '' },
  });
}

/** Test seam: forget the last warned count. */
export function resetHistoryWarning(): void {
  lastWarnedCount = 0;
}
