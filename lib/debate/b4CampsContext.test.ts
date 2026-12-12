// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2064 (phase 2 slice B4, t/1967; gate t/1944#7): the CONTEXT-SWAP tests for operationalityEvolution, confidenceEvolution and policyScoring. The characterisation
// tests (operationalityCampsCharacterisation, confidencePolicyCampsCharacterisation) pin that the built-in AI topic behaves as before; this file proves the *In
// functions follow the context they are given: another topic with other camp keys and prefixes, in another order, with two camps.
import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { computeCrossPovAdoption, computeCrossPovAdoptionIn, computeSelfConcession, computeSelfConcessionIn } from './operationalityEvolution.js';
import { computeCrossPovUpdates, computeCrossPovUpdatesIn } from './confidenceEvolution.js';
import { computeConsensusScores, computeConsensusScoresIn, type RawPolicy } from './policyScoring.js';
import type { ArgumentNetworkNode, ArgumentNetworkEdge } from './types.js';
import type { PovNode } from './taxonomyTypes.js';

/** Two camps, keys 'con' (prefix 'cn') declared BEFORE 'pro' (prefix 'pr'). */
function otherTopic() {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const camp = m.camps[0];
  m.camps = [
    { ...camp, key: 'con', prefix: 'cn', label: 'Con', taxonomyFile: 'con.json', persona: 'personas/con.soul.json' },
    { ...camp, key: 'pro', prefix: 'pr', label: 'Pro', taxonomyFile: 'pro.json', persona: 'personas/pro.soul.json', color: '#112233' },
  ] as unknown as TopicManifest['camps'];
  return createTopicContext(m, { packRoot: '<b4-test>' });
}

const claim = (id: string, speaker: string, ref?: string): ArgumentNetworkNode => ({
  id, text: `Claim ${id}`, speaker: speaker as never, source_entry_id: 'e1', taxonomy_refs: ref ? [ref] : [], turn_number: 1, computed_strength: 0.5,
  claim_taxonomy_attribution: ref ? { primary_ref: ref, attribution_confidence: 0.8 } : undefined,
});
const support = (source: string, target: string): ArgumentNetworkEdge => ({ id: `${source}->${target}`, source, target, type: 'supports' });
const node = (id: string, category: 'Intentions' | 'Beliefs', extra: Partial<PovNode> = {}): PovNode => ({ id, category, label: id, description: id, parent_id: null, children: [], situation_refs: [], ...extra });

describe('computeCrossPovAdoptionIn follows the context', () => {
  const ctx = otherTopic();
  const speakers = { pro: 'pro', con: 'con' };
  const run = (c: typeof ctx, intentionId: string) => computeCrossPovAdoptionIn(c,
    [claim('c-own', 'pro', intentionId), claim('c-opp', 'con')], [support('c-opp', 'c-own')],
    new Map([[intentionId, node(intentionId, 'Intentions', { operationality: 3 })]]), new Map([[intentionId, 3]]), 'd1', speakers);
  it('an Intention under the topic\'s prefix is adopted across camps; one under a built-in prefix is not a camp\'s Intention here', () => {
    expect(run(ctx, 'pr-intentions-001')).toEqual([{ intention_id: 'pr-intentions-001', reason: 'cross_pov_adoption', delta: 1, new_value: 4, debate_id: 'd1', claim_id: 'c-own' }]);
    expect(run(ctx, 'acc-intentions-001')).toEqual([]);
    expect(run(BUILTIN_AI_CONTEXT, 'pr-intentions-001')).toEqual([]);
  });
  it('the camp of the Intention is the topic\'s key: support from its OWN camp does nothing', () => {
    const own = computeCrossPovAdoptionIn(ctx, [claim('c-own', 'pro', 'pr-intentions-001'), claim('c-same', 'pro')], [support('c-same', 'c-own')],
      new Map([['pr-intentions-001', node('pr-intentions-001', 'Intentions', { operationality: 3 })]]), new Map([['pr-intentions-001', 3]]), 'd1', speakers);
    expect(own).toEqual([]);
  });
  it('the legacy computeCrossPovAdoption equals the In form on the built-in context', () => {
    const args = [[claim('c-own', 'accelerationist', 'acc-intentions-001'), claim('c-opp', 'safetyist')], [support('c-opp', 'c-own')], new Map([['acc-intentions-001', node('acc-intentions-001', 'Intentions', { operationality: 3 })]]), new Map([['acc-intentions-001', 3]]), 'd1', { accelerationist: 'accelerationist', safetyist: 'safetyist' }] as const;
    expect(computeCrossPovAdoption(...args)).toEqual(computeCrossPovAdoptionIn(BUILTIN_AI_CONTEXT, ...args));
    expect(computeCrossPovAdoption(...args)).toHaveLength(1);
  });
});

