// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { create } from 'zustand';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { SourceInfo, PipelineSummary, TaxonomyNode, SelectedKeyPoint, Theme, PotentialEdge, PolicyRegistryEntry, EnrichmentState, EnrichmentProgress, FullTaxonomyNode } from '../types/types';
import { rankBySimilarity } from '../utils/similarity';
import { mapErrorToUserMessage } from '../utils/errorMessages';
import type { SemanticResult } from '../utils/similarity';
import { buildPotentialEdgesSystemPrompt, buildPotentialEdgesUserPrompt } from '../prompts/potentialEdges';
import { SEMANTIC_DEDUP_THRESHOLD } from '../constants';
import { buildHierarchyPlacementUserPrompt, buildAttributeExtractionUserPrompt, buildEdgeDiscoveryUserPrompt } from '../prompts/userPromptBuilders';
import type { AIBackend, AIModel } from './aiModels';
import { getStoredBackend, getStoredModel, storeBackend, storeModel, DEFAULT_MODELS } from './aiModels';
import { nodePovFromId } from '@lib/debate';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '@lib/topic/browser';

interface SummaryViewerState {
  // Data
  sources: SourceInfo[];
  summaries: Record<string, PipelineSummary>;
  taxonomy: Record<string, TaxonomyNode>;
  policyRegistry: PolicyRegistryEntry[];
  snapshots: Record<string, string>;
  loaded: boolean;

  // Selections
  selectedSourceIds: Set<string>;
  selectedKeyPoint: SelectedKeyPoint | null;

  // UI
  theme: Theme;
  pane1Visible: boolean;

  // Document search (triggered by clicking claims/unmapped concepts)
  documentSearchText: string | null;

  // Similarity search
  similarQuery: string | null;
  similarQueryDescription: string | null;
  similarResults: SemanticResult[] | null;
  similarLoading: boolean;
  similarError: string | null;
  similarThreshold: number;
  embeddingCache: Map<string, number[]>;

  // Potential edges
  potentialEdgesQuery: string | null;
  potentialEdges: PotentialEdge[] | null;
  potentialEdgesLoading: boolean;
  potentialEdgesError: string | null;

  // Enrichment pipeline
  enrichment: Map<string, EnrichmentState>;

  // AI settings
  aiBackend: AIBackend;
  aiModel: AIModel;
  setAIBackend: (backend: AIBackend) => void;
  setAIModel: (model: AIModel) => void;
  /** t/785: re-resolve the saved model against the loaded catalog (a retired id falls back, with a WARN). */
  revalidateAIModel: () => void;

  // Actions
  loadSources: () => Promise<void>;
  toggleSource: (id: string) => void;
  toggleAll: (filterIds?: string[]) => void;
  selectKeyPoint: (docId: string, pov: string, index: number) => void;
  selectDocumentSearch: (docId: string, searchText: string) => void;
  clearKeyPoint: () => void;
  setTheme: (t: Theme) => void;
  togglePane1: () => void;
  /** @deprecated [topic-wrapper] Calls addToTaxonomyIn with the built-in AI context; the caller moves to addToTaxonomyIn(useTopic(), ...) (t/1972). */
  addToTaxonomy: (pov: string, category: string, label: string, description: string, interpretations?: { accelerationist: string; safetyist: string; skeptic: string }, docId?: string, conceptIndex?: number) => Promise<{ success: boolean; nodeId: string; error?: string }>;
  addToTaxonomyIn: (topic: TopicContext, pov: string, category: string, label: string, description: string, interpretations?: { accelerationist: string; safetyist: string; skeptic: string }, docId?: string, conceptIndex?: number) => Promise<{ success: boolean; nodeId: string; error?: string }>;
  runSimilarSearch: (concept: string, description: string) => Promise<void>;
  clearSimilarSearch: () => void;
  setSimilarThreshold: (t: number) => void;
  runPotentialEdges: (concept: { label: string; description: string; pov: string; category: string }) => Promise<void>;
  clearPotentialEdges: () => void;
  /** @deprecated [topic-wrapper] Calls runEnrichmentPipelineIn with the built-in AI context (t/1972). */
  runEnrichmentPipeline: (nodeId: string, pov: string, category: string, docId?: string, label?: string, description?: string) => Promise<void>;
  runEnrichmentPipelineIn: (topic: TopicContext, nodeId: string, pov: string, category: string, docId?: string, label?: string, description?: string) => Promise<void>;
}

