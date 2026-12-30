// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1697 (docs/ux/debate-inline-entity-mark.md §2): the approved registry entities a statement names are marked in running text, in the same
// way as a glossary term. The pass is over the text on screen with Shared Lib's alias matcher (Unicode word boundaries, longest match, the
// alias policy), memoised per text. A glossary or vocabulary match wins over an entity match that overlaps it; between two entities the
// longer wins (the matcher resolves that); overlapping spans render once.

import type { EntityRegistryRow } from '@lib/debate/entityMentions';
import { scanAliases, type AliasMatcher } from '@lib/entities/aliasScan';
import { lowerSameLength } from '@lib/entities/lowerSameLength';
import { registryMatchersFor, type AmbiguousSurface, type RegistryRow } from '@lib/entities/registryAliasScan';
import type { Organization } from '@lib/organizations/types';
import { findGlossaryMatches, type GlossaryMatch } from './matcher';
import type { DebateGlossaryEntry } from './types';

/** An entity mark's entry id: the same stand-in id the Terms section gives a registry row (termsSection.mentionEntry). */
export const ENTITY_MARK_PREFIX = 'ent:';
export const isEntityMarkId = (id: string): boolean => id.startsWith(ENTITY_MARK_PREFIX);

/** The stand-in entry for a registry row: the entity card reads `entity_ref`. */
export function entityMarkEntry(row: EntityRegistryRow): DebateGlossaryEntry {
  return { id: `${ENTITY_MARK_PREFIX}${row.id}`, term: row.name, aliases: [], kind: 'entity', entity_ref: row.id, origin: 'ai', source_turns: [], updated_at: '' };
}

/** t/1921: an organization mark's entry id; the card is the organization card (GlossaryTermView.OrganizationMentionTerm). */
export const ORG_MARK_PREFIX = 'org:';
export const isOrgMarkId = (id: string): boolean => id.startsWith(ORG_MARK_PREFIX);

/** The stand-in entry for an organization row: it only names the trigger and the dialog, the card body comes from the row (a non-empty definition, or GlossaryTermView shows the name as plain text). */
export function orgMarkEntry(org: Organization): DebateGlossaryEntry {
  return { id: `${ORG_MARK_PREFIX}${org.id}`, term: org.name, aliases: [], kind: 'text', definition: org.description || org.name, origin: 'ai', source_turns: [], updated_at: '' };
}

export type MarkMatcher = (text: string) => GlossaryMatch[];

// The scan (the costly part, up to about 1 s per debate in sum: lib/debate/entityMentions.ts) depends only on the registry, the organizations and the
// text, so its memo is keyed on the combined rows and lives here, outside the context value: a change to the entries, cards or version rebuilds the
// matcher closure (cheap) but never rescans a text. Sized well above a long transcript's texts (each turn, Brief and Full, plus the synthesis strings).
const MEMO_MAX = 6000;
const entityHits = new WeakMap<readonly RegistryRow[], Map<string, EntityHit[]>>();
interface EntityHit { start: number; end: number; ref: string; kind: 'entity' | 'organization' }

const NO_ORGS: readonly Organization[] = [];
const rowsByRegistry = new WeakMap<readonly EntityRegistryRow[], WeakMap<readonly Organization[], RegistryRow[]>>();

/** Shared Lib's rows (t/1920): the entities, then the organizations, built once per registry and organization array. */
export function registryRowsFor(registry: readonly EntityRegistryRow[], orgs: readonly Organization[] | null | undefined): RegistryRow[] {
  const key = orgs && orgs.length > 0 ? orgs : NO_ORGS;
  let byOrgs = rowsByRegistry.get(registry);
  if (!byOrgs) { byOrgs = new WeakMap(); rowsByRegistry.set(registry, byOrgs); }
  let rows = byOrgs.get(key);
  if (!rows) {
    rows = [
      ...registry.map((r): RegistryRow => ({ kind: 'entity', id: r.id, name: r.name, aliases: r.aliases, exact_case_aliases: r.exact_case_aliases, status: r.status })),
      ...key.map((o): RegistryRow => ({ kind: 'organization', id: o.id, name: o.name, short_name: o.short_name, allow_short_name: (o as { allow_short_name?: boolean }).allow_short_name, status: o.status })),
    ];
    byOrgs.set(key, rows);
  }
  return rows;
}

