// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1708 (Design docs/ux/home-featured-debates-editor.md): the rules of the admin picker for Home's Featured debates, as pure functions.
// Rows: the featured debates first in their stored order (missing ones included, ticked), then the rest newest first. A pool of more than three
// ids opens with nothing ticked (it cannot be shown under a limit of three, and an untouched Save must not wipe it). The selection is at most 3.
import { formatHomeDate } from './homeDebateData';
import { HOME_FEATURED_COUNT, type FeaturedRow } from './homeFeatured';

export const FEATURED_MAX = HOME_FEATURED_COUNT;

export interface EditorRow {
  id: string;
  title: string;
  /** `3 camps · 13 turns · Jun 22, 2026`, as the Home card shows it. Empty for a missing row. */
  meta: string;
  /** Configured as featured but not among the community debates (deleted, unpublished, renamed). */
  missing: boolean;
}

export interface EditorModel {
  rows: EditorRow[];
  /** Ids ticked when the dialog opens: the stored pool when it holds three or fewer, else none. */
  initial: string[];
  /** The stored pool holds more than three ids (Home rotates through it). */
  overThree: boolean;
  poolSize: number;
}

const isUsable = (r: FeaturedRow): boolean => !!r && typeof r.id === 'string' && r.id !== '' && typeof r.title === 'string' && r.title.trim() !== '';

const metaOf = (r: FeaturedRow): string =>
  `3 camps${typeof r.turn_count === 'number' ? ` · ${r.turn_count} turns` : ''}${formatHomeDate(r.created_at) ? ` · ${formatHomeDate(r.created_at)}` : ''}`;

const toRow = (r: FeaturedRow): EditorRow => ({ id: r.id, title: r.title as string, meta: metaOf(r), missing: false });

/** Newest first by created_at; a debate with no usable date sorts last, keeping the list's own order among equals. */
function newestFirst(rows: FeaturedRow[]): FeaturedRow[] {
  const time = (r: FeaturedRow): number => { const t = Date.parse(r.created_at ?? ''); return Number.isNaN(t) ? -Infinity : t; };
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (time(b.r) - time(a.r)) || (a.i - b.i)).map((x) => x.r);
}

export function buildEditorModel(communityRows: readonly FeaturedRow[], pool: readonly string[]): EditorModel {
  const usable = communityRows.filter(isUsable);
  const byId = new Map(usable.map((r) => [r.id, r] as const));
  const poolIds = [...new Set(pool)];
  const overThree = poolIds.length > FEATURED_MAX;
  if (overThree) return { rows: newestFirst(usable).map(toRow), initial: [], overThree: true, poolSize: poolIds.length };
  const featured: EditorRow[] = poolIds.map((id) => {
    const r = byId.get(id);
    return r ? toRow(r) : { id, title: id, meta: '', missing: true };
  });
  const rest = newestFirst(usable.filter((r) => !poolIds.includes(r.id))).map(toRow);
  return { rows: [...featured, ...rest], initial: poolIds, overThree: false, poolSize: poolIds.length };
}

/** The ids to save: the ticked rows in the order the list shows them (the stored order first, then newest first). */
export function orderedSelection(rows: readonly EditorRow[], selected: ReadonlySet<string>): string[] {
  return rows.filter((r) => selected.has(r.id)).map((r) => r.id);
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);

/** Save is enabled when the selection differs from what was featured on open; with a pool of more than three, only with one to three ticked. */
export function canSave(model: EditorModel, selectedIds: readonly string[]): boolean {
  if (selectedIds.length > FEATURED_MAX) return false;
  if (model.overThree) return selectedIds.length >= 1;
  return !sameIds(selectedIds, model.initial);
}

/** An unticked row is disabled at three ticked. */
export function isRowDisabled(row: EditorRow, selected: ReadonlySet<string>): boolean {
  return selected.size >= FEATURED_MAX && !selected.has(row.id);
}

export function selectionStatus(count: number, overThree: boolean): string {
  if (count >= FEATURED_MAX) return `${count} of ${FEATURED_MAX} selected. Untick one to choose another.`;
  if (count === 0) return overThree ? `None selected. Choose up to ${FEATURED_MAX}.` : `None selected. Home picks ${FEATURED_MAX} debates automatically.`;
  return `${count} of ${FEATURED_MAX} selected. Home shows just these.`;
}

/** Title filter: case-insensitive, matches anywhere. The missing rows keep showing (they are configured, whatever the filter says). */
export function filterRows(rows: readonly EditorRow[], query: string): EditorRow[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [...rows];
  return rows.filter((r) => r.missing || r.title.toLowerCase().includes(q));
}
