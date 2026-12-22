// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778: the grounding category takes the topic's camp prefixes. On pack-b (orchard-trade: grw-, brk-, crt-) a node gets its BDI
// category, where before every one was `other`; the AI topic context categorises exactly as passing no camps.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { groundingFor, groundingCategory, groundingCategoryIn, type GroundingLookup } from './grounding.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });
const lookup: GroundingLookup = { label: () => undefined, tier: () => undefined };

describe('groundingCategoryIn with the topic camps (t/2778)', () => {
  it.each([
    ['grw-beliefs-001', 'beliefs'], ['brk-desires-002', 'desires'], ['crt-intentions-003', 'intentions'],
    ['acc-beliefs-001', 'other'], ['GRW-beliefs-001', 'other'], ['sit-001', 'situations'], ['grw-weird-001', 'other'],
  ])('orchard-trade: %s is %s', (id, want) => { expect(groundingCategoryIn(orchard, id)).toBe(want); });

  it('the AI topic context categorises exactly as groundingCategory', () => {
    expect(['acc-beliefs-1', 'sit-026', 'weird'].map(groundingCategory)).toEqual(['beliefs', 'situations', 'other']); // still safe as a map callback
    for (const id of ['acc-beliefs-001', 'saf-desires-002', 'skp-intentions-310', 'sit-003', 'cc-001', 'acc-weird-001', 'ACC-beliefs-001', 'acc-beliefs', 'grw-beliefs-001', '']) {
      expect(groundingCategoryIn(BUILTIN_AI_CONTEXT, id), id).toBe(groundingCategory(id));
    }
  });

  it('groundingFor passes the camps through', () => {
    const transcript = [{ id: 'e1', speaker: 'grower', taxonomy_refs: [{ node_id: 'grw-beliefs-001' }] }];
    expect(groundingFor(transcript, lookup, { camps: orchard }).nodes[0].category).toBe('beliefs');
    expect(groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes[0].category).toBe('other');
  });
});
