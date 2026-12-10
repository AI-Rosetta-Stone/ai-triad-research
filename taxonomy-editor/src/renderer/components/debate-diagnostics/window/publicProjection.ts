// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1835: the shapes a public (community) debate carries instead of `diagnostics` and the full gap fields,
 * per TaxonomyServer's PUBLIC SHAPES (t/1832#10, built to Security's ruling t/1832#8). Everything is optional:
 * a desktop debate has the full fields and none of these.
 */

import type { DebateSession } from '../../../types/debate';

export interface PublicExtractionTrace {
  entry_id: string; round: number; speaker: string; status: string;
  attempt_count: number; response_chars: number; response_truncated?: boolean;
  candidates_proposed: number; candidates_accepted: number; candidates_rejected: number;
  rejection_reasons: Record<string, number>;
  rejected_overlap_pcts?: number[];
  max_overlap_vs_existing?: number;
  an_node_count_before?: number; an_node_count_after?: number;
  an_nodes_added_ids?: string[];
  attribution_attributed?: number; attribution_unattributed?: number;
  attribution_missing_embedding?: number; attribution_novel_argument?: number;
  attribution_decisions?: { claim_id: string; primary_ref?: string; attribution_confidence?: number; secondary_refs_count?: number }[];
}

export type GapLayer = 'beliefs' | 'desires' | 'intentions';
export interface PublicGapAnalysis {
  bdi_balance?: Record<string, Partial<Record<GapLayer, { node_count: number; cited_count: number }>>>;
  /** Present only on the full (desktop) analysis. */
  summary?: unknown;
}

interface PublicFields {
  extraction_trace_public?: PublicExtractionTrace[];
  gap_injections_count?: number;
  cross_cutting_proposals_count?: number;
  taxonomy_gap_analysis?: PublicGapAnalysis;
}
const pub = (d: DebateSession): PublicFields => d as unknown as PublicFields;

/** The per-turn extraction traces of a public debate, transcript order ([] when absent). */
export function publicExtractionTraces(d: DebateSession): PublicExtractionTrace[] {
  const t = pub(d).extraction_trace_public;
  return Array.isArray(t) ? t : [];
}

/** True when the debate carries the full diagnostics extraction traces (desktop or the owner's own copy). */
export function hasDiagnosticsExtraction(d: DebateSession): boolean {
  return Object.values(d.diagnostics?.entries ?? {}).some(e => !!e.extraction_trace);
}

export interface GapCounts {
  injections: number | undefined;
  proposals: number | undefined;
  /** One row per camp: the node and cited counts per BDI layer. */
  balance: { pov: string; layers: Partial<Record<GapLayer, { node_count: number; cited_count: number }>> }[];
}

/** Counts-only gaps: the analysis has no `summary` (the full one does), or only the counts keys exist. */
export function isCountsOnlyGaps(d: DebateSession): boolean {
  const p = pub(d);
  const a = p.taxonomy_gap_analysis;
  if (a) return a.summary === undefined;
  return typeof p.gap_injections_count === 'number' || typeof p.cross_cutting_proposals_count === 'number';
}

export function gapCounts(d: DebateSession): GapCounts {
  const p = pub(d);
  const bal = p.taxonomy_gap_analysis?.bdi_balance ?? {};
  return {
    injections: typeof p.gap_injections_count === 'number' ? p.gap_injections_count : undefined,
    proposals: typeof p.cross_cutting_proposals_count === 'number' ? p.cross_cutting_proposals_count : undefined,
    balance: Object.entries(bal).map(([pov, layers]) => ({ pov, layers: layers ?? {} })),
  };
}

/** Whether the Gaps item has anything to show: the full fields, or any public count. */
export function hasGapData(d: DebateSession): boolean {
  const p = pub(d);
  return !!(d.taxonomy_gap_analysis
    || (d.gap_injections && d.gap_injections.length > 0)
    || (d.cross_cutting_proposals && d.cross_cutting_proposals.length > 0)
    || (p.gap_injections_count ?? 0) > 0
    || (p.cross_cutting_proposals_count ?? 0) > 0);
}
