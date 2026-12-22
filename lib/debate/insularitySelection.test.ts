// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (Debate Engine t/2778#3): the insularity intervention's node choice, pinned to the EXACT node id and order. First on the built-in AI topic, at
// the engine's own call shape (otherCampNodes over the real legacy shape feeding selectCrossCampNode), before the camps come from the topic.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectCrossCampNode, computeCampInsularityRate, computeCampInsularityRateIn } from './schemeStagnation.js';
import { otherCampNodes } from './debateEngine/phases/crossRespond.js';
import { legacyTaxonomy, type TopicTaxonomy } from './taxonomyLoader.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';

const n = (id: string) => ({ id, label: `L ${id}`, description: `D ${id}`, category: 'Beliefs' }) as never;

/** The AI camps through the loader's own converter, every field filled, as the engine holds them. */
function aiLegacy() {
  const topic = {
    topicId: 'ai-policy',
    camps: {
      accelerationist: { nodes: [n('acc-beliefs-001'), n('acc-beliefs-002'), n('acc-desires-003')] },
      safetyist: { nodes: [n('saf-beliefs-001'), n('saf-beliefs-002'), n('saf-intentions-003')] },
      skeptic: { nodes: [n('skp-beliefs-002'), n('skp-beliefs-001'), n('skp-desires-003')] },
    },
    situations: { nodes: [] }, edges: null, allEdges: null, embeddings: {}, syntheticStatements: {}, policyRegistry: [], lineageCategories: undefined,
    allNodesById: new Map(), resolveNode: () => undefined,
  } as unknown as TopicTaxonomy;
  return legacyTaxonomy(topic, BUILTIN_AI_CONTEXT);
}

describe('the insularity intervention picks an exact node, AI topic (t/2778)', () => {
  const legacy = aiLegacy();
  const pick = (pov: string, cited: string[], scores?: Map<string, number>) =>
    selectCrossCampNode(BUILTIN_AI_CONTEXT, pov, cited, otherCampNodes(legacy, pov), scores);

  it('an insular accelerationist: the least-engaged camp (tie broken alphabetically), its first node by id', () => {
    const r = pick('accelerationist', ['acc-beliefs-001', 'acc-beliefs-002', 'acc-desires-003', 'acc-beliefs-001']);
    expect(r).toEqual({
      node_id: 'saf-beliefs-001', node_label: 'L saf-beliefs-001', target_camp: 'safetyist',
      camp_engagement: { accelerationist: 4, safetyist: 0, skeptic: 0 }, insularity_rate: 1,
    });
  });

  it('a safetyist who cites the accelerationists once: the skeptic camp, its lowest id, not file order', () => {
    const r = pick('safetyist', ['saf-beliefs-001', 'saf-beliefs-002', 'saf-beliefs-001', 'acc-beliefs-001']);
    expect(r).toEqual({
      node_id: 'skp-beliefs-001', node_label: 'L skp-beliefs-001', target_camp: 'skeptic',
      camp_engagement: { accelerationist: 1, safetyist: 3, skeptic: 0 }, insularity_rate: 0.75,
    });
  });

  it('with relevance scores: the highest-scoring uncited node of the target camp, ties by id', () => {
    const scores = new Map([['acc-desires-003', 0.9], ['acc-beliefs-002', 0.9], ['acc-beliefs-001', 0.1]]);
    const r = pick('skeptic', ['skp-beliefs-001', 'skp-beliefs-002', 'skp-desires-003', 'saf-beliefs-001'], scores);
    expect(r?.target_camp).toBe('accelerationist');
    expect(r?.node_id).toBe('acc-beliefs-002');
  });

  it('skips a node the speaker already cited', () => {
    const r = pick('accelerationist', ['acc-beliefs-001', 'acc-beliefs-002', 'saf-beliefs-001', 'saf-beliefs-002', 'skp-beliefs-001']);
    expect(r?.target_camp).toBe('skeptic');
    expect(r?.node_id).toBe('skp-beliefs-002');
  });

  it('the insularity rate counts only camp-specific refs', () => {
    expect(computeCampInsularityRate(['acc-beliefs-001', 'sit-001', 'saf-beliefs-001', 'cc-0042', 'acc-desires-003'], 'accelerationist')).toBeCloseTo(2 / 3, 10);
  });
});

// t/2778 (TL t/2778#2, #4): the same intervention on another topic, the orchard-trade fixture pack (grower/grw, broker/brk, critic/crt). Before the
// camps came from the topic it returned null here, silently, so the intervention never fired.
describe('the insularity intervention acts on a topic with other camps (t/2778)', () => {
  const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
  const ctx = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });
  const p = (key: string) => ctx.camps.find(c => c.key === key)!.nodePrefix;
  const taxonomy = {
    topicId: ctx.id,
    camps: {
      grower: { nodes: [n(`${p('grower')}beliefs-001`), n(`${p('grower')}beliefs-002`)] },
      broker: { nodes: [n(`${p('broker')}beliefs-002`), n(`${p('broker')}beliefs-001`)] },
      critic: { nodes: [n(`${p('critic')}desires-001`)] },
    },
    situations: { nodes: [] },
  } as unknown as TopicTaxonomy;

  it('the fixture is the three-camp non-AI pack', () => {
    expect(ctx.campKeys).toEqual(['grower', 'broker', 'critic']);
  });

  it('an insular grower is offered the least-engaged other camp\'s lowest id, with the topic\'s camps in the engagement counts', () => {
    const cited = [`${p('grower')}beliefs-001`, `${p('grower')}beliefs-002`, `${p('grower')}beliefs-001`];
    expect(computeCampInsularityRateIn(ctx, cited, 'grower')).toBe(1);
    expect(selectCrossCampNode(ctx, 'grower', cited, otherCampNodes(taxonomy, 'grower'))).toEqual({
      node_id: `${p('broker')}beliefs-001`, node_label: `L ${p('broker')}beliefs-001`, target_camp: 'broker',
      camp_engagement: { grower: 3, broker: 0, critic: 0 }, insularity_rate: 1,
    });
  });

  it('a critic who cites the brokers is offered a grower node', () => {
    const cited = [`${p('critic')}desires-001`, `${p('critic')}desires-001`, `${p('broker')}beliefs-001`];
    const r = selectCrossCampNode(ctx, 'critic', cited, otherCampNodes(taxonomy, 'critic'));
    expect(r?.target_camp).toBe('grower');
    expect(r?.node_id).toBe(`${p('grower')}beliefs-001`);
  });

  it('the built-in AI camps\' ids count as no camp on this topic', () => {
    expect(computeCampInsularityRateIn(ctx, ['acc-beliefs-001', 'saf-beliefs-001'], 'grower')).toBeNull();
  });
});
