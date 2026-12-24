// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { topicKey } from '../../../topic/rememberedState';
import type { StateCreator } from 'zustand';
import type { TaxonomyStore } from '../types';
import type { PovNode, Pov } from '../../../types/taxonomy';
import { distinctionAnalysisPrompt, nodeCritiquePrompt } from '../../../prompts/analysis';
import type { NodeCritiqueContext } from '../../../prompts/analysis';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import { api } from '@bridge';
import { buildNodeCritiqueInputs, conflictMaxClusters, cleanLabelJson, assembleConflictClusters, labelPovClusters, buildNliPairs, misfitsFromNli, orderPovClusters } from './analysisInputs';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { campFile } from '../campFiles'; // t/2674 PR1

// ── Exported types ──

export interface AnalysisElement {
  label: string;
  description: string;
  category: string;
}

// ── Analysis cache helpers ──

const ANALYSIS_CACHE_KEY = 'taxonomy-editor-analysis-cache';

interface AnalysisCacheEntry {
  elementA: AnalysisElement;
  elementB: AnalysisElement;
  model: string;
  result: string;
}

function buildAnalysisCacheId(
  a: AnalysisElement,
  b: AnalysisElement,
  model: string,
): string {
  return `${a.label}\0${a.description}\0${a.category}\0${b.label}\0${b.description}\0${b.category}\0${model}`;
}

function loadAnalysisCache(): Map<string, AnalysisCacheEntry> {
  try {
    const raw = localStorage.getItem(topicKey(ANALYSIS_CACHE_KEY));
    if (!raw) return new Map();
    const arr: [string, AnalysisCacheEntry][] = JSON.parse(raw);
    return new Map(arr);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to load analysis cache from localStorage', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return new Map();
  }
}

function saveAnalysisCache(cache: Map<string, AnalysisCacheEntry>): void {
  try {
    const entries = [...cache.entries()];
    const trimmed = entries.slice(-50);
    localStorage.setItem(topicKey(ANALYSIS_CACHE_KEY), JSON.stringify(trimmed));
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to save analysis cache to localStorage', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

// ── Conflict cluster helpers (t/1591): the async steps of runClusterConflicts ──

/**
 * The embedding cache for the conflict view: the stored one, or a fresh one computed (and stored) when it is dirty or empty.
 * null after reporting that there is nothing to embed.
 */
async function embeddingCacheFor(state: TaxonomyStore, set: (partial: Partial<TaxonomyStore>) => void, reportNone: () => void): Promise<TaxonomyStore['embeddingCache'] | null> {
  if (!state.embeddingDirty && state.embeddingCache.size !== 0) return state.embeddingCache;
  const { ids, texts } = state.buildEmbeddingTexts(new Set(), new Set());
  if (texts.length === 0) {
    reportNone();
    return null;
  }
  const { vectors } = await api.computeEmbeddings(texts, ids);
  const cache: TaxonomyStore['embeddingCache'] = new Map();
  for (let i = 0; i < ids.length; i++) {
    cache.set(ids[i], vectors[i]);
  }
  set({ embeddingCache: cache, embeddingDirty: false });
  return cache;
}

/** One label per multi-node cluster from the AI (an empty list without any); `Cluster N` for all of them when the answer does not parse. */
async function requestClusterLabels(
  multiRawClusters: string[][],
  labelMap: Map<string, string>,
  buildClusterLabelPrompt: (clusters: { nodeIds: string[]; labels: string[] }[]) => string,
  view: 'conflict' | 'POV',
): Promise<string[]> {
  const clustersForPrompt = multiRawClusters.map(ids => ({
    nodeIds: ids,
    labels: ids.map(id => labelMap.get(id) || id),
  }));
  if (clustersForPrompt.length === 0) return [];
  const prompt = buildClusterLabelPrompt(clustersForPrompt);
  const { text } = await api.generateText(prompt);
  try {
    return JSON.parse(cleanLabelJson(text));
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: `Failed to parse ${view} cluster labels from AI response`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return multiRawClusters.map((_, i) => `Cluster ${i + 1}`);
  }
}

/** Nodes the NLI model flags as not belonging to their cluster; none when it fails (a warning is recorded, the view goes on without). */
async function detectMisfits(file: { nodes: PovNode[] }, multiClusters: { label: string; nodeIds: string[] }[]): Promise<Set<string>> {
  try {
    const nliPairs = buildNliPairs(multiClusters, file.nodes);
    if (nliPairs.length === 0) return new Set();
    const { results } = await api.nliClassify(nliPairs);
    const misfits = misfitsFromNli(nliPairs, results, multiClusters);
    if (misfits.size > 0) console.log(`[clusterView] NLI flagged ${misfits.size} potential misfit nodes:`, [...misfits].join(', '));
    return misfits;
  } catch (nliErr) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'NLI misfit detection failed during cluster view', error: { name: (nliErr as Error).name ?? 'Error', message: String(nliErr), stack: (nliErr as Error).stack } });
    console.warn('[clusterView] NLI misfit detection failed, continuing without:', nliErr);
    return new Set();
  }
}

