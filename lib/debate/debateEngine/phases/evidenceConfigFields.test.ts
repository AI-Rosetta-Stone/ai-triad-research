// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2331: the CLI's evidence-stage keys reach the turn input only when set, and the same helper records them in the saved debate.
import { describe, it, expect } from 'vitest';
import { evidenceConfigFields } from './crossRespond.js';

describe('evidenceConfigFields (t/2331)', () => {
  it('returns nothing when neither key is set', () => {
    expect(evidenceConfigFields({})).toEqual({});
  });

  it('passes the budget through', () => {
    expect(evidenceConfigFields({ evidenceBudget: { facts: 5, keyPoints: 4 } })).toEqual({ evidenceBudget: { facts: 5, keyPoints: 4 } });
  });

  it('keeps contradictFacts 0 (off) rather than dropping it as falsy', () => {
    expect(evidenceConfigFields({ contradictFacts: 0 })).toEqual({ contradictFacts: 0 });
  });

  it('passes both', () => {
    expect(evidenceConfigFields({ evidenceBudget: { facts: 2, keyPoints: 1 }, contradictFacts: 2 })).toEqual({
      evidenceBudget: { facts: 2, keyPoints: 1 }, contradictFacts: 2,
    });
  });
});
