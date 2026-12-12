// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Debate glossary transport types for the bridge (t/1531, parent t/1524).
//
// The entry and glossary types are Debate Engine's (lib/debate/debateGlossary.ts, t/1527), re-exported here, never redeclared. The result
// shapes below are the desktop transport's own (src/main/debateGlossaryTypes.ts, t/1530); the web routes answer in the same shape.

import type { DebateGlossary, DebateGlossaryEntry, GlossaryLinkKind } from '@lib/debate/debateGlossary';
import type { LinkCard } from '@lib/debate/glossaryLinks';
import type { ExternalRef } from '@lib/entities/externalRefs';
export type { DebateGlossary, DebateGlossaryEntry } from '@lib/debate/debateGlossary';

/** The admin layer plus its version token (sha256 of the file text; '' when there is no file yet). Pass `version` back as `baseVersion` on save. */
export interface LoadedDebateGlossary {
  glossary: DebateGlossary;
  version: string;
  /** Community reads only: the server's generated layer (admin replacements and suppressions applied, possibly termless { id, suppressed } markers in `glossary`). Absent elsewhere: the generated layer is the session's. */
  generated?: DebateGlossaryEntry[];
  /** t/1623: resolved link cards by entry id, when the server or desktop sends them (HLD §5). */
  cards?: LinkCards;
}

/** t/1623 (t/1616 E): the kinds a glossary term can link to: Debate Engine's type, re-exported, never redeclared. */
export type { GlossaryLinkKind } from '@lib/debate/debateGlossary';

/** One search hit (Shared Lib's LinkRow, plus the display fields the route adds). The bridge passes every field through untouched. */
export interface LinkTargetRow {
  kind: GlossaryLinkKind;
  id: string;
  label: string;
  matchReason: 'exact' | 'alias' | 'similar';
  score?: number;
  /** One line for the result row (lineage: its L1 / L2 labels). */
  description?: string;
  /** Entities: the entity type. */
  entityType?: string;
}

/** A registry that loaded, or the reason it did not (one failure never hides another). */
export type LinkTargetGroup = { kind: GlossaryLinkKind; rows: LinkTargetRow[] } | { kind: GlossaryLinkKind; error: string };

export interface LinkTargetSearchRequest { term: string; aliases?: string[]; limit?: number }

export interface LinkTargetSearchResult {
  groups: LinkTargetGroup[];
  /** An exact or alias hit that is safe to preselect. */
  preselect?: { kind: GlossaryLinkKind; id: string } | null;
  /** The kinds this server accepts as a link (web; the GLOSSARY_LINK_KINDS flag off: only 'entity'). The desktop answers without it: read getGlossaryLinkCapabilities. */
  linkKinds?: GlossaryLinkKind[];
}

export type EntityType = 'person' | 'artifact' | 'event' | 'legislation' | 'institution';
export type OrganizationType = 'corporate' | 'regulatory' | 'advocacy' | 'civil_society' | 'research_lab' | 'academic' | 'think_tank' | 'intergovernmental' | 'standards_body';

/** Create a registry entry for a term in the same save (desktop only in v1; at most ONE per save). */
export type RegistryAddRequest =
  | { entryId: string; kind: 'entity'; fields: { entity_type: EntityType; external_refs?: ExternalRef[] } }
  | { entryId: string; kind: 'organization'; fields: { type: OrganizationType; short_name?: string; url?: string; headquarters?: string; founded?: number } }
  | { entryId: string; kind: 'vocabulary' };

/** A registry-add the guard refused. The save RESOLVES with these (nothing written, version unchanged); it never throws one. */
export interface RegistryRefusal {
  entryId: string;
  kind: 'entity' | 'organization' | 'vocabulary';
  /** 'name' = an alias or term the name rules refuse (Shared Lib's wording); 'fields' = a missing or invalid type/field. */
  reason: 'text' | 'name' | 'duplicate' | 'conflict' | 'fields';
  message: string;
  field?: string;
  /** The surface (term or alias) the rule refused. */
  surface?: string;
  rejectedAliases?: string[];
  existing?: { kind: GlossaryLinkKind; id: string; label: string; matchReason?: 'exact' | 'alias' | 'similar' };
}

export interface SavedDebateGlossary {
  version: string;
  /** Registry entries created by this save, each already linked from its glossary entry. */
  created?: { entryId: string; link: { kind: GlossaryLinkKind; id: string }; status: 'approved' }[];
  refused?: RegistryRefusal[];
}

export interface GlossaryLinkCapabilities {
  /** The GLOSSARY_LINK_KINDS flag: may an entry link to an organization, vocabulary term or lineage item. */
  nonEntityLinks: boolean;
  /** May a save create a registry entry (desktop only in v1). */
  registryAdd: boolean;
  registryAddReason?: string;
}

/** A load result may carry the resolved link cards, keyed by glossary entry id (HLD §5). Absent means no resolved links. */
export type LinkCards = Record<string, LinkCard>;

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
