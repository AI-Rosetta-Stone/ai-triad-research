// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Shared types for glossary link targets (t/1620, HLD t1616 §4 and §12-13).

export const LINK_KINDS = ['entity', 'organization', 'vocabulary', 'lineage'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** One linkable registry item, in the shape search and the duplicate check read. */
export interface LinkItem {
  kind: LinkKind;
  /** `ent-<n>`, `org-<n>`, `term:<canonical_form>`, or the exact lineage name. */
  id: string;
  label: string;
  aliases: string[];
  /** A short form such as an organization's `short_name` (NIST). */
  acronym?: string;
  description?: string;
  /** One line shown under the row in the picker (a lineage item's 'Level 1: ... Level 2: ...'); set only where the kind has one. */
  rowDescription?: string;
}

/** A registry that loaded, or the reason it did not. One failure never hides another registry. */
export type RegistryResult = { kind: LinkKind; items: LinkItem[] } | { kind: LinkKind; error: string };

/** Loader functions, one per registry. A loader may throw; loadLinkRegistries isolates that. */
export type LinkRegistrySources = Partial<Record<LinkKind, () => LinkItem[] | Promise<LinkItem[]>>>;

export type MatchReason = 'exact' | 'alias' | 'similar';

export interface LinkRow {
  kind: LinkKind;
  id: string;
  label: string;
  matchReason: MatchReason;
  score: number;
  /** The item's rowDescription, when it has one. */
  description?: string;
}

export type SearchGroup = { kind: LinkKind; rows: LinkRow[] } | { kind: LinkKind; error: string };
