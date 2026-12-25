// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3265: on a topic with other camp keys, a mistyped point id is repaired and the debate list names the camps.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { extractSummary, summaryFor } from './debateIndex.js';
import { fuzzyCorrectNodeIdIn, sanitizeNodeIdsIn } from './nodeIdUtils.js';
import { sanitizeBriefNodeIds } from './turnPipeline/stage-brief.js';
import { sanitizePlanTargetNodes } from './turnPipeline/planTargetNodes.js';
import { assemblePipelineResult } from './turnPipeline/assemble.js';
import { selectTopic, type SelectedTopic } from './topicSelect.js';

const PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
let topic: SelectedTopic;
beforeAll(async () => { topic = await selectTopic(PACK, PACK); });

describe('mistyped point ids on a topic with other camps', () => {
  // Two ids share the number, so only the topic's own prefix can choose between them.
  const prefix = (): string => topic.ctx.camps[0].prefix;
  const good = (): string => `${prefix()}-beliefs-001`;
  const bad = (): string => `sit-${good()}`;
  const known = (): Set<string> => new Set([good(), `${topic.ctx.camps[1].prefix}-beliefs-001`]);

  it('is repaired by the id functions', () => {
    expect(fuzzyCorrectNodeIdIn(topic.ctx, bad(), known())).toBe(good());
    expect(sanitizeNodeIdsIn(topic.ctx, [bad()], known()).sanitized).toEqual([good()]);
  });

  it('is repaired in the brief, the plan and the assembled turn', () => {
    const brief = { key_claims_to_address: [{ grounding: [{ node_id: bad() }] }] };
    sanitizeBriefNodeIds(brief as never, known(), topic.ctx);
    expect(brief.key_claims_to_address[0].grounding[0].node_id).toBe(good());

    const plan = { target_nodes: [bad()] };
    sanitizePlanTargetNodes(plan, known(), 'Builder', 'd1', topic.ctx);
    expect(plan.target_nodes).toEqual([good()]);

    const result = { camps: topic.ctx, plan: {}, draft: { statement: 's' }, cite: { taxonomy_refs: [{ node_id: bad(), relevance: 'r' }] }, stage_diagnostics: [] };
    expect(assemblePipelineResult(result as never, known(), undefined, []).taxonomyRefs.map(r => r.node_id)).toEqual([good()]);
  });
});

describe('the debate list', () => {
  const data = { id: 'd1', transcript: [{ type: 'opening', speaker: 'witness' }, { type: 'statement', speaker: 'builder' }] };
  it('names the camps of the debate\'s own topic', () => {
    const own = topic.ctx.camps.filter(c => ['builder', 'witness'].includes(c.key)).map(c => c.prefix);
    expect(own).toHaveLength(2);
    expect(summaryFor(data, topic.ctx).camps).toEqual(own);
  });
  it('is unchanged for the AI topic', () => {
    expect(extractSummary({ id: 'd2', transcript: [{ type: 'opening', speaker: 'safetyist' }] }).camps).toEqual(['saf']);
  });
});