type StoreSet = (partial: Partial<SummaryViewerState> | ((state: SummaryViewerState) => Partial<SummaryViewerState>)) => void;
type StoreGet = () => SummaryViewerState;

/** A piece of an async function written as a generator: it yields the promises it would have awaited. */
type Flow<T> = Generator<unknown, T, unknown>;

/**
 * Runs a Flow. Every yielded promise is awaited here and its result (or rejection) is handed straight back into the
 * generator in the same continuation, so splitting one async function into generators that call each other with
 * yield* keeps its microtask timing, its synchronous prefix and its try/catch boundaries.
 *
 * Why not plain async/await helpers: `await helper()` resumes the caller several microtask ticks after the helper's last
 * await, so the code that follows (the next enrichment step, creating the node after an empty embeddings read) would run
 * after other queued microtasks instead of inside the continuation of the awaited call, and a skip update moved out of
 * its try/catch would reject the pipeline instead of marking the step failed. yield* delegates with no extra tick, and
 * this loop awaits each yielded promise exactly once, as the single original async function did. These orderings are
 * pinned in useStoreCharacterization.test.ts ("error boundaries and microtask interleaving").
 */
async function drive<T>(flow: Flow<T>): Promise<T> {
  let step = flow.next();
  while (!step.done) {
    let outcome: { ok: true; value: unknown } | { ok: false; error: unknown };
    try {
      outcome = { ok: true, value: await step.value };
    } catch (error) {
      /* telemetry — silent by design: the rejection is thrown into the flow below, whose own catch records it */
      outcome = { ok: false, error };
    }
    step = outcome.ok ? flow.next(outcome.value) : flow.throw(outcome.error);
  }
  return step.value;
}

/**
 * Puts a freshly read embeddings file into the store's cache; returns the new cache, or the current one when the file
 * is empty or missing.
 */
function adoptLoadedEmbeddings(set: StoreSet, loaded: Record<string, number[]> | null | undefined, current: Map<string, number[]>): Map<string, number[]> {
  if (loaded && Object.keys(loaded).length > 0) {
    const cache = new Map<string, number[]>(Object.entries(loaded));
    set({ embeddingCache: cache });
    return cache;
  }
  return current;
}

/** Id of an existing node that is a near-duplicate of this concept, or null when there is none. */
function* findNearDuplicateId(get: StoreGet, set: StoreSet, label: string, description: string): Flow<string | null> {
  let cache = get().embeddingCache;
  if (cache.size === 0) {
    const loaded = (yield window.electronAPI.loadEmbeddings()) as Record<string, number[]> | null;
    cache = adoptLoadedEmbeddings(set, loaded, cache);
  }
  if (cache.size === 0) return null;
  const queryText = `${label}: ${description}`;
  const queryVector = (yield window.electronAPI.computeQueryEmbedding(queryText)) as number[];
  const matches = rankBySimilarity(queryVector, cache, SEMANTIC_DEDUP_THRESHOLD, 1);
  if (matches.length === 0) return null;
  const match = matches[0];
  const taxonomy = get().taxonomy;
  const matchNode = taxonomy[match.id];
  const matchLabel = matchNode?.label ?? match.id;
  console.log(`[addToTaxonomy] Semantic near-duplicate detected: "${label}" ≈ "${matchLabel}" (${match.id}, score ${match.score.toFixed(3)}). Using existing node.`);
  return match.id;
}

/** Puts the reloaded taxonomy, and the document's summary when there is one, into the store. */
function storeCreatedNode(set: StoreSet, taxonomy: Record<string, TaxonomyNode>, docId: string | undefined, summary: PipelineSummary | null): void {
  if (docId && summary) {
    set(state => ({
      taxonomy,
      summaries: { ...state.summaries, [docId]: summary },
    }));
  } else {
    set({ taxonomy });
  }
}

interface NewNodeResult { success: boolean; nodeId: string; error?: string }

