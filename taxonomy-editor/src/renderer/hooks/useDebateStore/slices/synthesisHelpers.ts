// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1880 (t/1576#21): pure helpers split out of synthesisSlice.ts so every function stays at cyclomatic complexity <= 10.
// Each body moved verbatim from the slice (behaviour-preserving, ADR-007 split pattern). No store access, no recorder:
// the effectful passes and their catch blocks (with the inline ADR-003 record() calls) stay in synthesisSlice.ts.

import { storeSeatLabel } from '../shared/storeSeatLabel';
import type { DebateSession, SpeakerId, TranscriptEntry } from '../../../types/debate';
import { POV_KEYS } from '../../../types/debate';
import type { ArgumentNetworkNode } from '@lib/debate/types';
import { computeNodeEngagement, type EngagementTranscriptEntry } from '@lib/debate/reflectionScope';
import { POV_PREFIXES } from '@lib/debate/nodeIdUtils';
import { getTaxonomyContext } from '../shared/taxonomyContext';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { campFile, campKeysOf, type CampFileState } from '../../useTaxonomyStore/campFiles';
import { storeSeatKeys } from '../shared/storeSeats';

type PoverId = Exclude<SpeakerId, 'user'>;

/** Display label for a speaker in a context-compression transcript: the moderator, the system, or the POV's label. */
export function speakerLabel(speaker: string): string {
  return speaker === 'user' ? 'Moderator'
    : speaker === 'system' ? 'System'
    : storeSeatLabel(speaker);
}

/** compressOldTranscript: which entries to summarise (all but the last 8, after the last summary), or null when there is nothing worth compressing. */
export function selectEntriesToCompress(debate: DebateSession): TranscriptEntry[] | null {
  const transcript = debate.transcript;
  // Only compress if there are enough entries (keep last 8, compress the rest)
  const KEEP_RECENT = 8;
  const MIN_TO_COMPRESS = 12;
  if (transcript.length < MIN_TO_COMPRESS) return null;

  // Find entries that haven't been summarized yet
  const summaries = debate.context_summaries ?? [];
  const lastSummaryIdx = summaries.length > 0
    ? transcript.findIndex((e) => e.id === summaries[summaries.length - 1].up_to_entry_id)
    : -1;
  const startIdx = lastSummaryIdx + 1;
  const endIdx = transcript.length - KEEP_RECENT;
  if (endIdx <= startIdx) return null; // Nothing to compress

  const toCompress = transcript.slice(startIdx, endIdx);
  if (toCompress.length < 4) return null; // Not enough to bother
  return toCompress;
}

export function formatEntriesForCompression(toCompress: TranscriptEntry[]): string {
  return toCompress.map((e) => `${speakerLabel(e.speaker)} [${e.type}]: ${e.content}`).join('\n\n');
}

/** The non-LLM summary used when the model's context window overflowed. */
export function fallbackCompressionSummary(toCompress: TranscriptEntry[]): string {
  return toCompress.map((e) => {
    const snippet = e.content.length > 120 ? e.content.slice(0, 120) + '...' : e.content;
    return `- ${speakerLabel(e.speaker)} (${e.type}): ${snippet}`;
  }).join('\n');
}

export function isContextOverflowError(err: unknown): boolean {
  const errCode = (err as Record<string, unknown> | null)?.errorCode;
  return errCode === 'context_too_long'
    || String(err).includes('context_too_long')
    || String(err).includes('context window');
}

export type ProbingQuestion = { text: string; targets: string[] };

/** requestProbingQuestions: the questions in a reply — `{questions}`, a bare array, or the raw text as one question. */
export function normalizeProbingQuestions(parsed: { questions?: ProbingQuestion[] } | ProbingQuestion[] | null | undefined, text: string): ProbingQuestion[] {
  let questions: ProbingQuestion[] = [];
  if (parsed && typeof parsed === 'object' && 'questions' in parsed && Array.isArray(parsed.questions)) {
    questions = parsed.questions;
  } else if (Array.isArray(parsed)) {
    questions = parsed;
  }
  if (questions.length === 0) {
    questions = [{ text: text.trim(), targets: [] }];
  }
  return questions;
}

