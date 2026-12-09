// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1602 (parent t/1599; Design docs/ux/debate-terms-section.md): the reader's Terms index. Pure logic: one row per glossary entry (both
// layers, already merged), where it is mentioned, its group, the filter. Entity and organization rows that the glossary does not link to come
// with Debate Engine's t/1601; a glossary entry linked to an entity is grouped by that entity's type.

import type { DebateGlossaryEntry } from './types';
import { findGlossaryMatches } from './matcher';
import { entryLink, type LinkCard } from '@lib/debate/glossaryLinks';
import type { EntityMention } from '@lib/debate/entityMentions';

export type TermGroup = 'coined' | 'organizations' | 'people' | 'other';
export const GROUP_ORDER: readonly TermGroup[] = ['coined', 'organizations', 'people', 'other'];
/** One sentence per group, behind the info button after its heading (Design t/1684#2). */
export const GROUP_HELP: Record<TermGroup, string> = {
  coined: 'Words or phrases this debate coined, or used with a special meaning. Each has a short definition.',
  organizations: 'Organizations this debate names. They come from the shared registry, not from the debate.',
  people: 'People this debate names. They come from the shared registry, not from the debate.',
  other: 'Laws, events and other items, such as reports, that this debate names. They come from the shared registry, not from the debate.',
};
export const GROUP_LABEL: Record<TermGroup, string> = { coined: 'Coined terms', organizations: 'Organizations', people: 'People', other: 'Other entities' };

/** What the registry says about a linked entity. */
export interface EntityInfo { name: string; type: string }

export interface TermRow {
  entry: DebateGlossaryEntry;
  group: TermGroup;
  /** The row's name: the entity's name for a linked entry, else the term. */
  name: string;
  /** The debate's own wording, when it differs from the entity's name (`as “the CPPA”`). */
  asTerm: string | null;
  /** Stored turn indexes where a form occurs, ascending. */
  turns: number[];
  /** Occurrences in the transcript and the synthesis together. */
  mentions: number;
  /** The synthesis names it (the row links to the synthesis). */
  inSynthesis: boolean;
  /** A registry entity the debate mentions that the glossary does not link: its card is the entity card (t/1601). */
  fromRegistry: boolean;
}

export function groupOf(entry: DebateGlossaryEntry, info: EntityInfo | undefined): TermGroup {
  if (entry.kind !== 'entity') return 'coined';
  // t/1625: an entry linked to an organization is an Organization; one linked to a vocabulary term or lineage item is a coined term.
  const kind = entryLink(entry)?.kind;
  if (kind === 'organization') return 'organizations';
  if (kind === 'vocabulary' || kind === 'lineage') return 'coined';
  return groupOfType(info?.type);
}

/** The registry's EntityType is 'person' | 'artifact' | 'event' | 'legislation' | 'institution' (lib/entities/types.ts): an institution is an
 *  organization; legislation, event and artifact are Other entities. */
export function groupOfType(type: string | undefined): TermGroup {
  const t = type?.toLowerCase();
  if (t === 'institution' || t === 'organization' || t === 'organisation') return 'organizations';
  if (t === 'person') return 'people';
  return 'other';
}

/** One row per entry. `texts` is one string per transcript turn; `info` maps an entity ref to its registry facts (absent until it loads). */
export function buildTermRows(
  entries: readonly DebateGlossaryEntry[], texts: readonly { turn: number; text: string }[], info: ReadonlyMap<string, EntityInfo>,
  cards: Readonly<Record<string, LinkCard>> = {}, synthesisTexts: readonly string[] = [],
): TermRow[] {
  return sortRows(entries.map((entry): TermRow => {
    const turns: number[] = [];
    let mentions = 0;
    for (const t of texts) {
      const n = findGlossaryMatches(t.text, [entry]).length;
      if (n > 0) { turns.push(t.turn); mentions += n; }
    }
    let inSynthesis = false;
    for (const text of synthesisTexts) {
      const n = findGlossaryMatches(text, [entry]).length;
      if (n > 0) { inSynthesis = true; mentions += n; }
    }
    const i = entry.entity_ref ? info.get(entry.entity_ref) : undefined;
    // A non-entity link names itself by its resolved card.
    const cardName = entryLink(entry)?.kind !== 'entity' ? cards[entry.id]?.label : undefined;
    const registryName = i?.name ?? cardName;
    const name = registryName ?? entry.term;
    return { entry, group: groupOf(entry, i), name, asTerm: registryName && registryName.toLowerCase() !== entry.term.toLowerCase() ? entry.term : null, turns, mentions, inSynthesis, fromRegistry: false };

  }));
}

/** The stand-in entry for a registry entity row: the entity card reads `entity_ref`. */
export function mentionEntry(m: EntityMention): DebateGlossaryEntry {
  return { id: `ent:${m.entityId}`, term: m.name, aliases: [], kind: 'entity', entity_ref: m.entityId, origin: 'ai', source_turns: m.turns, updated_at: '' };
}

/** Registry entities the debate mentions, minus those a glossary entry already links (the glossary card wins). */
export function mentionRows(mentions: readonly EntityMention[], glossaryRefs: ReadonlySet<string>): TermRow[] {
  return mentions.filter(m => !glossaryRefs.has(m.entityId)).map((m): TermRow => ({
    entry: mentionEntry(m), group: groupOfType(m.type), name: m.name, asTerm: null, turns: m.turns, mentions: m.count, inSynthesis: m.inSynthesis, fromRegistry: true,
  }));
}

/** A-Z by the name shown (Design t/1684#1-#2, the human's request): an explicit 'en' locale (the container and the desktop may default differently), case-insensitive, accents folded ('base'), numbers natural ('Order 14110' before 'Order 14365'), no article stripping, so
 *  'the shield' sits under T. Equal names keep first-appearance order (a row that occurs nowhere after those that occur; synthesis-only rows after the turns). */
export function sortRows(rows: readonly TermRow[]): TermRow[] {
  const first = (r: TermRow) => r.turns[0] ?? (r.inSynthesis ? Number.MAX_SAFE_INTEGER - 1 : r.entry.first_turn ?? Number.MAX_SAFE_INTEGER);
  return [...rows].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }) || first(a) - first(b));
}

export interface TermGroupRows { group: TermGroup; label: string; rows: TermRow[] }

/** The groups in the spec's order; an empty group is not returned. */
export function groupRows(rows: readonly TermRow[]): TermGroupRows[] {
  return GROUP_ORDER.map(group => ({ group, label: GROUP_LABEL[group], rows: rows.filter(r => r.group === group) })).filter(g => g.rows.length > 0);
}

/** Case-insensitive substring on the name, the debate's wording and the aliases. */
export function filterRows(rows: readonly TermRow[], query: string): TermRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter(r => [r.name, r.entry.term, ...r.entry.aliases].some(s => s.toLowerCase().includes(q)));
}

/** More rows than this and the filter field shows. */
export const FILTER_AFTER = 12;
/** A group with more rows than this shows its first GROUP_SHOWN until 'Show all'. */
export const GROUP_AFTER = 10;
export const GROUP_SHOWN = 10;
