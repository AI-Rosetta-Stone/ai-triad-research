// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (Design t/2157#4): the one-line Why and How summaries on a collapsed turn card.
import { describe, it, expect } from 'vitest';
import type { TaxonomyRef } from '@lib/debate/types';
import { whyLine, howLine, overrideNoteOf, taxonomyLoadedFor } from './collapsedSummary';
import type { StatementHowModel } from './statementHow';

const ref = (node_id: string, label?: string): TaxonomyRef => ({ node_id, label, relevance: 'r' });
const labelOf = (r: TaxonomyRef): string => r.label ?? r.node_id;

describe('whyLine', () => {
  it('count first, then the first node as id and label, then +K more', () => {
    expect(whyLine([ref('acc-beliefs-093', 'Host-First Liability'), ref('saf-desires-001', 'B'), ref('skp-beliefs-002', 'C')], labelOf))
      .toEqual({ kind: 'why', lead: 'Why: 3 nodes,', node: 'acc-beliefs-093 Host-First Liability', more: ', +2 more' });
  });
  it('one node: singular, and no +K more', () => {
    expect(whyLine([ref('acc-beliefs-093', 'Host-First Liability')], labelOf)).toEqual({ kind: 'why', lead: 'Why: 1 node,', node: 'acc-beliefs-093 Host-First Liability', more: '' });
  });
  it('exactly two nodes: +1 more', () => {
    expect(whyLine([ref('a-1', 'A'), ref('a-2', 'B')], labelOf).more).toBe(', +1 more');
  });
  it('no nodes: the empty line, never blank', () => {
    expect(whyLine([], labelOf)).toEqual({ kind: 'why', lead: 'Why: no taxonomy nodes cited', node: '', more: '' });
  });
  it('a label that is only the id (not yet resolved) shows the id once; a blank label too', () => {
    expect(whyLine([ref('acc-beliefs-093')], labelOf).node).toBe('acc-beliefs-093');
    expect(whyLine([ref('acc-beliefs-093', '  ')], labelOf).node).toBe('acc-beliefs-093');
  });
});

const model = (over: Partial<StatementHowModel> = {}): StatementHowModel => ({
  claims: [], attackCount: 0, supportCount: 0, moves: [], assumptions: [], anticipated: [], ...over,
});
const claim = (i: number) => ({ index: i, node: {} as never, attacks: [], supports: [] });

describe('howLine', () => {
  it('counts first (non-zero only, claims then attacks then assumptions), then the focus', () => {
    expect(howLine(model({ claims: [claim(1), claim(2), claim(3)], attackCount: 1, assumptions: [{ assumption: 'a' }, { assumption: 'b' }], focus: 'Whether compute is the right trigger' }), false))
      .toEqual({ kind: 'how', lead: 'How: 3 claims, 1 attack, 2 assumptions.', focus: 'Whether compute is the right trigger' });
  });
  it('leaves out a zero count and says singular for one', () => {
    expect(howLine(model({ claims: [claim(1)], attackCount: 0, assumptions: [{ assumption: 'a' }] }), false).lead).toBe('How: 1 claim, 1 assumption.');
  });
  it('a focus with no counts still reads as How: Focus', () => {
    expect(howLine(model({ focus: 'The trigger' }), false)).toEqual({ kind: 'how', lead: 'How:', focus: 'The trigger' });
  });
  it('no plan data: How: no plan recorded', () => {
    expect(howLine(model(), false)).toEqual({ kind: 'how', lead: 'How: no plan recorded', focus: '' });
    expect(howLine(model({ focus: '   ' }), false).lead).toBe('How: no plan recorded');
  });
  it('no argument network yet: loading while the debate generates, otherwise no plan recorded', () => {
    expect(howLine(null, true)).toEqual({ kind: 'how', lead: 'How: loading', focus: '' });
    expect(howLine(null, false)).toEqual({ kind: 'how', lead: 'How: no plan recorded', focus: '' });
  });
});

describe('overrideNoteOf (Design p/14#606)', () => {
  it('names the card mode and the page mode', () => {
    expect(overrideNoteOf('why', 'reasoning')).toBe('Shows Why; the page is set to How');
    expect(overrideNoteOf('reasoning', 'brief')).toBe('Shows How; the page is set to Statement');
    expect(overrideNoteOf('detailed', 'why')).toBe('Shows Statement; the page is set to Why');
  });
  it('no note without an override, or when the override is the same mode as the page', () => {
    expect(overrideNoteOf(undefined, 'why')).toBeNull();
    expect(overrideNoteOf('terms', 'why')).toBeNull();       // another Why view
    expect(overrideNoteOf('claims', 'reasoning')).toBeNull(); // another How view
    expect(overrideNoteOf('detailed', 'brief')).toBeNull();   // another Statement length
  });
});

describe('taxonomyLoadedFor (TL p/11#527)', () => {
  it('loaded when every camp key of the topic and the situations are present', () => {
    expect(taxonomyLoadedFor({ pro: {}, con: {}, situations: {} }, ['pro', 'con'])).toBe(true);
    expect(taxonomyLoadedFor({ accelerationist: {}, safetyist: {}, skeptic: {}, situations: {} }, ['accelerationist', 'safetyist', 'skeptic'])).toBe(true);
  });
  it('not loaded when any camp, or the situations, is null or missing', () => {
    expect(taxonomyLoadedFor({ pro: {}, con: null, situations: {} }, ['pro', 'con'])).toBe(false);
    expect(taxonomyLoadedFor({ pro: {}, situations: {} }, ['pro', 'con'])).toBe(false);
    expect(taxonomyLoadedFor({ pro: {}, con: {}, situations: null }, ['pro', 'con'])).toBe(false);
    expect(taxonomyLoadedFor({ pro: {}, con: {} }, ['pro', 'con'])).toBe(false);
  });
  it('the three AI camps loaded do not make a topic with other camps loaded', () => {
    expect(taxonomyLoadedFor({ accelerationist: {}, safetyist: {}, skeptic: {}, situations: {} }, ['pro', 'con'])).toBe(false);
  });
});