/** requestProbingQuestions: up to 20 taxonomy node lines ("[id] label") that no transcript entry references. */
export function unreferencedNodeLines(transcript: TranscriptEntry[]): string[] {
  const referencedNodes = new Set<string>();
  for (const entry of transcript) {
    for (const ref of entry.taxonomy_refs) {
      referencedNodes.add(ref.node_id);
    }
  }

  // Gather all taxonomy node IDs from all POVs
  const allNodeIds: string[] = [];
  for (const pov of campKeysOf(useTaxonomyStore.getState())) {
    const ctx = getTaxonomyContext(pov);
    for (const n of ctx.povNodes) allNodeIds.push(`[${n.id}] ${n.label}`);
  }
  const ccCtx = getTaxonomyContext(storeSeatKeys()[0]); // situations are the same from any POV
  for (const n of ccCtx.situationNodes) allNodeIds.push(`[${n.id}] ${n.label}`);

  return allNodeIds.filter((desc) => {
    const match = desc.match(/^\[([^\]]+)\]/);
    return match && !referencedNodes.has(match[1]);
  }).slice(0, 20); // Limit to keep prompt reasonable
}

/** Missing-arguments pass: one "[id] label (category) — pov" line per taxonomy node, in POV order. */
export function taxonomySummaryLines(): string[] {
  const summaryLines: string[] = [];
  for (const pov of campKeysOf(useTaxonomyStore.getState())) {
    const ctx = getTaxonomyContext(pov);
    for (const n of ctx.povNodes) {
      summaryLines.push(`[${n.id}] ${n.label} (${n.category ?? 'unknown'}) — ${pov}`);
    }
  }
  return summaryLines;
}

/** A parsed list field capped at `cap` entries, or undefined when the reply has no such array. */
export function cappedList(parsed: Record<string, unknown> | null | undefined, key: string, cap: number): unknown[] | undefined {
  const list = parsed?.[key];
  return list && Array.isArray(list) ? list.slice(0, cap) : undefined;
}

export type ReferencedNode = { id: string; label: string; pov: string; category: string; description: string };

/** Taxonomy-refinement pass: every node id the transcript cites. */
export function collectReferencedNodeIds(transcript: TranscriptEntry[]): Set<string> {
  const refIds = new Set<string>();
  for (const entry of transcript) {
    for (const ref of entry.taxonomy_refs ?? []) {
      refIds.add(ref.node_id);
    }
  }
  return refIds;
}

/** Resolve cited ids to full node data, POV by POV. */
export function resolveReferencedNodes(refIds: Set<string>): ReferencedNode[] {
  const referencedNodes: ReferencedNode[] = [];
  for (const pov of campKeysOf(useTaxonomyStore.getState())) {
    const ctx = getTaxonomyContext(pov);
    for (const n of ctx.povNodes) {
      if (refIds.has(n.id)) {
        referencedNodes.push({
          id: n.id,
          label: n.label,
          pov,
          category: n.category ?? 'unknown',
          description: n.description,
        });
      }
    }
  }
  return referencedNodes;
}

/**
 * Rank by engagement before the 25-node cap (t/3512) — mirrors the engine path so both
 * review the nodes the debate actually tested, not whatever the POV file listed first.
 */
export function rankByEngagement(referencedNodes: ReferencedNode[], debate: DebateSession): void {
  const refEngagement = new Map<string, number>();
  for (const povPrefix of Object.keys(POV_PREFIXES)) {
    for (const e of computeNodeEngagement({
      transcript: debate.transcript as unknown as EngagementTranscriptEntry[],
      anNodes: debate.argument_network?.nodes ?? [],
      anEdges: debate.argument_network?.edges ?? [],
    }, povPrefix)) {
      refEngagement.set(e.nodeId, e.score);
    }
  }
  referencedNodes.sort((a, b) => (refEngagement.get(b.id) ?? 0) - (refEngagement.get(a.id) ?? 0) || a.id.localeCompare(b.id));
}

