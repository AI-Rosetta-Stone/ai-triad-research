// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (tests first): the grounding category on the AI topic, pinned before the camp prefixes come from the topic. A node's category is
// its id's second part when that is a BDI category and the id starts with an AI camp prefix (case-sensitive); `sit-` is situations; anything
// else is other. groundingFor gives each node that category.

import { describe, it, expect } from 'vitest';
import { groundingFor, groundingCategoryIn, type GroundingLookup } from './grounding.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the grounding category takes the topic's camps (condition 1)
const lookup: GroundingLookup = { label: () => undefined, tier: () => undefined };

describe('groundingCategoryIn edge cases on the AI topic (t/2778 pins)', () => {
  it.each([
    ['ACC-beliefs-001', 'other'], ['acc-beliefs', 'beliefs'], ['acc-Beliefs-001', 'other'], ['grw-beliefs-001', 'other'],
    ['sit-beliefs-001', 'situations'], ['saf', 'other'], ['skp-desires-x', 'desires'],
  ])('%s is %s', (id, want) => { expect(groundingCategoryIn(BUILTIN_AI_CONTEXT, id)).toBe(want); });

  it('groundingFor gives each node its category', () => {
    const transcript = [{ id: 'e1', speaker: 'safetyist', taxonomy_refs: [{ node_id: 'saf-beliefs-001' }, { node_id: 'grw-desires-002' }, { node_id: 'sit-004' }] }];
    expect(groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes.map(n => [n.id, n.category])).toEqual([['saf-beliefs-001', 'beliefs'], ['grw-desires-002', 'other'], ['sit-004', 'situations']]);
  });
});