describe('computeSelfConcessionIn follows the context', () => {
  const ctx = otherTopic();
  const DESC = 'Accelerate deployment through automated compliance frameworks to reduce regulatory friction';
  const CONCEDED = 'automated compliance frameworks cannot reduce regulatory friction without human oversight';
  const run = (c: typeof ctx, id: string, by: string) => computeSelfConcessionIn(c, [], new Map([[id, node(id, 'Intentions', { description: DESC, label: DESC, operationality: 4 })]]), new Map([[id, 4]]),
    { [by]: { asserted: [], conceded: [CONCEDED], challenged: [] } }, 'd1', { pro: 'pro', con: 'con' });
  it('an Intention under the topic\'s prefix loses 1 when ITS camp conceded; another camp\'s concession and a built-in prefix change nothing', () => {
    expect(run(ctx, 'pr-intentions-001', 'pro')).toEqual([{ intention_id: 'pr-intentions-001', reason: 'self_concession', delta: -1, new_value: 3, debate_id: 'd1' }]);
    expect(run(ctx, 'pr-intentions-001', 'con')).toEqual([]);
    expect(run(ctx, 'acc-intentions-001', 'pro')).toEqual([]);
    expect(run(BUILTIN_AI_CONTEXT, 'pr-intentions-001', 'pro')).toEqual([]);
  });
  it('the legacy computeSelfConcession equals the In form on the built-in context', () => {
    const args = [[], new Map([['acc-intentions-001', node('acc-intentions-001', 'Intentions', { description: DESC, label: DESC, operationality: 4 })]]), new Map([['acc-intentions-001', 4]]),
      { accelerationist: { asserted: [], conceded: [CONCEDED], challenged: [] } }, 'd1', { accelerationist: 'accelerationist' }] as const;
    expect(computeSelfConcession(...args)).toEqual(computeSelfConcessionIn(BUILTIN_AI_CONTEXT, ...args));
    expect(computeSelfConcession(...args)).toHaveLength(1);
  });
});

describe('computeCrossPovUpdatesIn follows the context', () => {
  const ctx = otherTopic();
  const run = (c: typeof ctx, id: string, citer: string) => computeCrossPovUpdatesIn(c, [claim('c1', citer, id)], new Map([[id, node(id, 'Beliefs', { confidence: 0.6 })]]), new Map([[id, 0.6]]), 'd1', { pro: 'pro', con: 'con' });
  it('a Belief under the topic\'s prefix gains 0.10 when the OTHER camp cites it; its own camp, a built-in prefix and a built-in context do not', () => {
    const u = run(ctx, 'pr-beliefs-001', 'con');
    expect(u).toHaveLength(1);
    expect(u[0]).toMatchObject({ belief_id: 'pr-beliefs-001', reason: 'cross_pov', claim_id: 'c1' });
    expect(u[0].delta).toBeCloseTo(0.1, 5);
    expect(run(ctx, 'pr-beliefs-001', 'pro')).toEqual([]);
    expect(run(ctx, 'acc-beliefs-001', 'con')).toEqual([]);
    expect(run(BUILTIN_AI_CONTEXT, 'pr-beliefs-001', 'con')).toEqual([]);
  });
  it('the legacy computeCrossPovUpdates equals the In form on the built-in context', () => {
    const args = [[claim('c1', 'safetyist', 'acc-beliefs-001')], new Map([['acc-beliefs-001', node('acc-beliefs-001', 'Beliefs', { confidence: 0.6 })]]), new Map([['acc-beliefs-001', 0.6]]), 'd1', { accelerationist: 'accelerationist', safetyist: 'safetyist' }] as const;
    expect(computeCrossPovUpdates(...args)).toEqual(computeCrossPovUpdatesIn(BUILTIN_AI_CONTEXT, ...args));
    expect(computeCrossPovUpdates(...args)).toHaveLength(1);
  });
});

