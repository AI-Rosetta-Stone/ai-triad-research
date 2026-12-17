// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2512 (t/2509 'Aligned' tab): the Electron leg of GET /api/nodes/:id/aligned. Computes AlignedRow[] in main
// with the shared pure alignedItems() (lib/taxonomy/aligned.ts) from the local taxonomy. The edges file is large
// (16.9 MB), so the parsed edges and the node index are cached and rebuilt only when a source file's signature
// (mtime + size) changes — never re-read per call (HLD §4). No electron import: deps are injected so this is testable.

import { alignedItems, type AlignedEdge, type AlignedNode, type AlignedRow } from '../../../lib/taxonomy/aligned.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export interface AlignedProviderDeps {
  /** A string that changes whenever edges.json or any camp file changes (e.g. mtime+size of each). */
  signature(): string;
  /** The parsed edges file, or null when absent. */
  readEdges(): { edges?: AlignedEdge[] } | null;
  /** The parsed camp files' nodes (all BDI camps). */
  readCampNodes(): Array<{ id: string; label?: string; category?: string }>;
}

export function createAlignedItemsProvider(deps: AlignedProviderDeps): (nodeId: string) => AlignedRow[] {
  let cachedSig: string | null = null;
  let edges: AlignedEdge[] = [];
  let nodeIndex = new Map<string, AlignedNode>();

  function refresh(): void {
    const sig = deps.signature();
    if (sig === cachedSig) return;
    edges = deps.readEdges()?.edges ?? [];
    const index = new Map<string, AlignedNode>();
    for (const n of deps.readCampNodes()) {
      if (typeof n?.id === 'string') index.set(n.id, { label: n.label ?? n.id, category: n.category ?? '' });
    }
    nodeIndex = index;
    cachedSig = sig;
  }

  return (nodeId: string): AlignedRow[] => {
    if (typeof nodeId !== 'string' || nodeId === '') return [];
    refresh();
    if (!nodeIndex.has(nodeId)) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'alignedItemsProvider',
        level: 'warn',
        message: `get-aligned-items: unknown node id '${nodeId}' — returning []`,
      });
      return [];
    }
    return alignedItems(nodeId, edges, nodeIndex);
  };
}
