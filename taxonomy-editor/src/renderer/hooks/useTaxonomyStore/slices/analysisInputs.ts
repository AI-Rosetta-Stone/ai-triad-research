// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1591: the pure parts of analysisSlice's runNodeCritique and runClusterConflicts, moved out verbatim so each action stays under the complexity budget.
// No store access, no I/O: they take the slice of state they need and return plain values. Behaviour is pinned by analysisSlice.characterization.test.ts.

import type { TaxonomyStore } from '../types';
import type { PovNode, Pov } from '../../../types/taxonomy';
import { POV_META } from '@lib/electron-shared/povMeta';

type Edge = NonNullable<TaxonomyStore['edgesFile']>['edges'][number];

export interface NodeCritiqueInputs {
  edgesJson: string;
  situationsJson: string;
  povJson: string;
  policyRegistryJson: string;
  nodeJson: string;
  povName: string;
}

/** The node, its parent, its children and its situation refs: the ids whose edges the critique sees. */
function neighborIdsOf(node: PovNode): Set<string> {
  const ids = new Set<string>();
  ids.add(node.id);
  if (node.parent_id) ids.add(node.parent_id);
  for (const childId of node.children) ids.add(childId);
  for (const sitRef of node.situation_refs) ids.add(sitRef);
  return ids;
}

function edgesJsonOf(relevantEdges: Edge[]): string {
  if (relevantEdges.length === 0) return '(no edges involving this node)';
  return JSON.stringify(relevantEdges.map(e => ({
    source: e.source, target: e.target, type: e.type,
    confidence: e.confidence, rationale: e.rationale,
  })), null, 2);
}

function situationsJsonOf(situations: TaxonomyStore['situations'], node: PovNode): string {
  if (!situations) return '(situations not loaded)';
  return JSON.stringify(situations.nodes
    .filter(n => (node.situation_refs ?? []).includes(n.id))
    .map(n => ({
      id: n.id, label: n.label, description: n.description,
    })), null, 2);
}

/** The node's neighbours, plus its siblings (same parent) when it has a parent. */
function povJsonOf(povFile: TaxonomyStore[Pov], node: PovNode, neighborIds: Set<string>): string {
  if (!povFile) return '(POV file not loaded)';
  const hierarchyIds = new Set(neighborIds);
  if (node.parent_id) {
    for (const n of povFile.nodes) {
      if (n.parent_id === node.parent_id) hierarchyIds.add(n.id);
    }
  }
  return JSON.stringify(povFile.nodes
    .filter(n => hierarchyIds.has(n.id))
    .map(n => ({
      id: n.id, label: n.label, category: n.category, parent_id: n.parent_id,
    })), null, 2);
}

/** The policies the node names or its edges reach; every policy when none are named. */
function policyRegistryJsonOf(registry: TaxonomyStore['policyRegistry'], node: PovNode, relevantEdges: Edge[]): string {
  if (!registry) return '(policy registry not loaded)';
  const nodePolIds = new Set((node.graph_attributes?.policy_actions ?? []).map(pa => pa.policy_id).filter(Boolean));
  for (const e of relevantEdges) {
    if (e.source.startsWith('pol-')) nodePolIds.add(e.source);
    if (e.target.startsWith('pol-')) nodePolIds.add(e.target);
  }
  return JSON.stringify(registry
    .filter(p => nodePolIds.has(p.id) || nodePolIds.size === 0)
    .map(p => ({
      id: p.id, action: p.action, source_povs: p.source_povs,
    })), null, 2);
}

export function buildNodeCritiqueInputs(state: TaxonomyStore, pov: Pov, node: PovNode): NodeCritiqueInputs {
  const povLabels: Record<string, string> = Object.fromEntries(
    Object.entries(POV_META).map(([k, v]) => [k, v.label]),
  );
  const neighborIds = neighborIdsOf(node);
  const relevantEdges = state.edgesFile?.edges.filter(
    e => neighborIds.has(e.source) || neighborIds.has(e.target)
  ) ?? [];
  return {
    edgesJson: edgesJsonOf(relevantEdges),
    situationsJson: situationsJsonOf(state.situations, node),
    povJson: povJsonOf(state[pov], node, neighborIds),
    policyRegistryJson: policyRegistryJsonOf(state.policyRegistry, node, relevantEdges),
    nodeJson: JSON.stringify(node, null, 2),
    povName: povLabels[pov] || pov,
  };
}

// ── Conflict clusters ──

export interface ConflictCluster { label: string; nodeIds: string[] }

/** How many clusters the conflict view asks for: 8 to 15, about one per 50 conflicts. */
export function conflictMaxClusters(conflictCount: number): number {
  return Math.max(8, Math.min(15, Math.ceil(conflictCount / 50)));
}

/** The AI's label answer as JSON text: code fences removed. */
export function cleanLabelJson(text: string): string {
  return text.replace(/```json?\s*/g, '').replace(/```/g, '').trim();
}

const byClaimLabel = (labelMap: Map<string, string>) => (a: string, b: string) => (labelMap.get(a) || '').localeCompare(labelMap.get(b) || '');

/**
 * The clusters the view shows: each multi-node cluster with its label (the answer's, else `Cluster N` by position among the multi-node clusters),
 * sorted by label with member ids sorted by claim label, then the singletons together as `Other` (also sorted), last.
 * Sorts the given id arrays in place, as the code before the split did.
 */
export function assembleConflictClusters(rawClusters: string[][], labels: string[], labelMap: Map<string, string>): ConflictCluster[] {
  const multiClusters: ConflictCluster[] = [];
  const singletonIds: string[] = [];
  let multiIdx = 0;
  for (const ids of rawClusters) {
    if (ids.length > 1) {
      multiClusters.push({ label: labels[multiIdx] || `Cluster ${multiIdx + 1}`, nodeIds: ids });
      multiIdx++;
    } else {
      singletonIds.push(...ids);
    }
  }
  multiClusters.sort((a, b) => a.label.localeCompare(b.label));
  for (const cluster of multiClusters) cluster.nodeIds.sort(byClaimLabel(labelMap));
  if (singletonIds.length > 0) {
    singletonIds.sort(byClaimLabel(labelMap));
    multiClusters.push({ label: 'Other', nodeIds: singletonIds });
  }
  return multiClusters;
}
