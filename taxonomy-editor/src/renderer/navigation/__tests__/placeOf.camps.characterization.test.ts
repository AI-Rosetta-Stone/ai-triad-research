// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1b: characterization of placeOf's taxonomy (camp) resolvers and its fixed tools, written against the code BEFORE the
// topic context became an argument. Whole-PlaceInfo equality: a place key, a path, a label or a crumb that moves fails here.

import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { placeOf, type AppState } from '../placeOf';
import type { TaxonomyStore } from '../../hooks/useTaxonomyStore';

/** The one call site of the unit under test, so the topic argument is added in one place. */
const resolve = (state: AppState) => placeOf(BUILTIN_AI_CONTEXT, state);

const store = (extra: Record<string, unknown> = {}): TaxonomyStore => ({ activeTab: 'rosetta-stone', selectedNodeId: null, ...extra }) as unknown as TaxonomyStore;
const at = (tab: string, taxonomyStore: TaxonomyStore): AppState => ({ taxonomyStore, activeTab: tab });

const CAMPS = [
  { tab: 'accelerationist', prefix: 'acc', name: 'Accelerationist' },
  { tab: 'safetyist', prefix: 'saf', name: 'Safetyist' },
  { tab: 'skeptic', prefix: 'skp', name: 'Skeptic' },
] as const;

describe('placeOf: the three camps (taxonomy tool)', () => {
  it.each(CAMPS)('$tab with no node selected is the camp page with its dot', ({ tab, prefix, name }) => {
    expect(resolve(at(tab, store()))).toEqual({
      tool: 'taxonomy',
      path: `/taxonomy/${prefix}`,
      placeKey: 'taxonomy:none',
      label: `Taxonomy: ${name}`,
      crumbs: [{ text: 'Taxonomy' }, { text: name, camp: prefix }],
    });
  });

  it.each(CAMPS)('$tab with a labelled node adds the node crumb and links the camp up', ({ tab, prefix, name }) => {
    const nodeId = `${prefix}-beliefs-001`;
    const s = store({ selectedNodeId: nodeId, [tab]: { nodes: [{ id: 'other', label: 'Not this one' }, { id: nodeId, label: 'The node label' }] } });
    expect(resolve(at(tab, s))).toEqual({
      tool: 'taxonomy',
      path: `/taxonomy/${prefix}?node=${nodeId}`,
      placeKey: `taxonomy:${nodeId}`,
      label: 'Taxonomy: The node label',
      crumbs: [{ text: 'Taxonomy' }, { text: name, camp: prefix, href: `/taxonomy/${prefix}` }, { text: 'The node label' }],
    });
  });

  it.each(CAMPS)('$tab with a node whose label is not (yet) known shows only the camp crumb, never the id', ({ tab, prefix, name }) => {
    const nodeId = `${prefix}-goals-002`;
    expect(resolve(at(tab, store({ selectedNodeId: nodeId, [tab]: { nodes: [{ id: 'other', label: 'x' }] } })))).toEqual({
      tool: 'taxonomy',
      path: `/taxonomy/${prefix}?node=${nodeId}`,
      placeKey: `taxonomy:${nodeId}`,
      label: `Taxonomy: ${name}`,
      crumbs: [{ text: 'Taxonomy' }, { text: name, camp: prefix, href: `/taxonomy/${prefix}` }],
    });
  });

  it.each(CAMPS)('$tab reads the node label from its OWN camp file, not another camp\'s', ({ tab, prefix }) => {
    const nodeId = `${prefix}-beliefs-009`;
    const otherTab = CAMPS.find(c => c.tab !== tab)!.tab;
    const s = store({ selectedNodeId: nodeId, [otherTab]: { nodes: [{ id: nodeId, label: 'Wrong camp' }] }, [tab]: null });
    const place = resolve(at(tab, s));
    expect(place.crumbs).toHaveLength(2);
    expect(place.label).not.toContain('Wrong camp');
  });

  it('a camp file that has not loaded (undefined) is the same as a node without a label', () => {
    const place = resolve(at('skeptic', store({ selectedNodeId: 'skp-beliefs-003' })));
    expect(place.crumbs.map(c => c.text)).toEqual(['Taxonomy', 'Skeptic']);
  });

  it('percent-encodes a node id in the path and keeps it raw in the place key', () => {
    const place = resolve(at('safetyist', store({ selectedNodeId: 'saf node/1&x' })));
    expect(place.path).toBe('/taxonomy/saf?node=saf%20node%2F1%26x');
    expect(place.placeKey).toBe('taxonomy:saf node/1&x');
  });
});

describe('placeOf: the situations layer', () => {
  it('has no camp dot and the sit path', () => {
    expect(resolve(at('situations', store()))).toEqual({
      tool: 'taxonomy',
      path: '/taxonomy/sit',
      placeKey: 'taxonomy:none',
      label: 'Taxonomy: Situations',
      crumbs: [{ text: 'Taxonomy' }, { text: 'Situations' }],
    });
  });

  it('with a labelled node links the layer up and carries the node', () => {
    const s = store({ selectedNodeId: 'sit-001', situations: { nodes: [{ id: 'sit-001', label: 'A situation' }] } });
    expect(resolve(at('situations', s))).toEqual({
      tool: 'taxonomy',
      path: '/taxonomy/sit?node=sit-001',
      placeKey: 'taxonomy:sit-001',
      label: 'Taxonomy: A situation',
      crumbs: [{ text: 'Taxonomy' }, { text: 'Situations', href: '/taxonomy/sit' }, { text: 'A situation' }],
    });
  });
});

describe('placeOf: fixed tools and the fallback', () => {
  it.each([
    ['cruxes', 'Cruxes', '/cruxes'],
    ['summaries', 'Summaries', '/summaries'],
    ['validation', 'Validation', '/validation'],
    ['organizations', 'Organizations', '/organizations'],
  ])('%s is one crumb, no item', (tab, text, path) => {
    expect(resolve(at(tab, store()))).toEqual({ tool: tab, path, placeKey: `${tab}:none`, label: text, crumbs: [{ text }] });
  });

  it('conflicts with no claim, with a claim, and with a claim whose label is known', () => {
    expect(resolve(at('conflicts', store())).placeKey).toBe('conflicts:none');
    expect(resolve(at('conflicts', store({ selectedNodeId: 'c-1' })))).toEqual({
      tool: 'conflicts', path: '/conflicts?claim=c-1', placeKey: 'conflicts:c-1', label: 'Conflicts', crumbs: [{ text: 'Conflicts', href: '/conflicts' }],
    });
    expect(resolve(at('conflicts', store({ selectedNodeId: 'c-1', conflicts: [{ claim_id: 'c-1', claim_label: 'Claim one' }] })))).toEqual({
      tool: 'conflicts', path: '/conflicts?claim=c-1', placeKey: 'conflicts:c-1', label: 'Conflicts: Claim one', crumbs: [{ text: 'Conflicts', href: '/conflicts' }, { text: 'Claim one' }],
    });
  });

  it.each(['rosetta-stone', 'definitely-not-a-tab', ''])('%j is the Rosetta Stone home place', (tab) => {
    expect(resolve(at(tab, store()))).toEqual({ tool: 'rosetta-stone', path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone', crumbs: [{ text: 'Rosetta Stone' }] });
  });

  it('a tab named after a camp that this topic does not have is the home place (built-in AI topic has exactly these camps)', () => {
    expect(BUILTIN_AI_CONTEXT.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(resolve(at('contrarian', store())).placeKey).toBe('rosetta-stone');
  });
});
