// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: the change-partition signal. Cluster a file's symbols by the tickets that edit them. Pure.

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function jaccard(a, b) {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Single-link clusters: two symbols join when the Jaccard overlap of their ticket sets is at least `joinJaccard`. A cluster's tickets are the
 * union of its symbols' tickets. Clusters with fewer than `minClusterTickets` tickets are noise and dropped.
 * @param symbolTickets Map symbol -> Set(ticket)
 * @returns [{ symbols: sorted, tickets: sorted }] by tickets desc, then first symbol
 */
export function changeClusters(symbolTickets, { joinJaccard, minClusterTickets }) {
  const names = [...symbolTickets.keys()].filter((n) => symbolTickets.get(n).size > 0).sort();
  const parent = new Map(names.map((n) => [n, n]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      if (jaccard(symbolTickets.get(names[i]), symbolTickets.get(names[j])) >= joinJaccard) {
        const a = find(names[i]); const b = find(names[j]);
        if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
      }
    }
  }
  const groups = new Map();
  for (const n of names) { const r = find(n); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(n); }
  return [...groups.values()]
    .map((symbols) => ({ symbols, tickets: [...new Set(symbols.flatMap((s) => [...symbolTickets.get(s)]))].sort(cmp) }))
    .filter((c) => c.tickets.length >= minClusterTickets)
    .sort((a, b) => b.tickets.length - a.tickets.length || cmp(a.symbols[0], b.symbols[0]));
}

/** Every pair of clusters whose ticket overlap (Jaccard) is under `maxOverlap`: [{ i, j, overlap }] (indexes into `clusters`), lowest overlap first. */
export function lowOverlapPairs(clusters, maxOverlap) {
  const out = [];
  for (let i = 0; i < clusters.length; i++) {
    for (let j = i + 1; j < clusters.length; j++) {
      const overlap = jaccard(new Set(clusters[i].tickets), new Set(clusters[j].tickets));
      if (overlap < maxOverlap) out.push({ i, j, overlap });
    }
  }
  return out.sort((a, b) => a.overlap - b.overlap || a.i - b.i || a.j - b.j);
}
