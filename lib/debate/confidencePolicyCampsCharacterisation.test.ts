// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2064 (phase 2 slice B4, t/1967; gate t/1944#7): CHARACTERISATION of the camp handling in confidenceEvolution (computeCrossPovUpdates maps a Belief id to its
// camp by prefix) and policyScoring (computeConsensusScores maps a policy's source camps to id prefixes and counts the possible camps) BEFORE they read the camp
// list from the topic context. It pins what they produce for the built-in AI topic. Baselines already covering this code: none of the phase 0 baselines reach it;
// confidenceEvolution.test.ts and policyScoring.test.ts also pass.
import { describe, it, expect } from 'vitest';
import { computeCrossPovUpdates } from './confidenceEvolution.js';
import { computeConsensusScores, type RawPolicy } from './policyScoring.js';
import type { ArgumentNetworkNode } from './types.js';
import type { PovNode } from './taxonomyTypes.js';

const CAMPS: [prefix: string, key: string][] = [['acc', 'accelerationist'], ['saf', 'safetyist'], ['skp', 'skeptic']];
const SPEAKER_POV: Record<string, string> = { accelerationist: 'accelerationist', safetyist: 'safetyist', skeptic: 'skeptic' };

const claim = (id: string, speaker: string, ref: string, extra: Partial<ArgumentNetworkNode> = {}): ArgumentNetworkNode => ({
  id, text: `Claim ${id}`, speaker: speaker as never, source_entry_id: 'e1', taxonomy_refs: [ref], turn_number: 1, computed_strength: 0.5,
  claim_taxonomy_attribution: { primary_ref: ref, attribution_confidence: 0.8 }, ...extra,
});
const belief = (id: string, confidence = 0.6): PovNode => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [], confidence });

describe('computeCrossPovUpdates names the Belief\'s camp by its id prefix', () => {
  it.each(CAMPS)('a %s- Belief cited by another camp gains 0.10: the update names the Belief, the citing claim and the new value', (prefix, key) => {
    const id = `${prefix}-beliefs-001`;
    const other = CAMPS.find(([, k]) => k !== key)![1];
    const updates = computeCrossPovUpdates([claim('c1', other, id)], new Map([[id, belief(id)]]), new Map([[id, 0.6]]), 'debate-1', SPEAKER_POV);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ belief_id: id, reason: 'cross_pov', claim_id: 'c1', debate_id: 'debate-1', requires_human_review: false });
    expect(updates[0].new_value).toBeCloseTo(0.7, 5);
    expect(updates[0].delta).toBeCloseTo(0.1, 5);
  });
  it.each(CAMPS)('a %s- Belief cited by a speaker of its OWN camp changes nothing', (prefix, key) => {
    const id = `${prefix}-beliefs-001`;
    expect(computeCrossPovUpdates([claim('c1', key, id)], new Map([[id, belief(id)]]), new Map([[id, 0.6]]), 'd', SPEAKER_POV)).toEqual([]);
  });
  it('a Belief with no camp prefix, a speaker the map does not know, and a steelman node change nothing', () => {
    expect(computeCrossPovUpdates([claim('c1', 'safetyist', 'xyz-beliefs-001')], new Map([['xyz-beliefs-001', belief('xyz-beliefs-001')]]), new Map(), 'd', SPEAKER_POV)).toEqual([]);
    expect(computeCrossPovUpdates([claim('c1', 'moderator', 'acc-beliefs-001')], new Map([['acc-beliefs-001', belief('acc-beliefs-001')]]), new Map(), 'd', SPEAKER_POV)).toEqual([]);
    expect(computeCrossPovUpdates([claim('c1', 'safetyist', 'acc-beliefs-001', { steelman_of: 'c0' } as never)], new Map([['acc-beliefs-001', belief('acc-beliefs-001')]]), new Map(), 'd', SPEAKER_POV)).toEqual([]);
  });
  it('one Belief cited twice by other camps is updated once', () => {
    const id = 'acc-beliefs-001';
    expect(computeCrossPovUpdates([claim('c1', 'safetyist', id), claim('c2', 'skeptic', id)], new Map([[id, belief(id)]]), new Map([[id, 0.6]]), 'd', SPEAKER_POV)).toHaveLength(1);
  });
});

describe('computeConsensusScores', () => {
  const policy = (povs: string[], over: Partial<RawPolicy> = {}): RawPolicy => ({ id: 'pol-001', action: 'Do the thing', source_povs: povs, member_count: 4, ...over });
  const edge = (source: string, target: string, type: string) => ({ source, target, type });

  it('cross-POV is the number of distinct source camps over 4 (the three camps and the situations), capped at 1', () => {
    for (const [povs, expected] of [[[], 0], [['accelerationist'], 0.25], [['accelerationist', 'safetyist'], 0.5], [['accelerationist', 'safetyist', 'skeptic'], 0.75], [['accelerationist', 'safetyist', 'skeptic', 'situations'], 1], [['accelerationist', 'safetyist', 'skeptic', 'situations', 'extra'], 1]] as [string[], number][]) {
      expect(computeConsensusScores([policy(povs)])[0].score_components.cross_pov).toBe(expected);
    }
  });
  it.each(CAMPS)('edge support counts the edges that touch the %s- prefix of a policy whose source camp is %s', (prefix, key) => {
    const edges = [edge(`${prefix}-beliefs-001`, 'sit-001', 'SUPPORTS'), edge('sit-001', `${prefix}-beliefs-002`, 'CONTRADICTS'), edge('sit-001', `${prefix}-beliefs-003`, 'ASSUMES')];
    expect(computeConsensusScores([policy([key])], edges)[0].score_components.edge_support).toBe(0.6); // (1 + 0.5) / (1 + 0.5 + 1) = 0.6
    const otherPrefix = CAMPS.find(([p]) => p !== prefix)![0];
    expect(computeConsensusScores([policy([key])], [edge(`${otherPrefix}-beliefs-001`, 'sit-001', 'SUPPORTS')])[0].score_components.edge_support).toBe(0.5); // none involve this camp: the neutral default
  });
  it('a source camp that is not one of the three uses its own name plus a hyphen as the prefix', () => {
    expect(computeConsensusScores([policy(['sit'])], [edge('sit-001', 'x-1', 'SUPPORTS'), edge('x-2', 'x-3', 'CONTRADICTS')])[0].score_components.edge_support).toBe(1);
    expect(computeConsensusScores([policy(['sit'])], [edge('x-2', 'x-3', 'CONTRADICTS')])[0].score_components.edge_support).toBe(0.5);
  });
  it('the result is sorted by score, highest first, and keeps the policy fields', () => {
    const r = computeConsensusScores([policy(['accelerationist'], { id: 'pol-a', member_count: 1 }), policy(['accelerationist', 'safetyist', 'skeptic'], { id: 'pol-b', member_count: 4 })]);
    expect(r.map(p => p.id)).toEqual(['pol-b', 'pol-a']);
  });
});
