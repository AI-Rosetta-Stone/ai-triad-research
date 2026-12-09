// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1697 (docs/ux/debate-inline-entity-mark.md §2): the approved registry entities a statement names are marked in running text, in the same
// way as a glossary term. The pass is over the text on screen with Shared Lib's alias matcher (Unicode word boundaries, longest match, the
// alias policy), memoised per text. A glossary or vocabulary match wins over an entity match that overlaps it; between two entities the
// longer wins (the matcher resolves that); overlapping spans render once.

import { entityMatchersFor, type EntityRegistryRow } from '@lib/debate/entityMentions';
import { scanAliases } from '@lib/entities/aliasScan';
import { findGlossaryMatches, type GlossaryMatch } from './matcher';
import type { DebateGlossaryEntry } from './types';

/** An entity mark's entry id: the same stand-in id the Terms section gives a registry row (termsSection.mentionEntry). */
export const ENTITY_MARK_PREFIX = 'ent:';
export const isEntityMarkId = (id: string): boolean => id.startsWith(ENTITY_MARK_PREFIX);

/** The stand-in entry for a registry row: the entity card reads `entity_ref`. */
export function entityMarkEntry(row: EntityRegistryRow): DebateGlossaryEntry {
  return { id: `${ENTITY_MARK_PREFIX}${row.id}`, term: row.name, aliases: [], kind: 'entity', entity_ref: row.id, origin: 'ai', source_turns: [], updated_at: '' };
}

export type MarkMatcher = (text: string) => GlossaryMatch[];

// The entity scan (the costly part, up to about 1 s per debate in sum: lib/debate/entityMentions.ts) depends only on the registry and the text, so its
// memo is keyed on the registry object and lives here, outside the context value: a change to the entries, cards or version rebuilds the matcher
// closure (cheap) but never rescans a text. Sized well above a long transcript's texts (each turn, Brief and Full, plus the synthesis strings).
const MEMO_MAX = 6000;
const entityHits = new WeakMap<readonly EntityRegistryRow[], Map<string, EntityHit[]>>();
interface EntityHit { start: number; end: number; ref: string }

function entityHitsFor(registry: readonly EntityRegistryRow[], text: string): EntityHit[] {
  let memo = entityHits.get(registry);
  if (!memo) { memo = new Map(); entityHits.set(registry, memo); }
  const hit = memo.get(text);
  if (hit) return hit;
  // scanAliases reports offsets into the NFC form of the text; applied to a text that is not NFC they would land on the wrong characters, so such a text is not scanned.
  const hits = text.normalize('NFC') !== text ? [] : scanAliases(text, entityMatchersFor(registry)).map((h): EntityHit => ({ start: h.offset, end: h.offset + h.length, ref: h.ref }));
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value as string);
  memo.set(text, hits);
  return hits;
}

/** The one function that places marks: glossary entries first, then the registry's entities where they do not overlap one. Without a registry it is the glossary matcher. */
export function makeMarkMatcher(entries: readonly DebateGlossaryEntry[], registry: readonly EntityRegistryRow[] | null): MarkMatcher {
  const glossaryOnly = (text: string): GlossaryMatch[] => findGlossaryMatches(text, entries as DebateGlossaryEntry[]);
  if (!registry || registry.length === 0) return glossaryOnly;
  return (text) => {
    const gl = glossaryOnly(text);
    const ents = entityHitsFor(registry, text)
      .filter(h => !gl.some(g => h.start < g.end && g.start < h.end))
      .map((h): GlossaryMatch => ({ start: h.start, end: h.end, entryId: `${ENTITY_MARK_PREFIX}${h.ref}` }));
    return ents.length === 0 ? gl : [...gl, ...ents].sort((a, b) => a.start - b.start);
  };
}

/** The marks for `text` from a glossary state that may or may not carry the entity pass (tests build the state by hand). */
export function marksFor(glossary: { entries: DebateGlossaryEntry[]; markMatches?: MarkMatcher } | null | undefined, text: string): GlossaryMatch[] {
  if (!glossary) return [];
  return glossary.markMatches ? glossary.markMatches(text) : findGlossaryMatches(text, glossary.entries);
}
