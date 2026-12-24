// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3148: a node's `origin` survives a parse, so a parse-then-save keeps it.

import { describe, expect, it } from 'vitest';
import { PovNodeSchema, SituationNodeSchema } from './schemas.js';

describe('node origin (t/3148)', () => {
  const text = { id: 'x-beliefs-001', label: 'Label', conflict_ids: [] };

  it.each(['seed', 'a_later_value'])('is kept on a camp node (%s)', (origin) => {
    const node = { ...text, category: 'Beliefs', description: 'A Beliefs within skeptic discourse that holds.', parent_id: null, children: [], situation_refs: [], origin };
    expect(PovNodeSchema.parse(node).origin).toBe(origin);
  });

  it('is kept on a situation node', () => {
    const node = { ...text, description: 'A situation concept that holds.', interpretations: { accelerationist: 'a', safetyist: 'b', skeptic: 'c' }, linked_nodes: [], origin: 'seed' };
    expect(SituationNodeSchema.parse(node).origin).toBe('seed');
  });
});
