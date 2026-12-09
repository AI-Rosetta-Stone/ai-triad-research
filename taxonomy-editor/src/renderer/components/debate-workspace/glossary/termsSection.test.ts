// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { buildTermRows, groupRows, filterRows, groupOf, groupOfType, mentionRows, sortRows } from './termsSection';
import type { DebateGlossaryEntry } from './types';

const e = (id: string, term: string, over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id, term, aliases: [], kind: 'text', definition: 'D.', origin: 'ai', source_turns: [], updated_at: 'n', ...over,
});
const texts = [
  { turn: 0, text: 'nothing here' },
  { turn: 1, text: 'The merged design is odd; the merged design again.' },
  { turn: 2, text: 'METR said so; the CPPA agreed.' },
  { turn: 3, text: 'Merged design returns.' },
];

describe('buildTermRows', () => {
  it('counts every occurrence and lists the turns where a term occurs', () => {
    const [r] = buildTermRows([e('g-a', 'merged design')], texts, new Map());
    expect(r.mentions).toBe(3);
    expect(r.turns).toEqual([1, 3]);
  });
  it('matches an alias', () => {
    const [r] = buildTermRows([e('g-c', 'California Privacy Protection Agency', { aliases: ['the CPPA'] })], texts, new Map());
    expect(r.turns).toEqual([2]);
  });
  it('a term that matches nothing still lists, with 0 mentions and no turns', () => {
    const [r] = buildTermRows([e('g-z', 'zzz')], texts, new Map());
    expect([r.mentions, r.turns]).toEqual([0, []]);
  });
  it('sorts A-Z by the name shown, whatever the first appearance (t/1684)', () => {
    const rows = buildTermRows([e('g-z', 'zzz'), e('g-t', 'METR'), e('g-m', 'merged design'), e('g-a', 'alpha')], texts, new Map());
    expect(rows.map(r => r.entry.id)).toEqual(['g-a', 'g-m', 'g-t', 'g-z']); // 'merged design' is the first to appear, 'alpha' occurs nowhere
  });
  it('an entity-linked entry is one row named for the entity, with the debate wording as "as"', () => {
    const entry = e('g-cppa', 'the CPPA', { kind: 'entity', entity_ref: 'ent-1', definition: undefined });
    const [r] = buildTermRows([entry], texts, new Map([['ent-1', { name: 'California Privacy Protection Agency', type: 'institution' }]]));
    expect([r.name, r.asTerm, r.group]).toEqual(['California Privacy Protection Agency', 'the CPPA', 'organizations']);
  });
  it('no "as" when the debate used the entity\'s own name', () => {
    const entry = e('g-m', 'METR', { kind: 'entity', entity_ref: 'ent-2' });
    const [r] = buildTermRows([entry], texts, new Map([['ent-2', { name: 'METR', type: 'institution' }]]));
    expect(r.asTerm).toBeNull();
  });
});

describe('groups', () => {
  it('orders coined, organizations, people, other, and leaves an empty group out', () => {
    const info = new Map([['o', { name: 'O', type: 'institution' }], ['p', { name: 'P', type: 'person' }], ['l', { name: 'L', type: 'legislation' }]]);
    const rows = buildTermRows([
      e('g-l', 'L', { kind: 'entity', entity_ref: 'l' }), e('g-p', 'P', { kind: 'entity', entity_ref: 'p' }), e('g-o', 'O', { kind: 'entity', entity_ref: 'o' }), e('g-t', 'T'),
    ], texts, info);
    expect(groupRows(rows).map(g => g.group)).toEqual(['coined', 'organizations', 'people', 'other']);
    expect(groupRows(rows.filter(r => r.group === 'people')).map(g => g.group)).toEqual(['people']);
  });
  it('an entity whose type has not loaded is Other until it does', () => {
    expect(groupOf(e('g', 'x', { kind: 'entity', entity_ref: 'r' }), undefined)).toBe('other');
  });
});

describe('filterRows', () => {
  const rows = buildTermRows([e('g-a', 'merged design', { aliases: ['the draft'] }), e('g-b', 'METR')], texts, new Map());
  it('matches the name or an alias, case-insensitively, as a substring', () => {
    expect(filterRows(rows, 'MERGED').map(r => r.entry.id)).toEqual(['g-a']);
    expect(filterRows(rows, 'draft').map(r => r.entry.id)).toEqual(['g-a']);
    expect(filterRows(rows, 'xyz')).toEqual([]);
    expect(filterRows(rows, '  ').length).toBe(2);
  });
});

