// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2764 (PA ruling t/2764#10, item 1): the taxonomy readers of the debate path with a topic whose camps are NOT the AI three, in the topic shape.
// The others are pinned next to their code: buildTaxonomySample (documentAnalysis.test), the renderer's sample (documentTaxonomySample.test),
// otherCampNodes (otherCampNodes.test), runTopicCritique (topicPipeline.critique.test, camps a/b), the lineage context (topicPipeline.lineage.test)
// and extractClaims (extract.attribution.test). This file adds the synthesis pipeline's two camp reads and the soul pre-flight.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), addContextContributor: vi.fn() }) }));

import { SynthesisPipeline, type SynthesisContext } from './synthesisPipeline.js';
import { resolveSouls } from './debateEngine/soulResolution.js';
import { POVER_INFO } from './types.js';
import type { DebateConfig } from './debateEngine/internals.js';
import type { TopicTaxonomy } from './taxonomyLoader.js';
import { TAG_SCOPE_MINIMUM_NODES } from './debateConfig.js';

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: `L ${id}`, category: 'Beliefs', description: `D ${id}`, ...extra });

/** A topic with two non-AI camps, in the topic shape. */
function proConTaxonomy(proNodes = [node('pro-beliefs-001')], conNodes = [node('con-beliefs-001')]): TopicTaxonomy {
  return { topicId: 'pro-con', camps: { pro: { nodes: proNodes }, con: { nodes: conNodes } }, situations: { nodes: [] }, edges: null, allEdges: null, embeddings: {}, policyRegistry: [], allNodesById: new Map(), resolveNode: () => undefined } as unknown as TopicTaxonomy;
}

function synthesis(taxonomy: TopicTaxonomy, refs: string[]) {
  const prompts: string[] = [];
  const ctx = {
    session: { id: 'd1', topic: { final: 'Should X?' }, transcript: [
      { type: 'statement', content: 'a turn', taxonomy_refs: refs.map(node_id => ({ node_id })) },
      { type: 'concluding', content: 'The debate concluded that X.' },
    ] },
    config: { model: 'm' },
    taxonomy,
    camps: PRO_CON_TOPIC,
    generate: vi.fn(async (prompt: string) => { prompts.push(prompt); return '{}'; }),
    generateWithEvaluator: vi.fn(), addEntry: vi.fn(), adapter: {}, recordDiagnostic: vi.fn(), progress: vi.fn(), warn: vi.fn(), checkAborted: vi.fn(),
  } as unknown as SynthesisContext;
  return { pipeline: new SynthesisPipeline(ctx), prompts, ctx };
}

const PRO_CON_TOPIC = { id: 'pro-con', campKeys: ['pro', 'con'], camps: [{ key: 'pro', label: 'Pro', prefix: 'pro', nodePrefix: 'pro-' }, { key: 'con', label: 'Con', prefix: 'con', nodePrefix: 'con-' }], personaFiles: () => [] } as never;   // t/2878: the seat pre-flight takes the topic

describe('the debate path reads a topic whose camps are not the AI three (t/2764)', () => {
  it('runMissingArgumentsPass lists every camp node with its camp key, camps in declared order', async () => {
    const s = synthesis(proConTaxonomy(), []);
    await s.pipeline.runMissingArgumentsPass();
    expect(s.prompts).toHaveLength(1);
    const pro = s.prompts[0].indexOf('[pro-beliefs-001] L pro-beliefs-001 (Beliefs) — pro');
    const con = s.prompts[0].indexOf('[con-beliefs-001] L con-beliefs-001 (Beliefs) — con');
    expect(pro).toBeGreaterThan(-1);
    expect(con).toBeGreaterThan(pro);
  });

  it('runTaxonomyRefinementPass finds the referenced nodes in every camp', async () => {
    const s = synthesis(proConTaxonomy([node('pro-beliefs-001'), node('pro-beliefs-002')], [node('con-beliefs-001')]), ['pro-beliefs-002', 'con-beliefs-001']);
    await s.pipeline.runTaxonomyRefinementPass();
    expect(s.prompts).toHaveLength(1);
    expect(s.prompts[0]).toContain('pro-beliefs-002');
    expect(s.prompts[0]).toContain('con-beliefs-001');
    expect(s.prompts[0]).not.toContain('pro-beliefs-001');
    expect(s.ctx.warn).not.toHaveBeenCalled();
  });

  it('resolveSouls scope-checks a tagged seat against its own camp of the topic', () => {
    const soul = { ...POVER_INFO.accelerationist };
    const resolver = vi.fn(() => ({ soul, soulProvenance: { file: 'personas/pro.soul.json', hash: 'h' } }));
    const tagged = Array.from({ length: TAG_SCOPE_MINIMUM_NODES }, (_, i) => node(`pro-beliefs-${String(i + 1).padStart(3, '0')}`, { pov_tags: ['critical'] }));
    const config = { activePovers: ['pro'], seat_tags: { pro: { pov_tag: 'critical', tag_mode: 'scope' } }, soulResolver: resolver } as unknown as DebateConfig;
    const { resolvedSouls } = resolveSouls(config, proConTaxonomy(tagged as never, [node('con-beliefs-001')] as never), PRO_CON_TOPIC);
    expect(resolvedSouls['pro']).toBe(soul);

    // The other camp's tagged nodes do not count for this seat.
    const none = { activePovers: ['con'], seat_tags: { con: { pov_tag: 'critical', tag_mode: 'scope' } }, soulResolver: resolver } as unknown as DebateConfig;
    expect(() => resolveSouls(none, proConTaxonomy(tagged as never, [node('con-beliefs-001')] as never), PRO_CON_TOPIC)).toThrow(/No nodes carry tag "critical" in the con camp/);
  });
});
