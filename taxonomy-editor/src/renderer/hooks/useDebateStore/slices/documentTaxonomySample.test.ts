// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2764: the taxonomy sample the renderer's document pre-analysis sends, built from the taxonomy store with the REAL buildTaxonomySample.
// Pinned before its input leaves the legacy three-field shape: the AI camps give this exact text, camps in the store's declared order.

import { describe, it, expect, beforeEach } from 'vitest';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import '../../useDebateStore';   // the store first: the slice module is part of its import cycle
import { documentTaxonomySample } from './clarificationSlice';

const node = (id: string, label: string) => ({ id, label, category: 'Beliefs', description: `About ${id}`, parent_id: null, children: [], situation_refs: [] });

describe('documentTaxonomySample (t/2764)', () => {
  beforeEach(() => {
    useTaxonomyStore.setState({
      campKeys: ['accelerationist', 'safetyist', 'skeptic'],
      accelerationist: { nodes: [node('acc-beliefs-001', 'Acc A'), node('acc-beliefs-002', 'Acc B')] },
      safetyist: { nodes: [node('saf-beliefs-001', 'Saf A')] },
      skeptic: { nodes: [node('skp-beliefs-001', 'Skp A')] },
      situations: { nodes: [{ id: 'sit-001', label: 'Sit A', description: 'About sit-001', interpretations: {}, linked_nodes: [], conflict_ids: [] }] },
      policyRegistry: [{ id: 'pol-001', action: 'Act', source_povs: [], member_count: 0 }],
    } as never);
  });

  it('gives the AI camps, situations and policies as one sample, camps in declared order', () => {
    expect(documentTaxonomySample()).toBe([
      'ACCELERATIONIST NODES:', '  acc-beliefs-001: Acc A', '  acc-beliefs-002: Acc B', '',
      'SAFETYIST NODES:', '  saf-beliefs-001: Saf A', '',
      'SKEPTIC NODES:', '  skp-beliefs-001: Skp A', '',
      'SITUATION NODES:', '  sit-001: Sit A', '',
      'POLICY ITEMS:', '  pol-001: Act',
    ].join('\n'));
  });

  it('samples a topic whose camps are not the AI three, one section per camp in declared order', () => {
    useTaxonomyStore.setState({
      campKeys: ['pro', 'con'],
      pro: { nodes: [node('pro-beliefs-001', 'Pro A')] },
      con: { nodes: [node('con-beliefs-001', 'Con A')] },
      situations: { nodes: [] },
      policyRegistry: [],
    } as never);
    expect(documentTaxonomySample()).toBe(['PRO NODES:', '  pro-beliefs-001: Pro A', '', 'CON NODES:', '  con-beliefs-001: Con A', ''].join('\n'));
  });
});
