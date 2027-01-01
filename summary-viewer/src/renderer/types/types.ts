// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

export type Theme = 'light' | 'dark' | 'bkc' | 'system';

export interface SourceInfo {
  id: string;
  title: string;
  sourceType: string;
  url: string | null;
  authors: string[];
  dateIngested: string;
  importTime: string;
  sourceTime: string;
  povTags: string[];
  topicTags: string[];
  oneLiner: string;
  hasSummary: boolean;
}

export interface KeyPoint {
  taxonomy_node_id: string | null;
  category: string;
  point: string;
  /** One quote (old summaries) or a list of them (t/3395 format; t/3435 accepts both). */
  verbatim?: string | string[];
  excerpt_context: string;
  stance: string;
  retrieval_confidence?: number;
  retrieval_low_confidence?: boolean;
  taxonomy_node_candidates?: Array<{ id: string; label: string; score: number }>;
  veto_reason?: string;
  /** t/3960: id of the fidelity.removed entry when the checker removed a sentence or the whole point from this key point. Absent on older summaries and on checked-unchanged ones. */
  shortened?: string;
}

/** One removed sentence, as kept by the t/3960 fidelity checker. */
export interface FidelityRemovedSentence {
  n: number;
  text: string;
  mark?: string;
  passage?: string;
  words?: string;
}

/** One removed entry: a sentence cut from a kept key point, or a whole key point (t/3960). */
export interface FidelityRemovedEntry {
  id?: string;
  camp?: string;
  original_index?: number;
  action?: string;
  sentences?: FidelityRemovedSentence[];
  key_point?: KeyPoint;
}

/** The t/3960 fidelity block on a summary. Absent on summaries made before the checker existed. */
export interface SummaryFidelity {
  note?: string;
  status?: string;
  model?: string;
  sentences?: number;
  not_checked?: number;
  removed?: FidelityRemovedEntry[];
}

export interface PovSummary {
  stance?: string;
  key_points: KeyPoint[];
}

export interface PipelineSummary {
  doc_id: string;
  taxonomy_version: string;
  generated_at: string;
  ai_model: string;
  temperature: number;
  pov_summaries: Record<string, PovSummary>;
  factual_claims: Array<{
    claim: string;
    doc_position: string;
    potential_conflict_id: string | null;
  }>;
  unmapped_concepts: Array<{
    concept: string;
    suggested_label?: string;
    suggested_description?: string;
    suggested_pov: string;
    suggested_category: string;
    reason: string;
    resolved_node_id?: string;
    /** Per-camp values of the record's interpretations, in either stored form (t/2762). */
    interpretations?: Record<string, string>;
  }>;
  /** t/3960: the fidelity checker's block. Absent on summaries made before the checker existed. */
  fidelity?: SummaryFidelity;
}

export interface PolicyAction {
  policy_id?: string;
  action: string;
  framing: string;
}

export interface PolicyRegistryEntry {
  id: string;
  action: string;
  source_povs: string[];
  member_count: number;
}

export interface GraphAttributes {
  epistemic_type?: string;
  rhetorical_strategy?: string;
  assumes?: string[];
  falsifiability?: string;
  audience?: string;
  emotional_register?: string;
  policy_actions?: PolicyAction[];
  intellectual_lineage?: Array<string | { name?: string; description?: string }>;
  /** Per-camp values in either stored form: the legacy from-<key> names or the camp map (t/2762). */
  steelman_vulnerability?: string | Record<string, string>;
}

export interface TaxonomyNode {
  id: string;
  category: string;
  label: string;
  description: string;
  graph_attributes?: GraphAttributes;
}

export interface SelectedKeyPoint {
  docId: string;
  pov: string;
  index: number;
}

export interface PotentialEdge {
  type: string;
  target: string;
  inbound: boolean;
  bidirectional: boolean;
  confidence: number;
  weight?: number;
  rationale: string;
  strength?: string;
}

// ── Enrichment pipeline types ────────────────────────────────────────────────

export type EnrichmentStep = 'source_linking' | 'parent_placement' | 'attribute_extraction' | 'edge_discovery';
export type EnrichmentStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface EnrichmentProgress {
  step: EnrichmentStep;
  status: EnrichmentStepStatus;
  error?: string;
}

export interface EnrichmentState {
  nodeId: string;
  steps: EnrichmentProgress[];
}

export interface PersistedEdge {
  source: string;
  target: string;
  type: string;
  bidirectional: boolean;
  confidence: number;
  rationale: string;
  status: 'proposed' | 'approved' | 'rejected';
  discovered_at: string;
  model: string;
  strength?: string;
}

export interface FullTaxonomyNode {
  id: string;
  category?: string;
  label: string;
  description: string;
  parent_id?: string | null;
  parent_relationship?: string;
  parent_rationale?: string;
  children?: string[];
  situation_refs?: string[];
  source_refs?: string[];
  graph_attributes?: GraphAttributes;
  /** Per-camp values keyed by the topic's own camp keys (t/2762). */
  interpretations?: Record<string, string>;
}
