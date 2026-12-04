// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: a tiny in-repo Louvain (phase one only: local moving to the best modularity gain, no aggregation) used ONLY by tests and for
// provisional runs through `nominate.mjs --louvain-module`. It is not the shipped baseline: graphology-communities-louvain is.
// Same interface as louvain.mjs documents. Deterministic: nodes are visited in sorted order, ties go to the lowest community id.

export default function tinyLouvain({ nodes, edges }) {
  const adj = new Map(nodes.map((n) => [n, new Map()]));
  let m2 = 0;
  for (const { a, b, weight } of edges) {
    if (a === b || !(weight > 0) || !adj.has(a) || !adj.has(b)) continue;
    adj.get(a).set(b, (adj.get(a).get(b) ?? 0) + weight);
    adj.get(b).set(a, (adj.get(b).get(a) ?? 0) + weight);
    m2 += 2 * weight;
  }
  const comm = new Map(nodes.map((n, i) => [n, i]));
  if (m2 === 0) return { communities: Object.fromEntries(comm), modularity: 0 };
  const k = new Map(nodes.map((n) => [n, [...adj.get(n).values()].reduce((x, y) => x + y, 0)]));
  const tot = new Map(nodes.map((n, i) => [i, k.get(n)]));
  for (let pass = 0; pass < 50; pass++) {
    let moved = false;
    for (const n of nodes) {
      const cur = comm.get(n);
      const links = new Map();
      for (const [nb, w] of adj.get(n)) links.set(comm.get(nb), (links.get(comm.get(nb)) ?? 0) + w);
      tot.set(cur, tot.get(cur) - k.get(n));
      const gain = (c) => (links.get(c) ?? 0) - (tot.get(c) * k.get(n)) / m2;
      let best = cur; let bestGain = gain(cur);
      for (const c of [...links.keys()].sort((x, y) => x - y)) { const g = gain(c); if (g > bestGain + 1e-12) { best = c; bestGain = g; } }
      tot.set(best, (tot.get(best) ?? 0) + k.get(n));
      if (best !== cur) { comm.set(n, best); moved = true; }
    }
    if (!moved) break;
  }
  let q = 0;
  for (const n of nodes) for (const [nb, w] of adj.get(n)) if (comm.get(nb) === comm.get(n)) q += w;
  q /= m2;
  const sums = new Map();
  for (const n of nodes) sums.set(comm.get(n), (sums.get(comm.get(n)) ?? 0) + k.get(n));
  for (const s of sums.values()) q -= (s / m2) ** 2;
  return { communities: Object.fromEntries(comm), modularity: q };
}
