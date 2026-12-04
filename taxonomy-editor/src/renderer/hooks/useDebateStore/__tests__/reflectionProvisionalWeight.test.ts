// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1121 (PI t/1093#18): stored Belief confidences are official and the belief-confidence formula is diagnostic
// only, so a newly created reflection Belief gets no stored confidence. Desires and Intentions keep their
// provisional priority and operationality.

import { describe, it, expect, beforeEach } from 'vitest';
import { mockTaxonomyState } from './storeTestHarness';
import { assignProvisionalWeight } from '../slices/debateReflectionSlice';

const updatePovNode = mockTaxonomyState.updatePovNode;
const nodes = mockTaxonomyState.accelerationist.nodes as unknown[];

describe('assignProvisionalWeight (t/1121)', () => {
  beforeEach(() => {
    updatePovNode.mockClear();
    nodes.length = 0;
    nodes.push(
      { id: 'acc-beliefs-900', category: 'Beliefs', label: 'B', description: 'd' },
      { id: 'acc-desires-900', category: 'Desires', label: 'D', description: 'd' },
      { id: 'acc-intentions-900', category: 'Intentions', label: 'I', description: 'd' },
    );
  });

  it('stores no confidence for a new Belief', () => {
    assignProvisionalWeight('accelerationist' as never, 'acc-beliefs-900', 'Beliefs' as never);
    expect(updatePovNode).not.toHaveBeenCalled();
  });

  it('still stores a provisional priority for a new Desire', () => {
    assignProvisionalWeight('accelerationist' as never, 'acc-desires-900', 'Desires' as never);
    expect(updatePovNode).toHaveBeenCalledTimes(1);
    const patch = updatePovNode.mock.calls[0][2] as Record<string, unknown>;
    expect(patch).toHaveProperty('priority');
    expect(patch).not.toHaveProperty('confidence');
  });

  it('still stores a provisional operationality for a new Intention', () => {
    assignProvisionalWeight('accelerationist' as never, 'acc-intentions-900', 'Intentions' as never);
    expect(updatePovNode.mock.calls[0][2]).toHaveProperty('operationality');
  });
});