function* addToTaxonomyFlow(
  get: StoreGet, set: StoreSet, topic: TopicContext, pov: string, category: string, label: string, description: string,
  interpretations?: { accelerationist: string; safetyist: string; skeptic: string }, docId?: string, conceptIndex?: number,
): Flow<NewNodeResult> {
  // Semantic dedup: check if a near-duplicate node already exists via embedding similarity
  try {
    const duplicateId = yield* findNearDuplicateId(get, set, label, description);
    if (duplicateId !== null) {
      // Return the existing node instead of creating a duplicate
      return { success: true, nodeId: duplicateId };
    }
  } catch (err) {
    // Dedup check failed — proceed with creation (better to risk a duplicate than block the user)
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'store',
      level: 'warn',
      message: 'Semantic dedup check failed, proceeding with taxonomy node creation',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    console.warn('[addToTaxonomy] Semantic dedup check failed, proceeding with creation:', err);
  }

  const result = (yield window.electronAPI.addTaxonomyNode({ pov, category, label, description, interpretations, docId, conceptIndex })) as NewNodeResult;
  if (result.success) {
    // Reload taxonomy and summaries to reflect the resolved concept
    const taxonomy = (yield window.electronAPI.loadTaxonomy()) as Record<string, TaxonomyNode>;
    let summary: PipelineSummary | null = null;
    if (docId) {
      summary = (yield window.electronAPI.loadSummary(docId)) as PipelineSummary | null;
    }
    storeCreatedNode(set, taxonomy, docId, summary);

    // Invalidate embedding cache so next similar search reloads from file
    set({ embeddingCache: new Map() });

    // Fire enrichment pipeline in the background (no await)
    get().runEnrichmentPipelineIn(topic, result.nodeId, pov, category, docId, label, description);
  }
  return result;
}

interface PlacementReply {
  action: string;
  parent_id?: string;
  relationship?: string;
  rationale?: string;
  reason?: string;
}

interface EdgeDiscoveryReply {
  source_node_id: string;
  edges: Array<{
    type: string; target: string; bidirectional: boolean;
    confidence: number; rationale: string; strength?: string;
  }>;
}

interface CandidateNode { id: string; label: string; description: string; pov: string; category: string }

type EnrichmentStatus = EnrichmentProgress extends { status: infer S } ? S : never;

/** Everything one enrichment step needs; built once by runEnrichmentPipeline. */
interface EnrichmentContext {
  topic: TopicContext;
  nodeId: string;
  pov: string;
  category: string;
  docId?: string;
  label?: string;
  description?: string;
  model: AIModel;
  get: StoreGet;
  set: StoreSet;
  updateStep: (index: number, status: EnrichmentStatus, error?: string) => void;
  cleanJson: (raw: string) => string;
  reloadTaxonomy: () => Promise<void>;
}

/** The prompt that asks the model where the new node belongs among its siblings (pure; no I/O). */
function placementUserPrompt(ctx: EnrichmentContext, otherNodes: FullTaxonomyNode[]): string {
  const { nodeId, category, label, description } = ctx;
  return buildHierarchyPlacementUserPrompt(
    { id: nodeId, label: label || '', description: description || '', category },
    otherNodes.map(n => ({
      id: n.id,
      label: n.label,
      description: n.description,
      category: n.category,
      parent_id: n.parent_id,
      children: n.children,
    })),
  );
}

