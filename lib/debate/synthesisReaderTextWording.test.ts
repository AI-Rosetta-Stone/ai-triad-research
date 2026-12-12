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
  it("an id right after a camp possessive and BEFORE A VERB reads 'claim' (t/2070: the claim is the subject)", () => {
    expect(clean("the Safetyist's C9 is stronger.")).toBe("the Safetyist's claim is stronger.");
    expect(clean("The skeptic's C25 attacks C3.")).toBe("The skeptic's claim attacks another Skeptic claim.");
    expect(clean("The skeptic's C25 cites a statute.")).toBe("The skeptic's claim cites a statute.");
  });
  it("an id right after a camp possessive and BEFORE A NOUN is dropped (t/2070: 'the accelerationist's C9 body-count point')", () => {
    expect(clean("The skeptic's C25 counter would hold.")).toBe("The skeptic's counter would hold.");
    expect(clean("The accelerationist's C9 body-count point about overreach stands.")).toBe("The accelerationist's body-count point about overreach stands.");
    expect(clean("The safetyist's C17 unbundling move separates the duties.")).toBe("The safetyist's unbundling move separates the duties.");
  });
  it("an id followed by 's reads as the camp's own (t/2070): \"C5's trigger\" -> \"The Accelerationist's trigger\"", () => {
    expect(clean("C5's trigger fires late.")).toBe("The Accelerationist's trigger fires late.");
    expect(clean("It would make C5's position testable.")).toBe("It would make the Accelerationist's position testable.");
  });
  it('the phrasings CL listed read well now, from their source sentences (t/2070)', () => {
    const c = (t: string) => cleanReaderText(t, id => ({ C9: 'Accelerationist', C21: 'Accelerationist', C19: 'Accelerationist', C22: 'Safetyist', C17: 'Safetyist', C10: 'Skeptic' } as Record<string, string>)[id]).text;
    expect(c("It is inapplicable. The accelerationist's C9 body-count point about over-regulation fails.")).toBe("It is inapplicable. The accelerationist's body-count point about over-regulation fails.");
    expect(c("C21's stronger move would require data.")).toBe("The Accelerationist's stronger move would require data.");
    expect(c("C22 also does not fully rebut C19's core point, because it is narrow.")).toBe("The Safetyist's claim also does not fully rebut the Accelerationist's core point, because it is narrow.");
    expect(c("The safetyist's C17 unbundling move distinguishes the duties.")).toBe("The safetyist's unbundling move distinguishes the duties.");
  });
  it("a second claim of the camp before 's keeps the ordinal wording", () => {
    expect(clean("C9 and C28's cost differ.")).toBe("The Safetyist's claim and another Safetyist claim's cost differ.");
  });
  it('the same id keeps its ordinal across contexts in one sentence', () => {
    expect(clean("C9 holds, and C9's cost is low.")).toBe("The Safetyist's claim holds, and the Safetyist's cost is low.");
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
  it('before \'s it reads the camp\'s own: "the C5\'s trigger" -> "the Accelerationist\'s trigger"', () => {
    expect(clean("It shows the C5's trigger fires late.")).toBe("It shows the Accelerationist's trigger fires late.");
  });
  it('a second claim of the camp after "the" reads "the Safetyist claim", never "the another"', () => {
    expect(clean('C9 holds, but the C28 does not.')).toBe("The Safetyist's claim holds, but the Safetyist claim does not.");
  });
  it('"the" inside another word (other, then) does not count', () => {
    expect(clean('See other C9 now.')).toBe("See other the Safetyist's claim now.");
  });
});

describe('a possessive of any word, and contractions (t/2070: the cleaner names no camp)', () => {
  it("an id after another word's possessive reads 'claim' too: \"the model's C9 is stronger\"", () => {
    expect(clean("the model's C9 is stronger.")).toBe("the model's claim is stronger.");
  });
  it("an id after a possessive and before a noun is dropped: \"the model's C9 body-count point\"", () => {
    expect(clean("the model's C9 body-count point holds.")).toBe("the model's body-count point holds.");
  });
  it("a contraction is not a possessive: \"it's C9\" keeps the camp wording", () => {
    expect(clean("It's C9 that fails.")).toBe("It's the Safetyist's claim that fails.");
    expect(clean("that's C9 again.")).toBe("that's the Safetyist's claim again.");
  });
});
