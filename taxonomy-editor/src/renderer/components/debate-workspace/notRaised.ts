// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3775 (Design t/3775#3): the arguments nobody raised, written after the synthesis (`session.missing_arguments`), as the Report shows them.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { CampRef } from '@lib/debate/synthesisView';

export interface NotRaisedItem {
  /** Absent when the stored side is not one of this debate's camps: the item then shows no chip. */
  camp: CampRef | null;
  argument: string;
  why: string;
}

export const NOT_RAISED_INTRO = 'Suggested after the debate from its summary. Not checked, and some may have come up.';

/** Keys of the item's two highlightable strings (find in debate). */
export const notRaisedKeys = (i: number) => ({ argument: `nr${i}.argument`, why: `nr${i}.why` });

/** The stored list is model output: an entry with no readable argument is dropped, with a WARN. */
export function notRaisedItems(raw: unknown, camps: readonly { key: string; label: string }[]): NotRaisedItem[] {
  if (!Array.isArray(raw)) return [];
  const items = raw.flatMap((entry): NotRaisedItem[] => {
    const e = (entry ?? {}) as { argument?: unknown; side?: unknown; why_strong?: unknown };
    const argument = typeof e.argument === 'string' ? e.argument.trim() : '';
    if (!argument) return [];
    const side = typeof e.side === 'string' ? e.side.trim().toLowerCase() : '';
    const camp = camps.find(c => c.key.toLowerCase() === side);
    return [{ camp: camp ? { id: camp.key, label: camp.label } : null, argument, why: typeof e.why_strong === 'string' ? e.why_strong.trim() : '' }];
  });
  if (items.length < raw.length) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'not-raised', level: 'warn',
      message: `Left out ${raw.length - items.length} of ${raw.length} missing arguments with no readable text`,
    });
  }
  return items;
}
