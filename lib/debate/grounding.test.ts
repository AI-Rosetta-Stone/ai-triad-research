// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { groundingFor, groundingCategoryIn, type GroundingLookup } from './grounding.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the grounding category takes the topic's camps (condition 1)
const lookup: GroundingLookup = {
  label: id => ({ 'acc-beliefs-001': 'Scaling works', 'saf-desires-002': 'Safe systems', 'sit-003': 'Compute race' } as Record<string, string>)[id],
  tier: id => ({ 'acc-beliefs-001': 'well_tested', 'saf-desires-002': 'untested' } as Record<string, 'well_tested' | 'untested'>)[id],
};
const t = (id: string, speaker: string, refs: Array<{ node_id: unknown; relevance?: unknown }>) => ({ id, speaker: speaker as never, taxonomy_refs: refs });

const TRANSCRIPT = [
  t('e0', 'moderator', [{ node_id: 'sit-003', relevance: 'frame' }]),
  t('e1', 'accelerationist', [{ node_id: 'acc-beliefs-001', relevance: 'r1' }, { node_id: 'saf-desires-002', relevance: 'r2' }]),
  t('e2', 'safetyist', [{ node_id: 'saf-desires-002', relevance: 'r3' }, { node_id: 'acc-beliefs-001', relevance: 'r4' }]),
  t('e3', 'accelerationist', [{ node_id: 'acc-beliefs-001', relevance: 'r5' }]),
];

describe('groundingFor', () => {
  it('makes one node per distinct id, in first-seen order, with refs in transcript order and 0-based stored indexes', () => {
    const { nodes } = groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT });
    expect(nodes.map(n => n.id)).toEqual(['sit-003', 'acc-beliefs-001', 'saf-desires-002']);
    expect(nodes[1].refs).toEqual([
      { entryId: 'e1', index: 1, speaker: 'accelerationist', relevance: 'r1' },
      { entryId: 'e2', index: 2, speaker: 'safetyist', relevance: 'r4' },
      { entryId: 'e3', index: 3, speaker: 'accelerationist', relevance: 'r5' },
    ]);
  });

  it('carries the injected label and tier, and the category from the id', () => {
    const [sit, acc, saf] = groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes;
    expect([acc.label, acc.labelKnown, acc.tier, acc.category]).toEqual(['Scaling works', true, 'well_tested', 'beliefs']);
    expect([saf.tier, saf.category]).toEqual(['untested', 'desires']);
    expect(sit.category).toBe('situations');
    expect('tier' in sit).toBe(false); // no tier from the lookup: the key is absent
  });

  it('a node the lookup has no label for keeps its id as the label, says labelKnown false, and is reported once', () => {
    const seen: string[] = [];
    const tr = [t('e0', 'safetyist', [{ node_id: 'saf-beliefs-999' }]), t('e1', 'skeptic', [{ node_id: 'saf-beliefs-999' }])];
    const { nodes } = groundingFor(tr, lookup, { camps: BUILTIN_AI_CONTEXT, onUnknownLabel: id => seen.push(id) });
    expect(nodes[0]).toMatchObject({ id: 'saf-beliefs-999', label: 'saf-beliefs-999', labelKnown: false, category: 'beliefs' });
    expect(nodes[0].refs.map(r => r.relevance)).toEqual(['', '']);
    expect(seen).toEqual(['saf-beliefs-999']);
  });

  it('onUnknownLabel is NOT called for a node whose label is known', () => {
    const seen: string[] = [];
    groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT, onUnknownLabel: id => seen.push(id) });
    expect(seen).toEqual([]);
  });

  it('a blank or whitespace label counts as unknown: the id is the label, labelKnown is false, the callback fires', () => {
    const seen: string[] = [];
    const blank: GroundingLookup = { label: id => (id === 'acc-beliefs-001' ? '' : '   '), tier: () => undefined };
    const tr = [t('e0', 'skeptic', [{ node_id: 'acc-beliefs-001' }, { node_id: 'saf-desires-002' }])];
    const { nodes } = groundingFor(tr, blank, { camps: BUILTIN_AI_CONTEXT, onUnknownLabel: id => seen.push(id) });
    expect(nodes.map(n => [n.label, n.labelKnown])).toEqual([['acc-beliefs-001', false], ['saf-desires-002', false]]);
    expect(seen).toEqual(['acc-beliefs-001', 'saf-desires-002']);
  });

  it('speakers filters entries, drops nodes with no remaining ref, and keeps the full-transcript index', () => {
    const { nodes } = groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: ['safetyist'] });
    expect(nodes.map(n => n.id)).toEqual(['saf-desires-002', 'acc-beliefs-001']);
    expect(nodes[1].refs).toEqual([{ entryId: 'e2', index: 2, speaker: 'safetyist', relevance: 'r4' }]);
  });

  it('a node two camps cite appears for each camp, and each call counts only that camp', () => {
    const a = groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: ['accelerationist'] }).nodes.find(n => n.id === 'saf-desires-002')!;
    const s = groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: ['safetyist'] }).nodes.find(n => n.id === 'saf-desires-002')!;
    expect(a.refs).toHaveLength(1);
    expect(s.refs).toHaveLength(1);
  });

  it('no speakers option counts every speaker including the moderator; an empty list counts none', () => {
    expect(groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes.flatMap(n => n.refs)).toHaveLength(6);
    expect(groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: [] }).nodes).toEqual([]);
  });

  it('a repeated citation inside one entry counts twice (the panel counts references, not statements)', () => {
    const tr = [t('e0', 'skeptic', [{ node_id: 'skp-intentions-001', relevance: 'a' }, { node_id: 'skp-intentions-001', relevance: 'b' }])];
    expect(groundingFor(tr, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes[0].refs.map(r => r.relevance)).toEqual(['a', 'b']);
  });

  it('skips malformed refs and entries without taxonomy_refs, and does not throw', () => {
    const tr = [
      { id: 'e0', speaker: 'safetyist' as never },
      { id: 'e1', speaker: 'safetyist' as never, taxonomy_refs: null },
      t('e2', 'safetyist', [{ node_id: '' }, { node_id: 42 }, { node_id: undefined }, { node_id: 'acc-beliefs-001', relevance: 7 }]),
    ];
    const { nodes } = groundingFor(tr, lookup, { camps: BUILTIN_AI_CONTEXT });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].refs).toEqual([{ entryId: 'e2', index: 2, speaker: 'safetyist', relevance: '' }]);
  });

  it('an empty transcript gives no nodes and the lookup is not called', () => {
    const l = { label: vi.fn(), tier: vi.fn() };
    expect(groundingFor([], l, { camps: BUILTIN_AI_CONTEXT })).toEqual({ nodes: [] });
    expect(l.label).not.toHaveBeenCalled();
  });

  it('does not mutate the transcript', () => {
    const copy = JSON.stringify(TRANSCRIPT);
    groundingFor(TRANSCRIPT, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: ['safetyist'] });
    expect(JSON.stringify(TRANSCRIPT)).toBe(copy);
  });
});

describe('groundingCategoryIn on the AI topic', () => {
  it.each([
    ['acc-beliefs-001', 'beliefs'], ['saf-desires-002', 'desires'], ['skp-intentions-310', 'intentions'],
    ['sit-003', 'situations'], ['cc-001', 'other'], ['acc-weird-001', 'other'], ['zzz-beliefs-001', 'other'], ['', 'other'],
  ])('%s is %s', (id, want) => { expect(groundingCategoryIn(BUILTIN_AI_CONTEXT, id)).toBe(want); });
});
