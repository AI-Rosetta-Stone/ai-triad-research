// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3573: an item's testing figures describe its current wording (graph_attributes.testing_figures, lib/debate). A changed
// description restarts the count at once. At save, the new wording is compared with the one last loaded or saved: if no
// "Encompasses" entry was dropped, the history entries of that edit say so and the count continues. The comparison waits
// for the save because a hand edit reaches the store one keystroke at a time.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { compareScope } from '@lib/debate/editWeighing';
import { refreshTestingFigures } from '@lib/debate/testingFigures';
import { api } from '@bridge';
import { campFile, campPatch, type CampFileState } from '../campFiles';
import { baselineNodeFor } from './staleBranchHint';
import type { PovNode } from '../../../types/taxonomy';

type StoreState = CampFileState & { campKeys: readonly string[]; dirty: Set<string> };
export type FiguresSet = (update: (state: StoreState) => object) => void;

const embed = async (texts: string[]): Promise<number[][]> => (await api.computeEmbeddings(texts, texts.map((_, i) => `scope-${i}`))).vectors;

/** The save is waiting: an embedder slower than this is treated as unavailable. */
export const SCOPE_COMPARE_TIMEOUT_MS = 5_000;

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`scope comparison took over ${SCOPE_COMPARE_TIMEOUT_MS} ms`)), SCOPE_COMPARE_TIMEOUT_MS); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A copy of the node with fresh figures; the node passed in is not touched. */
function withFigures(node: PovNode): PovNode {
  const copy = { ...node, graph_attributes: { ...node.graph_attributes } } as PovNode;
  refreshTestingFigures(copy, new Date());
  return copy;
}

/** Call once a changed description is on `patched`: redoes the figures for the new wording (a restarted count). */
export function followTestingFigures(patched: PovNode, previous: string): void {
  if (patched.description !== previous) patched.graph_attributes = withFigures(patched).graph_attributes;
}

interface Edited { pov: string; node: PovNode; loaded: PovNode }

function editedDescriptions(state: StoreState): Edited[] {
  return state.campKeys.filter(pov => state.dirty.has(pov)).flatMap(pov => (campFile(state, pov)?.nodes ?? []).flatMap(node => {
    const loaded = baselineNodeFor(node.id) as PovNode | undefined;
    return loaded && loaded !== node && loaded.description !== node.description ? [{ pov, node: node as PovNode, loaded }] : [];
  }));
}

/** Sets `scope_lost` on the entries added since `loaded` and redoes the figures; a no-op if the wording has moved on. */
function recordScope(set: FiguresSet, { pov, node: compared, loaded }: Edited, scopeLost: boolean): void {
  set(state => {
    const file = campFile(state, pov);
    const node = file?.nodes.find(n => n.id === compared.id) as PovNode | undefined;
    if (!file || !node || node.description !== compared.description) return state;
    const since = loaded.description_history?.length ?? 0;
    const description_history = (node.description_history ?? []).map((h, i) => (i < since ? h : { ...h, scope_lost: scopeLost }));
    const next = withFigures({ ...node, description_history });
    return campPatch(pov, { ...file, nodes: file.nodes.map(n => (n === node ? next : n)) });
  });
}

async function compareOne(set: FiguresSet, edit: Edited): Promise<void> {
  try {
    const scope = await withTimeout(compareScope(edit.loaded.description, edit.node.description, embed));
    if (scope.checked) recordScope(set, edit, scope.lost.length > 0);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'WARN: scope comparison unavailable; the testing count restarts for this wording',
      data: { nodeId: edit.node.id }, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** Call before a save writes. Null when no description changed, so the save does not wait at all. */
export function compareEditedScopes(state: StoreState, set: FiguresSet): Promise<unknown> | null {
  const edits = editedDescriptions(state);
  return edits.length === 0 ? null : Promise.all(edits.map(edit => compareOne(set, edit)));
}
