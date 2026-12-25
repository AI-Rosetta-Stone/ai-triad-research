// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3251: debate and summary lists leave merged policies out; old references count for the kept policy.

import { describe, expect, it } from 'vitest';
import { buildPolicyDebateIndex } from './policyDebateHistory.js';
import { synthesisPolicyLines } from './policyRanker.js';
import { computeConsensusScores, topPolicies } from './policyScoring.js';
import { policySectionLines, selectPolicyActions } from './policySelect.js';

const registry = [
  { id: 'pol-001', action: 'Require audits' },
  { id: 'pol-002', action: 'Require audits of models', status: 'merged', merged_into: 'pol-001' },
  { id: 'pol-003', action: 'Archived idea', status: 'archived' },
];

describe('merged and retired policies', () => {
  it('are left out of the turn list and the summary list', () => {
    const turn = policySectionLines(registry, {}).join('\n');
    expect(turn).toContain('pol-001');
    expect(turn).not.toMatch(/pol-00[23]/);
    expect(synthesisPolicyLines(registry, (r, n) => selectPolicyActions(r, undefined, n))).toEqual(['pol-001: Require audits']);
  });

  it('count an old citation for the kept policy', () => {
    const entry = { speaker: 'sentinel', policy_refs: ['pol-002'] };
    const index = buildPolicyDebateIndex([{ id: 'd1', topic: 't', transcript: [entry] as never, synthesis: { policy_implications: [{ policy_refs: ['pol-002'], implication: 'x' }] } }], registry);
    expect(Object.keys(index)).toEqual(['pol-001']);
    expect(index['pol-001'].total_citations).toBeGreaterThan(0);

    const scored = computeConsensusScores(registry, [], new Map([['d1', new Set(['pol-002'])]]));
    expect(scored.find(p => p.id === 'pol-001')!.score_components.debate_cited).toBe(1);
    expect(topPolicies(scored).map(p => p.id)).toEqual(['pol-001']);
  });
});
