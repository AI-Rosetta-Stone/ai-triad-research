// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { scorePlannedClaims, plannedClaimsOf } from './planLookahead.js';
import { evaluateLookahead, buildTentativeNodeIds } from './lookaheadGate.js';
import type { ArgumentNetworkEdge, ArgumentNetworkNode } from './types.js';

const node = (id: string, speaker: string): ArgumentNetworkNode => ({ id, speaker, text: id, base_strength: 0.6, source_entry_id: 's', taxonomy_refs: [] }) as unknown as ArgumentNetworkNode;
const base = { speaker: 'prometheus' as const, topicId: 'ai-policy', existingNodes: [node('AN-1', 'sentinel'), node('AN-2', 'prometheus')], existingEdges: [] as ArgumentNetworkEdge[] };

describe('scorePlannedClaims (t/3056)', () => {
  it('scores the planned claims exactly as the late score would, on the same pre-turn network', () => {
    const early = scorePlannedClaims([{ claim: 'audits catch it', strength: 0.8, target: 'AN-1', relation: 'attacks' }], base);
    const claims = [{ text: 'audits catch it', base_strength: 0.8 }];
    const [id] = buildTentativeNodeIds(base.existingNodes, claims);
    const late = evaluateLookahead({ ...base, tentativeClaims: claims, tentativeEdges: [{ id: 'e', source: id, target: 'AN-1', type: 'attacks' } as ArgumentNetworkEdge] });
    expect(early).toMatchObject({ status: 'scored', utility_delta: late.utility_delta, pass: late.pass, unusable: 0 });
    expect(early.status === 'scored' && early.claims[0].target_resolved).toBe(true);
  });

  it('keeps a claim whose target is not in the network, unlinked and marked unresolved, and drops unrated ones', () => {
    const early = scorePlannedClaims([{ claim: 'a', strength: 0.5, target: 'AN-99', relation: 'attacks' }, { claim: 'b' }, { claim: 'c', strength: 7 }], base);
    expect(early).toMatchObject({ status: 'scored', unusable: 2, claims: [{ claim: 'a', target_resolved: false }] });
  });

  it('records why there is no early score, and never throws', () => {
    expect(scorePlannedClaims(undefined, base)).toEqual({ status: 'no_early_score', reason: 'no_planned_claims' });
    expect(scorePlannedClaims('x', base)).toEqual({ status: 'no_early_score', reason: 'no_planned_claims' });
    expect(scorePlannedClaims([null, { strength: 0.5 }], base)).toEqual({ status: 'no_early_score', reason: 'no_usable_claim' });
  });
});

describe('plannedClaimsOf (t/3056)', () => {
  it('reads the last plan attempt, and is undefined without one', () => {
    const diags = [{ stage: 'plan', work_product: { planned_claims: ['old'] } }, { stage: 'plan', work_product: { planned_claims: ['used'] } }, { stage: 'draft' }];
    expect(plannedClaimsOf(diags)).toEqual(['used']);
    expect(plannedClaimsOf([{ stage: 'draft' }])).toBeUndefined();
    expect(plannedClaimsOf(undefined)).toBeUndefined();
  });
});
