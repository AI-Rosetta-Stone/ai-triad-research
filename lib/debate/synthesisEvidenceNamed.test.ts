// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2332 (Comp-Linguist p/183#225): namedEvidence, rule by rule.
import { describe, it, expect } from 'vitest';
import { namedEvidence, normaliseForNaming } from './synthesisEvidenceNamed.js';
import type { SynthesisEvidenceBase } from './synthesisEvidenceBase.js';

const base = (over: Partial<SynthesisEvidenceBase> = {}): SynthesisEvidenceBase => ({
  sources: [
    { doc_id: 'alpha-2024', title: 'The Alpha Report on Compute', year: '2024', camps: ['accelerationist', 'safetyist'], statements: 3 },
    { doc_id: 'beta', title: 'Beta Study of Licensing', camps: ['skeptic'], statements: 1 },
  ],
  verdicts: [{ verdict: 'disputed', finding: 'Disputed: authoritative sources conflict on the central figure.' }, { verdict: 'false', finding: 'False.' }],
  total: { sources: 2, verdicts: 2 }, ...over,
});
const ALL = ['The Alpha Report on Compute', 'Beta Study of Licensing', 'Gamma Brief on Sandboxes', 'Delta', 'Epsilon Survey of Chips'];
const syn = (cruxQ: string, point = 'Licensing', resolvability = 'resolvable_by_evidence') => ({
  areas_of_disagreement: [{ point, resolvability, positions: [{ stance: 'for' }, { stance: 'against' }] }],
  cruxes: [{ question: cruxQ, if_yes: 'a', if_no: 'b' }],
});

describe('normaliseForNaming', () => {
  it('folds case, punctuation and quotes, pads for whole-word search', () => {
    expect(normaliseForNaming('“The  Alpha-Report”, on Compute!')).toBe(' the alpha report on compute ');
    expect(normaliseForNaming('')).toBe(' ');
  });
});

describe('rule 2: full normalised title, word-bounded', () => {
  it('names a listed source by its full title, ignoring case, quotes and punctuation', () => {
    const r = namedEvidence(syn('Does "the alpha report on compute" settle it?'), base(), ALL);
    expect(r.items[1].listedNamed).toEqual(['alpha-2024']);
    expect(r.listedNamed).toBe(1);
  });
  it('a title inside a longer word is not named', () => {
    expect(namedEvidence(syn('x the alpha report on computers'), base(), ALL).listedNamed).toBe(0);
  });
  it('a partial title (a 3-word run) is AMBIGUOUS, not named', () => {
    const r = namedEvidence(syn('Does the alpha report on tariffs say so?'), base(), ALL);
    expect(r.listedNamed).toBe(0);
    expect(r.ambiguous).toBeGreaterThan(0);
    expect(r.items[1].ambiguous).toContain('The Alpha Report on Compute');
  });
  it('a one-word title never counts as named', () => {
    const r = namedEvidence(syn('Does Delta settle it?'), base(), ALL);
    expect(r.unlistedNamed).toBe(0);
  });
});

describe('rule 1: unlisted is judged against ALL corpus titles', () => {
  it('a corpus title that is not on the list and is named counts as unlisted', () => {
    const r = namedEvidence(syn('The Gamma Brief on Sandboxes says yes.'), base(), ALL);
    expect(r.unlistedNamed).toBe(1);
    expect(r.items[1].unlistedNamed).toEqual(['Gamma Brief on Sandboxes']);
  });
  it('a listed title is not unlisted even though it is in the corpus', () => {
    expect(namedEvidence(syn('Beta Study of Licensing says yes.'), base(), ALL).unlistedNamed).toBe(0);
  });
  it('naming nothing is 0 unlisted', () => {
    expect(namedEvidence(syn('Would a trial show it?'), base(), ALL).unlistedNamed).toBe(0);
  });
  it('works in a disagreement item too, and carries its resolvability', () => {
    const r = namedEvidence(syn('q', 'Epsilon Survey of Chips found it'), base(), ALL);
    expect(r.items[0]).toMatchObject({ kind: 'disagreement', resolvability: 'resolvable_by_evidence', unlistedNamed: ['Epsilon Survey of Chips'] });
  });
});