describe('computeConsensusScoresIn follows the context', () => {
  const ctx = otherTopic();
  const policy = (povs: string[]): RawPolicy => ({ id: 'pol-001', action: 'Do it', source_povs: povs, member_count: 4 });
  const edge = (source: string, target: string, type: string) => ({ source, target, type });
  it('cross-POV is over the topic\'s camp count plus the situations: two camps make 3, so one camp is 1/3 and two are 2/3', () => {
    expect(computeConsensusScoresIn(ctx, [policy(['pro'])])[0].score_components.cross_pov).toBe(0.33);
    expect(computeConsensusScoresIn(ctx, [policy(['pro', 'con'])])[0].score_components.cross_pov).toBe(0.67);
    expect(computeConsensusScoresIn(BUILTIN_AI_CONTEXT, [policy(['pro', 'con'])])[0].score_components.cross_pov).toBe(0.5);
  });
  it('a source camp of the topic is matched on its prefix: pr- edges count for "pro", acc- edges do not', () => {
    expect(computeConsensusScoresIn(ctx, [policy(['pro'])], [edge('pr-beliefs-001', 'sit-001', 'SUPPORTS'), edge('x-1', 'pr-beliefs-002', 'CONTRADICTS')])[0].score_components.edge_support).toBe(0.5);
    expect(computeConsensusScoresIn(ctx, [policy(['pro'])], [edge('pr-beliefs-001', 'sit-001', 'SUPPORTS')])[0].score_components.edge_support).toBe(1);
    expect(computeConsensusScoresIn(ctx, [policy(['pro'])], [edge('acc-beliefs-001', 'sit-001', 'SUPPORTS')])[0].score_components.edge_support).toBe(0.5);
    // the same names under the built-in context fall back to the key plus a hyphen: 'pro-' matches nothing here
    expect(computeConsensusScoresIn(BUILTIN_AI_CONTEXT, [policy(['pro'])], [edge('pr-beliefs-001', 'sit-001', 'SUPPORTS')])[0].score_components.edge_support).toBe(0.5);
  });
  it('the legacy computeConsensusScores equals the In form on the built-in context', () => {
    const ps = [policy(['accelerationist', 'safetyist']), { ...policy(['skeptic']), id: 'pol-002', member_count: 2 }];
    const es = [edge('acc-beliefs-001', 'sit-001', 'SUPPORTS'), edge('skp-beliefs-001', 'sit-001', 'CONTRADICTS')];
    expect(computeConsensusScores(ps, es)).toEqual(computeConsensusScoresIn(BUILTIN_AI_CONTEXT, ps, es));
  });
});

describe('the prefix match includes the hyphen (RefactorerComplex-style survivors of my own mutants)', () => {
  it('an id that merely STARTS with a camp prefix ("accx-...") is not that camp\'s Intention, Belief or policy edge', () => {
    // Intention: adoption and concession
    expect(computeCrossPovAdoptionIn(BUILTIN_AI_CONTEXT, [claim('c-own', 'accelerationist', 'accx-intentions-001'), claim('c-opp', 'safetyist')], [support('c-opp', 'c-own')],
      new Map([['accx-intentions-001', node('accx-intentions-001', 'Intentions', { operationality: 3 })]]), new Map([['accx-intentions-001', 3]]), 'd', { accelerationist: 'accelerationist', safetyist: 'safetyist' })).toEqual([]);
    const DESC = 'Accelerate deployment through automated compliance frameworks to reduce regulatory friction';
    expect(computeSelfConcessionIn(BUILTIN_AI_CONTEXT, [], new Map([['accx-intentions-001', node('accx-intentions-001', 'Intentions', { description: DESC, label: DESC, operationality: 4 })]]), new Map([['accx-intentions-001', 4]]),
      { accelerationist: { asserted: [], conceded: ['automated compliance frameworks cannot reduce regulatory friction without human oversight'], challenged: [] } }, 'd', { accelerationist: 'accelerationist' })).toEqual([]);
    // Belief
    expect(computeCrossPovUpdatesIn(BUILTIN_AI_CONTEXT, [claim('c1', 'safetyist', 'accx-beliefs-001')], new Map([['accx-beliefs-001', node('accx-beliefs-001', 'Beliefs', { confidence: 0.6 })]]), new Map(), 'd', { accelerationist: 'accelerationist', safetyist: 'safetyist' })).toEqual([]);
    // policy edge of a source camp that is not a camp of the topic: its own name plus a hyphen, so "sitx-1" is not a "sit-" edge
    const p: RawPolicy = { id: 'pol-001', action: 'Do it', source_povs: ['sit'], member_count: 1 };
    expect(computeConsensusScoresIn(BUILTIN_AI_CONTEXT, [p], [{ source: 'sitx-1', target: 'y-1', type: 'SUPPORTS' }])[0].score_components.edge_support).toBe(0.5);
    expect(computeConsensusScoresIn(BUILTIN_AI_CONTEXT, [p], [{ source: 'sit-1', target: 'y-1', type: 'SUPPORTS' }])[0].score_components.edge_support).toBe(1);
  });
});