// ── Slice interface ──

export interface AnalysisSlice {
  analysisResult: string | null;
  analysisLoading: boolean;
  analysisError: string | null;
  analysisStep: number;
  analysisRetry: { attempt: number; maxRetries: number; backoffSeconds: number; limitType: string; limitMessage: string } | null;
  analysisCached: boolean;
  analysisElementA: AnalysisElement | null;
  analysisElementB: AnalysisElement | null;
  runAnalyzeDistinction: (
    elementA: AnalysisElement,
    elementB: AnalysisElement,
    forceRefresh?: boolean,
  ) => Promise<void>;
  clearAnalysis: () => void;
  analysisTitle: string;
  analysisCritiquePov: Pov | null;
  analysisCritiqueNodeId: string | null;
  analysisCritiqueOriginalNode: PovNode | null;
  runNodeCritique: (pov: Pov, node: PovNode) => Promise<void>;

  clusterView: { clusters: { label: string; nodeIds: string[] }[]; misfits?: Set<string> } | null;
  clusterLoading: boolean;
  clusterError: string | null;
  runClusterView: (pov: Pov) => Promise<void>;
  clearClusterView: () => void;

  conflictClusters: { label: string; nodeIds: string[] }[] | null;
  conflictClusterLoading: boolean;
  conflictClusterError: string | null;
  runClusterConflicts: () => Promise<void>;
  clearConflictClusters: () => void;
}

// ── Slice creator ──

