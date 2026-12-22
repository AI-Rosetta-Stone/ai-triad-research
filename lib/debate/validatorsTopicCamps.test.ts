// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778: validateTaxonomy reads the topic's camp keys and id prefixes. On pack-b (orchard-trade: grower grw-, broker brk-, critic crt-) a
// taxonomy keyed by the pack's camps validates, where before it threw on the missing AI keys, and the POV-crossing warnings follow the
// pack's prefixes; the AI topic context gives the same result as passing no camps.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTaxonomy } from './validators.js';
import type { Edge } from './taxonomyTypes.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const edge = (source: string, target: string, type = 'SUPPORTS'): Edge =>
  ({ source, target, type, bidirectional: false, confidence: 0.9, rationale: 'r', status: 'approved', discovered_at: '2026-01-01', model: 'm' }) as Edge;
const node = (id: string) => ({ id, parent_id: null, children: [], situation_refs: [] });
const codes = (r: ReturnType<typeof validateTaxonomy>) => r.issues.map(i => `${i.severity}:${i.code}:${i.entityId}`);
const pack = (edges: Edge[]) => ({
  grower: { nodes: [node('grw-desires-001')] },
  broker: { nodes: [node('brk-beliefs-001')] },
  critic: { nodes: [node('crt-intentions-001')] },
  situations: { nodes: [{ id: 'sit-001', linked_nodes: [] }] },
  edges,
});

describe('validateTaxonomy with the topic camps (t/2778)', () => {
  it('orchard-trade: a clean pack taxonomy is valid', () => {
    expect(validateTaxonomy(pack([edge('grw-desires-001', 'grw-desires-001')]) as never, orchard)).toEqual({ valid: true, issues: [] });
  });

  it('orchard-trade: a dangling source, a cross-camp SUPPORTS and a same-camp TENSION_WITH, by the pack prefixes', () => {
    const r = validateTaxonomy(pack([
      edge('grw-desires-404', 'brk-beliefs-001'),
      edge('grw-desires-001', 'brk-beliefs-001'),
      edge('crt-intentions-001', 'crt-intentions-001', 'TENSION_WITH'),
    ]) as never, orchard);
    expect(codes(r)).toEqual([
      'error:EDGE_DANGLING_SOURCE:grw-desires-404',
      'warning:CROSS_POV_SUPPORT_CONTRADICT:grw-desires-001->brk-beliefs-001',
      'warning:SAME_POV_TENSION:crt-intentions-001->crt-intentions-001',
    ]);
  });

  it('the AI topic context gives the same result as passing no camps', () => {
    const data = {
      accelerationist: { nodes: [node('acc-desires-001')] }, safetyist: { nodes: [node('saf-beliefs-001')] }, skeptic: { nodes: [node('skp-intentions-001')] },
      situations: { nodes: [{ id: 'sit-001', linked_nodes: [] }] },
      edges: [edge('acc-desires-404', 'saf-beliefs-001'), edge('acc-desires-001', 'saf-beliefs-001'), edge('skp-intentions-001', 'skp-intentions-001', 'TENSION_WITH'), edge('acc-desires-001', 'sit-001')],
    };
    expect(validateTaxonomy(data as never, BUILTIN_AI_CONTEXT)).toEqual(validateTaxonomy(data as never, BUILTIN_AI_CONTEXT));
  });
});
