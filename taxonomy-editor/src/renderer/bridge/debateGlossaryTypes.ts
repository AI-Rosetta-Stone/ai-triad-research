// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Debate glossary transport types for the bridge (t/1531, parent t/1524).
//
// The entry and glossary types are Debate Engine's (lib/debate/debateGlossary.ts, t/1527), re-exported here, never redeclared. The result
// shapes below are the desktop transport's own (src/main/debateGlossaryTypes.ts, t/1530); the web routes answer in the same shape.

import type { DebateGlossary, DebateGlossaryEntry } from '@lib/debate/debateGlossary';
export type { DebateGlossary, DebateGlossaryEntry } from '@lib/debate/debateGlossary';

/** The admin layer plus its version token (sha256 of the file text; '' when there is no file yet). Pass `version` back as `baseVersion` on save. */
export interface LoadedDebateGlossary {
  glossary: DebateGlossary;
  version: string;
  /** Community reads only: the server's generated layer (admin replacements and suppressions applied, possibly termless { id, suppressed } markers in `glossary`). Absent elsewhere: the generated layer is the session's. */
  generated?: DebateGlossaryEntry[];
}

export interface SavedDebateGlossary { version: string }

export interface GlossaryDraftRequest {
  debateId: string;
  term: string;
  /** Transcript indexes to ground the draft in. Omitted = the turns that use the term. */
  turns?: number[];
  model?: string;
}

export interface GlossaryDraftResult {
  definition: string;
  source_turns: number[];
  model: string;
  prompt_version: string;
}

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
