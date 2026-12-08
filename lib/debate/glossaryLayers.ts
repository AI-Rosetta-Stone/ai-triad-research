// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The one merge of the generated glossary layer and the admin layer (HLD §3.1; t/1524, t/1527). The server loader, the
 * renderer and the backfill all use this function, so the replace rule exists in exactly one place.
 *
 * The rule is Second Opinion's ruling (t/1524#27), form by form:
 *  1. Every form (term and aliases) is compared through `normalizeGlossaryTerm` (NFKC, trim, collapse spaces, lower-case).
 *     That comparison is only for matching forms; the matcher keeps its literal, offset-preserving matching.
 *  2. A generated entry is DROPPED when its TERM equals any admin term or admin alias, suppressed admin entries included
 *     (replace and suppress). A suppressed admin entry also hides the generated entry with the same id, and a termless
 *     `{ id, suppressed: true }` marker (what the public server serves) hides by id alone.
 *  3. A generated entry is NOT dropped because one of its ALIASES equals an admin form: that alias is REMOVED from it (the
 *     admin claims the surface form) and the entry keeps its own term and remaining aliases.
 *  4. Idempotent: merging an already merged list again with the same admin layer gives the same list, because the
 *     community GET returns generated entries already merged and the renderer merges again.
 */

import { normalizeGlossaryTerm, type DebateGlossaryEntry } from './debateGlossary.js';

/** An admin-layer entry as it may arrive: a full entry, or a termless `{ id, suppressed: true }` marker. */
export type GlossaryLayerEntry = Pick<DebateGlossaryEntry, 'id'> & Partial<Omit<DebateGlossaryEntry, 'id'>>;

function hasTerm(e: GlossaryLayerEntry): e is DebateGlossaryEntry {
  return typeof e.term === 'string' && e.term.trim() !== '';
}

/**
 * Which forms the admin layer claims, and which ids it suppresses. This is the replace rule: change it here only.
 * Suppressed entries claim their forms too (a hidden term must not pop up through another entry's alias).
 */
export function adminClaims(admin: readonly GlossaryLayerEntry[]): { forms: Set<string>; suppressedIds: Set<string> } {
  const forms = new Set<string>();
  const suppressedIds = new Set<string>();
  for (const a of admin) {
    if (a.suppressed === true && typeof a.id === 'string') suppressedIds.add(a.id);
    if (!hasTerm(a)) continue;
    forms.add(normalizeGlossaryTerm(a.term));
    for (const alias of a.aliases ?? []) if (typeof alias === 'string') forms.add(normalizeGlossaryTerm(alias));
  }
  return { forms, suppressedIds };
}

/**
 * Merge the generated layer with the admin layer. Returns the entries the reader sees: the surviving generated entries
 * (aliases the admin claimed removed), then the admin entries that are not suppressed. Never throws on a termless marker.
 */
export function mergeGlossaryLayers(
  generated: readonly DebateGlossaryEntry[] | undefined,
  admin: readonly GlossaryLayerEntry[] | undefined,
): DebateGlossaryEntry[] {
  const adminList = admin ?? [];
  const { forms, suppressedIds } = adminClaims(adminList);
  const out: DebateGlossaryEntry[] = [];
  for (const g of generated ?? []) {
    if (suppressedIds.has(g.id)) continue;
    if (forms.has(normalizeGlossaryTerm(g.term))) continue;
    const aliases = (g.aliases ?? []).filter(alias => !forms.has(normalizeGlossaryTerm(alias)));
    out.push(aliases.length === (g.aliases ?? []).length ? g : { ...g, aliases });
  }
  for (const a of adminList) if (hasTerm(a) && a.suppressed !== true) out.push(a);
  return out;
}
