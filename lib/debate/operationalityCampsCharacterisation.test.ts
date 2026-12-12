// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2064 (phase 2 slice B4, t/1967; gate t/1944#7): CHARACTERISATION of the camp handling in operationalityEvolution (computeCrossPovAdoption and
// computeSelfConcession map an Intention id to the camp that owns it by its prefix) BEFORE it reads the camp list from the topic context. It pins what the
// code produces for the built-in AI topic for each camp, an unknown prefix and a same-camp case. Baselines already covering this code: none of the phase 0
// baselines reach it; operationalityEvolution.test.ts (one cross-camp case, one concession case) also passes.
import { describe, it, expect } from 'vitest';
import { computeCrossPovAdoption, computeSelfConcession } from './operationalityEvolution.js';
import type { ArgumentNetworkNode, ArgumentNetworkEdge } from './types.js';
import type { PovNode } from './taxonomyTypes.js';

const CAMPS: [prefix: string, key: string][] = [['acc', 'accelerationist'], ['saf', 'safetyist'], ['skp', 'skeptic']];
const SPEAKER_POV: Record<string, string> = { accelerationist: 'accelerationist', safetyist: 'safetyist', skeptic: 'skeptic' };

const claim = (id: string, speaker: string, ref?: string): ArgumentNetworkNode => ({
  id, text: `Claim ${id}`, speaker: speaker as never, source_entry_id: 'e1', taxonomy_refs: ref ? [ref] : [], turn_number: 1, computed_strength: 0.5,
  claim_taxonomy_attribution: ref ? { primary_ref: ref, attribution_confidence: 0.8 } : undefined,
});
const support = (source: string, target: string): ArgumentNetworkEdge => ({ id: `${source}->${target}`, source, target, type: 'supports' });
const intention = (id: string, description: string, operationality = 3): PovNode => ({ id, category: 'Intentions', label: description, description, parent_id: null, children: [], situation_refs: [], operationality });

describe('computeCrossPovAdoption names the Intention\'s camp by its id prefix', () => {
  it.each(CAMPS)('a %s- Intention supported by another camp gains +1; the update names the Intention and the supported claim', (prefix, key) => {
    const id = `${prefix}-intentions-001`;
    const other = CAMPS.find(([, k]) => k !== key)![1];
    const updates = computeCrossPovAdoption(
      [claim('c-own', key, id), claim('c-opp', other)], [support('c-opp', 'c-own')],
      new Map([[id, intention(id, 'An Intention')]]), new Map([[id, 3]]), 'debate-1', SPEAKER_POV,
    );
    expect(updates).toEqual([{ intention_id: id, reason: 'cross_pov_adoption', delta: 1, new_value: 4, debate_id: 'debate-1', claim_id: 'c-own' }]);
  });
  it.each(CAMPS)('support from a speaker of the SAME camp (%s) changes nothing', (prefix, key) => {
    const id = `${prefix}-intentions-001`;
    const updates = computeCrossPovAdoption(
      [claim('c-own', key, id), claim('c-same', key)], [support('c-same', 'c-own')],
      new Map([[id, intention(id, 'An Intention')]]), new Map([[id, 3]]), 'debate-1', SPEAKER_POV,
    );
    expect(updates).toEqual([]);
  });
  it('an Intention whose id has no camp prefix is skipped, and so is a supporter the speaker map does not know', () => {
    const odd = computeCrossPovAdoption(
      [claim('c-own', 'accelerationist', 'xyz-intentions-001'), claim('c-opp', 'safetyist')], [support('c-opp', 'c-own')],
      new Map([['xyz-intentions-001', intention('xyz-intentions-001', 'An Intention')]]), new Map([['xyz-intentions-001', 3]]), 'd', SPEAKER_POV,
    );
    expect(odd).toEqual([]);
    const unknownSpeaker = computeCrossPovAdoption(
      [claim('c-own', 'accelerationist', 'acc-intentions-001'), claim('c-opp', 'moderator')], [support('c-opp', 'c-own')],
      new Map([['acc-intentions-001', intention('acc-intentions-001', 'An Intention')]]), new Map([['acc-intentions-001', 3]]), 'd', SPEAKER_POV,
    );
    expect(unknownSpeaker).toEqual([]);
  });
});

describe('computeSelfConcession names the Intention\'s camp by its id prefix', () => {
  const DESC = 'Accelerate deployment through automated compliance frameworks to reduce regulatory friction';
  const CONCEDED = 'automated compliance frameworks cannot reduce regulatory friction without human oversight';
  const run = (id: string, commitmentsOf: string, extra: { already?: Set<string>; speakerMap?: Record<string, string> } = {}) => computeSelfConcession(
    [], new Map([[id, intention(id, DESC, 4)]]), new Map([[id, 4]]),
    { [commitmentsOf]: { asserted: [], conceded: [CONCEDED], challenged: [] } }, 'debate-1', extra.speakerMap ?? SPEAKER_POV, extra.already,
  );
  it.each(CAMPS)('a %s- Intention whose own camp conceded it loses 1', (prefix, key) => {
    expect(run(`${prefix}-intentions-001`, key)).toEqual([{ intention_id: `${prefix}-intentions-001`, reason: 'self_concession', delta: -1, new_value: 3, debate_id: 'debate-1' }]);
  });
  it.each(CAMPS)('a concession by ANOTHER camp than the owner of a %s- Intention changes nothing', (prefix, key) => {
    const other = CAMPS.find(([, k]) => k !== key)![1];
    expect(run(`${prefix}-intentions-001`, other)).toEqual([]);
  });
  it('an Intention with no camp prefix, and one already updated, are skipped', () => {
    expect(run('xyz-intentions-001', 'accelerationist')).toEqual([]);
    expect(run('acc-intentions-001', 'accelerationist', { already: new Set(['acc-intentions-001']) })).toEqual([]);
  });
  it('two speakers of one camp: either one\'s concession counts (the camp\'s speakers come from the speaker map)', () => {
    const map = { ...SPEAKER_POV, prometheus: 'accelerationist' };
    expect(run('acc-intentions-001', 'prometheus', { speakerMap: map })).toHaveLength(1);
  });
});