/** Step 1 body, once there is a pov: asks the model where the node belongs among its siblings. */
function* placeUnderParent(ctx: EnrichmentContext): Flow<void> {
  const { nodeId, pov, category, model, updateStep, cleanJson, reloadTaxonomy } = ctx;
  const isCrossCutting = pov === 'situations';
  const siblingNodes = (yield window.electronAPI.getNodesByPovCategory(pov, isCrossCutting ? undefined : category)) as FullTaxonomyNode[];

  // Need at least one other node to place under
  const otherNodes = siblingNodes.filter(n => n.id !== nodeId);
  if (otherNodes.length === 0) {
    updateStep(1, 'skipped');
  } else {
    const newNode = siblingNodes.find(n => n.id === nodeId);
    const systemPrompt = (yield window.electronAPI.loadPrompt('hierarchy-placement-single')) as string;
    const userPrompt = placementUserPrompt(ctx, otherNodes);

    const raw = (yield window.electronAPI.generateContent(systemPrompt, userPrompt, model)) as string;
    const parsed = JSON.parse(cleanJson(raw)) as PlacementReply;

    if (parsed.action === 'place' && parsed.parent_id) {
      // Validate parent exists in siblings
      const parentExists = otherNodes.some(n => n.id === parsed.parent_id);
      if (parentExists) {
        yield window.electronAPI.updateNodeFields(nodeId, {
          parent_id: parsed.parent_id,
          parent_relationship: parsed.relationship || 'is_a',
          parent_rationale: parsed.rationale || '',
        });
        yield reloadTaxonomy();
      }
    }
    updateStep(1, 'done');
  }
}

/** Step 0: links the source document. */
function* enrichSourceLinking(ctx: EnrichmentContext): Flow<void> {
  const { nodeId, docId, updateStep } = ctx;
  // ── Step 0: Source linking ────────────────────────────────────────────
  updateStep(0, 'running');
  try {
    if (docId) {
      yield window.electronAPI.updateNodeFields(nodeId, { source_refs: [docId] });
      updateStep(0, 'done');
    } else {
      updateStep(0, 'skipped');
    }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'store',
      level: 'error',
      message: 'Enrichment step 0 (source linking) failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    updateStep(0, 'failed', String(err));
  }
}

/** Step 1: parent placement. */
function* enrichParentPlacement(ctx: EnrichmentContext): Flow<void> {
  const { pov, updateStep } = ctx;
  // ── Step 1: Parent placement ─────────────────────────────────────────
  updateStep(1, 'running');
  try {
    if (!pov) { updateStep(1, 'skipped'); } else {
      yield* placeUnderParent(ctx);
    } // end else (!pov guard)
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'store',
      level: 'error',
      message: 'Enrichment step 1 (parent placement) failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    console.error('[Enrichment] Parent placement failed:', err);
    updateStep(1, 'failed', mapErrorToUserMessage(err));
  }
}

/** Step 2: attribute extraction. */
function* enrichAttributes(ctx: EnrichmentContext): Flow<void> {
  const { nodeId, pov, category, label, description, model, updateStep, cleanJson, reloadTaxonomy } = ctx;
  // ── Step 2: Attribute extraction ─────────────────────────────────────
  updateStep(2, 'running');
  try {
    const systemPrompt = (yield window.electronAPI.loadPrompt('attribute-extraction-single')) as string;
    const userPrompt = buildAttributeExtractionUserPrompt({
      id: nodeId,
      label: label || '',
      description: description || '',
      pov,
      category,
    });

    const raw = (yield window.electronAPI.generateContent(systemPrompt, userPrompt, model)) as string;
    const parsed = JSON.parse(cleanJson(raw)) as Record<string, Record<string, unknown>>;
    const attrs = parsed[nodeId];
    if (attrs) {
      yield window.electronAPI.updateNodeFields(nodeId, { graph_attributes: attrs });
      yield reloadTaxonomy();
    }
    updateStep(2, 'done');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'store',
      level: 'error',
      message: 'Enrichment attribute extraction failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    console.error('[Enrichment] Attribute extraction failed:', err);
    updateStep(2, 'failed', mapErrorToUserMessage(err));
  }
}

/** The ranked nodes of one POV that are not selected yet. */
function unselectedPovNodes(ranked: SemanticResult[], allNodes: CandidateNode[], otherPov: string, selected: string[]): SemanticResult[] {
  return ranked
    .filter(r => {
      const rPov = allNodes.find(n => n.id === r.id)?.pov;
      return rPov === otherPov && !selected.includes(r.id);
    });
}

