// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Refactored to reduce cyclomatic complexity

import type {
  ArgumentNetworkNode,
  ArgumentNetworkEdge,
  CommitmentStore,
  ConvergenceIssue,
  ConvergenceTracker,
} from '@lib/debate/types';

const MAX_ISSUES = 6;
const MIN_CLAIMS_PER_ISSUE = 2;

interface ArgumentNetwork {
  nodes: ArgumentNetworkNode[];
  edges: ArgumentNetworkEdge[];
}

// ── Issue extraction ──────────────────────────────────

interface IssueCandidate {
  taxonomy_ref: string;
  label: string;
  claim_count: number;
  claim_ids: string[];
}

/**
 * Group AN nodes by taxonomy_ref, rank by claim count.
 * Returns all candidates (caller decides how many to display).
 */
export function extractIssuesFromAN(
  an: ArgumentNetwork,
  getLabelForId: (id: string) => string,
): IssueCandidate[] {
  const groups = new Map<string, Set<string>>();

  for (const node of an.nodes) {
    addNodeToGroups(groups, node);
  }

  // Expand each cluster to include cross-speaker claims connected by
  // attack/support edges. Without this, POV-specific taxonomy refs produce
  // single-speaker clusters and computeConvergence returns 0.5 permanently.
  const nodeById = new Map(an.nodes.map(n => [n.id, n]));
  const adjacency = new Map<string, string[]>();
  for (const e of an.edges) {
    if (e.type !== 'attacks' && e.type !== 'supports') continue;
    addEdge(adjacency, e.source, e.target);
    addEdge(adjacency, e.target, e.source);
  }

  for (const [, claimSet] of groups) {
    const seeds = [...claimSet];
    for (const seed of seeds) {
      expandClaimSet(nodeById, adjacency, claimSet, seed);
    }
  }

  return buildIssueCandidates(groups, getLabelForId);
}

/** Add a node's taxonomy refs to the groups map. */
function addNodeToGroups(groups: Map<string, Set<string>>, node: ArgumentNetworkNode): void {
  if (node.taxonomy_refs.length === 0) {
    addNodeToGroup(groups, '_general', node.id);
  } else {
    for (const ref of node.taxonomy_refs) {
      addNodeToGroup(groups, ref, node.id);
    }
  }
}

/** Helper to add a node id to a group (creating the group if needed). */
function addNodeToGroup(groups: Map<string, Set<string>>, ref: string, nodeId: string): void {
  const existing = groups.get(ref);
  if (existing) {
    existing.add(nodeId);
  } else {
    groups.set(ref, new Set([nodeId]));
  }
}

function addEdge(adjacency: Map<string, string[]>, source: string, target: string): void {
  adjacency.set(source, adjacency.get(source) ?? []);
  adjacency.get(source)!.push(target);
}

function expandClaimSet(
  nodeById: Map<string, ArgumentNetworkNode>,
  adjacency: Map<string, string[]>,
  claimSet: Set<string>,
  seed: string,
): void {
  const seedNode = nodeById.get(seed);
  if (!seedNode) return;
  for (const neighbor of adjacency.get(seed) ?? []) {
    const neighborNode = nodeById.get(neighbor);
    if (!neighborNode || neighborNode.speaker === seedNode.speaker) continue;
    claimSet.add(neighbor);
  }
}

function buildIssueCandidates(
  groups: Map<string, Set<string>>,
  getLabelForId: (id: string) => string,
): IssueCandidate[] {
  const candidates: IssueCandidate[] = [];
  
  for (const [ref, claimSet] of groups) {
    const claimIds = [...claimSet];
    if (claimIds.length < MIN_CLAIMS_PER_ISSUE) continue;
    const label = ref === '_general' ? 'General' : (getLabelForId(ref) || ref);
    candidates.push({
      taxonomy_ref: ref === '_general' ? '' : ref,
      label,
      claim_count: claimIds.length,
      claim_ids: claimIds,
    });
  }

  candidates.sort((a, b) => b.claim_count - a.claim_count);
  return candidates;
}

// ── Convergence scoring ───────────────────────────────

/**
 * Compute convergence score (0–1) for a set of claims.
 *
 * Three signals, weighted:
 *   0.40 — Cross-speaker support ratio
 *   0.35 — Concession rate
 *   0.25 — Stance alignment (speaker pairs with mutual support)
 */
export function computeConvergence(
  an: ArgumentNetwork,
  commitments: Record<string, CommitmentStore>,
  claimIds: string[],
): number {
  const claimSet = new Set(claimIds);
  const claimNodes = an.nodes.filter(n => claimSet.has(n.id));
  if (claimNodes.length === 0) return 0;

  const speakerClaims = buildSpeakerClaimsMap(claimNodes);
  const speakers = getActiveSpeakers(speakerClaims);
  
  if (speakers.length < 2) return 0.5; // Only one speaker on this issue — neutral baseline

  const crossSupports = countCrossSpeakerSupports(an, claimSet, speakers);
  const crossAttacks = countCrossSpeakerAttacks(an, claimSet, speakers);
  const supportRatio = calculateSupportRatio(crossSupports, crossAttacks);

  const concessionRate = calculateConcessionRate(speakers, commitments, claimSet);
  const alignment = calculateStanceAlignment(an, claimSet, speakers);

  return Math.min(1, 0.4 * supportRatio + 0.35 * concessionRate + 0.25 * alignment);
}