/** The argument-map summary for the refinement prompt (first 30 nodes with their attack/support counts). */
export function argumentNetworkSummary(an: DebateSession['argument_network']): string {
  if (!(an && an.nodes.length > 0)) return '(no argument network)';
  const anLines = an.nodes.slice(0, 30).map(n => {
    const attacks = an.edges.filter(e => e.target === n.id && e.type === 'attacks');
    const supports = an.edges.filter(e => e.target === n.id && e.type === 'supports');
    let line = `${n.id} (${n.speaker}): "${n.text}"`;
    if (attacks.length) line += ` [attacked ${attacks.length}x]`;
    if (supports.length) line += ` [supported ${supports.length}x]`;
    return line;
  });
  return anLines.join('\n');
}

/** Cross-cutting promotion: the agreements three or more POVs share, from the concluding entry's synthesis. */
export function threeWayAgreements(debate: DebateSession | null | undefined): { point: string; povers?: string[] }[] {
  const synthEntry = debate?.transcript.find(e => e.type === 'concluding');
  const synthData = (synthEntry?.metadata as Record<string, unknown>)?.synthesis as Record<string, unknown> | undefined;
  return ((synthData?.areas_of_agreement ?? []) as { point: string; povers?: string[] }[])
    .filter(a => (a.povers?.length ?? 0) >= 3);
}

/** Gap analysis: the taxonomy store's nodes per POV in the shape the analysis reads. */
export function gapTaxonomyNodes(
  taxState: CampFileState,
): Record<string, { id: string; label: string; category: string; description?: string }[]> {
  const taxonomyNodes: Record<string, { id: string; label: string; category: string; description?: string }[]> = {};
  for (const pov of campKeysOf(taxState)) {
    taxonomyNodes[pov] = (campFile(taxState, pov)?.nodes || []).map(n => ({
      id: n.id, label: n.label, category: n.category ?? 'unknown', description: n.description,
    }));
  }
  return taxonomyNodes;
}

type QbafResult = { computed_strength: number; qbaf_iterations: number; evidence_items: unknown[] };

export function evidenceVerificationStatus(strength: number): 'supported' | 'disputed' | 'unverifiable' {
  return strength >= 0.6 ? 'supported' : strength <= 0.4 ? 'disputed' : 'unverifiable';
}

/** Evidence QBAF: the node rewritten with its evidence-derived strength. */
export function withEvidenceStrength(node: ArgumentNetworkNode, result: QbafResult): ArgumentNetworkNode {
  return {
    ...node,
    base_strength: result.computed_strength,
    scoring_method: 'evidence_qbaf',
    verification_status: evidenceVerificationStatus(result.computed_strength),
    evidence_graph: {
      evidence_items: result.evidence_items,
      computed_strength: result.computed_strength,
      qbaf_iterations: result.qbaf_iterations,
    },
  } as ArgumentNetworkNode;
}

/** Lineage summary: what the debate's turns boosted, promoted, injected and cited. */
export interface LineageTallies {
  allBoosted: Set<string>;
  allPromoted: Set<string>;
  allInjected: Set<string>;
  allReferenced: Set<string>;
  turnsWithBoost: number;
}

type InjectionManifest = {
  lineage_boost?: { boostedNodeIds?: string[]; promotedNodeIds?: string[] };
  povNodeIds?: string[];
};