function ensurePovDiversity(
  ranked: SemanticResult[], allNodes: CandidateNode[], selected: string[], povCounts: Record<string, number>,
  sourcePov: string, minPerPov: number, povOrder: readonly string[],
): void {
  // Second pass: ensure cross-POV diversity
  for (const otherPov of povOrder) {
    if (otherPov === sourcePov) continue;
    const count = povCounts[otherPov] || 0;
    if (count >= minPerPov) continue;
    const povNodes = unselectedPovNodes(ranked, allNodes, otherPov, selected);
    for (const r of povNodes) {
      if ((povCounts[otherPov] || 0) >= minPerPov) break;
      selected.push(r.id);
      povCounts[otherPov] = (povCounts[otherPov] || 0) + 1;
    }
  }
}

/** Ids of the candidates the model is shown: the top K by similarity, topped up so each other POV has a few. */
function chooseCandidateIds(topic: TopicContext, ranked: SemanticResult[], allNodes: CandidateNode[], nodeId: string, sourcePov: string): string[] {
  // Take top 40 with cross-POV floor (min 4 per non-source POV)
  const TOP_K = 40;
  const MIN_PER_POV = 4;
  const rankedIds = new Set(ranked.map(r => r.id));
  const selected: string[] = [];
  const povCounts: Record<string, number> = {};

  // First pass: take top-K by similarity
  for (const r of ranked) {
    if (selected.length >= TOP_K) break;
    if (r.id === nodeId) continue;
    selected.push(r.id);
    const rPov = allNodes.find(n => n.id === r.id)?.pov || '';
    povCounts[rPov] = (povCounts[rPov] || 0) + 1;
  }

  // The camps in declared order, then the cross-cutting situations (the order the characterization pins).
  ensurePovDiversity(ranked, allNodes, selected, povCounts, sourcePov, MIN_PER_POV, [...topic.campKeys, 'situations']);
  return selected;
}

/** Step 3 input: the nodes to compare against, narrowed by embedding similarity when embeddings exist. */
function* selectEdgeCandidates(ctx: EnrichmentContext, allNodes: CandidateNode[]): Flow<CandidateNode[]> {
  const { topic, nodeId, pov, label, description, get, set } = ctx;
  // Embedding-based pre-filtering
  let candidates = allNodes;
  try {
    let cache = get().embeddingCache;
    if (cache.size === 0) {
      const loaded = (yield window.electronAPI.loadEmbeddings()) as Record<string, number[]> | null;
      cache = adoptLoadedEmbeddings(set, loaded, cache);
    }

    if (cache.size > 0) {
      const queryText = `${label || ''}: ${description || ''}`;
      const queryVector = (yield window.electronAPI.computeQueryEmbedding(queryText)) as number[];
      const ranked = rankBySimilarity(queryVector, cache, 0.0, 200);

      const selected = chooseCandidateIds(topic, ranked, allNodes, nodeId, pov);
      const selectedSet = new Set(selected);
      candidates = allNodes.filter(n => selectedSet.has(n.id));
    }
  } catch {
    /* telemetry — silent by design */
    candidates = allNodes.slice(0, 80);
  }
  return candidates;
}

/** Step 3 reply handling: keeps edges to real nodes (not the node itself) at confidence 0.5 or more. */
function toValidEdges(parsed: EdgeDiscoveryReply, taxonomy: Record<string, TaxonomyNode>, nodeId: string, model: AIModel) {
  // Validate edges
  const validIds = new Set(Object.keys(taxonomy));
  const validEdges = (parsed.edges || [])
    .filter(e => validIds.has(e.target) && e.target !== nodeId && e.confidence >= 0.5)
    .map(e => ({
      source: nodeId,
      target: e.target,
      type: e.type,
      bidirectional: e.bidirectional,
      confidence: e.confidence,
      rationale: e.rationale,
      model,
      strength: e.strength,
    }));
  return validEdges;
}

