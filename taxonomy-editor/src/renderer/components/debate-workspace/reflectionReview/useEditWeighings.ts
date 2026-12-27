// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3554: what each pending reflection edit removes and adds, and how it weighs (lib/debate/editWeighing). Worked out by code from
// the two texts, so it holds under the old instructions too. The result is advice, and decides what bulk approval includes.

import { createContext, useEffect, useMemo, useState } from 'react';
import { api } from '@bridge';
import { compareScope, weighEdit, type EditWeighing, type ScopeComparison } from '@lib/debate/editWeighing';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import { allNodesById } from '../../../hooks/useTaxonomyStore/superseded';
import type { ReflectionResult } from '../../../hooks/useDebateStore';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';

export interface WeighedEdit {
  /** The idea's text the proposal was compared with, and the proposed one. */
  before: string;
  after: string;
  scope: ScopeComparison;
  /** Null when the idea isn't in the taxonomy. */
  weighing: EditWeighing | null;
  /** Why the comparison couldn't run. */
  failed?: string;
}

export const editKey = (pover: string, index: number): string => `${pover}#${index}`;

/** By editKey. An edit with no entry yet is still being compared. */
export const EditWeighingsContext = createContext<Readonly<Record<string, WeighedEdit>>>({});

/** A new idea replaces no text. */
export const replacesText = (edit: ReflectionEdit): boolean => edit.edit_type !== 'add' && !!edit.node_id;

/**
 * Whether bulk approval may take this edit: never one that drops most of the idea, one whose scope was not checked, or one with no
 * stated strength (there is then nothing to recommend it). A new idea is as before.
 */
export function inBulk(edit: ReflectionEdit, weighed: WeighedEdit | undefined): boolean {
  return !replacesText(edit) || !!weighed?.weighing?.in_approve_all;
}

const embed = async (texts: string[]): Promise<number[][]> => (await api.computeEmbeddings(texts)).vectors;

async function weigh(edit: ReflectionEdit): Promise<WeighedEdit> {
  const node = allNodesById(useTaxonomyStore.getState()).get(edit.node_id ?? '');
  const before = node?.description ?? edit.current_description ?? '';
  const after = edit.edit_type === 'deprecate' ? '' : edit.proposed_description;
  const done = (scope: ScopeComparison, failed?: string): WeighedEdit => ({
    before, after, scope, failed, weighing: node ? weighEdit(node, edit.strength ?? null, scope, new Date()) : null,
  });
  try {
    return done(await compareScope(before, after, embed));
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    getGlobalRecorder()?.record({ type: 'system.error', component: 'edit-weighing', level: 'warn', message: `Scope comparison failed for ${edit.node_id}; shown as not checked`, error: { name: error.name, message: error.message, stack: error.stack } });
    return done({ checked: false }, error.message);
  }
}

/** Everything a result is computed from: a result is good for this edit only (t/3594). */
const contentOf = (edit: ReflectionEdit): string =>
  JSON.stringify([edit.node_id, edit.current_description, edit.proposed_description, edit.strength, edit.edit_type]);

export function useEditWeighings(reflections: readonly ReflectionResult[]): Readonly<Record<string, WeighedEdit>> {
  const [computed, setComputed] = useState<Record<string, { content: string; result: WeighedEdit }>>({});
  const pending = reflections.flatMap(r => r.edits.map((edit, index) => ({ key: editKey(r.pover, index), edit }))
    .filter(({ edit }) => edit.status === 'pending' && replacesText(edit)));
  const signature = JSON.stringify(pending.map(({ key, edit }) => [key, contentOf(edit)]));
  useEffect(() => {
    let live = true;
    for (const { key, edit } of pending) {
      const content = contentOf(edit);
      void weigh(edit).then(result => { if (live) setComputed(all => ({ ...all, [key]: { content, result } })); });
    }
    return () => { live = false; };
    // `signature` is the pending edits' content; `pending` is rebuilt every render.
  }, [signature]);
  // After a rerun the same camp and position hold another edit: until its own result arrives it has none.
  return useMemo(
    () => Object.fromEntries(pending.flatMap(({ key, edit }) => (computed[key]?.content === contentOf(edit) ? [[key, computed[key].result]] : []))),
    [computed, signature],
  );
}
