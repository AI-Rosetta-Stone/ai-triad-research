// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex gate p/396#130): the four small reads of a taxonomy's camps that sat inside `cli.ts` main() and the adaptive round loop, where no
// unit test could reach them. Each is a pure function over the taxonomy, written to give exactly what the inline code gave on the built-in topic.

import { allCampNodes, campEntries, type CampSource } from './campAccessors.js';

interface NodeLike { id: string; label: string; description?: string }
type WithSituations = { readonly situations: { readonly nodes: readonly { readonly id: string; readonly label: string }[] } };

/** The one-line load summary the CLI logs: each camp's node count and key, then the situations' count. */
export function loadedSummary(taxonomy: CampSource<NodeLike> & WithSituations): string {
  return `Loaded: ${campEntries(taxonomy).map(c => `${c.nodes.length} ${c.key}`).join(', ')}, ${taxonomy.situations.nodes.length} sit nodes`;
}

/** Every camp node's and situation node's id, and its label by id (the harvest's lookup). */
export function harvestNodeIndex(taxonomy: CampSource<NodeLike> & WithSituations): { allNodeIds: Set<string>; nodeLabels: Map<string, string> } {
  const allNodeIds = new Set<string>();
  const nodeLabels = new Map<string, string>();
  for (const n of [...allCampNodes(taxonomy), ...taxonomy.situations.nodes]) { allNodeIds.add(n.id); nodeLabels.set(n.id, n.label); }
  return { allNodeIds, nodeLabels };
}

/**
 * The description line of each linked id, for each camp that holds it: one line PER CAMP holding the id, camps in declared order, so an id that two camps
 * shared would give two lines (the id prefix keeps ids unique across camps today, but this does not rely on it). An id no camp holds gives none.
 */
export function linkedNodeDescriptions(taxonomy: CampSource<Required<NodeLike>>, linkedIds: readonly string[]): string[] {
  const lines: string[] = [];
  for (const linkedId of linkedIds) {
    for (const camp of campEntries(taxonomy)) {
      const node = camp.nodes.find(n => n.id === linkedId);
      if (node) lines.push(`[${node.id}] ${node.label}: ${node.description.slice(0, 150)}`);
    }
  }
  return lines;
}

/** How many camp nodes the health score is scaled by: at least 1, so an empty taxonomy cannot divide by zero. */
export function relevantNodeCount(taxonomy: CampSource<unknown>): number {
  return Math.max(1, allCampNodes(taxonomy).length);
}
