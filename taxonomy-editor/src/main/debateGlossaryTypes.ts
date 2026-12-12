// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Debate glossary types for the desktop side (t/1530, parent t/1524).
//
// DebateGlossary and DebateGlossaryEntry come from Debate Engine's lib/debate/debateGlossary.ts
// (t/1527). The result shapes below (version, similar-entity, draft) are the desktop transport's own.

import type { DebateGlossary } from '../../../lib/debate/debateGlossary.js';

export type { DebateGlossary, DebateGlossaryEntry } from '../../../lib/debate/debateGlossary.js';

/** load-debate-glossary result. `version` is the sha256 of the file text ('' when no file yet);
 *  pass it back as `baseVersion` on save so a stale writer is refused (HLD §4a condition 8). */
export interface LoadedDebateGlossary {
  glossary: DebateGlossary;
  version: string;
  /** Resolved cards for linked entries, by glossary entry id (t/1622). Absent for an entry whose link did not resolve. */
  cards?: Record<string, GlossaryLinkCard>;
}

export interface SavedDebateGlossary {
  version: string;
  /** Set when "also add" created the registry item (status is always 'approved', HLD §12). */
  created?: CreatedRegistryEntry[];
  /** Set when a guard refused the add; nothing was written and `version` is the unchanged one. */
  refused?: RegistryRefusal[];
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
  /** Ignored: the synthesis.glossary usage id picks the model (t/1527). Kept so the bridge type stays stable. */
  model?: string;
}

/** A draft definition for one term. The editor saves it with `drafted_by_ai: true`. */
export interface GlossaryDraftResult {
  definition: string;
  source_turns: number[];
  model: string;
  prompt_version: string;
}

// ── Link kinds (t/1616 D, t/1622; Rosetta Stone's bridge contract t/1623#1) ──

export type { SearchGroup, LinkKind } from '../../../lib/linkTargets/index.js';

export interface LinkTargetSearchRequest {
  term: string;
  aliases?: string[];
  limit?: number;
}

export interface LinkTargetSearchResult {
  groups: import('../../../lib/linkTargets/index.js').SearchGroup[];
  /** Set only when exactly one row across all groups is an exact or alias match. */
  preselect?: { kind: import('../../../lib/linkTargets/index.js').LinkKind; id: string };
}

/** "Also add it to <registry>" for one glossary entry. The registry id is generated in main, never sent. */
export interface RegistryAddRequest {
  /** The glossary entry's id (g-…). */
  entryId: string;
  kind: 'entity' | 'organization' | 'vocabulary';
  /** entity: {entity_type, external_refs?: {label, url}[]}; organization: {type, short_name?, url?, headquarters?, founded?}; vocabulary: none. */
  fields?: Record<string, unknown>;
}

export interface SaveGlossaryRequestOptions {
  /** At most one per save in v1 (one registry lock, one atomic outcome). */
  registryAdd?: RegistryAddRequest[];
}

/** A guard rejection (nothing was written). It is a resolved value, never a throw: an IPC throw loses this detail. */
export interface RegistryRefusal {
  entryId: string;
  kind: RegistryAddRequest['kind'];
  reason: 'fields' | 'text' | 'name' | 'duplicate' | 'conflict';
  message: string;
  /** reason 'fields': the missing or invalid field. */
  field?: string;
  /** reason 'name' or 'duplicate': the offending name or alias. */
  surface?: string;
  /** reason 'duplicate': the existing item, for "link to it instead". */
  existing?: { kind: string; id: string; label: string; matchReason: string };
}

export interface CreatedRegistryEntry {
  entryId: string;
  link: { kind: string; id: string };
  status: 'approved';
}

export interface GlossaryLinkCapabilities {
  /** The GLOSSARY_LINK_KINDS flag: non-entity links may be written. */
  nonEntityLinks: boolean;
  registryAdd: boolean;
  registryAddReason?: string;
}

/** A resolved card for a linked entry (HLD §5), keyed by glossary entry id in `LoadedDebateGlossary.cards`. */
export type GlossaryLinkCard = import('../../../lib/debate/glossaryLinks.js').LinkCard;
