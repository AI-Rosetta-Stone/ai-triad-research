// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895 (Comp-Linguist's recount of the 9 community debates, t/1895#23): lettered sub-claim ids (C12b) were left in the text, and an id after a camp
// possessive or before 's piled possessives up ("The skeptic's the Skeptic's claim counter", "the Accelerationist's claim's trigger").
import { describe, it, expect } from 'vitest';
import { cleanReaderText, sanitizeSynthesisReaderText } from './synthesisReaderText.js';

const CAMP: Record<string, string> = { C25: 'Skeptic', C28: 'Safetyist', C5: 'Accelerationist', C9: 'Safetyist', C3: 'Skeptic', C12: 'Skeptic' };
const campOf = (id: string) => CAMP[id];
const clean = (t: string) => cleanReaderText(t, campOf).text;
const NO_ID = /\bC\d/;

describe('lettered sub-claim ids', () => {
  it('a sub-claim the map does not list takes its parent\'s camp (C28b -> Safetyist)', () => {
    expect(clean('As C28b shows, costs rise.')).toBe("As the Safetyist's claim shows, costs rise.");
  });
  it('a sub-claim and its parent in one sentence read as two claims of the camp, not one', () => {
    expect(clean('C28 and C28b disagree.')).toBe("The Safetyist's claim and another Safetyist claim disagree.");
  });
  it('an unknown sub-claim with an unknown parent reads that claim', () => {
    expect(clean('See C77b.')).toBe('See that claim.');
  });
  it('leaves no id behind for any letter suffix', () => {
    for (const id of ['C12b', 'C25b', 'C28b', 'C3a']) expect(clean(`Then ${id} fails.`)).not.toMatch(NO_ID);
  });
});

describe('no possessive on a possessive', () => {
  it("an id right after a camp possessive reads 'claim': \"The skeptic's C25 counter\" -> \"The skeptic's claim counter\"", () => {
    expect(clean("The skeptic's C25 counter would hold.")).toBe("The skeptic's claim counter would hold.");
    expect(clean("the Safetyist's C9 is stronger.")).toBe("the Safetyist's claim is stronger.");
  });
  it("an id followed by 's reads the camp as an adjective: \"C5's trigger\" -> \"The Accelerationist claim's trigger\"", () => {
    expect(clean("C5's trigger fires late.")).toBe("The Accelerationist claim's trigger fires late.");
    expect(clean("It would make C5's position testable.")).toBe("It would make the Accelerationist claim's position testable.");
  });
  it("a second claim of the camp before 's keeps the ordinal wording", () => {
    expect(clean("C9 and C28's cost differ.")).toBe("The Safetyist's claim and another Safetyist claim's cost differ.");
  });
  it('the same id keeps its ordinal across contexts in one sentence', () => {
    expect(clean("C9 holds, and C9's cost is low.")).toBe("The Safetyist's claim holds, and the Safetyist claim's cost is low.");
  });
});

describe('citation parentheses', () => {
  it('"(C9)" and "(C9, C3)" and "(C9 and C3)" are dropped with their space', () => {
    expect(clean('The counter (C9) holds.')).toBe('The counter holds.');
    expect(clean('The counter (C9, C3) holds.')).toBe('The counter holds.');
    expect(clean('The counter (C9 and C3) holds.')).toBe('The counter holds.');
  });
  it('a parenthesis with words as well as an id is kept, with the id reworded', () => {
    expect(clean('The counter (relocate offshore, C9) holds.')).toBe("The counter (relocate offshore, the Safetyist's claim) holds.");
  });
  it('a sentence that is only a citation is not blanked: the text stays non-empty', () => {
    expect(clean('(C9)').length).toBeGreaterThan(0);
  });
});

describe('a synthesis end to end', () => {
  it('cleans the four reader paths the community debates carry and leaves the ids in the structure', () => {
    const s = {
      argument_map: [{ claim_id: 'C25', claimant: 'skeptic' }, { claim_id: 'C28', claimant: 'safetyist' }],
      policy_implications: [{ disagreement: 'C28b is contested.', implication: "If C25's cost holds, act (C28).", positions: [] }],
      preferences: [{ conflict: 'Q?', rationale: "The skeptic's C25 counter (C28b) holds.", what_would_change_this: "Proof that C28's cost is low.", prevails: 'C25', claim_ids: ['C25', 'C28b'] }],
    };
    sanitizeSynthesisReaderText(s as never);
    const out = JSON.stringify([s.policy_implications[0].disagreement, s.policy_implications[0].implication, s.preferences[0].rationale, s.preferences[0].what_would_change_this]);
    expect(out).not.toMatch(NO_ID);
    expect(s.preferences[0].prevails).toBe('C25');
    expect(s.preferences[0].claim_ids).toEqual(['C25', 'C28b']);
  });
});

describe('an id after "the" does not bring a second article', () => {
  it('"as the C9 shows" -> "as the Safetyist\'s claim shows"', () => {
    expect(clean('as the C9 shows, costs rise.')).toBe("as the Safetyist's claim shows, costs rise.");
  });
  it('before \'s it reads the camp as an adjective: "the C5\'s trigger" -> "the Accelerationist claim\'s trigger"', () => {
    expect(clean("It shows the C5's trigger fires late.")).toBe("It shows the Accelerationist claim's trigger fires late.");
  });
  it('a second claim of the camp after "the" reads "the Safetyist claim", never "the another"', () => {
    expect(clean('C9 holds, but the C28 does not.')).toBe("The Safetyist's claim holds, but the Safetyist claim does not.");
  });
  it('"the" inside another word (other, then) does not count', () => {
    expect(clean('See other C9 now.')).toBe("See other the Safetyist's claim now.");
  });
});
