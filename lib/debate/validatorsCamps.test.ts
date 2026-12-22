// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (tests first): validateTaxonomy on the AI topic, pinned before the camps come from the topic. It reads the three AI camp keys (a
// taxonomy without one of them throws), counts their nodes and the situations as known ids, and reports dangling edges and the POV-crossing
// edge warnings by the AI prefixes.

import { describe, it, expect } from 'vitest';
import { validateTaxonomy } from './validators.js';
import type { Edge } from './taxonomyTypes.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the validators take the topic's camps (condition 1)
const edge = (source: string, target: string, type = 'SUPPORTS'): Edge =>
  ({ source, target, type, bidirectional: false, confidence: 0.9, rationale: 'r', status: 'approved', discovered_at: '2026-01-01', model: 'm' }) as Edge;
const node = (id: string) => ({ id, parent_id: null, children: [], situation_refs: [] });
const ai = (edges: Edge[]) => ({
  accelerationist: { nodes: [node('acc-desires-001')] },
  safetyist: { nodes: [node('saf-beliefs-001')] },
  skeptic: { nodes: [node('skp-intentions-001')] },
  situations: { nodes: [{ id: 'sit-001', linked_nodes: [] }] },
  edges,
});
const codes = (r: ReturnType<typeof validateTaxonomy>) => r.issues.map(i => `${i.severity}:${i.code}:${i.entityId}`);

describe('validateTaxonomy on the AI topic (t/2778 pins)', () => {
  it('a clean taxonomy is valid with no issues', () => {
    expect(validateTaxonomy(ai([edge('acc-desires-001', 'acc-desires-001')]) as never, BUILTIN_AI_CONTEXT)).toEqual({ valid: true, issues: [] });
  });

  it('reports a dangling source as an error, and a cross-camp SUPPORTS and a same-camp TENSION_WITH as warnings', () => {
    const r = validateTaxonomy(ai([
      edge('acc-desires-404', 'saf-beliefs-001'),
      edge('acc-desires-001', 'saf-beliefs-001'),
      edge('skp-intentions-001', 'skp-intentions-001', 'TENSION_WITH'),
    ]) as never, BUILTIN_AI_CONTEXT);
    expect(r.valid).toBe(false);
    expect(codes(r)).toEqual([
      'error:EDGE_DANGLING_SOURCE:acc-desires-404',
      'warning:CROSS_POV_SUPPORT_CONTRADICT:acc-desires-001->saf-beliefs-001',
      'warning:SAME_POV_TENSION:skp-intentions-001->skp-intentions-001',
    ]);
  });

  it('a situation endpoint is never a POV-crossing warning', () => {
    expect(codes(validateTaxonomy(ai([edge('acc-desires-001', 'sit-001')]) as never, BUILTIN_AI_CONTEXT))).toEqual([]);
  });

  it('a taxonomy without an AI camp key throws', () => {
    const { skeptic: _skeptic, ...rest } = ai([]);
    expect(() => validateTaxonomy({ ...rest, critic: { nodes: [] } } as never, BUILTIN_AI_CONTEXT)).toThrow(TypeError);
  });
});