/** Step 3: edge discovery. */
function* enrichEdges(ctx: EnrichmentContext): Flow<void> {
  const { nodeId, pov, category, label, description, model, get, updateStep, cleanJson } = ctx;
  // ── Step 3: Edge discovery ───────────────────────────────────────────
  updateStep(3, 'running');
  try {
    const taxonomy = get().taxonomy;
    const allNodes = Object.entries(taxonomy)
      .filter(([id]) => id !== nodeId)
      .map(([id, node]) => {
        const nodePov = nodePovFromId(id) ?? 'situations';
        return { id, label: node.label, description: node.description, pov: nodePov, category: node.category };
      });

    const candidates = yield* selectEdgeCandidates(ctx, allNodes);

    // Get source node's graph_attributes for richer context
    const sourceNodeFull = get().taxonomy[nodeId];
    const sourceNode = {
      id: nodeId,
      label: label || '',
      description: description || '',
      pov,
      category,
      graph_attributes: sourceNodeFull?.graph_attributes as Record<string, unknown> | undefined,
    };

    const systemPrompt = (yield window.electronAPI.loadPrompt('edge-discovery-single')) as string;
    const userPrompt = buildEdgeDiscoveryUserPrompt(sourceNode, candidates);

    const raw = (yield window.electronAPI.generateContent(systemPrompt, userPrompt, model)) as string;
    const parsed = JSON.parse(cleanJson(raw)) as EdgeDiscoveryReply;

    const validEdges = toValidEdges(parsed, taxonomy, nodeId, model);

    if (validEdges.length > 0) {
      yield window.electronAPI.persistEdges(validEdges);
    }
    updateStep(3, 'done');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'store',
      level: 'error',
      message: 'Enrichment edge discovery failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    console.error('[Enrichment] Edge discovery failed:', err);
    updateStep(3, 'failed', mapErrorToUserMessage(err));
  }
}

function* enrichmentFlow(get: StoreGet, set: StoreSet, topic: TopicContext, nodeId: string, pov: string, category: string, docId?: string, label?: string, description?: string): Flow<void> {
  const STEPS: EnrichmentProgress[] = [
    { step: 'source_linking', status: 'pending' },
    { step: 'parent_placement', status: 'pending' },
    { step: 'attribute_extraction', status: 'pending' },
    { step: 'edge_discovery', status: 'pending' },
  ];

  const updateStep = (index: number, status: EnrichmentProgress['status'], error?: string) => {
    set(state => {
      const enrichment = new Map(state.enrichment);
      const entry = enrichment.get(nodeId);
      if (entry) {
        const steps = [...entry.steps];
        steps[index] = { ...steps[index], status, error };
        enrichment.set(nodeId, { ...entry, steps });
      }
      return { enrichment };
    });
  };

  // Initialize enrichment state
  set(state => {
    const enrichment = new Map(state.enrichment);
    enrichment.set(nodeId, { nodeId, steps: [...STEPS] });
    return { enrichment };
  });

  const model = get().aiModel;

  const cleanJson = (raw: string): string =>
    raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').replace(/,\s*([}\]])/g, '$1');

  // Helper to reload taxonomy into store after writes
  const reloadTaxonomy = async () => {
    const taxonomy = await window.electronAPI.loadTaxonomy() as Record<string, TaxonomyNode>;
    set({ taxonomy });
  };
  const ctx: EnrichmentContext = { topic, nodeId, pov, category, docId, label, description, model, get, set, updateStep, cleanJson, reloadTaxonomy };
  yield* enrichSourceLinking(ctx);
  yield* enrichParentPlacement(ctx);
  yield* enrichAttributes(ctx);
  yield* enrichEdges(ctx);
}

