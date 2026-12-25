// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1308: pins what the Why node card shows for each kind of node, so a swapped camp or category cannot ship (Quality's mutation pass on #6049).

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { describe, it, expect } from 'vitest';
import { whyNodeCardModel } from './whyNodeCard';
import { anchoredPosition } from './WhyNodePopover';

const CAMPS = BUILTIN_AI_CONTEXT.camps;
const pov = (p: string, category: string, id = 'x-1') => ({ type: 'pov', pov: p, node: { id, label: 'L', category, description: 'D' } }) as never;

describe('whyNodeCardModel camps and routes', () => {
  it.each([['accelerationist', 'acc'], ['safetyist', 'saf'], ['skeptic', 'skp']])('%s is camp %s and routes to /taxonomy/%s', (p, camp) => {
    const m = whyNodeCardModel('n-1', pov(p, 'Beliefs'), CAMPS);
    expect(m.camp).toBe(camp);
    expect(m.taxonomyPath).toBe(`/taxonomy/${camp}?node=n-1`);
  });

  it('an unknown POV key gets no camp tag and no taxonomy link rather than a wrong one', () => {
    const m = whyNodeCardModel('n-1', pov('moderator', 'Beliefs'), CAMPS);
    expect(m.camp).toBeNull();
    expect(m.taxonomyPath).toBeNull();
  });

  it.each([['Beliefs', 'Belief'], ['Desires', 'Desire'], ['Intentions', 'Intention']])('category %s reads %s', (cat, label) => {
    expect(whyNodeCardModel('n', pov('safetyist', cat), CAMPS).category).toBe(label);
  });

  it('a situation has no camp, the Situation category and the sit route', () => {
    const m = whyNodeCardModel('sit-003', { type: 'situations', node: { id: 'sit-003', label: 'S', description: 'SD' } } as never, CAMPS);
    expect(m).toMatchObject({ camp: null, category: 'Situation', title: 'S', description: 'SD', taxonomyPath: '/taxonomy/sit?node=sit-003', missing: false });
  });

  it('a policy action has its action as the title, no camp and no taxonomy page', () => {
    const m = whyNodeCardModel('pol-001', { type: 'policy', policy: { id: 'pol-001', action: 'Fund research', description: 'Money.', source_povs: [], member_count: 1 }, referencingNodes: [] } as never, CAMPS);
    expect(m).toMatchObject({ camp: null, category: 'Policy action', title: 'Fund research', description: 'Money.', taxonomyPath: null });
  });

  it('an id the taxonomy no longer holds is marked missing and shows its id as the title', () => {
    expect(whyNodeCardModel('gone-9', null, CAMPS)).toMatchObject({ title: 'gone-9', missing: true, camp: null, taxonomyPath: null });
  });

  it('encodes the node id in the route', () => {
    expect(whyNodeCardModel('a b', pov('skeptic', 'Beliefs'), CAMPS).taxonomyPath).toBe('/taxonomy/skp?node=a%20b');
  });
});

describe('anchoredPosition (flip and clamp)', () => {
  const view = { width: 1000, height: 800 };
  const rect = (o: Partial<DOMRect>) => ({ top: 100, bottom: 120, left: 100, right: 300, width: 200, height: 20, x: 100, y: 100, ...o }) as DOMRect;

  it('opens below the row when there is room', () => {
    expect(anchoredPosition(rect({}), { width: 420, height: 200 }, view)).toEqual({ top: 126, left: 100 });
  });

  it('flips above the row when it does not fit below and there is more room above', () => {
    const p = anchoredPosition(rect({ top: 600, bottom: 620 }), { width: 420, height: 300 }, view);
    expect(p.top).toBe(600 - 6 - 300);
  });

  it('keeps a card that is too wide inside the right edge', () => {
    expect(anchoredPosition(rect({ left: 900, right: 990 }), { width: 420, height: 100 }, view).left).toBe(1000 - 420 - 8);
  });

  it('never goes above the top edge', () => {
    expect(anchoredPosition(rect({ top: 10, bottom: 30 }), { width: 420, height: 790 }, view).top).toBeGreaterThanOrEqual(8);
  });
});

describe('whyNodeCardModel shows the plain description (reader-facing popup)', () => {
  const withPlain = (extra: Record<string, unknown>) => ({ type: 'pov', pov: 'safetyist', node: { id: 'saf-beliefs-001', label: 'L', category: 'Beliefs', description: 'Formal text.', ...extra } }) as never;
  it('uses plain_description when there is one', () => {
    expect(whyNodeCardModel('saf-beliefs-001', withPlain({ plain_description: 'Plain text.' }), CAMPS).description).toBe('Plain text.');
  });
  it('falls back to the formal description when plain is missing, null or empty', () => {
    for (const plain of [undefined, null, '', '   ', ' 	 ']) { // a whitespace-only plain text would show a blank popup (Quality, #6093)
      expect(whyNodeCardModel('saf-beliefs-001', withPlain({ plain_description: plain }), CAMPS).description).toBe('Formal text.');
    }
  });
  it('a situation node does the same', () => {
    const m = whyNodeCardModel('sit-003', { type: 'situations', node: { id: 'sit-003', label: 'S', description: 'Formal.', plain_description: 'Plain.' } } as never, CAMPS);
    expect(m.description).toBe('Plain.');
  });
});

describe('whyNodeCardModel carries the aphorism', () => {
  const withAph = (graph_attributes: unknown) => ({ type: 'pov', pov: 'safetyist', node: { id: 'saf-beliefs-001', label: 'L', category: 'Beliefs', description: 'D', graph_attributes } }) as never;
  it('a BDI node gives its graph_attributes.aphorism, trimmed', () => {
    expect(whyNodeCardModel('saf-beliefs-001', withAph({ aphorism: '  Trust, but verify.  ' }), CAMPS).aphorism).toBe('Trust, but verify.');
  });
  it('a node without one, with a blank or non-string one, gives an empty string', () => {
    for (const ga of [undefined, null, {}, { aphorism: '   ' }, { aphorism: 7 }]) expect(whyNodeCardModel('saf-beliefs-001', withAph(ga), CAMPS).aphorism).toBe('');
  });
  it('a situation can carry one; a policy action and a missing node have none', () => {
    expect(whyNodeCardModel('sit-003', { type: 'situations', node: { id: 'sit-003', label: 'S', description: 'SD', graph_attributes: { aphorism: 'Speed kills.' } } } as never, CAMPS).aphorism).toBe('Speed kills.');
    expect(whyNodeCardModel('pol-001', { type: 'policy', policy: { id: 'pol-001', action: 'A', description: 'd', source_povs: [], member_count: 1 }, referencingNodes: [] } as never, CAMPS).aphorism).toBe('');
    expect(whyNodeCardModel('x', null, CAMPS).aphorism).toBe('');
  });
});