/** Fold one turn's injection manifest into the tallies. */
function tallyTurn(t: LineageTallies, entry: TranscriptEntry, manifest: InjectionManifest): void {
  for (const id of (entry.taxonomy_refs ?? []).map((r: { node_id: string }) => r.node_id)) t.allReferenced.add(id);
  for (const id of manifest.povNodeIds ?? []) t.allInjected.add(id);

  const lb = manifest.lineage_boost;
  if (lb) {
    t.turnsWithBoost++;
    for (const id of lb.boostedNodeIds ?? []) t.allBoosted.add(id);
    for (const id of lb.promotedNodeIds ?? []) t.allPromoted.add(id);
  }
}

export function tallyLineage(transcript: TranscriptEntry[]): LineageTallies {
  const t: LineageTallies = { allBoosted: new Set(), allPromoted: new Set(), allInjected: new Set(), allReferenced: new Set(), turnsWithBoost: 0 };

  for (const entry of transcript) {
    if (entry.type !== 'opening' && entry.type !== 'statement') continue;
    const manifest = (entry.metadata as Record<string, unknown>)?.injection_manifest as InjectionManifest | undefined;
    if (!manifest) continue;
    tallyTurn(t, entry, manifest);
  }
  return t;
}

export function lineageSummaryData(t: LineageTallies, debate: DebateSession): Record<string, unknown> {
  const promotedCited = [...t.allPromoted].filter(id => t.allReferenced.has(id));
  const promotedCitationRate = t.allPromoted.size > 0 ? promotedCited.length / t.allPromoted.size : 0;
  const baselineCitationRate = t.allInjected.size > 0 ? t.allReferenced.size / t.allInjected.size : 0;
  const frameLabels = debate.topic?.critique?.lineage_frame?.map(
    (f: { cluster_id: string; label?: string }) => f.label ?? f.cluster_id,
  ) ?? [];
  return {
    lineage_frame: frameLabels,
    turns_with_boost: t.turnsWithBoost,
    total_boosted: t.allBoosted.size,
    total_promoted: t.allPromoted.size,
    promoted_node_ids: [...t.allPromoted],
    promoted_cited: promotedCited.length,
    promoted_citation_rate: Math.round(promotedCitationRate * 1000) / 1000,
    baseline_citation_rate: Math.round(baselineCitationRate * 1000) / 1000,
    verdict: promotedCitationRate > 0.15 ? 'high_impact' : promotedCitationRate > 0.05 ? 'moderate_impact' : 'low_impact',
  };
}

/** Disagreement rendering: how a point's BDI layer maps to its resolution path. */
const BDI_RESOLVABILITY: Record<string, string> = { belief: 'resolvable_by_evidence', desire: 'negotiable_via_tradeoffs', intention: 'requires_term_clarification' };

export function resolutionPath(d: { bdi_layer?: string; resolvability?: string }): string | undefined {
  return (d.bdi_layer && BDI_RESOLVABILITY[d.bdi_layer]) || d.resolvability;
}

/** The AN node of the checked entry that shares most words with the selection, best first. */
export function rankFactCheckTargets<N extends { text: string }>(targetNodes: N[], selectedText: string): { node: N; overlap: number }[] {
  const checkedWords = new Set(selectedText.toLowerCase().split(/\s+/).filter(w => w.length > 3));
  return targetNodes
    .map(n => {
      const words = n.text.toLowerCase().split(/\s+/);
      const overlap = words.filter(w => checkedWords.has(w)).length;
      return { node: n, overlap };
    })
    .sort((a, b) => b.overlap - a.overlap);
}

/** The single point synthesised from a verdict when the model returned no usable points. */
export function verdictFallbackPoint(validated: { explanation?: string; verdict: string }): { text: string; type: 'attacks' | 'supports'; evidence_basis: string } {
  return {
    text: validated.explanation || `Fact-check verdict: ${validated.verdict}`,
    type: (validated.verdict === 'disputed' || validated.verdict === 'false') ? 'attacks' as const : 'supports' as const,
    evidence_basis: 'mixed',
  };
}