/** The surfaces the matcher refused because two registry items claim them (not marked, never guessed): the caller logs them once per debate. */
export function ambiguousSurfaces(registry: readonly EntityRegistryRow[], orgs: readonly Organization[] | null | undefined): AmbiguousSurface[] {
  return registryMatchersFor(registryRowsFor(registry, orgs)).ambiguous;
}

// t/3719: running all ~1,900 surface regexes over every text froze the page (and compiling them on first use froze it longest). A
// surface can only match a text that contains each of its words, and a substring test costs next to nothing, so only those regexes run.
// The words are compared the way the regex sees them (lowered for an insensitive surface), so no match can be filtered out.
const wordsByMatcher = new WeakMap<AliasMatcher, string[]>();

function wordsOf(m: AliasMatcher): string[] {
  let words = wordsByMatcher.get(m);
  if (!words) {
    const nfc = m.surface.normalize('NFC');
    words = (m.mode === 'insensitive' ? lowerSameLength(nfc) : nfc).split(/\s+/u).filter(w => w !== '');
    wordsByMatcher.set(m, words);
  }
  return words;
}

/** The matchers that could match this NFC text. */
export function possibleMatchers(text: string, matchers: readonly AliasMatcher[]): AliasMatcher[] {
  const lower = lowerSameLength(text);
  return matchers.filter(m => { const hay = m.mode === 'insensitive' ? lower : text; return wordsOf(m).every(w => hay.includes(w)); });
}

function entityHitsFor(rows: readonly RegistryRow[], text: string): EntityHit[] {
  let memo = entityHits.get(rows);
  if (!memo) { memo = new Map(); entityHits.set(rows, memo); }
  const hit = memo.get(text);
  if (hit) return hit;
  // scanAliases reports offsets into the NFC form of the text; applied to a text that is not NFC they would land on the wrong characters, so such a text is not scanned.
  const hits = text.normalize('NFC') !== text ? [] : scanAliases(text, possibleMatchers(text, registryMatchersFor(rows).matchers)).map((h): EntityHit => ({ start: h.offset, end: h.offset + h.length, ref: h.ref, kind: h.kind === 'organization' ? 'organization' : 'entity' }));
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value as string);
  memo.set(text, hits);
  return hits;
}

/**
 * The one function that places marks: glossary entries first, then the registry's entities and organizations where they do not overlap one. Without
 * a registry or organizations it is the glossary matcher. Between two registry items the longer wins (the matcher resolves that); a surface two items claim is not marked.
 */
export function makeMarkMatcher(entries: readonly DebateGlossaryEntry[], registry: readonly EntityRegistryRow[] | null, orgs?: readonly Organization[] | null): MarkMatcher {
  const glossaryOnly = (text: string): GlossaryMatch[] => findGlossaryMatches(text, entries as DebateGlossaryEntry[]);
  const hasOrgs = !!orgs && orgs.length > 0;
  if ((!registry || registry.length === 0) && !hasOrgs) return glossaryOnly;
  const rows = registryRowsFor(registry ?? [], orgs);
  return (text) => {
    const gl = glossaryOnly(text);
    const ents = entityHitsFor(rows, text)
      .filter(h => !gl.some(g => h.start < g.end && g.start < h.end))
      .map((h): GlossaryMatch => ({ start: h.start, end: h.end, entryId: `${h.kind === 'organization' ? ORG_MARK_PREFIX : ENTITY_MARK_PREFIX}${h.ref}` }));
    return ents.length === 0 ? gl : [...gl, ...ents].sort((a, b) => a.start - b.start);
  };
}

/** The marks for `text` from a glossary state that may or may not carry the entity pass (tests build the state by hand). */
export function marksFor(glossary: { entries: DebateGlossaryEntry[]; markMatches?: MarkMatcher } | null | undefined, text: string): GlossaryMatch[] {
  if (!glossary) return [];
  return glossary.markMatches ? glossary.markMatches(text) : findGlossaryMatches(text, glossary.entries);
}