function buildSpeakerClaimsMap(claimNodes: ArgumentNetworkNode[]): Map<string, Set<string>> {
  const speakerClaims = new Map<string, Set<string>>();
  for (const node of claimNodes) {
    const existing = speakerClaims.get(node.speaker);
    if (existing) {
      existing.add(node.id);
    } else {
      speakerClaims.set(node.speaker, new Set([node.id]));
    }
  }
  return speakerClaims;
}

function getActiveSpeakers(speakerClaims: Map<string, Set<string>>): string[] {
  return [...speakerClaims.keys()].filter(s => s !== 'system');
}

function countCrossSpeakerSupports(
  an: ArgumentNetwork,
  claimSet: Set<string>,
  speakers: string[],
): number {
  let crossSupports = 0;
  for (const edge of an.edges) {
    if (!claimSet.has(edge.source) && !claimSet.has(edge.target)) continue;
    const srcNode = an.nodes.find(n => n.id === edge.source);
    const tgtNode = an.nodes.find(n => n.id === edge.target);
    if (!srcNode || !tgtNode || srcNode.speaker === tgtNode.speaker) continue;
    if (srcNode.speaker === 'system' || tgtNode.speaker === 'system') continue;
    if (edge.type === 'supports') crossSupports++;
  }
  return crossSupports;
}

function countCrossSpeakerAttacks(
  an: ArgumentNetwork,
  claimSet: Set<string>,
  speakers: string[],
): number {
  let crossAttacks = 0;
  for (const edge of an.edges) {
    if (!claimSet.has(edge.source) && !claimSet.has(edge.target)) continue;
    const srcNode = an.nodes.find(n => n.id === edge.source);
    const tgtNode = an.nodes.find(n => n.id === edge.target);
    if (!srcNode || !tgtNode || srcNode.speaker === tgtNode.speaker) continue;
    if (srcNode.speaker === 'system' || tgtNode.speaker === 'system') continue;
    if (edge.type === 'attacks') crossAttacks++;
  }
  return crossAttacks;
}

function calculateSupportRatio(crossSupports: number, crossAttacks: number): number {
  const totalCross = crossSupports + crossAttacks;
  return totalCross === 0 ? 0.5 : crossSupports / totalCross;
}

function calculateConcessionRate(
  speakers: string[],
  commitments: Record<string, CommitmentStore>,
  claimSet: Set<string>,
): number {
  let concessions = 0;
  for (const speaker of speakers) {
    const store = commitments[speaker];
    if (!store) continue;
    for (const cid of store.conceded) {
      if (claimSet.has(cid)) concessions++;
    }
  }
  return concessions / Math.max(1, speakers.length);
}

function calculateStanceAlignment(
  an: ArgumentNetwork,
  claimSet: Set<string>,
  speakers: string[],
): number {
  let pairsWithSupport = 0;
  let totalPairs = 0;
  for (let i = 0; i < speakers.length; i++) {
    for (let j = i + 1; j < speakers.length; j++) {
      totalPairs++;
      const si = speakers[i];
      const sj = speakers[j];
      if (hasCrossSpeakerSupport(an, claimSet, si, sj)) pairsWithSupport++;
    }
  }
  return pairsWithSupport / Math.max(1, totalPairs);
}

function hasCrossSpeakerSupport(
  an: ArgumentNetwork,
  claimSet: Set<string>,
  si: string,
  sj: string,
): boolean {
  return an.edges.some(e => {
    if (e.type !== 'supports') return false;
    const src = an.nodes.find(n => n.id === e.source);
    const tgt = an.nodes.find(n => n.id === e.target);
    if (!src || !tgt) return false;
    return (
      (src.speaker === si && tgt.speaker === sj) ||
      (src.speaker === sj && tgt.speaker === si)
    ) && (claimSet.has(e.source) || claimSet.has(e.target));
  });
}

// ── Tracker update ────────────────────────────────────

/**
 * Recompute convergence for all tracked issues and refresh the available list.
 * Called after each extractClaimsAndUpdateAN pass.
 */
