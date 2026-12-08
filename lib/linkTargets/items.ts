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

/** A lineage item is its exact name: the mapping keys carry no ids (HLD §2). */
export function lineageToItem(name: string): LinkItem {
  return { kind: 'lineage', id: name, label: name, aliases: [] };
}
