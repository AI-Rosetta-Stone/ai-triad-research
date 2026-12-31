// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3820: a retired situation reaches no taxonomy block, and nothing unranked is starred.

import { describe, expect, it } from 'vitest';

import { policySectionLines } from './policySelect.js';
import { formatTaxonomyContext } from './taxonomyContext.js';
import type { SituationNode } from './taxonomyTypes.js';

const situation = (id: string, description: string): SituationNode => ({ id, label: id, description, interpretations: {}, linked_nodes: [], conflict_ids: [] }) as unknown as SituationNode;

describe('retired and unranked material (t/3820)', () => {
  it('leaves a situation marked [DEPRECATED] out of the block', () => {
    const block = formatTaxonomyContext({ povNodes: [], situationNodes: [situation('sit-001', 'A live topic.'), situation('sit-002', '[DEPRECATED] An old topic.')] }, 'safetyist');
    expect(block).toContain('sit-001');
    expect(block).not.toContain('sit-002');
  });

  it('stars no policy action when no one ranked them', () => {
    const lines = policySectionLines(['1', '2', '3', '4'].map(n => ({ id: `pol-00${n}`, action: `Action ${n}` })), {}).join('\n');
    expect(lines).toContain('[pol-001]');
    expect(lines).not.toContain('★');
  });
});
