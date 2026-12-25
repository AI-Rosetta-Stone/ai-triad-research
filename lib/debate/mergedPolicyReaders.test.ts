// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3251: debate lists leave merged policies out; old references count for the kept policy.

import { describe, expect, it } from 'vitest';
import { computeConsensusScores, topPolicies } from './policyScoring.js';
import { policySectionLines } from './policySelect.js';

const registry = [
  { id: 'pol-001', action: 'Require audits' },
  { id: 'pol-002', action: 'Require audits of models', status: 'merged', merged_into: 'pol-001' },
  { id: 'pol-003', action: 'Archived idea', status: 'archived' },
];

describe('merged and retired policies', () => {
  it('are left out of the turn list', () => {
    const turn = policySectionLines(registry, {}).join('\n');
    expect(turn).toContain('pol-001');
    expect(turn).not.toMatch(/pol-00[23]/);
  });

  it('count an old citation for the kept policy', () => {
    const scored = computeConsensusScores(registry, [], new Map([['d1', new Set(['pol-002'])]]));
    expect(scored.find(p => p.id === 'pol-001')!.score_components.debate_cited).toBe(1);
    expect(topPolicies(scored).map(p => p.id)).toEqual(['pol-001']);
  });
});
