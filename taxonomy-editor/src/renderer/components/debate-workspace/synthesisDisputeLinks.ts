// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1165 (t/1154 step 2): which cruxes and open questions the model tied to which dispute. The view builder gives each
// crux and each question an optional `disputeN` ('D2'); it is absent for old debates and for items whose id did not
// resolve. Everything here treats the field as optional and ignores a D# that is not one of this synthesis's disputes,
// so a debate without the data gets no chips, no filter bar and no 'no dispute' tags (step 1 as shipped).

import type { SynthesisView } from '@lib/debate/synthesisView';

export interface DisputeLinkIndex {
  /** Crux labels ('C1') by dispute. */
  cruxesByDispute: Map<string, string[]>;
  /** Number of open questions by dispute. */
  questionsByDispute: Map<string, number>;
  /** True when at least one crux or question resolves to a dispute (else: show nothing new). */
  any: boolean;
  /** The dispute an item belongs to, or null (no field, or it names no dispute here). */
  resolve: (item: unknown) => string | null;
}

export const EMPTY_LINKS: DisputeLinkIndex = { cruxesByDispute: new Map(), questionsByDispute: new Map(), any: false, resolve: () => null };

export function buildDisputeLinkIndex(view: SynthesisView): DisputeLinkIndex {
  const known = new Set(view.disputes.map(d => d.n));
  const resolve = (item: unknown): string | null => {
    const n = (item as { disputeN?: unknown } | null)?.disputeN;
    return typeof n === 'string' && known.has(n) ? n : null;
  };
  const cruxesByDispute = new Map<string, string[]>();
  for (const c of view.cruxes) {
    const n = resolve(c);
    if (n) cruxesByDispute.set(n, [...(cruxesByDispute.get(n) ?? []), c.n]);
  }
  const questionsByDispute = new Map<string, number>();
  for (const g of view.openQuestionGroups) for (const q of g.questions) {
    const n = resolve(q);
    if (n) questionsByDispute.set(n, (questionsByDispute.get(n) ?? 0) + 1);
  }
  return { cruxesByDispute, questionsByDispute, any: cruxesByDispute.size + questionsByDispute.size > 0, resolve };
}

/** "C1 settles it" / "C1, C3 settle them" for the chip on a dispute row. */
export function cruxChipText(cruxes: string[]): string {
  return cruxes.length === 1 ? `${cruxes[0]} settles it` : `${cruxes.join(', ')} settle it`;
}

export function questionChipText(n: number): string {
  return `${n} open question${n === 1 ? '' : 's'}`;
}
