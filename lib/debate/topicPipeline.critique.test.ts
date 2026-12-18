// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex p/396#135): runTopicCritique builds the structural score's node list from every camp,
// in declared order, tagged with the camp key, and the lineage frame from the lineage of every camp's nodes.
import { describe, it, expect, vi } from 'vitest';

const seen: { povNodes: { id: string; pov: string; category: string }[] }[] = [];
vi.mock('./topicCritique.js', async (orig) => {
  const mod = await orig<typeof import('./topicCritique.js')>();
  return {
    ...mod,
    computeStructuralScore: (input: { povNodes: { id: string; pov: string; category: string }[] }) => {
      seen.push({ povNodes: input.povNodes });
      return { total: 5, activated_nodes: input.povNodes.map(n => ({ id: n.id })) };
    },
    formatStructuralContext: () => 'structural',
    parseTopicCritique: (_t: string, s: unknown) => ({ rating: 'ok', composite_score: 20, structural_score: s }),
  };
});

import { TopicPipeline, type TopicPipelineContext } from './topicPipeline.js';

const n = (id: string, category: string, lineage: string[]) => ({ id, label: id, category, graph_attributes: { intellectual_lineage: lineage } });
const taxonomy = {
  camps: {
    a: { nodes: [n('a-beliefs-001', 'Beliefs', ['Stoicism']), n('a-desires-001', 'Desires', [])] },
    b: { nodes: [n('b-beliefs-001', 'Beliefs', ['Stoicism']), n('b-beliefs-002', 'Beliefs', ['Pragmatism'])] },
  },
  situations: { nodes: [] },
  embeddings: {},
  lineageCategories: {
    mapping: { Stoicism: { l2: 'c-stoic' }, Pragmatism: { l2: 'c-prag' } },
    level2_categories: [{ id: 'c-stoic', label: 'Stoic tradition' }, { id: 'c-prag', label: 'Pragmatist tradition' }],
  },
};

describe('TopicPipeline.runTopicCritique reads every camp (t/1967)', () => {
  it('passes the structural score every camp node in declared order with its camp key, and frames lineage from every camp', async () => {
    seen.length = 0;
    const session = { topic: { final: 'topic' } } as { topic: { final: string; critique?: { lineage_frame?: { label: string; percentage: number }[] } } };
    const ctx = {
      session, config: {}, adapter: {}, taxonomy,
      generateViaUsage: vi.fn(async () => '{}'),
      progress: vi.fn(), warn: vi.fn(), addEntry: vi.fn(), recordDiagnostic: vi.fn(),
    } as unknown as TopicPipelineContext;
    await new TopicPipeline(ctx).runTopicCritique();
    expect(seen[0].povNodes).toEqual([
      { id: 'a-beliefs-001', pov: 'a', category: 'Beliefs' },
      { id: 'a-desires-001', pov: 'a', category: 'Desires' },
      { id: 'b-beliefs-001', pov: 'b', category: 'Beliefs' },
      { id: 'b-beliefs-002', pov: 'b', category: 'Beliefs' },
    ]);
    const frame = session.topic.critique?.lineage_frame;
    expect(frame?.map(f => f.label)).toEqual(['Stoic tradition', 'Pragmatist tradition']);
    expect(frame?.[0].percentage).toBeCloseTo(2 / 3, 2);
  });
});