describe('rule 3: verdicts are named by finding text, not by the verdict word', () => {
  it('the verdict word alone is not named', () => {
    expect(namedEvidence(syn('Is the claim false or misleading, disputed?'), base(), ALL).verdictsNamed).toBe(0);
  });
  it('a 6-word fragment of the finding is named', () => {
    const r = namedEvidence(syn('Note: authoritative sources conflict on the central matter'), base(), ALL);
    expect(r.items[1].verdictsNamed).toBe(1);
  });
  it('a 3 to 5 word finding is named only by the whole finding; a one-word finding never', () => {
    const b = base({ verdicts: [{ verdict: 'disputed', finding: 'Disputed: sources conflict here.' }, { verdict: 'false', finding: 'False.' }] });
    expect(namedEvidence(syn('Note: Disputed, sources conflict here.'), b, ALL).verdictsNamed).toBe(1);
    expect(namedEvidence(syn('Sources conflict here.'), b, ALL).verdictsNamed).toBe(0);
    expect(namedEvidence(syn('It was False.'), b, ALL).verdictsNamed).toBe(0);
  });
  it('is not measurable when no finding has 6 words', () => {
    expect(namedEvidence(syn('x'), base({ verdicts: [{ verdict: 'false', finding: 'False.' }] }), ALL).verdictNamingMeasurable).toBe(false);
    expect(namedEvidence(syn('x'), base(), ALL).verdictNamingMeasurable).toBe(true);
    expect(namedEvidence(syn('x'), base({ verdicts: [] }), ALL).verdictNamingMeasurable).toBe(false);
  });
});

describe('rule 4: counts per item and per synthesis', () => {
  it('distinct, never-named and totals', () => {
    const s = {
      areas_of_disagreement: [{ point: 'The Alpha Report on Compute is cited', positions: [] }, { point: 'Again the alpha report on compute', positions: [] }],
      cruxes: [{ question: 'Does the Gamma Brief on Sandboxes help?', if_yes: '', if_no: '' }],
    };
    const r = namedEvidence(s, base(), ALL);
    expect(r.listedNamed).toBe(2);
    expect(r.distinctListedNamed).toBe(1);
    expect(r.listedNeverNamed).toEqual(['beta']);
    expect(r.unlistedNamed).toBe(1);
    expect(r.items.map((i) => `${i.kind}${i.index}`)).toEqual(['disagreement0', 'disagreement1', 'crux0']);
  });
  it('an empty synthesis and an absent base give zeroes', () => {
    const r = namedEvidence({}, undefined, ALL);
    expect(r).toMatchObject({ items: [], listedNamed: 0, unlistedNamed: 0, distinctListedNamed: 0, listedNeverNamed: [], verdictNamingMeasurable: false });
  });
  it('tolerates malformed items', () => {
    const r = namedEvidence({ areas_of_disagreement: [null, { positions: 'x' }], cruxes: [42] } as never, base(), ALL);
    expect(r.items).toHaveLength(3);
    expect(r.unlistedNamed).toBe(0);
  });
});

describe('Comp-Linguist p/183#227: the unlisted check needs 3+ words; titles are returned; the headline and the control', () => {
  it('a two-word corpus title that is a common phrase does not trip UNLISTED, but still counts when it is LISTED', () => {
    const all = [...ALL, 'AI Index'];
    expect(namedEvidence(syn('What does the AI Index show about chips?'), base(), all).unlistedNamed).toBe(0);
    const listedTwo = base({ sources: [{ doc_id: 'ai-index', title: 'AI Index', camps: ['skeptic'], statements: 1 }] });
    const r = namedEvidence(syn('What does the AI Index show about chips?'), listedTwo, all);
    expect(r.listedNamed).toBe(1);
    expect(r.items[1].listedTitles).toEqual(['AI Index']);
  });
  it('a three-word unlisted title is returned by its string on the item', () => {
    expect(namedEvidence(syn('The Gamma Brief on Sandboxes says yes.'), base(), ALL).items[1].unlistedNamed).toEqual(['Gamma Brief on Sandboxes']);
  });
  it('the crux takes the resolvability of its linked disagreement; the headline counts the resolvable_by_evidence items of either kind, the control all items', () => {
    const s = {
      areas_of_disagreement: [
        { point: 'The Alpha Report on Compute is cited', resolvability: 'resolvable_by_evidence', positions: [] },
        { point: 'Values differ about fairness', resolvability: 'negotiable_via_tradeoffs', positions: [] },
      ],
      cruxes: [
        { question: 'Does Beta Study of Licensing help?', disagreement_ref: 1, if_yes: '', if_no: '' },
        { question: 'Beta Study of Licensing again', disagreement_ref: 2, if_yes: '', if_no: '' },
        { question: 'Beta Study of Licensing, unlinked', disagreement_ref: null, if_yes: '', if_no: '' },
      ],
    };
    const r = namedEvidence(s, base(), ALL);
    expect(r.items.map((i) => i.resolvability)).toEqual(['resolvable_by_evidence', 'negotiable_via_tradeoffs', 'resolvable_by_evidence', 'negotiable_via_tradeoffs', undefined]);
    expect(r.resolvableByEvidence).toMatchObject({ n: 2, listedNamed: 2, distinctListedNamed: 2, itemsNamingListed: 2 });
    expect(r.allItems).toMatchObject({ n: 5, listedNamed: 4, itemsNamingListed: 4 });
  });
  it('an empty synthesis has empty summaries', () => {
    expect(namedEvidence({}, undefined, ALL).resolvableByEvidence).toEqual({ n: 0, listedNamed: 0, unlistedNamed: 0, distinctListedNamed: 0, ambiguous: 0, verdictsNamed: 0, itemsNamingListed: 0 });
  });
});
