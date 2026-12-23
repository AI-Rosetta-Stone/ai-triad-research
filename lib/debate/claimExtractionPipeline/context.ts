// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { ExtendedAIAdapter } from '../aiAdapter.js';
import type { DebateTaxonomy } from '../taxonomyLoader.js';
import type {
  DebateSession,
  TranscriptEntry,
  TaxonomyRef,
  EntryDiagnostics,
} from '../types.js';
import type { ContextManifestEntry } from '../taxonomyGapAnalysis.js';
import type { CampSlice } from '../campSlice.js';
// Type-only import for DebateConfig to avoid circular dependency
import type { DebateConfig } from '../debateEngine.js';

// ── Context interface (engine infrastructure) ───────────────

export interface ClaimExtractionContext {
  session: DebateSession;
  config: DebateConfig;
  adapter: ExtendedAIAdapter;
  taxonomy: DebateTaxonomy;
  contextManifests: ContextManifestEntry[];
  /** The debate topic's camps (t/2778), for the gap analysis's camp prefixes and the situation refs' interpretation keys. */
  camps: CampSlice;

  generate: (prompt: string, label: string) => Promise<string>;
  generateViaUsage: (usageId: string, prompt: string, label: string) => Promise<string>;
  generateWithModel: (prompt: string, label: string, model: string) => Promise<string>;
  generateWithEvaluator: (prompt: string, label: string, timeoutMs?: number) => Promise<string>;
  resolveStageModel: (key: string) => string;
  addEntry: (entry: { type: string; speaker: string; content: string; taxonomy_refs: TaxonomyRef[]; metadata?: Record<string, unknown> }) => TranscriptEntry;
  recordDiagnostic: (entryId: string, data: Partial<EntryDiagnostics>) => void;
  progress: (phase: string, speaker: string | undefined, message: string) => void;
  warn: (operation: string, error: unknown, recovery: string) => void;
  incrementApiCallCount: () => void;
  getKnownNodeIds: () => Set<string>;
  /** Resolve a node ID to its canonical survivor (non-superseded). Same semantics as LoadedTaxonomy.resolveNode. */
  resolveRef: (id: string) => string;
  getActivatedSituations: () => { id: string; text: string }[];
  /** Test seam: random source for the entailment sample (default Math.random). */
  entailmentRng?: () => number;
}
