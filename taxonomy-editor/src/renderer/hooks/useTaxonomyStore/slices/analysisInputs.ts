// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1591: the pure parts of analysisSlice's runNodeCritique and runClusterConflicts, moved out verbatim so each action stays under the complexity budget.
// No store access, no I/O: they take the slice of state they need and return plain values. Behaviour is pinned by analysisSlice.characterization.test.ts.

import type { TaxonomyStore } from '../types';
import type { PovNode, Pov, PovTaxonomyFile } from '../../../types/taxonomy';
import { POV_META } from '@lib/electron-shared/povMeta';
import { campFile } from '../campFiles'; // t/2674 PR1
import { listedPolicies, policyIdResolver } from '../../../utils/policyRegistry';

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
function povJsonOf(povFile: PovTaxonomyFile | null, node: PovNode, neighborIds: Set<string>): string {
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
  const resolve = policyIdResolver(registry);
  const wanted = new Set([...nodePolIds].map(id => resolve(id!)));
  return JSON.stringify(listedPolicies(registry)
    .filter(p => wanted.has(p.id) || wanted.size === 0)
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
    povJson: povJsonOf(campFile(state, pov), node, neighborIds),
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

// ── POV cluster view (t/1591 step 2) ──

/** Splits the raw clusters into labelled multi-node clusters (the answer's label, else `Cluster N` by position among them) and the singleton ids. */
export function labelPovClusters(rawClusters: string[][], labels: string[]): { multiClusters: ConflictCluster[]; singletonIds: string[] } {
  const multiClusters: ConflictCluster[] = [];
  const singletonIds: string[] = [];
  let multiIdx = 0;
  for (const ids of rawClusters) {
    if (ids.length === 1) {
      singletonIds.push(...ids);
    } else if (ids.length > 1) {
      multiClusters.push({ label: labels[multiIdx] || `Cluster ${multiIdx + 1}`, nodeIds: ids });
      multiIdx++;
    }
  }
  return { multiClusters, singletonIds };
}

export interface NliPair { text_a: string; text_b: string; clusterIdx: number; idA: string; idB: string }

/** Every unordered pair inside each cluster of three or more, with the node's description, else its label, else its id. */
export function buildNliPairs(multiClusters: ConflictCluster[], nodes: { id: string; label: string; description?: string }[]): NliPair[] {
  const descMap = new Map(nodes.map(n => [n.id, n.description || n.label]));
  const pairs: NliPair[] = [];
  multiClusters.forEach((cluster, clusterIdx) => {
    const ids = cluster.nodeIds;
    if (ids.length < 3) return;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        pairs.push({ text_a: descMap.get(ids[i]) || ids[i], text_b: descMap.get(ids[j]) || ids[j], clusterIdx, idA: ids[i], idB: ids[j] });
      }
    }
  });
  return pairs;
}

/** Nodes whose contradictions outnumber their agreements, kept only in clusters where fewer than half the members are flagged. */
export function misfitsFromNli(pairs: NliPair[], results: { nli_label: string }[], multiClusters: ConflictCluster[]): Set<string> {
  const counts = new Map<string, { agrees: number; contradicts: number }>();
  const bump = (id: string, field: 'agrees' | 'contradicts') => {
    const c = counts.get(id) ?? { agrees: 0, contradicts: 0 };
    c[field]++;
    counts.set(id, c);
  };
  results.forEach((result, k) => {
    const field = result.nli_label === 'contradiction' ? 'contradicts' : 'agrees';
    bump(pairs[k].idA, field);
    bump(pairs[k].idB, field);
  });
  const candidates = [...counts].filter(([, c]) => c.contradicts > c.agrees).map(([id]) => id);
  const misfits = new Set<string>();
  for (const cluster of multiClusters) {
    const members = new Set(cluster.nodeIds);
    const flagged = candidates.filter(id => members.has(id));
    if (flagged.length > 0 && flagged.length < members.size / 2) flagged.forEach(id => misfits.add(id));
  }
  return misfits;
}

/** The view's order: largest cluster first (ties keep their order), the singletons together as `Other` last. */
export function orderPovClusters(multiClusters: ConflictCluster[], singletonIds: string[]): ConflictCluster[] {
  multiClusters.sort((a, b) => b.nodeIds.length - a.nodeIds.length);
  if (singletonIds.length > 0) multiClusters.push({ label: 'Other', nodeIds: singletonIds });
  return multiClusters;
}