export const createAnalysisSlice: StateCreator<TaxonomyStore, [], [], AnalysisSlice> = (set, get) => ({
  analysisResult: null,
  analysisLoading: false,
  analysisError: null,
  analysisStep: 0,
  analysisRetry: null,
  analysisCached: false,
  analysisElementA: null,
  analysisElementB: null,
  analysisTitle: 'Analysis',
  analysisCritiquePov: null,
  analysisCritiqueNodeId: null,
  analysisCritiqueOriginalNode: null,

  clusterView: null,
  clusterLoading: false,
  clusterError: null,
  clearClusterView: () => set({ clusterView: null, clusterError: null }),

  conflictClusters: null,
  conflictClusterLoading: false,
  conflictClusterError: null,
  clearConflictClusters: () => set({ conflictClusters: null, conflictClusterError: null }),

  clearAnalysis: () => set({
    analysisResult: null,
    analysisError: null,
    analysisLoading: false,
    analysisStep: 0,
    analysisRetry: null,
    analysisCached: false,
    analysisElementA: null,
    analysisElementB: null,
    analysisTitle: 'Analysis',
    analysisCritiquePov: null,
    analysisCritiqueNodeId: null,
    analysisCritiqueOriginalNode: null,
  }),

  runAnalyzeDistinction: async (elementA, elementB, forceRefresh) => {
    const model = get().geminiModel;

    if (!forceRefresh) {
      const cache = loadAnalysisCache();
      const cacheId = buildAnalysisCacheId(elementA, elementB, model);
      const cached = cache.get(cacheId);
      if (cached) {
        set({
          analysisResult: cached.result,
          analysisLoading: false,
          analysisError: null,
          analysisStep: 0,
          analysisRetry: null,
          analysisCached: true,
          analysisElementA: elementA,
          analysisElementB: elementB,
        });
        return;
      }
    }

    set({
      analysisLoading: true,
      analysisError: null,
      analysisResult: null,
      analysisStep: 1,
      analysisRetry: null,
      analysisCached: false,
      analysisElementA: elementA,
      analysisElementB: elementB,
    });

    set({ analysisStep: 2 });

    const prompt = distinctionAnalysisPrompt(elementA, elementB);

    const unsubscribe = api.onGenerateTextProgress((progress) => {
      set({ analysisRetry: progress });
    });

    try {
      set({ analysisStep: 3 });
      const { text } = await api.generateText(prompt, model);

      set({ analysisStep: 4, analysisRetry: null });

      const cache = loadAnalysisCache();
      const cacheId = buildAnalysisCacheId(elementA, elementB, model);
      cache.set(cacheId, { elementA, elementB, model, result: text });
      saveAnalysisCache(cache);

      set({ analysisResult: text, analysisLoading: false, analysisStep: 0, analysisCached: false });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to run distinction analysis', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ analysisLoading: false, analysisError: mapErrorToUserMessage(err, { kind: 'ai' }), analysisStep: 0, analysisRetry: null });
    } finally {
      unsubscribe();
    }
  },

  runNodeCritique: async (pov, node) => {
    const model = get().geminiModel;
    const state = get();

    set({
      analysisLoading: true,
      analysisError: null,
      analysisResult: null,
      analysisStep: 1,
      analysisRetry: null,
      analysisCached: false,
      analysisElementA: { label: node.label, description: node.description, category: node.category },
      analysisElementB: null,
      analysisTitle: 'AI Analysis',
      analysisCritiquePov: pov,
      analysisCritiqueNodeId: node.id,
      analysisCritiqueOriginalNode: { ...node },
    });

    set({ analysisStep: 2 });

    const inputs = buildNodeCritiqueInputs(state, pov, node);
    const prompt = nodeCritiquePrompt({
      edgesJson: inputs.edgesJson,
      crossCuttingJson: inputs.situationsJson,
      povJson: inputs.povJson,
      nodeJson: inputs.nodeJson,
      povName: inputs.povName,
      policyRegistryJson: inputs.policyRegistryJson,
    });

    const unsubscribe = api.onGenerateTextProgress((progress) => {
      set({ analysisRetry: progress });
    });

    try {
      set({ analysisStep: 3 });
      const { text } = await api.generateText(prompt, model);
      set({ analysisStep: 4, analysisRetry: null });
      set({ analysisResult: text, analysisLoading: false, analysisStep: 0 });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to run node critique', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ analysisLoading: false, analysisError: mapErrorToUserMessage(err, { kind: 'ai' }), analysisStep: 0, analysisRetry: null });
    } finally {
      unsubscribe();
    }
  },

  runClusterConflicts: async () => {
    const state = get();
    const conflicts = state.conflicts;
    if (!conflicts || conflicts.length === 0) return;

    set({ conflictClusterLoading: true, conflictClusterError: null });

    try {
      const cache = await embeddingCacheFor(state, set, () => set({ conflictClusterLoading: false, conflictClusterError: 'No embeddings available' }));
      if (!cache) return;

      const { clusterByEmbedding, buildClusterLabelPrompt } = await import('../../../utils/clustering');

      const nodeIds = conflicts.map(c => c.claim_id);
      const maxClusters = conflictMaxClusters(conflicts.length);
      const rawClusters = clusterByEmbedding(nodeIds, cache, maxClusters, 0.45);

      if (rawClusters.length === 0) {
        set({ conflictClusterLoading: false, conflictClusterError: 'Could not form clusters' });
        return;
      }

      const labelMap = new Map(conflicts.map(c => [c.claim_id, c.claim_label]));
      const multiRawClusters = rawClusters.filter(ids => ids.length > 1);
      const labels = await requestClusterLabels(multiRawClusters, labelMap, buildClusterLabelPrompt, 'conflict');

      const multiClusters = assembleConflictClusters(rawClusters, labels, labelMap);

      set({ conflictClusters: multiClusters, conflictClusterLoading: false });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to run conflict cluster view', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ conflictClusterLoading: false, conflictClusterError: mapErrorToUserMessage(err, { kind: 'ai' }) });
    }
  },

  runClusterView: async (pov) => {
    const state = get();
    const file = campFile(state, pov);
    if (!file) return;

    set({ clusterLoading: true, clusterError: null });

    try {
      const cache = await embeddingCacheFor(state, set, () => set({ clusterLoading: false, clusterError: 'No embeddings available' }));
      if (!cache) return;

      const { clusterByEmbedding, buildClusterLabelPrompt } = await import('../../../utils/clustering');

      const rawClusters = clusterByEmbedding(file.nodes.map(n => n.id), cache, 6, 0.55);
      if (rawClusters.length === 0) {
        set({ clusterLoading: false, clusterError: 'Could not form clusters' });
        return;
      }

      const labelMap = new Map(file.nodes.map(n => [n.id, n.label]));
      const labels = await requestClusterLabels(rawClusters.filter(ids => ids.length > 1), labelMap, buildClusterLabelPrompt, 'POV');
      const { multiClusters, singletonIds } = labelPovClusters(rawClusters, labels);

      const misfits = await detectMisfits(file, multiClusters);
      const clusters = orderPovClusters(multiClusters, singletonIds);

      set({ clusterView: { clusters, misfits: misfits.size > 0 ? misfits : undefined }, clusterLoading: false });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to run POV cluster view', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ clusterLoading: false, clusterError: mapErrorToUserMessage(err, { kind: 'ai' }) });
    }
  },
});
