// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 5: characterization pins for the persona utility weights, written on the ORIGINAL code (chosen by the speaker's camp key alone).
// After: the table is chosen by the topic's id, so another topic's camp of the same key is neutral.

import { describe, it, expect } from 'vitest';
import { computeAgentUtility } from './agentUtility.js';
import { evaluateLookahead } from './lookaheadGate.js';
import { extractCalibrationData } from './calibrationLogger.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { ArgumentNetworkNode, DebateSession, SpeakerId, TrackedCrux } from './types.js';

const node = (id: string, speaker: string, computed_strength: number) => ({
  id, speaker, computed_strength, text: id, source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1, base_strength: 0.5,
}) as unknown as ArgumentNetworkNode;
const crux = (...speakers: string[]) => ({ speakers_involved: speakers, attacking_claim_ids: [] }) as unknown as TrackedCrux;

/** One component at 1 and the other two at 0, so the composite is that component's weight. */
const weightsOf = (speaker: string, topicId = BUILTIN_AI_CONTEXT.id) => {
  const composite = (nodes: ArgumentNetworkNode[], cruxes: TrackedCrux[]) => computeAgentUtility(speaker as SpeakerId, nodes, [], topicId, cruxes).composite;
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

  it.each(['accelerationist', 'safetyist', 'skeptic', 'grower'])('another topic\'s camp keyed %s is neutral', (speaker) => {
    expect(weightsOf(speaker, 'orchard-trade')).toEqual([0.33, 0.34, 0.33]);
  });

  it('the lookahead gate weighs before and after by its input\'s topic', () => {
    const composites = (topicId: string, claimTarget?: string) => {
      const r = evaluateLookahead({
        speaker: 'skeptic', topicId, existingNodes: [node('AN-1', 'skeptic', 1), node('AN-2', 'other', 1)], existingEdges: [],
        tentativeClaims: [{ text: 'one', base_strength: 0.5 }, { text: 'two', base_strength: 0.5 }],
        tentativeEdges: claimTarget ? [{ id: 'e', source: 'AN-3', target: claimTarget, type: 'supports', weight: 0.5 }] : [],
      });
      return [r.utility_before, r.utility_after].map(u => u.composite / u.position_strength);
    };
    for (const target of [undefined, 'AN-2']) {   // AN-2: one claim concedes, the gate's second path
      for (const c of composites(BUILTIN_AI_CONTEXT.id, target)) expect(c).toBeCloseTo(0.20, 10);
      for (const c of composites('orchard-trade', target)) expect(c).toBeCloseTo(0.33, 10);
    }
  });

  it('the calibration record weighs by the session\'s topic; a session with none is the AI topic\'s', () => {
    const composite = (topic_id?: string) => {
      const session = { id: 'd', created_at: '2026-01-01T00:00:00Z', topic: { original: 't', refined: null, final: 't' }, active_povers: ['skeptic'], transcript: [], argument_network: { nodes: [node('AN-1', 'skeptic', 1)], edges: [] }, ...(topic_id ? { topic_id } : {}) } as unknown as DebateSession;
      return JSON.stringify(extractCalibrationData(session)).match(/"composite":([\d.]+)/)?.[1];
    };
    expect([composite(), composite(BUILTIN_AI_CONTEXT.id), composite('orchard-trade')]).toEqual(['0.2', '0.2', '0.33']);
  });
});
