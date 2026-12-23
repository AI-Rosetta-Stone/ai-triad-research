// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 5: characterization pins for the persona utility weights, written on the ORIGINAL code (chosen by the speaker's camp key alone).

import { describe, it, expect } from 'vitest';
import { computeAgentUtility } from './agentUtility.js';
import type { ArgumentNetworkNode, SpeakerId, TrackedCrux } from './types.js';

const node = (id: string, speaker: string, computed_strength: number) => ({
  id, speaker, computed_strength, text: id, source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1, base_strength: 0.5,
}) as unknown as ArgumentNetworkNode;
const crux = (...speakers: string[]) => ({ speakers_involved: speakers, attacking_claim_ids: [] }) as unknown as TrackedCrux;

/** One component at 1 and the other two at 0, so the composite is that component's weight. */
const weightsOf = (speaker: string) => {
  const composite = (nodes: ArgumentNetworkNode[], cruxes: TrackedCrux[]) => computeAgentUtility(speaker as SpeakerId, nodes, [], cruxes).composite;
  return [composite([node('a', speaker, 1)], []), composite([node('b', 'other', 0)], []), composite([], [crux(speaker)])];
};

describe('utility weights [position, attack, crux] (t/2778 slice 5)', () => {
  it.each([
    ['accelerationist', [0.45, 0.30, 0.25]],
    ['safetyist', [0.30, 0.25, 0.45]],
    ['skeptic', [0.20, 0.25, 0.55]],
  ])('the AI topic\'s %s has its own', (speaker, expected) => {
    expect(weightsOf(speaker)).toEqual(expected);
  });

  it('a speaker with no row is neutral', () => {
    expect(weightsOf('grower')).toEqual([0.33, 0.34, 0.33]);
  });
});
