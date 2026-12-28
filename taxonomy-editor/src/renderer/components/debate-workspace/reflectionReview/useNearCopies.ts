// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3600: which proposed new items are very close to one the camp already has. Such an item is never taken in bulk, and nor is
// one not yet checked.

import { createContext, useEffect, useState } from 'react';
import { api } from '@bridge';
import type { IdeaText } from '@lib/debate/ideaChanges';
import { NEAR_COPY_SIMILARITY } from '@lib/debate/reflectionReview/reply';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import { allNodesById } from '../../../hooks/useTaxonomyStore/superseded';
import type { ReflectionResult } from '../../../hooks/useDebateStore';

/** `near` is the id of the existing item, or null when there is none. An item with no entry hasn't been checked. */
export type NearCopies = Readonly<Record<string, { near: string | null }>>;

export const NearCopiesContext = createContext<NearCopies>({});

export const editItemKey = (pover: string, index: number): string => `${pover}#edit${index}`;
export const proposalItemKey = (pover: string, index: number): string => `${pover}#new${index}`;

interface Item { key: string; text: string; prefix: string }

/** The id prefix of each camp is read from its own ideas (`saf-…`), so no camp name is assumed here. */
function newItems(reflections: readonly ReflectionResult[]): Item[] {
  return reflections.flatMap(r => {
    const own = r.edits.find(e => e.node_id)?.node_id ?? r.new_item_proposals?.flatMap(p => p.proposed_edges.map(e => e.target_node_id))[0] ?? '';
    const prefix = own.split('-', 1)[0];
    return [
      ...r.edits.flatMap((e, i) => (e.edit_type === 'add' && e.status === 'pending' ? [{ key: editItemKey(r.pover, i), text: `${e.proposed_label}\n${e.proposed_description}`, prefix }] : [])),
      ...(r.new_item_proposals ?? []).map((p, i) => ({ key: proposalItemKey(r.pover, i), text: `${p.label}\n${p.description}`, prefix })),
    ];
  });
}

const cosine = (a: readonly number[], b: readonly number[]): number => {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
};

async function check(items: Item[]): Promise<NearCopies> {
  const nodes = [...allNodesById(useTaxonomyStore.getState()).values()];
  const result: Record<string, { near: string | null }> = {};
  for (const prefix of new Set(items.map(i => i.prefix))) {
    const mine = items.filter(i => i.prefix === prefix);
    const existing = nodes.filter(n => !prefix || n.id.startsWith(`${prefix}-`));
    const { vectors } = await api.computeEmbeddings([...mine.map(i => i.text), ...existing.map(n => `${n.label}\n${n.description}`)]);
    mine.forEach((item, i) => {
      const scores = existing.map((_, j) => cosine(vectors[i], vectors[mine.length + j]));
      const best = scores.indexOf(Math.max(...scores));
      result[item.key] = { near: scores[best] >= NEAR_COPY_SIMILARITY ? existing[best].id : null };
    });
  }
  return result;
}

/** The camp's item `text` nearly repeats, or null. `prefix` is the camp's id prefix. Throws when the check can't run. */
export async function nearestCopy(text: IdeaText, prefix: string): Promise<string | null> {
  const result = await check([{ key: 'one', text: `${text.label}\n${text.description}`, prefix }]);
  return result.one.near;
}

export function useNearCopies(reflections: readonly ReflectionResult[]): { copies: NearCopies; failed: boolean } {
  const [failedFor, setFailedFor] = useState('');
  const [checked, setChecked] = useState<{ signature: string; copies: NearCopies }>({ signature: '', copies: {} });
  const items = newItems(reflections);
  const signature = JSON.stringify(items);
  useEffect(() => {
    let live = true;
    if (items.length > 0) {
      check(items).then(copies => { if (live) setChecked({ signature, copies }); }).catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (live) setFailedFor(signature);
        getGlobalRecorder()?.record({ type: 'system.error', component: 'near-copy', level: 'warn', message: 'WARN: the near-copy check failed; new items are left out of bulk adding', error: { name: error.name, message: error.message, stack: error.stack } });
      });
    }
    return () => { live = false; };
    // `signature` is the items' content; `items` is rebuilt every render.
  }, [signature]);
  return { copies: checked.signature === signature ? checked.copies : {}, failed: items.length > 0 && failedFor === signature };
}
