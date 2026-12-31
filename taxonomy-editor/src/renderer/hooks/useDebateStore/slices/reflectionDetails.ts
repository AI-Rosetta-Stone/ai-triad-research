// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3708: joins the details queue to the stores. An approval calls `markDetailsPending` before its own save, so the mark
// goes to disk with the text, then `queueDetails` once that save has succeeded.

import { holdDraftWork } from '../../../bridge/draftConfinement';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { stripCodeFences } from '@lib/debate/helpers';
import type { GraphAttributes, Pov, PovNode } from '../../../types/taxonomy';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { campFile } from '../../useTaxonomyStore/campFiles';
import { inTurn } from '../../useTaxonomyStore/slices/fileTurns';
import { embeddingItem } from '../../useTaxonomyStore/slices/saveEmbeddings';
import { sendRemembering } from '../../../utils/unsentEmbeddings';
import { claimPlainDescription } from '../../../utils/plainDescriptionQueue';
import { writePlainDescription, type PlainDescriptionUpdates } from '../../../utils/regeneratePlainDescription';
import { enqueueDetails, holdForDetails, type DetailsDeps, type DetailsJob } from '../../../utils/detailsQueue';
import { getConfiguredModel } from '../shared/modelConfig';
import { debateGenerateText } from '../shared/rateLimitRetry';
import type { DebateStore } from '../types';

export type DetailsSet = (patch: Partial<DebateStore>) => void;
export type DetailsGet = () => DebateStore;

const findNode = (pov: string, nodeId: string): PovNode | undefined => campFile(useTaxonomyStore.getState(), pov)?.nodes.find(n => n.id === nodeId);

/** Mark the idea as waiting for details, and take over its plain text and embedding. Part of the approval's own change. */
export function markDetailsPending(povKey: Pov, nodeId: string): void {
  const node = findNode(povKey, nodeId);
  if (!node) return;
  holdForDetails(nodeId);
  claimPlainDescription(nodeId);
  if (!node.graph_attributes?._phrase_regen_pending) {
    useTaxonomyStore.getState().updatePovNode(povKey, nodeId, { graph_attributes: { ...node.graph_attributes, _phrase_regen_pending: true } });
  }
}

/** The enrichment response's fields in merge order; `true` marks a list field, copied only when non-empty. */
const ENRICHED_ATTRIBUTE_FIELDS: readonly (readonly [string, boolean])[] = [
  ['epistemic_type', false], ['rhetorical_strategy', false], ['assumes', true], ['falsifiability', false], ['audience', false],
  ['emotional_register', false], ['intellectual_lineage', true], ['steelman_vulnerability', false], ['node_scope', false], ['attribution_text', false],
];

/** Merge an AI enrichment reply into a node's graph attributes: each field copied only when present. */
function mergeDetails(current: GraphAttributes | undefined, reply: Record<string, unknown>): GraphAttributes {
  const merged: Record<string, unknown> = { ...current };
  for (const [key, isList] of ENRICHED_ATTRIBUTE_FIELDS) {
    const value = reply[key];
    if (isList ? (value as unknown[] | undefined)?.length : value) merged[key] = value;
  }
  return merged as GraphAttributes;
}

async function askForDetails(job: DetailsJob): Promise<object> {
  const node = findNode(job.pov, job.nodeId) as PovNode;
  const { reflectionNodeEnrichmentPrompt } = await import('../../../prompts/analysis');
  const prompt = reflectionNodeEnrichmentPrompt({ id: node.id, label: node.label, description: node.description, category: node.category, pov: job.pov as Pov });
  const { text } = await debateGenerateText('reflection enrichment', prompt, getConfiguredModel());
  return JSON.parse(stripCodeFences(text)) as object;
}

async function embed(items: Parameters<DetailsDeps['embed']>[0]): Promise<readonly string[]> {
  const batch = items.map(({ job, node }) => embeddingItem(node, job.pov));
  const result = await sendRemembering(batch.map(n => n.id), () => api.updateNodeEmbeddings(batch));
  const stale = result?.staleNodeIds ?? [];
  useTaxonomyStore.setState({ embeddingCache: new Map() }); // the next comparison reads the new vectors
  if (stale.length > 0) useTaxonomyStore.setState({ embeddingsStale: true, staleEmbeddingNodeIds: stale });
  return stale;
}

async function commit(writes: () => void): Promise<boolean> {
  let mayHaveOwnWork = false;
  // In turn with the saves: one still running hasn't cleared its unsaved marks, and would not write what arrives now.
  await inTurn(async () => {
    mayHaveOwnWork = useTaxonomyStore.getState().dirty.size > 0;
    writes();
  });
  if (mayHaveOwnWork) return true; // it goes out with their save
  await useTaxonomyStore.getState().save();
  return !useTaxonomyStore.getState().saveError;
}

function deps(set: DetailsSet, get: DetailsGet): DetailsDeps {
  return {
    find: (job) => findNode(job.pov, job.nodeId),
    details: askForDetails,
    plain: writePlainDescription,
    embed,
    write: (job, { attributes, plain, done }) => {
      const node = findNode(job.pov, job.nodeId);
      if (!node) return;
      const merged = mergeDetails(node.graph_attributes, (attributes ?? {}) as Record<string, unknown>);
      if (done) delete merged._phrase_regen_pending;
      useTaxonomyStore.getState().updatePovNode(job.pov as Pov, job.nodeId, {
        graph_attributes: merged,
        ...(plain && !node.plain_description ? (plain as PlainDescriptionUpdates) : {}),
      });
    },
    commit,
    status: (nodeId, status, error) => {
      if (status === 'success') getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-enrichment', level: 'info', message: 'enrichment.complete', data: { node_id: nodeId } });
      set({ enrichmentStatus: { ...get().enrichmentStatus, [nodeId]: { status, ...(error ? { error } : {}) } } });
    },
  };
}

/** Start the background work for a marked idea. Returns at once. */
export function queueDetails(povKey: Pov, nodeId: string, set: DetailsSet, get: DetailsGet): void {
  getGlobalRecorder()?.record({ type: 'state.change', component: 'reflection-enrichment', level: 'info', message: 'enrichment.start', data: { node_id: nodeId, pov: povKey } });
  void holdDraftWork(enqueueDetails({ nodeId, pov: povKey }, deps(set, get))); // t/3823
}
