// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: the Louvain baseline behind a small interface, so the algorithm can change (plan D1: Louvain now, an MIT/BSD Leiden if the
// licence spike finds one) without touching nominate.mjs.
//
// A `louvain` function is: ({ nodes: string[], edges: [{ a, b, weight }], seed: number, resolution: number }) =>
//   { communities: { [node]: number }, modularity: number }.   Synchronous, deterministic for a given input and seed.
// loadGraphologyLouvain() adapts graphology-communities-louvain (MIT). Tests inject a stub or test/helpers/tiny-louvain.mjs.

import { actionableError } from './util.mjs';
import { mulberry32 } from './lib/partition-replay/partition-replay.mjs';

/**
 * Adapter over graphology + graphology-communities-louvain (both MIT). Both are dynamic imports so the rest of the tool runs without them;
 * a missing package is an ActionableError that says what to install and where.
 */
export async function loadGraphologyLouvain() {
  let Graph; let lv;
  try {
    ({ default: Graph } = await import('graphology'));
    ({ default: lv } = await import('graphology-communities-louvain'));
  } catch (err) {
    throw actionableError({
      goal: 'Load the Louvain implementation for the baseline partition',
      problem: `graphology or graphology-communities-louvain could not be imported (${err.message})`,
      location: 'operations/devops/cohesion/louvain.mjs loadGraphologyLouvain',
      nextSteps: [
        'Both are pinned exactly in the root package.json (graphology and graphology-communities-louvain, MIT; leidenalg and igraph are GPL and banned by docs/security/dependency-policy.md) and in pnpm-lock.yaml: they are only not installed in this checkout',
        'Run `pnpm install --frozen-lockfile --filter ai-triad-research` at the root of THIS checkout (a git worktree has no node_modules of its own; the install takes seconds)',
        'Or pass --louvain-module <file> exporting a default louvain function (see test/helpers/tiny-louvain.mjs)',
      ],
    });
  }
  return ({ nodes, edges, seed, resolution = 1 }) => {
    const g = new Graph({ type: 'undirected', multi: false, allowSelfLoops: false });
    for (const n of nodes) g.addNode(n);
    let any = false;
    for (const { a, b, weight } of edges) {
      if (a === b || !(weight > 0)) continue;
      any = true;
      if (g.hasEdge(a, b)) g.updateEdgeAttribute(a, b, 'weight', (w) => w + weight); else g.addEdge(a, b, { weight });
    }
    if (!any) return { communities: Object.fromEntries(nodes.map((n, i) => [n, i])), modularity: 0 };
    const r = lv.detailed(g, { rng: mulberry32(seed), resolution, getEdgeWeight: 'weight' });
    return { communities: r.communities, modularity: r.modularity };
  };
}

/** Calls `louvain` and checks what came back (an injected function is untrusted input too). */
export function runLouvain(louvain, { nodes, edges, seed, resolution = 1 }, where = 'louvain') {
  const sortedNodes = [...nodes].sort();
  const r = louvain({ nodes: sortedNodes, edges, seed, resolution });
  const ok = r && r.communities && sortedNodes.every((n) => Number.isInteger(r.communities[n])) && Number.isFinite(r.modularity);
  if (!ok) {
    throw actionableError({ goal: 'Run the Louvain baseline', problem: `the louvain function returned no integer community for every node, or a non-finite modularity (${where})`, location: where, nextSteps: ['Check the injected louvain function against the interface in louvain.mjs'] });
  }
  return r;
}

/**
 * Turns communities into a partition of EVERY node (shared helpers, which candidateGraph removes from the graph before Louvain, have degree 0
 * here and so land in the residual part together with the other edgeless nodes): parts sorted by first symbol, symbols sorted. Nodes with no edge at all (degree 0)
 * form no community of their own worth naming; they are gathered into one residual part so the partition does not explode into singleton files.
 */
export function toPartition(nodes, communities, degree) {
  const byCommunity = new Map(); const residual = [];
  for (const n of [...nodes].sort()) {
    if ((degree.get(n) ?? 0) === 0) { residual.push(n); continue; }
    const c = communities[n];
    if (!byCommunity.has(c)) byCommunity.set(c, []);
    byCommunity.get(c).push(n);
  }
  const parts = [...byCommunity.values()];
  if (residual.length) parts.push(residual);
  return parts.map((symbols) => ({ symbols })).sort((a, b) => (a.symbols[0] < b.symbols[0] ? -1 : 1));
}
