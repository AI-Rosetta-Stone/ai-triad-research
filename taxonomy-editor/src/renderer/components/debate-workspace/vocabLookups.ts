// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1605: the vocabulary dictionary seen through two lookups (colloquial term -> senses; canonical form -> definition), shared by the
// Vocabulary view and the vocabulary marks in running text. Cached per dictionary array, so a statement with many marks builds them once.

export type VocabSense = { standardized_term: string; when: string; default_for_camp?: string };
export type VocabDefLookup = Map<string, { display: string; definition: string }>;
export type VocabDictEntry = { resolves_to: VocabSense[]; ambiguous_when?: string[] };
export type VocabDictLookup = Map<string, VocabDictEntry>;

const dictCache = new WeakMap<object, VocabDictLookup>();
const defCache = new WeakMap<object, VocabDefLookup>();

export function buildDictLookup(colloquial: readonly unknown[] | undefined | null): VocabDictLookup {
  if (!colloquial) return new Map();
  const hit = dictCache.get(colloquial);
  if (hit) return hit;
  const lookup: VocabDictLookup = new Map();
  for (const ct of colloquial) {
    const e = ct as { colloquial_term: string; resolves_to: VocabSense[]; translation_ambiguous_when?: string[] };
    lookup.set(e.colloquial_term.toLowerCase(), { resolves_to: e.resolves_to, ambiguous_when: e.translation_ambiguous_when });
  }
  dictCache.set(colloquial, lookup);
  return lookup;
}

/** Terms without a definition keep their display form; the caller marks the missing definition (t/38). */
export function buildDefLookup(standardized: readonly unknown[] | undefined | null): VocabDefLookup {
  if (!standardized) return new Map();
  const hit = defCache.get(standardized);
  if (hit) return hit;
  const lookup: VocabDefLookup = new Map();
  for (const st of standardized) {
    const e = st as { canonical_form: string; display_form?: string; definition?: string };
    if (e.canonical_form) lookup.set(e.canonical_form, { display: e.display_form || e.canonical_form, definition: e.definition ?? '' });
  }
  defCache.set(standardized, lookup);
  return lookup;
}

/** The resolved sense (synthesised when the dictionary lacks it) and every other sense. */
export function splitSenses(senses: VocabSense[], resolved?: string): { ownSense?: VocabSense; otherSenses: VocabSense[] } {
  if (!resolved) return { otherSenses: senses };
  return {
    ownSense: senses.find(rt => rt.standardized_term === resolved) ?? { standardized_term: resolved, when: '' },
    otherSenses: senses.filter(rt => rt.standardized_term !== resolved),
  };
}
