// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625 (Design docs/ux/debate-glossary.md §12; t/1616 G): the pure parts of the link picker. Which groups show in which order, how many rows,
// and the words for kinds and match reasons. No React here.
import type { GlossaryLinkKind, LinkTargetGroup, LinkTargetRow } from '../../../bridge/debateGlossaryTypes';

export const KIND_LABEL: Record<GlossaryLinkKind, string> = { organization: 'Organization', entity: 'Entity', vocabulary: 'Vocabulary', lineage: 'Lineage' };
export const GROUP_LABEL: Record<GlossaryLinkKind, string> = { organization: 'Organizations', entity: 'Entities', vocabulary: 'Vocabulary', lineage: 'Lineage' };
export const REASON_LABEL: Record<LinkTargetRow['matchReason'], string> = { exact: 'Exact match', alias: 'Alias match', similar: 'Similar' };

const STRENGTH: Record<LinkTargetRow['matchReason'], number> = { exact: 3, alias: 2, similar: 1 };
const TIE_ORDER: GlossaryLinkKind[] = ['organization', 'entity', 'vocabulary', 'lineage'];
export const ROWS_PER_GROUP = 5;
export const ROWS_IN_ALL = 12;

export type OkGroup = { kind: GlossaryLinkKind; rows: LinkTargetRow[] };
export type FailedGroup = { kind: GlossaryLinkKind; error: string };

const bestStrength = (g: OkGroup): number => g.rows.reduce((m, r) => Math.max(m, STRENGTH[r.matchReason]), 0);

/** Groups with rows, strongest best hit first (ties: Organizations, Entities, Vocabulary, Lineage); empty groups are dropped. */
export function orderGroups(groups: readonly LinkTargetGroup[]): OkGroup[] {
  const ok = groups.filter((g): g is OkGroup => 'rows' in g && g.rows.length > 0);
  return [...ok].sort((a, b) => bestStrength(b) - bestStrength(a) || TIE_ORDER.indexOf(a.kind) - TIE_ORDER.indexOf(b.kind));
}

export const failedGroups = (groups: readonly LinkTargetGroup[]): FailedGroup[] => groups.filter((g): g is FailedGroup => 'error' in g);

export interface ShownGroup { kind: GlossaryLinkKind; rows: LinkTargetRow[]; hidden: number }

/** At most 5 rows per group and 12 in all; a group named in `expanded` shows every row (the 12 cap lifts for it). */
export function shownGroups(ordered: readonly OkGroup[], expanded: ReadonlySet<GlossaryLinkKind>): ShownGroup[] {
  let budget = ROWS_IN_ALL;
  return ordered.map(g => {
    const cap = expanded.has(g.kind) ? g.rows.length : Math.max(0, Math.min(ROWS_PER_GROUP, budget));
    const rows = g.rows.slice(0, cap);
    if (!expanded.has(g.kind)) budget -= rows.length; // the rows actually shown, not the cap: a 2-row group must not eat 5 of the 12
    return { kind: g.kind, rows, hidden: g.rows.length - rows.length };
  });
}

/** The server's preselect applies only to an exact or alias hit; a merely similar top hit is never preselected. */
export function safePreselect(preselect: { kind: GlossaryLinkKind; id: string } | null | undefined, groups: readonly LinkTargetGroup[]): { kind: GlossaryLinkKind; id: string } | null {
  if (!preselect) return null;
  for (const g of groups) {
    if (!('rows' in g)) continue;
    const row = g.rows.find(r => r.kind === preselect.kind && r.id === preselect.id);
    if (row) return row.matchReason === 'similar' ? null : preselect;
  }
  return null;
}

/** 'NIST, Organization, exact match' (the row's accessible name). */
export function rowAccessibleName(r: LinkTargetRow): string {
  return `${r.label}, ${KIND_LABEL[r.kind]}${r.kind === 'entity' && r.entityType ? ` (${r.entityType})` : ''}, ${REASON_LABEL[r.matchReason].toLowerCase()}`;
}

export const sameLink = (a: { kind: string; id: string } | null | undefined, b: { kind: string; id: string } | null | undefined): boolean => !!a && !!b && a.kind === b.kind && a.id === b.id;
