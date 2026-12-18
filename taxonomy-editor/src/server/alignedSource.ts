// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2511 (t/2509 'Aligned' tab): the data behind GET /api/nodes/:id/aligned, kept so the 16.9 MB edges file is NOT parsed per request.
 *
 * `fileIO.readEdgesFileWithVersion()` reads and parses the whole file on every call, so this source holds, PER TOPIC, the parsed edges and a node index
 * (id -> label, category) built from the topic's own camp files, and re-reads them at most once per `ttlMs` (60 s). The rows of one node are cached under
 * (topic id, edges version, node id): a re-read that returns a different edges version drops them. An edge edit therefore shows within one ttl.
 *
 * An object created once by the route registrar; its state is on the object (a Map keyed by topic id), never in module scope (ADR-0004 rule 6).
 * The selection itself is lib's `alignedItems`, the one function every surface calls.
 */

import { alignedItems, type AlignedEdge, type AlignedNode, type AlignedRow } from '../../../lib/taxonomy/aligned.js';
import type { TopicContext } from '../../../lib/topic/browser.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export const ALIGNED_SOURCE_TTL_MS = 60_000;

export interface AlignedSourceDeps {
  /** The edges file as the server loads it, with its version; null when there is none. */
  readEdges: (context: TopicContext) => Promise<{ data: unknown; version: string } | null>;
  /** One camp's taxonomy file (by the camp's file stem), parsed. A file that cannot be read throws. */
  readCampNodes: (context: TopicContext, camp: { key: string; fileStem: string }) => Promise<unknown>;
  warn: (message: string) => void;
  now?: () => number;
  ttlMs?: number;
}

export interface AlignedSource {
  /** The rows for one node of the context's topic, or null when the node is not in the topic's camp files (the route answers 404). */
  rowsFor(context: TopicContext, nodeId: string): Promise<AlignedRow[] | null>;
}

interface Loaded {
  at: number;
  version: string;
  edges: readonly AlignedEdge[];
  nodeIndex: ReadonlyMap<string, AlignedNode>;
  rows: Map<string, AlignedRow[]>;
}

function edgesOf(data: unknown): readonly AlignedEdge[] {
  const edges = (data as { edges?: unknown } | null)?.edges;
  return Array.isArray(edges) ? (edges as AlignedEdge[]) : [];
}

async function buildNodeIndex(context: TopicContext, deps: AlignedSourceDeps): Promise<Map<string, AlignedNode>> {
  const index = new Map<string, AlignedNode>();
  for (const camp of context.camps) {
    try {
      const file = await deps.readCampNodes(context, { key: camp.key, fileStem: camp.fileStem });
      const nodes = (file as { nodes?: unknown } | null)?.nodes;
      for (const n of Array.isArray(nodes) ? nodes : []) {
        const node = n as { id?: unknown; label?: unknown; category?: unknown };
        if (typeof node.id === 'string' && typeof node.label === 'string' && typeof node.category === 'string') index.set(node.id, { label: node.label, category: node.category });
      }
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'aligned', level: 'warn',
        message: `Aligned: the taxonomy file of camp '${camp.key}' could not be read; its items are unknown to the tab`,
        error: { name: (err as Error | null)?.name ?? 'Error', message: String((err as { code?: unknown } | null)?.code ?? 'error'), stack: undefined }, // the code only: never a path or the message
      });
    }
  }
  return index;
}

function sameNodeIndex(a: ReadonlyMap<string, AlignedNode>, b: ReadonlyMap<string, AlignedNode>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, n] of a) { const m = b.get(id); if (!m || m.label !== n.label || m.category !== n.category) return false; }
  return true;
}

export function createAlignedSource(deps: AlignedSourceDeps): AlignedSource {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? ALIGNED_SOURCE_TTL_MS;
  const byTopic = new Map<string, Loaded>();
  const inflight = new Map<string, Promise<Loaded>>();

  async function load(context: TopicContext, previous: Loaded | undefined): Promise<Loaded> {
    const loaded = await deps.readEdges(context);
    const version = loaded?.version ?? '';
    const nodeIndex = await buildNodeIndex(context, deps); // rebuilt on EVERY reload: a relabelled or new camp node must show within one ttl, whatever the edges version (t/2570)
    // Same edges version AND the same node index: nothing the rows depend on changed, so keep the edges and the row cache and only renew the clock.
    // An empty version means 'no version carried' (a path that cannot say), never 'unchanged': it always rebuilds.
    if (previous && version !== '' && previous.version === version && sameNodeIndex(previous.nodeIndex, nodeIndex)) return { ...previous, at: now() };
    return { at: now(), version, edges: edgesOf(loaded?.data), nodeIndex, rows: new Map() };
  }

  async function current(context: TopicContext): Promise<Loaded> {
    const have = byTopic.get(context.id);
    if (have && now() - have.at < ttlMs) return have;
    const running = inflight.get(context.id); // one reload per topic at a time
    if (running) return running;
    const p = load(context, have).then((l) => { byTopic.set(context.id, l); return l; }).finally(() => { inflight.delete(context.id); });
    inflight.set(context.id, p);
    return p;
  }

  return {
    async rowsFor(context, nodeId) {
      const state = await current(context);
      if (!state.nodeIndex.has(nodeId)) return null;
      const cached = state.rows.get(nodeId);
      if (cached) return cached;
      const rows = alignedItems(nodeId, state.edges, state.nodeIndex, { context, warn: deps.warn });
      state.rows.set(nodeId, rows);
      return rows;
    },
  };
}
