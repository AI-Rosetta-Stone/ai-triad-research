// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What HarvestDialog loads for a harvest, as plain functions (t/1587, t/1576). Moved out of
// HarvestDialog.tsx; no React. The dialog keeps the effects, the state setters and the QBAF
// flag read, and calls these with what it read.

import { POV_KEYS } from '@lib/debate/types';
import { allNodesById, allPovNodeIds, resolveNodeId } from '../../hooks/useTaxonomyStore/superseded';
import type { PovNode } from '../../types/taxonomy';
import type { CampSlice } from '@lib/debate/campSlice';
import {
  extractConflictCandidates,
  extractSteelmanCandidates,
  extractVerdictCandidates,
  extractConceptCandidates,
} from '../../utils/harvestUtils';
import type {
  HarvestConflictItem,
  HarvestSteelmanItem,
  HarvestVerdictItem,
  HarvestConceptItem,
} from '../../utils/harvestUtils';
import type {
  AnNodes, ConcessionUpdate, HarvestCandidates, NodeLabelFn, TaxState, TaxonomyModification, TaxonomyProposal,
} from './harvestDialogTypes';
import { campFile, campKeysOf } from '../../hooks/useTaxonomyStore/campFiles'; // t/2674 PR1

export const CONCESSION_THRESHOLD = 3.0;
const CONCESSION_MIN_DEBATES = 2;
const CONCESSION_WEIGHTS: Record<string, number> = { full: 1.0, conditional: 0.5, tactical: 0.0 };
const HARVEST_STRENGTH_THRESHOLD = 0.7;

type DebateArg = Parameters<typeof extractConflictCandidates>[0];
type History = NonNullable<PovNode['concession_history']>;

/** The label of a node cited by the debate: superseded POV nodes included (t/4355), then situations. */
export function nodeLabelFor(taxState: TaxState, id: string): string | null {
  const node = allNodesById(taxState).get(id);
  if (node) return node.label;
  const ccNode = taxState.situations?.nodes?.find(n => n.id === id);
  return ccNode?.label || null;
}

/** Every POV node id (superseded included) plus every situation id. */
export function collectAllNodeIds(taxState: TaxState): Set<string> {
  const ids = allPovNodeIds(taxState);
  for (const n of taxState.situations?.nodes || []) ids.add(n.id);
  return ids;
}

/** Lower-cased labels of every node, for the "already exists" check on proposed concepts. */
export function collectExistingLabels(taxState: TaxState): Set<string> {
  const labels = new Set<string>();
  for (const pov of campKeysOf(taxState)) {
    for (const n of campFile(taxState, pov)?.nodes || []) labels.add(n.label.toLowerCase());
  }
  for (const n of taxState.situations?.nodes || []) labels.add(n.label.toLowerCase());
  return labels;
}

// --- Concession candidates ---

function* nodesWithHistory(taxState: TaxState): Generator<{ node: PovNode; history: History }> {
  for (const pov of campKeysOf(taxState)) {
    const file = campFile(taxState, pov);
    if (!file?.nodes) continue;
    for (const node of file.nodes) {
      const history = node.concession_history;
      if (!Array.isArray(history) || history.length === 0) continue;
      yield { node, history };
    }
  }
}

function concessionUpdateType(weightedScore: number): ConcessionUpdate['updateType'] {
  if (weightedScore >= 6.0) return 'retire';
  return weightedScore >= 4.5 ? 'weaken' : 'qualify';
}