export function updateConvergenceTracker(
  tracker: ConvergenceTracker | undefined,
  an: ArgumentNetwork,
  commitments: Record<string, CommitmentStore>,
  currentTurn: number,
  getLabelForId: (id: string) => string,
): ConvergenceTracker {
  const allCandidates = extractIssuesFromAN(an, getLabelForId);

  if (!tracker || tracker.issues.length === 0) {
    const top = allCandidates.slice(0, MAX_ISSUES);
    const issues = top.map((c, i) => createConvergenceIssue(i, c, an, commitments, currentTurn));
    const trackedRefs = new Set(issues.map(i => i.taxonomy_ref || ''));
    return {
      issues,
      available_issues: allCandidates.filter(c => !trackedRefs.has(c.taxonomy_ref)).slice(0, 20),
      last_updated_turn: currentTurn,
    };
  }

  // Update existing issues — refresh claim_ids and recompute scores
  const candidateMap = new Map(allCandidates.map(c => [c.taxonomy_ref, c]));
  const updatedIssues = tracker.issues.map(issue => updateExistingIssue(issue, candidateMap, an, commitments, currentTurn));

  // Auto-fill up to MAX_ISSUES if new candidates are available
  const trackedRefs = new Set(updatedIssues.map(i => i.taxonomy_ref || ''));
  const untracked = allCandidates.filter(c => !trackedRefs.has(c.taxonomy_ref));
  let nextId = Math.max(0, ...updatedIssues.map(i => parseInt(i.id.replace('ci-', '')) || 0)) + 1;
  
  while (updatedIssues.length < MAX_ISSUES && untracked.length > 0) {
    const candidate = untracked.shift()!;
    const score = computeConvergence(an, commitments, candidate.claim_ids);
    updatedIssues.push({
      id: `ci-${nextId++}`,
      label: candidate.label,
      taxonomy_ref: candidate.taxonomy_ref || null,
      convergence: score,
      claim_ids: candidate.claim_ids,
      history: [{ turn: currentTurn, value: score }],
    });
    trackedRefs.add(candidate.taxonomy_ref);
  }

  return {
    issues: updatedIssues,
    available_issues: untracked.map(c => ({ taxonomy_ref: c.taxonomy_ref, label: c.label, claim_count: c.claim_count })).slice(0, 20),
    last_updated_turn: currentTurn,
  };
}

function createConvergenceIssue(
  index: number,
  candidate: IssueCandidate,
  an: ArgumentNetwork,
  commitments: Record<string, CommitmentStore>,
  currentTurn: number,
): ConvergenceIssue {
  const score = computeConvergence(an, commitments, candidate.claim_ids);
  return {
    id: `ci-${index}`,
    label: candidate.label,
    taxonomy_ref: candidate.taxonomy_ref || null,
    convergence: score,
    claim_ids: candidate.claim_ids,
    history: [{ turn: currentTurn, value: score }],
  };
}

function updateExistingIssue(
  issue: ConvergenceIssue,
  candidateMap: Map<string, IssueCandidate>,
  an: ArgumentNetwork,
  commitments: Record<string, CommitmentStore>,
  currentTurn: number,
): ConvergenceIssue {
  const ref = issue.taxonomy_ref || '';
  const candidate = candidateMap.get(ref);
  const claimIds = candidate?.claim_ids || issue.claim_ids;
  const score = computeConvergence(an, commitments, claimIds);
  return {
    ...issue,
    claim_ids: claimIds,
    convergence: score,
    history: [...issue.history, { turn: currentTurn, value: score }],
  };
}

// ── Issue swap ────────────────────────────────────────

let _nextId = 100;

export function swapIssue(
  tracker: ConvergenceTracker,
  removeId: string,
  addTaxonomyRef: string,
  addLabel: string,
  an: ArgumentNetwork,
  commitments: Record<string, CommitmentStore>,
  currentTurn: number,
): ConvergenceTracker {
  const removed = tracker.issues.find(i => i.id === removeId);
  const remaining = tracker.issues.filter(i => i.id !== removeId);

  const claimIds = findClaimIdsForNewIssue(an, addTaxonomyRef);
  const score = computeConvergence(an, commitments, claimIds);
  
  const newIssue: ConvergenceIssue = {
    id: `ci-${_nextId++}`,
    label: addLabel,
    taxonomy_ref: addTaxonomyRef || null,
    convergence: score,
    claim_ids: claimIds,
    history: [{ turn: currentTurn, value: score }],
  };

  const issues = [...remaining, newIssue];
  const trackedRefs = new Set(issues.map(i => i.taxonomy_ref || ''));

  // Put the removed issue back in available
  const available = tracker.available_issues.filter(a => a.taxonomy_ref !== addTaxonomyRef);
  if (removed) {
    available.push({
      taxonomy_ref: removed.taxonomy_ref || '',
      label: removed.label,
      claim_count: removed.claim_ids.length,
    });
  }

  return {
    issues,
    available_issues: available.filter(a => !trackedRefs.has(a.taxonomy_ref)).slice(0, 20),
    last_updated_turn: currentTurn,
  };
}

function findClaimIdsForNewIssue(an: ArgumentNetwork, addTaxonomyRef: string): string[] {
  return an.nodes
    .filter(n => addTaxonomyRef ? n.taxonomy_refs.includes(addTaxonomyRef) : n.taxonomy_refs.length === 0)
    .map(n => n.id);
}
