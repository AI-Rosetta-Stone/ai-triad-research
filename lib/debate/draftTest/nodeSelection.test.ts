// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3806: the command picks nodes from the same vectors the app uses.
import { describe, it, expect, vi } from 'vitest';

const computeEmbeddings = vi.hoisted(() => vi.fn(async (texts: string[]) => texts.map(() => [0, 1])));
vi.mock('../../embeddings/onnxEmbedding.js', () => ({ computeEmbeddings, countTokens: vi.fn(async () => 1), MAX_SEQ_LENGTH: 256 }));
const selectRelevantTaxonomy = vi.hoisted(() => vi.fn(async () => ({ povNodes: [], situationNodes: [], policyRegistry: [], anchoring: [] })));
vi.mock('../relevanceSelection.js', async orig => ({ ...await orig<object>(), selectRelevantTaxonomy }));

import { BUILTIN_AI_CONTEXT as topic } from '../../topic/builtinContext.js';
import type { TopicTaxonomy } from '../taxonomyLoader.js';
import { POVER_INFO } from '../poverInfo.js';
import { localNodeSelection } from './nodeSelection.js';

describe('localNodeSelection', () => {
  it('matches a text over 500 characters in pieces, and a shorter one as a topic (t/3983)', async () => {
    const taxonomy = {
      accelerationist: { nodes: [] }, safetyist: { nodes: [] }, skeptic: { nodes: [] }, situations: { nodes: [] },
      embeddings: {}, policyRegistry: [],
    } as unknown as TopicTaxonomy;
    const select = localNodeSelection(topic, taxonomy, camp => POVER_INFO[camp as keyof typeof POVER_INFO]);
    const long = 'word '.repeat(150).trim();

    await select('accelerationist', long);
    await select('accelerationist', 'a part');

    const pieces = selectRelevantTaxonomy.mock.calls.slice(-2).map(c => (c as unknown as [{ params: { pieces?: string[] } }])[0].params.pieces);
    expect(pieces).toEqual([[long], undefined]);
  });

  it('uses a node\u2019s stored vector and embeds only a node that has none', async () => {
    const node = (id: string) => ({ id, label: id, description: `about ${id}` });
    const taxonomy = {
      accelerationist: { nodes: [node('acc-beliefs-001'), node('acc-beliefs-002')] },
      safetyist: { nodes: [] }, skeptic: { nodes: [] }, situations: { nodes: [node('sit-001')] },
      embeddings: { 'acc-beliefs-001': { pov: 'accelerationist', vector: [1, 0] }, 'sit-001': { pov: 'situations', vector: [1, 0] } },
      policyRegistry: [],
    } as unknown as TopicTaxonomy;
    const select = localNodeSelection(topic, taxonomy, camp => POVER_INFO[camp as keyof typeof POVER_INFO]);

    await select('accelerationist', 'a part');

    expect(computeEmbeddings.mock.calls.map(c => c[0])).toEqual([['acc-beliefs-002: about acc-beliefs-002']]);
    const given = (selectRelevantTaxonomy.mock.calls[0] as unknown as [{ nodeEmbeddings: Record<string, { vector: number[] }> }])[0].nodeEmbeddings;
    expect(given['acc-beliefs-001'].vector).toEqual([1, 0]);
    expect(given['acc-beliefs-002'].vector).toEqual([0, 1]);
    expect(given['sit-001'].vector).toEqual([1, 0]);
  });
});
