// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3622 (t/3554): a pending rewrite taken as a new item instead. The current item keeps its title, text, category and
// history; the proposed text is saved as a narrower item under it, or beside it when it already has a parent, so there
// is never a third level (t/3623). Design: docs/ux/reflection-review.md.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { defaultGraphAttributes } from '@lib/debate/helpers';
import type { ReflectionDecision, ReflectionEdit } from '../types';
import type { Category, Pov, PovNode } from '../../../types/taxonomy';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { campFile } from '../../useTaxonomyStore/campFiles';
import { formatSaveError } from './reflectionApplyRecords';
import { releaseDetailsHold } from '../../../utils/detailsQueue';

export type AsNewItemResult = { ok: boolean; error?: string; nodeId?: string; refusedBy?: 'evidence' | 'cross_tag' };

/** The parts of the reflection slice this action reuses, passed in so the two files don't import each other. */
export interface AsNewItemDeps {
  edit: () => ReflectionEdit | undefined;
  gates: (edit: ReflectionEdit) => { refusal: string | null; refusedBy?: 'evidence' | 'cross_tag'; crossTagOverridden: boolean };
  createNode: (povKey: Pov, category: Category) => Promise<string>;
  categoryOf: (description: string) => Category | null;
  tags: (povKey: Pov, nodeId: string) => string[] | undefined;
  debateId: () => string | undefined;
  /** Provisional weight and the details-pending mark, before the save. */
  mark: (povKey: Pov, nodeId: string, category: Category) => void;
  /** Details and embedding, in the background once saved. */
  enrich: (povKey: Pov, nodeId: string) => void;
  settle: (edit: ReflectionEdit, decision: ReflectionDecision) => Promise<void>;
}

const nodesOf = (povKey: Pov): PovNode[] => campFile(useTaxonomyStore.getState(), povKey)?.nodes ?? [];

function fail(error: string, pover: string, editIndex: number, extra: Partial<AsNewItemResult> = {}): AsNewItemResult {
  getGlobalRecorder()?.record({ type: 'state.error', component: 'reflection-edit', level: 'warn', message: 'applyReflectionEditAsNewItem.result', data: { ok: false, error, pover, editIndex } });
  return { ok: false, error, ...extra };
}

interface Place { parent: PovNode; relationship: PovNode['parent_relationship'] }

/** Under the current item, unless it has a parent: then beside it, with its own relationship. */
function placeFor(povKey: Pov, current: PovNode): Place {
  const above = nodesOf(povKey).find(n => n.id === current.parent_id);
  return above ? { parent: above, relationship: current.parent_relationship } : { parent: current, relationship: 'specializes' };
}

/** Writes the new item and lists it under its parent. Returns its id, or an empty string. */
async function addChild(povKey: Pov, current: PovNode, { parent, relationship }: Place, category: Category, text: { label: string; description: string }, edit: ReflectionEdit, deps: AsNewItemDeps): Promise<string> {
  const newId = await deps.createNode(povKey, category);
  if (!newId || newId === parent.id || newId === current.id) return '';
  const debateId = deps.debateId();
  const povTags = deps.tags(povKey, newId);
  const taxStore = useTaxonomyStore.getState();
  taxStore.updatePovNode(povKey, newId, {
    ...text,
    parent_id: parent.id,
    parent_relationship: relationship,
    graph_attributes: defaultGraphAttributes(povKey, category),
    debate_refs: debateId ? [debateId] : [],
    ...(povTags ? { pov_tags: povTags } : {}),
  }, { source: 'debate_reflection', debateId, reason: edit.rationale || undefined, fromNodeId: current.id });
  taxStore.updatePovNode(povKey, parent.id, { children: [...(parent.children ?? []), newId] });
  return newId;
}

/** A failed save takes the new item back out, so trying again can't leave two. */
function removeChild(povKey: Pov, parent: PovNode, newId: string): void {
  const taxStore = useTaxonomyStore.getState();
  taxStore.deletePovNode(povKey, newId);
  taxStore.updatePovNode(povKey, parent.id, { children: parent.children ?? [] });
}

export async function applyEditAsNewItem(
  pover: string, editIndex: number, text: { label: string; description: string }, deps: AsNewItemDeps,
): Promise<AsNewItemResult> {
  const edit = deps.edit();
  if (!edit) return fail('Edit not found', pover, editIndex);
  const povKey = pover as Pov;
  const current = nodesOf(povKey).find(n => n.id === edit.node_id);
  if (!current) return fail('The item this change is for is no longer there.', pover, editIndex);
  const label = text.label.trim();
  if (!label) return fail('Give the new item a title of its own.', pover, editIndex);
  const gates = deps.gates(edit);
  if (gates.refusal) return fail(gates.refusal, pover, editIndex, { refusedBy: gates.refusedBy });

  const category = deps.categoryOf(text.description) ?? current.category;
  const place = placeFor(povKey, current);
  const newId = await addChild(povKey, current, place, category, { label, description: text.description }, edit, deps);
  if (!newId) return fail('Failed to create taxonomy node. Taxonomy data may not be loaded.', pover, editIndex);
  deps.mark(povKey, newId, category);
  await useTaxonomyStore.getState().save();
  const { saveError, validationErrors } = useTaxonomyStore.getState();
  if (saveError) {
    releaseDetailsHold(newId);
    removeChild(povKey, place.parent, newId);
    return fail(formatSaveError(saveError, validationErrors), pover, editIndex);
  }
  await useTaxonomyStore.getState().loadAll(true, { quiet: true });
  deps.enrich(povKey, newId);

  const overrides: ('evidence' | 'cross_tag')[] = [
    ...(edit.evidence_supported === false ? ['evidence' as const] : []),
    ...(gates.crossTagOverridden ? ['cross_tag' as const] : []),
  ];
  await deps.settle(edit, {
    outcome: overrides.length > 0 ? 'overridden' : 'applied', at: new Date().toISOString(), newNodeId: newId,
    ...(overrides.length > 0 ? { overrides } : {}),
  });
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-edit', level: 'info', message: 'applyReflectionEditAsNewItem.result', data: { ok: true, pover, editIndex, node_id: edit.node_id, newNodeId: newId } });
  return { ok: true, nodeId: newId };
}
