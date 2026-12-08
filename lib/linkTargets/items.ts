// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Registry records -> LinkItem, for search sources (t/1620). Callers (the server's file loaders,
// ElectronMain's loaders) pass their own records through these so the mapping lives in one place.
// Every function returns undefined for a record that must not be linkable (not approved, merged).

import type { LinkItem } from './types.js';

export function entityToItem(e: {
  id: string; name: string; aliases?: string[]; description?: string; status?: string; merged_into?: string;
}): LinkItem | undefined {
  if (e.merged_into || (e.status !== undefined && e.status !== 'approved')) return undefined;
  return { kind: 'entity', id: e.id, label: e.name, aliases: e.aliases ?? [], description: e.description };
}

export function orgToItem(o: {
  id: string; name: string; short_name?: string; aliases?: string[]; description?: string;
}): LinkItem {
  const acronym = o.short_name && o.short_name !== o.name ? o.short_name : undefined;
  return { kind: 'organization', id: o.id, label: o.name, aliases: o.aliases ?? [], acronym, description: o.description };
}

export function termToItem(t: { canonical_form: string; display_form: string; definition?: string }): LinkItem {
  return {
    kind: 'vocabulary',
    id: `term:${t.canonical_form}`,
    label: t.display_form,
    aliases: [t.canonical_form.replace(/_/g, ' ')],
    description: t.definition,
  };
}

const ROW_DESCRIPTION_MAX_CHARS = 200;

/** 'Level 1: <name>. Level 2: <name>' (Design §12, HLD §10.3); a level with no label is left out. */
export function lineageRowDescription(levels: { l1?: string; l2?: string }): string | undefined {
  const parts = [levels.l1 ? `Level 1: ${levels.l1}` : '', levels.l2 ? `Level 2: ${levels.l2}` : ''].filter((p) => p !== '');
  return parts.length === 0 ? undefined : parts.join('. ').slice(0, ROW_DESCRIPTION_MAX_CHARS);
}

/** A lineage item is its exact name: the mapping keys carry no ids (HLD §2). `levels` are the L1 and L2 category LABELS. */
export function lineageToItem(name: string, levels: { l1?: string; l2?: string } = {}): LinkItem {
  const rowDescription = lineageRowDescription(levels);
  return { kind: 'lineage', id: name, label: name, aliases: [], ...(rowDescription ? { rowDescription } : {}) };
}

/**
 * Every lineage item of a parsed lineage_categories.json, each with its level labels. The one place that reads the file's
 * `mapping` (name -> {l1, l2} codes) with `categories` and `level2_categories` (code -> label), for the server and for
 * desktop main alike.
 */
export function lineageItemsFromFile(doc: {
  mapping: Record<string, { l1?: string; l2?: string }>;
  categories?: { id: string; label: string }[];
  level2_categories?: { id: string; label: string }[];
}): LinkItem[] {
  const l1 = new Map((doc.categories ?? []).map((c) => [c.id, c.label]));
  const l2 = new Map((doc.level2_categories ?? []).map((c) => [c.id, c.label]));
  return Object.entries(doc.mapping).map(([name, m]) => lineageToItem(name, { l1: m.l1 ? l1.get(m.l1) : undefined, l2: m.l2 ? l2.get(m.l2) : undefined }));
}
