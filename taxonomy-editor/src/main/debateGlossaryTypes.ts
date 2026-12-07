// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Debate glossary types for the desktop side (t/1530, parent t/1524).
//
// INTERFACE-FIRST STUB (t/1524#4): these mirror HLD §3.2 exactly. Debate Engine owns the real
// export in lib/debate/types (t/1527). When that lands, delete the two interfaces below and
// re-export them from there; nothing else in this scope needs to change. The result shapes at
// the bottom (version, similar-entity, draft) are the desktop transport's own.

export interface DebateGlossaryEntry {
  id: string;
  term: string;
  aliases: string[];
  kind: 'text' | 'entity';
  definition?: string;
  entity_ref?: string;
  origin: 'ai' | 'admin';
  drafted_by_ai?: boolean;
  source_turns: number[];
  first_turn?: number;
  suppressed?: boolean;
  model?: string;
  prompt_version?: string;
  approved_by?: string;
  updated_at: string;
}

export interface DebateGlossary {
  schema_version: 1;
  debate_id: string;
  entries: DebateGlossaryEntry[];
}

/** load-debate-glossary result. `version` is the sha256 of the file text ('' when no file yet);
 *  pass it back as `baseVersion` on save so a stale writer is refused (HLD §4a condition 8). */
export interface LoadedDebateGlossary {
  glossary: DebateGlossary;
  version: string;
}

export interface SavedDebateGlossary {
  version: string;
}

/** One suggestion in the "Define this term" editor. Name/type/description let the editor render the
 *  candidate without a second getEntity call. `ref` is the raw token ('ent-467'). */
export interface SimilarEntitySuggestion {
  ref: string;
  via: 'alias' | 'embedding';
  score?: number;
  name: string;
  entity_type: string;
  description: string;
}

export interface SimilarEntitiesResult {
  candidates: SimilarEntitySuggestion[];
  /** True when the top candidate is safe to preselect as "Link to entity". */
  preselect: boolean;
}

export interface GlossaryDraftRequest {
  debateId: string;
  term: string;
  /** Transcript indexes to ground the draft in. Omitted = the turns that use the term. */
  turns?: number[];
  model?: string;
}

/** A draft definition for one term. The editor saves it with `drafted_by_ai: true`. */
export interface GlossaryDraftResult {
  definition: string;
  source_turns: number[];
  model: string;
  prompt_version: string;
}
