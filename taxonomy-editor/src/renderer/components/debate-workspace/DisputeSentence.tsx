// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1806 (Design docs/ux/debate-dispute-card-round2.md §1): the dispute card's D line carries one sentence in BDI terms, `A dispute about **desires** (what matters more), resolved via a
// judgment call.` It is built from the same settle rows as the settle box (settleSentenceParts), looked up by the dispute's id, so the layer and its resolution cannot drift from the
// box or the export; the layer comes from the row, which already falls back from `bdi_layer` to the dispute type. A dispute that is in no row (no layer, no known type) has no sentence.
import { createContext, useContext } from 'react';
import { settleSentenceParts, type SettleByLayerRow, type SettleLayer } from '@lib/debate/synthesisView';

/** The settle rows of the synthesis, by layer; the panel provides them. */
export const SettleRowsContext = createContext<readonly SettleByLayerRow[]>([]);

const LAYER_ABOUT: Record<SettleLayer, string> = {
  beliefs: 'what is true', desires: 'what matters more', intentions: 'what the plan should be', definitions: 'what a word means',
};

/** The settle row a dispute is in, or null. */
export function settleRowOf(rows: readonly SettleByLayerRow[], n: string): SettleByLayerRow | null {
  return rows.find(r => r.ids.includes(n)) ?? null;
}

/** t/2597 (docs/ux/debate-report-calmer.md §5): the one quiet line under a dispute's question, `{Kind}: {gloss}`, built from the same kind and gloss strings the card used for its sentence
 *  (`Beliefs: a question about what is true`). The sentence `A dispute about ... resolved via ...` is gone from the card. A dispute in no settle row has no line. */
const KIND_WORD: Record<SettleLayer, string> = { beliefs: 'Beliefs', desires: 'Desires', intentions: 'Intentions', definitions: 'Terms' };
export function DisputeKindLine({ n }: { n: string }) {
  const row = settleRowOf(useContext(SettleRowsContext), n);
  if (!row) return null;
  const p = settleSentenceParts(row);
  return <span className="syn-dispute-kind">{KIND_WORD[p.layer]}: a question about {LAYER_ABOUT[p.layer]}</span>;
}