export const useStore = create<SummaryViewerState>((set, get) => ({
  sources: [],
  summaries: {},
  taxonomy: {},
  policyRegistry: [],
  snapshots: {},
  loaded: false,
  selectedSourceIds: new Set<string>(),
  selectedKeyPoint: null,
  documentSearchText: null,
  theme: (localStorage.getItem('summaryviewer-theme') as Theme) || 'system',
  pane1Visible: true,
  similarQuery: null,
  similarQueryDescription: null,
  similarResults: null,
  similarLoading: false,
  similarError: null,
  similarThreshold: 60,
  embeddingCache: new Map(),
  potentialEdgesQuery: null,
  potentialEdges: null,
  potentialEdgesLoading: false,
  potentialEdgesError: null,
  enrichment: new Map(),

  aiBackend: getStoredBackend(),
  aiModel: getStoredModel(),
  setAIBackend: (backend) => {
    storeBackend(backend);
    const newModel = DEFAULT_MODELS[backend];
    storeModel(newModel);
    set({ aiBackend: backend, aiModel: newModel });
  },
  setAIModel: (model) => {
    storeModel(model);
    set({ aiModel: model });
  },
  revalidateAIModel: () => set({ aiModel: getStoredModel() }),

  loadSources: async () => {
    try {
      const discovered = await window.electronAPI.discoverSources();
      const sources = discovered as SourceInfo[];

      // Load all summaries in parallel
      const summaries: Record<string, PipelineSummary> = {};
      await Promise.all(
        sources.map(async (s) => {
          const summary = await window.electronAPI.loadSummary(s.id);
          if (summary) {
            summaries[s.id] = summary as PipelineSummary;
          }
        })
      );

      const taxonomy = await window.electronAPI.loadTaxonomy() as Record<string, TaxonomyNode>;
      const polReg = await window.electronAPI.loadPolicyRegistry() as { policies: PolicyRegistryEntry[] } | null;

      set({ sources, summaries, taxonomy, policyRegistry: polReg?.policies ?? [], loaded: true });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'store',
        level: 'error',
        message: 'Failed to load sources',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      console.error('[SummaryViewer] Failed to load sources:', err);
      set({ loaded: true });
    }
  },

  toggleSource: (id: string) => {
    set(state => {
      const next = new Set(state.selectedSourceIds);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return { selectedSourceIds: next };
    });
  },

  toggleAll: (filterIds?: string[]) => {
    set(state => {
      const ids = filterIds || state.sources.map(s => s.id);
      const allSelected = ids.length > 0 && ids.every(id => state.selectedSourceIds.has(id));
      if (allSelected) {
        // Deselect only the filtered set
        const next = new Set(state.selectedSourceIds);
        for (const id of ids) next.delete(id);
        return { selectedSourceIds: next };
      }
      // Select the filtered set (additive)
      const next = new Set(state.selectedSourceIds);
      for (const id of ids) next.add(id);
      return { selectedSourceIds: next };
    });
  },

  selectKeyPoint: async (docId: string, pov: string, index: number) => {
    set({ selectedKeyPoint: { docId, pov, index } });

    // Load snapshot if not already cached
    const { snapshots } = get();
    if (!snapshots[docId]) {
      try {
        const text = await window.electronAPI.loadSnapshot(docId);
        set(state => ({
          snapshots: { ...state.snapshots, [docId]: text },
        }));
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'store',
          level: 'error',
          message: 'Failed to load snapshot for key point',
          error: { name: (err as Error).name ?? 'Error', message: String(err) },
        });
        console.error('[SummaryViewer] Failed to load snapshot:', err);
      }
    }
  },

  selectDocumentSearch: async (docId: string, searchText: string) => {
    set({
      selectedKeyPoint: { docId, pov: '_search', index: 0 },
      documentSearchText: searchText,
    });

    // Load snapshot if not already cached
    const { snapshots } = get();
    if (!snapshots[docId]) {
      try {
        const text = await window.electronAPI.loadSnapshot(docId);
        set(state => ({
          snapshots: { ...state.snapshots, [docId]: text },
        }));
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'store',
          level: 'error',
          message: 'Failed to load snapshot for document search',
          error: { name: (err as Error).name ?? 'Error', message: String(err) },
        });
        console.error('[SummaryViewer] Failed to load snapshot:', err);
      }
    }
  },

  clearKeyPoint: () => {
    set({ selectedKeyPoint: null, documentSearchText: null });
  },

  setTheme: (t: Theme) => {
    localStorage.setItem('summaryviewer-theme', t);
    set({ theme: t });
  },

  togglePane1: () => {
    set(state => ({ pane1Visible: !state.pane1Visible }));
  },

  // @deprecated [topic-wrapper]: the built-in AI context stands in until KeyPointsPane passes useTopic() (t/1972).
  addToTaxonomy: (pov, category, label, description, interpretations, docId, conceptIndex) =>
    get().addToTaxonomyIn(BUILTIN_AI_CONTEXT, pov, category, label, description, interpretations, docId, conceptIndex),
  addToTaxonomyIn: (topic: TopicContext, pov: string, category: string, label: string, description: string, interpretations?: { accelerationist: string; safetyist: string; skeptic: string }, docId?: string, conceptIndex?: number) =>
    drive(addToTaxonomyFlow(get, set, topic, pov, category, label, description, interpretations, docId, conceptIndex)),

  runSimilarSearch: async (concept: string, description: string) => {
    set({
      similarLoading: true, similarError: null, similarQuery: concept, similarQueryDescription: description, similarResults: null,
      // Clear potential edges if showing
      potentialEdgesQuery: null, potentialEdges: null, potentialEdgesError: null,
    });

    try {
      let cache = get().embeddingCache;

      // Load pre-computed embeddings from embeddings.json if cache is empty
      if (cache.size === 0) {
        const loaded = await window.electronAPI.loadEmbeddings();
        if (!loaded || Object.keys(loaded).length === 0) {
          set({ similarLoading: false, similarError: 'No embeddings found. Run Update-TaxEmbeddings to generate them.' });
          return;
        }
        cache = new Map<string, number[]>(Object.entries(loaded));
        set({ embeddingCache: cache });
      }

      // Compute query embedding via local Python (same model as embeddings.json)
      const queryText = `${concept}: ${description}`;
      const queryVector = await window.electronAPI.computeQueryEmbedding(queryText);

      // Rank results with low threshold (UI slider filters further)
      const results = rankBySimilarity(queryVector, cache, 0.4, 50);
      set({ similarResults: results, similarLoading: false });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'store',
        level: 'error',
        message: 'Similar search failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      set({ similarError: mapErrorToUserMessage(err), similarLoading: false });
    }
  },

  clearSimilarSearch: () => {
    set({ similarQuery: null, similarQueryDescription: null, similarResults: null, similarLoading: false, similarError: null });
  },

  setSimilarThreshold: (t: number) => {
    set({ similarThreshold: t });
  },

  runPotentialEdges: async (concept) => {
    set({
      potentialEdgesLoading: true,
      potentialEdgesError: null,
      potentialEdgesQuery: concept.label,
      potentialEdges: null,
      // Clear similar search if showing
      similarQuery: null, similarResults: null, similarError: null,
    });

    try {
      const taxonomy = get().taxonomy;
      const candidateNodes = Object.entries(taxonomy).map(([id, node]) => {
        const pov = nodePovFromId(id) ?? 'situations';
        return { id, label: node.label, description: node.description, pov, category: node.category };
      });

      const systemPrompt = buildPotentialEdgesSystemPrompt();
      const userPrompt = buildPotentialEdgesUserPrompt(concept, candidateNodes);

      const rawText = await window.electronAPI.generateContent(systemPrompt, userPrompt, get().aiModel);
      // Strip markdown fences and trailing commas that Gemini sometimes emits
      const cleaned = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```\s*$/, '')
        .replace(/,\s*([}\]])/g, '$1');
      const parsed = JSON.parse(cleaned) as { edges: PotentialEdge[] };

      // Validate: filter to only edges referencing real nodes
      const validIds = new Set(Object.keys(taxonomy));
      const validEdges = (parsed.edges || []).filter(e => validIds.has(e.target) && e.confidence >= 0.5);
      // Sort by confidence descending
      validEdges.sort((a, b) => b.confidence - a.confidence);

      set({ potentialEdges: validEdges, potentialEdgesLoading: false });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'store',
        level: 'error',
        message: 'Potential edges discovery failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      set({ potentialEdgesError: mapErrorToUserMessage(err), potentialEdgesLoading: false });
    }
  },

  clearPotentialEdges: () => {
    set({ potentialEdgesQuery: null, potentialEdges: null, potentialEdgesLoading: false, potentialEdgesError: null });
  },

  // @deprecated [topic-wrapper] (t/1972)
  runEnrichmentPipeline: (nodeId, pov, category, docId, label, description) =>
    get().runEnrichmentPipelineIn(BUILTIN_AI_CONTEXT, nodeId, pov, category, docId, label, description),
  runEnrichmentPipelineIn: (topic: TopicContext, nodeId: string, pov: string, category: string, docId?: string, label?: string, description?: string) =>
    drive(enrichmentFlow(get, set, topic, nodeId, pov, category, docId, label, description)),
}));