describe('groups and order, pinned (Quality, #6334)', () => {
  const linked = (type: string) => groupOf(e('g', 'x', { kind: 'entity', entity_ref: 'r' }), { name: 'X', type });
  it('maps every registry EntityType: institution is Organizations, person People, legislation/event/artifact Other', () => {
    expect(['institution', 'person', 'legislation', 'event', 'artifact'].map(linked)).toEqual(['organizations', 'people', 'other', 'other', 'other']);
  });
  it('an entity the registry could not resolve (info absent) is Other, named for the term', () => {
    const [r] = buildTermRows([e('g-x', 'METR', { kind: 'entity', entity_ref: 'ent-9' })], texts, new Map());
    expect([r.group, r.name, r.asTerm]).toEqual(['other', 'METR', null]);
  });
  it('case-insensitive, numbers natural, no article stripping (t/1684)', () => {
    const names = ['the shield', 'Order 14365', 'apple', 'Zed', 'order 14110', 'Banana', 'Order 9'];
    const rows = buildTermRows(names.map((n, i) => e(`g-${i}`, n)), [], new Map());
    expect(rows.map(r => r.name)).toEqual(['apple', 'Banana', 'Order 9', 'order 14110', 'Order 14365', 'the shield', 'Zed']);
  });
  it('accents fold and the order does not depend on the default locale (explicit en, t/1684 follow-up)', () => {
    const names = ['Zoë', 'zoe', 'Émile', 'emile', 'Étude', 'etude', 'apple'];
    const rows = buildTermRows(names.map((n, i) => e(`g-${i}`, n)), [], new Map());
    expect(rows.map(r => r.name)).toEqual(['apple', 'Émile', 'emile', 'Étude', 'etude', 'Zoë', 'zoe']); // é and e are one letter ('base'); equal names keep stored order
  });
  it('equal names keep first-appearance order, a row that occurs nowhere after those that occur', () => {
    const rows = buildTermRows([e('g-none', 'resume', { first_turn: 9 }), e('g-seen', 'résumé')], [{ turn: 1, text: 'The résumé here' }], new Map());
    expect(rows.map(r => r.entry.id)).toEqual(['g-seen', 'g-none']);
  });
});

describe('registry mentions (t/1601)', () => {
  const m = (entityId: string, name: string, type: string, turns: number[], over: object = {}) => ({ entityId, name, type, turns, firstTurn: turns[0] ?? null, count: turns.length || 1, inSynthesis: false, synthesisSections: [], ...over });
  it('maps the registry types: institution is an organization, person a person, the rest Other', () => {
    expect(['institution', 'person', 'legislation', 'event', 'artifact', undefined].map(t => groupOfType(t))).toEqual(['organizations', 'people', 'other', 'other', 'other', 'other']);
  });
  it('drops an entity a glossary entry already links', () => {
    const rows = mentionRows([m('ent-1', 'METR', 'institution', [3]), m('ent-2', 'Zed', 'person', [4])], new Set(['ent-1']));
    expect(rows.map(r => r.name)).toEqual(['Zed']);
    expect(rows[0].fromRegistry).toBe(true);
    expect(rows[0].entry).toMatchObject({ kind: 'entity', entity_ref: 'ent-2' });
  });
  it('sorts registry mentions and glossary rows together A-Z by name (t/1684)', () => {
    const rows = [
      ...mentionRows([m('ent-s', 'Syn Only', 'person', [], { inSynthesis: true }), m('ent-b', 'Later', 'person', [5]), m('ent-a', 'Early', 'person', [2])], new Set()),
      ...buildTermRows([e('g-z', 'abc nowhere')], texts, new Map()),
    ];
    expect(sortRows(rows).map(r => r.name)).toEqual(['abc nowhere', 'Early', 'Later', 'Syn Only']);
  });
  it('counts a glossary term in the synthesis text and flags it', () => {
    const [r] = buildTermRows([e('g-a', 'merged design')], texts, new Map(), {}, ['The merged design won.']);
    expect([r.inSynthesis, r.mentions]).toEqual([true, 4]);
  });
});
