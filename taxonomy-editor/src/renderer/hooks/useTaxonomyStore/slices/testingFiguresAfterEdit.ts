// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3573: an item's testing figures describe its current wording (graph_attributes.testing_figures, lib/debate). When a
// description changes, the count restarts at once; if the comparison of the "Encompasses" lists then shows nothing was
// dropped, the history entry says so and the count continues.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { compareScope } from '@lib/debate/editWeighing';
import { refreshTestingFigures } from '@lib/debate/testingFigures';
import { api } from '@bridge';
import { campFile, campPatch, type CampFileState } from '../campFiles';
import type { PovNode } from '../../../types/taxonomy';

type StoreState = CampFileState & { dirty: Set<string> };
export type FiguresSet = (update: (state: StoreState) => object) => void;

const embed = async (texts: string[]): Promise<number[][]> => (await api.computeEmbeddings(texts, texts.map((_, i) => `scope-${i}`))).vectors;

/** A copy of the node with fresh figures; the node passed in is not touched. */
function withFigures(node: PovNode): PovNode {
  const copy = { ...node, graph_attributes: { ...node.graph_attributes } } as PovNode;
  refreshTestingFigures(copy, new Date());
  return copy;
}

/** Puts `scope_lost` on the history entry for this change and redoes the figures; a no-op if the entry is gone. */
function recordScope(set: FiguresSet, pov: string, nodeId: string, previous: string, value: string, scopeLost: boolean): void {
  set(state => {
    const file = campFile(state, pov);
    const node = file?.nodes.find(n => n.id === nodeId);
    const history = node?.description_history ?? [];
    const at = history.map(h => h.previous === previous && h.value === value).lastIndexOf(true);
    if (!file || !node || at < 0) return state;
    const description_history = history.map((h, i) => (i === at ? { ...h, scope_lost: scopeLost } : h));
    const next = withFigures({ ...node, description_history });
    return { ...campPatch(pov, { ...file, nodes: file.nodes.map(n => (n === node ? next : n)) }), dirty: new Set(state.dirty).add(pov) };
  });
}

/**
 * Call once a changed description is on `patched` with its history entry. Refreshes the figures now (a restarted count),
 * then compares the scope: without an embedder the entry stays unmarked, which also restarts the count.
 */
export function followTestingFigures(patched: PovNode, previous: string, pov: string, set: FiguresSet): void {
  const value = patched.description;
  if (value === previous) return;
  patched.graph_attributes = withFigures(patched).graph_attributes;
  void compareScope(previous, value, embed)
    .then(scope => { if (scope.checked) recordScope(set, pov, patched.id, previous, value, scope.lost.length > 0); })
    .catch((err: unknown) => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'WARN: scope comparison unavailable; the testing count restarts for this wording',
        data: { nodeId: patched.id }, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
}