/** The most frequent BDI layer in a history; 'belief' when there is none. */
function topBdiLayer(history: History): string {
  const counts = history.reduce((acc, r) => {
    acc[r.bdi_impact] = (acc[r.bdi_impact] ?? 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'belief';
}

function concessionUpdateFor(node: PovNode, history: History, id: string): ConcessionUpdate | null {
  const weightedScore = history.reduce((sum, r) => sum + (CONCESSION_WEIGHTS[r.concession_type] ?? 0), 0);
  const distinctDebates = new Set(history.map(r => r.debate_id)).size;
  if (weightedScore < CONCESSION_THRESHOLD || distinctDebates < CONCESSION_MIN_DEBATES) return null;
  return {
    id,
    nodeId: node.id,
    nodeLabel: node.label,
    nodeDescription: node.description,
    updateType: concessionUpdateType(weightedScore),
    bdiLayer: topBdiLayer(history),
    weightedScore,
    distinctDebates,
    concessions: history.map(r => ({
      text: r.text,
      speaker: r.speaker,
      concededTo: r.conceded_to,
      debateId: r.debate_id,
      type: r.concession_type,
    })),
    checked: true,
  };
}

export function buildConcessionCandidates(taxState: TaxState): ConcessionUpdate[] {
  const candidates: ConcessionUpdate[] = [];
  for (const { node, history } of nodesWithHistory(taxState)) {
    const update = concessionUpdateFor(node, history, `hc-${candidates.length}`);
    if (update) candidates.push(update);
  }
  return candidates;
}

// --- Synthesis metadata ---

export function parseSynthesisMetadata(
  synthMeta: Record<string, unknown>,
  getNodeLabel: (id: string) => string | null,
): { proposals: TaxonomyProposal[]; modifications: TaxonomyModification[] } {
  type RawProposal = { label: string; description: string; pov: string; category: string; rationale: string; source_claims?: string[] };
  type RawMod = { node_id: string; modification_type: string; suggested_change: string; rationale: string; source_claims?: string[] };

  const rawProposals = synthMeta.taxonomy_proposals as RawProposal[] | undefined;
  const proposals: TaxonomyProposal[] = Array.isArray(rawProposals)
    ? rawProposals.map((p, i) => ({
        id: `hp-${i}`,
        label: p.label ?? '',
        description: p.description ?? '',
        pov: p.pov ?? 'situations',
        category: p.category ?? 'Intentions',
        rationale: p.rationale ?? '',
        sourceClaims: p.source_claims ?? [],
        checked: true,
      }))
    : [];

  const rawMods = synthMeta.taxonomy_modifications as RawMod[] | undefined;
  const modifications: TaxonomyModification[] = Array.isArray(rawMods)
    ? rawMods.map((m, i) => ({
        id: `hm-${i}`,
        nodeId: m.node_id ?? '',
        nodeLabel: getNodeLabel(m.node_id) || m.node_id,
        modificationType: m.modification_type ?? 'refine_description',
        suggestedChange: m.suggested_change ?? '',
        rationale: m.rationale ?? '',
        sourceClaims: m.source_claims ?? [],
        checked: true,
      }))
    : [];

  return { proposals, modifications };
}

/** The synthesis block of the debate's concluding entry, if it has one. */
function synthesisMetaOf(activeDebate: DebateArg): Record<string, unknown> | undefined {
  const synthEntry = activeDebate.transcript.find(e => e.type === 'concluding');
  return (synthEntry?.metadata as Record<string, unknown>)?.synthesis as Record<string, unknown> | undefined;
}

// --- QBAF ---

/** Q-15: unchecks conflicts whose related argument-network nodes average below the strength threshold. */
export function applyQbafPreuncheck(conflicts: HarvestConflictItem[], anNodes: AnNodes): void {
  for (const item of conflicts) {
    const relatedNodes = anNodes.filter(n =>
      item.linkedNodes.some(ln => n.taxonomy_refs.includes(ln)),
    );
    const avgStrength = relatedNodes.length > 0
      ? relatedNodes.reduce((sum, n) => sum + (n.computed_strength ?? 0.5), 0) / relatedNodes.length
      : 0.5;
    if (avgStrength < HARVEST_STRENGTH_THRESHOLD) {
      item.checked = false;
    }
  }
}

function preuncheckLowStrength(conflicts: HarvestConflictItem[], activeDebate: DebateArg, qbafEnabled: boolean): void {
  const anNodes: AnNodes = activeDebate.argument_network?.nodes ?? [];
  if (qbafEnabled && anNodes.some(n => n.computed_strength != null)) {
    applyQbafPreuncheck(conflicts, anNodes);
  }
}

/** A steelman is written onto its node; a superseded target is read-only history, so write to the survivor (t/4355). */
function resolveSteelmanSurvivors(
  steelmans: HarvestSteelmanItem[], taxState: TaxState, getNodeLabel: NodeLabelFn,
): HarvestSteelmanItem[] {
  return steelmans.map(s => {
    const survivor = resolveNodeId(taxState, s.targetNodeId);
    return survivor === s.targetNodeId ? s : { ...s, targetNodeId: survivor, targetNodeLabel: getNodeLabel(survivor) || survivor };
  });
}

// --- Loading ---

/** File mode: use the pre-computed harvest data directly. */
export function fileCandidates(fileData: Record<string, unknown>) {
  return {
    conflicts: (fileData.conflicts as HarvestConflictItem[]) || [],
    steelmans: (fileData.steelmans as HarvestSteelmanItem[]) || [],
    verdicts: (fileData.verdicts as HarvestVerdictItem[]) || [],
    concepts: (fileData.concepts as HarvestConceptItem[]) || [],
  };
}

/** Debate mode: extract every candidate list from the active debate and the taxonomy. */
export function debateCandidates(
  activeDebate: DebateArg, taxState: TaxState, getNodeLabel: NodeLabelFn, allNodeIds: Set<string>, qbafEnabled: boolean,
  camps: CampSlice,   // t/2778: the steelman and concept candidates read the topic's camps
): HarvestCandidates {
  const conflicts = extractConflictCandidates(activeDebate);
  preuncheckLowStrength(conflicts, activeDebate, qbafEnabled);
  const synthMeta = synthesisMetaOf(activeDebate);
  return {
    conflicts,
    steelmans: resolveSteelmanSurvivors(extractSteelmanCandidates(activeDebate, getNodeLabel, camps), taxState, getNodeLabel),
    verdicts: extractVerdictCandidates(activeDebate),
    concepts: extractConceptCandidates(activeDebate, allNodeIds, camps),
    concessionUpdates: buildConcessionCandidates(taxState),
    synthesis: synthMeta ? parseSynthesisMetadata(synthMeta, getNodeLabel) : null,
  };
}

// --- Dialog summaries ---

export interface CheckableLists {
  conflicts: { checked: boolean }[];
  steelmans: { checked: boolean }[];
  verdicts: { checked: boolean }[];
  concepts: { checked: boolean }[];
  modifications: { checked: boolean }[];
}

/** How many items are checked across the lists the Apply button counts. */
export function checkedItemCount(l: CheckableLists): number {
  return [l.conflicts, l.steelmans, l.verdicts, l.concepts, l.modifications]
    .reduce((sum, list) => sum + list.filter(i => i.checked).length, 0);
}

/** True when a checked item still lacks the AI-generated text Apply needs. */
export function needsGenerationFor(
  conflicts: HarvestConflictItem[], steelmans: HarvestSteelmanItem[], concepts: HarvestConceptItem[],
): boolean {
  return conflicts.some(c => c.checked && !c.generatedLabel) ||
    steelmans.some(s => s.checked && !s.proposedSteelman) ||
    concepts.some(c => c.checked && !c.suggestedLabel);
}

/** True when nothing at all was found to harvest. */
export function nothingToHarvest(lists: Record<string, unknown[]>): boolean {
  return Object.values(lists).every(list => list.length === 0);
}
