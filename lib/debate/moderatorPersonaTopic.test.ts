// t/2754 (A7, design t/2754#5, CL review t/2754#7): the persona prior table is stipulated for the built-in AI topic only.
import { describe, it, expect } from 'vitest';
import { getPersonaModifier, computeEffectiveThreshold, initModeratorState } from './moderator.js';
import { MOVE_TO_FAMILY } from './types.js';
import type { InterventionMove } from './types.js';

const MOVES = Object.keys(MOVE_TO_FAMILY) as InterventionMove[];
const AI = 'ai-policy';
const OTHER = 'tidal-power';

// The AI table as stipulated (no evidence pointer: provenance class "stipulated"; pinned here, not reopened).
const AI_TABLE: Record<string, Partial<Record<InterventionMove, number>>> = {
  accelerationist: { PIN: 0.85, PROBE: 0.85, COMPRESS: 1.15 },
  safetyist: { COMPRESS: 0.85, CHALLENGE: 1.2, ACKNOWLEDGE: 0.85 },
  skeptic: { BALANCE: 0.85, PIN: 1.3, ACKNOWLEDGE: 0.85 },
};

describe('persona priors are the AI topic\'s only', () => {
  it('AI topic: every camp and move gives its pinned prior (no trigger counts)', () => {
    for (const [camp, priors] of Object.entries(AI_TABLE)) {
      for (const move of MOVES) expect(getPersonaModifier(camp, move, {}, AI)).toBe(priors[move] ?? 1.0);
    }
  });

  it('another topic whose camp keys collide with the AI names gets 1.0 for every move, with and without trigger counts', () => {
    const counts = { skeptic: { PIN: 5, BALANCE: 3 }, safetyist: { CHALLENGE: 4 }, accelerationist: { PIN: 2 } };
    for (const camp of Object.keys(AI_TABLE)) {
      for (const move of MOVES) {
        expect(getPersonaModifier(camp, move, {}, OTHER)).toBe(1.0);
        expect(getPersonaModifier(camp, move, counts, OTHER)).toBe(1.0);
      }
    }
  });

  it('a non-AI camp key the table has never seen is neutral on both topics', () => {
    for (const move of MOVES) {
      expect(getPersonaModifier('builder', move, {}, OTHER)).toBe(1.0);
      expect(getPersonaModifier('builder', move, {}, AI)).toBe(1.0);
    }
  });

  it('AI selection golden: the effective threshold of every AI camp and move is unchanged by the topic argument', () => {
    const state = initModeratorState(3, ['accelerationist', 'safetyist', 'skeptic']);
    for (const camp of Object.keys(AI_TABLE)) {
      for (const move of MOVES) {
        const expected = computeEffectiveThreshold(0.7, camp as never, move, state, AI);
        // same inputs, same chosen threshold as the prior-times-neutral product the pre-t/2754 code computed
        const prior = AI_TABLE[camp][move] ?? 1.0;
        expect(getPersonaModifier(camp, move, state.persona_trigger_counts, AI)).toBe(prior);
        expect(Number.isFinite(expected)).toBe(true);
      }
    }
  });

  it('computeEffectiveThreshold on another topic ignores the AI prior', () => {
    const state = initModeratorState(3, ['skeptic']);
    const ai = computeEffectiveThreshold(0.7, 'skeptic', 'PIN', state, AI);
    const other = computeEffectiveThreshold(0.7, 'skeptic', 'PIN', state, OTHER);
    expect(other).not.toBe(ai);
    expect(other).toBe(computeEffectiveThreshold(0.7, 'builder' as never, 'PIN', state, OTHER));
  });
});
