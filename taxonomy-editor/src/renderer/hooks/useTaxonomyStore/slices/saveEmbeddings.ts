// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The embedding refresh after a save, moved out of taxonomyDataSlice.ts. t/3708: only ideas the save changed are sent,
// and an idea waiting in the details queue is left to it.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { api } from '@bridge';
import { campFile, campKeysOf } from '../campFiles';
import { isHeldForDetails } from '../../../utils/detailsQueue';
import { noteSent, sendRemembering } from '../../../utils/unsentEmbeddings';
import { isBaselineNode } from './staleBranchHint';
import type { TaxonomyStore } from '../types';

export interface EmbeddingItem { id: string; text: string; pov: string; exclusionText?: string }

export function embeddingItem(node: { id: string; description: string }, pov: string): EmbeddingItem {
  const exclusionText = (node.description ?? '').match(/\bExcludes:\s*([\s\S]*?)\.?\s*$/)?.[1]?.trim() || undefined;
  return { id: node.id, text: node.description, pov, exclusionText };
}

/** Changed since it was last loaded or saved (or left stale by an earlier save), and not the details queue's to embed. */
const changed = (node: { id: string }, stale: ReadonlySet<string>): boolean => (!isBaselineNode(node) || stale.has(node.id)) && !isHeldForDetails(node.id);

function buildEmbeddingBatch(
  dirtyKeys: Set<string>,
  state: Pick<TaxonomyStore, 'campKeys' | 'situations' | 'staleEmbeddingNodeIds'>,
): EmbeddingItem[] {
  const stale = new Set(state.staleEmbeddingNodeIds);
  const keys = stale.size > 0 ? new Set([...dirtyKeys, ...campKeysOf(state), 'situations']) : dirtyKeys;
  const nodesToEmbed: EmbeddingItem[] = [];
  for (const key of keys) {
    if (campKeysOf(state).includes(key)) {
      const file = campFile(state, key);
      if (file) {
        for (const node of file.nodes) if (changed(node, stale)) nodesToEmbed.push(embeddingItem(node, key));
      }
    } else if (key === 'situations') {
      const file = state.situations;
      if (file) {
        for (const node of file.nodes) if (changed(node, stale)) nodesToEmbed.push(embeddingItem(node, 'situations')); // as the published vectors are built (t/3599)
      }
    }
  }
  if (stale.size > 0) forgetRemoved(stale, state);
  return nodesToEmbed;
}

/** Stop retrying ideas that no longer exist, so their banner does not return at every start. Only when every file is loaded. */
function forgetRemoved(stale: ReadonlySet<string>, state: Parameters<typeof buildEmbeddingBatch>[1]): void {
  const files = [...campKeysOf(state).map(key => campFile(state, key)), state.situations];
  if (!files.every(file => !!file)) return;
  const present = new Set(files.flatMap(file => file!.nodes.map(node => node.id)));
  noteSent([...stale].filter(id => !present.has(id)));
}

/** The batch a save should send. Read before the saved nodes become the baseline; a throw here is a warning, never a failed save (t/1707). */
export function embeddingBatchAfterSave(dirtyKeys: Set<string>, state: Parameters<typeof buildEmbeddingBatch>[1]): EmbeddingItem[] {
  try {
    return buildEmbeddingBatch(dirtyKeys, state);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'save.embedding-refresh-failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.warn('[save] Post-save embedding refresh failed (save itself succeeded):', err);
    return [];
  }
}

type SliceSet = (patch: { embeddingsStale?: boolean; staleEmbeddingNodeIds?: string[]; embeddingCache?: Map<string, number[]> }) => void;
type SliceGet = () => { embeddingsStale: boolean };

export function refreshEmbeddingsAfterSave(set: SliceSet, get: SliceGet, nodesToEmbed: EmbeddingItem[]): void {
  // Post-save embedding refresh — NON-FATAL, own boundary (t/1707).
  // The file write, commit, and `dirty` clear above have already succeeded. A throw
  // while building or dispatching the embedding batch must NOT surface as
  // "Save failed" (a trust-eroding false negative — the edit IS saved). Record it as
  // a non-blocking event and leave `saveError` untouched.
  try {
    if (nodesToEmbed.length > 0) {
      // Positive marker that the post-save embedding phase started — distinct from
      // save.completed (file write), pairs with save.embedding-refresh-failed (t/1710).
      getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'save.embedding-refresh-dispatched', data: { node_count: nodesToEmbed.length } });
      // t/2064: consume the resolved { staleNodeIds } instead of swallowing the outcome.
      // Non-blocking (per TL): the durable file-save already succeeded above — any degradation
      // is surfaced via the embeddingsStale store flag (a coarse banner), never as saveError.
      sendRemembering(nodesToEmbed.map(n => n.id), () => api.updateNodeEmbeddings(nodesToEmbed))
        .then((result) => {
          const stale = result?.staleNodeIds ?? [];
          set({ embeddingCache: new Map() }); // t/3708: the next comparison reads the new vectors
          if (stale.length > 0) {
            getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'warn', message: 'save.embedding-refresh-stale', data: { stale_count: stale.length, node_count: nodesToEmbed.length } });
            set({ embeddingsStale: true, staleEmbeddingNodeIds: stale });
          } else if (get().embeddingsStale) {
            set({ embeddingsStale: false, staleEmbeddingNodeIds: [] }); // full success clears prior degradation
          }
        })
        .catch((err) => {
          // Reject: cannot confirm the refresh — degrade (flag) rather than swallow (t/2064).
          getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to update node embeddings after save', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
          console.warn('[save] Failed to update embeddings:', err);
          set({ embeddingsStale: true, staleEmbeddingNodeIds: nodesToEmbed.map(n => n.id) });
        });
    }
  } catch (embedErr) {
    // Non-fatal: the save already succeeded. Surface as a warning, never as saveError.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'save.embedding-refresh-failed', error: { name: (embedErr as Error).name ?? 'Error', message: String(embedErr), stack: (embedErr as Error).stack } });
    console.warn('[save] Post-save embedding refresh failed (save itself succeeded):', embedErr);
  }
}
