// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex gate p/396#130): the lineage context reads the lineage of EVERY camp's nodes (allCampNodes), whichever camps the taxonomy has.
import { describe, it, expect } from 'vitest';
import { TopicPipeline, type TopicPipelineContext } from './topicPipeline.js';

const lineageNode = (id: string, lineage: (string | { name: string })[]) => ({ id, label: id, category: 'Beliefs', graph_attributes: { intellectual_lineage: lineage } });
const LC = {
  mapping: { 'Stoicism': { l2: 'c-stoic' }, 'Pragmatism': { l2: 'c-prag' } },
  level2_categories: [{ id: 'c-stoic', label: 'Stoic tradition' }, { id: 'c-prag', label: 'Pragmatist tradition' }],
};

function pipelineWith(taxonomy: unknown, critique?: unknown): TopicPipeline {
  const ctx = { session: { topic: { final: 't', critique } }, taxonomy } as unknown as TopicPipelineContext;
  return new TopicPipeline(ctx);
}
const lineageContext = (p: TopicPipeline): string | undefined => (p as unknown as { buildLineageContext(): string | undefined }).buildLineageContext();

describe('TopicPipeline lineage context (t/1967 slice 2a)', () => {
  const legacy = {
    accelerationist: { nodes: [lineageNode('acc-beliefs-001', ['Stoicism'])] },
    safetyist: { nodes: [lineageNode('saf-beliefs-001', [{ name: 'Stoicism' }]), lineageNode('saf-beliefs-002', ['Pragmatism'])] },
    skeptic: { nodes: [] },
    lineageCategories: LC,
  };

  it('counts the lineage of the nodes of every camp, string or {name} entries, and names the dominant traditions', () => {
    const text = lineageContext(pipelineWith(legacy));
    expect(text).toContain('Dominant intellectual traditions:');
    expect(text).toContain('Stoic tradition (67%)');
    expect(text).toContain('Pragmatist tradition (33%)');
  });

  it('reads a topic-shaped taxonomy the same way', () => {
    const topic = { camps: { a: legacy.accelerationist, b: legacy.safetyist }, lineageCategories: LC };
    expect(lineageContext(pipelineWith(topic))).toContain('Stoic tradition (67%)');
  });

  it('is undefined without lineage categories, and undefined when no node carries a lineage', () => {
    expect(lineageContext(pipelineWith({ ...legacy, lineageCategories: undefined }))).toBeUndefined();
    const bare = { accelerationist: { nodes: [{ id: 'a', label: 'a', category: 'Beliefs' }] }, safetyist: { nodes: [] }, skeptic: { nodes: [] }, lineageCategories: LC };
    expect(lineageContext(pipelineWith(bare))).toBeUndefined();
  });

  it('a lineage frame already on the topic critique is used as is (no taxonomy read)', () => {
    const frame = [{ label: 'Given tradition', percentage: 0.5 }];
    expect(lineageContext(pipelineWith({}, { lineage_frame: frame }))).toBe('Dominant intellectual traditions:\n  - Given tradition (50%)');
  });
});
