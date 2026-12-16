// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2332 (RC gate p/396#119): pins for the survivors the first gate found in namedEvidence.
import { describe, it, expect } from 'vitest';
import { namedEvidence } from './synthesisEvidenceNamed.js';
import type { SynthesisEvidenceBase } from './synthesisEvidenceBase.js';

const base: SynthesisEvidenceBase = {
  sources: [{ doc_id: 'alpha-2024', title: 'The Alpha Report on Compute', camps: ['safetyist'], statements: 2 }],
  verdicts: [{ verdict: 'disputed', finding: 'Disputed: authoritative sources conflict on the central figure.' }],
  total: { sources: 1, verdicts: 1 },
};

describe('the unlisted check needs a title of 3 or more words', () => {
  it('a 2-word unlisted title does not count; a 3-word one does', () => {
    const all = ['The Alpha Report on Compute', 'Chip Supply', 'Chip Supply Chains'];
    expect(namedEvidence({ cruxes: [{ question: 'Does chip supply matter?', if_yes: 'a', if_no: 'b' }] }, base, all).unlistedNamed).toBe(0);
    const three = namedEvidence({ cruxes: [{ question: 'Does chip supply chains matter?', if_yes: 'a', if_no: 'b' }] }, base, all);
    expect(three.unlistedNamed).toBe(1);
    expect(three.items[0].unlistedNamed).toEqual(['Chip Supply Chains']);
  });
});

describe('a source named only in a position stance is named', () => {
  it('reads positions[].stance as item text', () => {
    const syn = { areas_of_disagreement: [{ point: 'Licensing', resolvability: 'resolvable_by_evidence', positions: [{ stance: 'per the alpha report on compute, yes' }, { stance: 'no' }] }] };
    expect(namedEvidence(syn, base, []).items[0].listedNamed).toEqual(['alpha-2024']);
  });
});

describe('the summaries carry every count, not only listedNamed', () => {
  it('allItems and resolvableByEvidence sum unlistedNamed, ambiguous and verdictsNamed', () => {
    const all = ['The Alpha Report on Compute', 'Gamma Brief on Sandboxes', 'Delta Study of Licensing'];
    const syn = {
      areas_of_disagreement: [{
        point: 'The gamma brief on sandboxes and the delta study of licensing; disputed: authoritative sources conflict on the central figure; the alpha report on tariffs',
        resolvability: 'resolvable_by_evidence', positions: [],
      }],
      cruxes: [{ question: 'Is the gamma brief on sandboxes right?', if_yes: 'a', if_no: 'b' }],
    };
    const r = namedEvidence(syn, base, all);
    expect(r.items[0].unlistedNamed).toHaveLength(2);
    expect(r.items[0].ambiguous).toEqual(['The Alpha Report on Compute']);
    expect(r.items[0].verdictsNamed).toBe(1);
    expect(r.resolvableByEvidence).toMatchObject({ n: 1, unlistedNamed: 2, ambiguous: 1, verdictsNamed: 1 });
    expect(r.allItems).toMatchObject({ n: 2, unlistedNamed: 3, ambiguous: 1, verdictsNamed: 1 });
  });
});
