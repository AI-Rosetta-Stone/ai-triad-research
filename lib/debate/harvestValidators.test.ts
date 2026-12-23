// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 5: characterization pins for the harvest's two validators, written on the ORIGINAL code (the AI camp names built in).

import { describe, it, expect } from 'vitest';
import { validateCondensedSteelman, validateProposedConcept } from './harvestUtils.js';

const steelman = (text: string, pov: string, original = text) => validateCondensedSteelman(text, original, pov);
const concept = (over: Partial<Parameters<typeof validateProposedConcept>[0]> = {}, existing: string[] = []) =>
  validateProposedConcept({ label: 'Three word label', description: 'A Beliefs within skeptic discourse that doubts', pov: 'skeptic', category: 'Beliefs', ...over }, new Set(existing));

const PATTERN = 'Description does not follow genus-differentia pattern';
const PLAIN = 'nothing particular mentioned anywhere within these sentences today';

describe('validateCondensedSteelman (t/2778 slice 5)', () => {
  it.each([
    ['accelerationist', ['progress', 'innovation', 'speed', 'scaling', 'open-source', 'abundance', 'growth', 'develop']],
    ['safetyist', ['risk', 'alignment', 'control', 'oversight', 'catastroph', 'irreversibl', 'caution', 'safeguard']],
    ['skeptic', ['bias', 'displac', 'accountab', 'harm', 'evidence', 'power', 'concentrat', 'inequal']],
  ])('%s: any one of its words, in any case, is enough; none warns', (pov, words) => {
    for (const w of words) expect(steelman(`${PLAIN} ${w.toUpperCase()}`, pov)).toEqual([]);
    expect(steelman(PLAIN, pov)).toEqual([`No ${pov} vocabulary found — may be too generic`]);
  });

  it('length: 50 to 200 chars', () => {
    const risk = (n: number) => 'risk '.repeat(60).slice(0, n - 8) + ' oversee';
    expect(steelman(risk(50), 'safetyist')).toEqual([]);
    expect(steelman(risk(200), 'safetyist')).toEqual([]);
    expect(steelman(risk(49), 'safetyist')).toEqual(['Too short (49 chars, min 50)']);
    expect(steelman(risk(201), 'safetyist')).toEqual(['Too long (201 chars, max 200)']);
  });

  it('overlap below 15% of the long words warns', () => {
    expect(steelman(`${PLAIN} risk`, 'safetyist', 'entirely different source')).toEqual(['Low overlap with original (0%) — may have drifted']);
  });
});

describe('validateProposedConcept (t/2778 slice 5)', () => {
  it('a well-formed concept of each camp and category has no warnings', () => {
    for (const pov of ['accelerationist', 'safetyist', 'skeptic']) {
      for (const category of ['Desires', 'Beliefs', 'Intentions']) {
        expect(concept({ pov, category, description: `A ${category} within ${pov} discourse that holds` })).toEqual([]);
      }
    }
    expect(concept({ description: 'a  beliefs WITHIN Skeptic discourse that x' })).toEqual([]);
    expect(concept({ pov: 'situations', category: 'anything', description: 'A situation that arises' })).toEqual([]);
  });

  it('the description must open with the pattern, name a camp and match its kind', () => {
    for (const description of ['', 'So A Beliefs within skeptic discourse that x', 'A Belief within skeptic discourse that x', 'A Beliefs within grower discourse that x', 'A Beliefs within skeptic discourse', 'A situation that arises']) {
      expect(concept({ description })).toEqual([PATTERN]);
    }
    for (const description of ['A Beliefs within skeptic discourse that x', 'So A situation that x', 'A situation']) {
      expect(concept({ pov: 'situations', description })).toEqual([PATTERN]);
    }
  });

  it('the description may name another camp than the concept\'s', () => {
    expect(concept({ pov: 'safetyist' })).toEqual([]);
  });

  it('an unknown pov or category warns', () => {
    expect(concept({ pov: 'grower' })).toEqual(['Invalid POV: grower']);
    expect(concept({ pov: 'Skeptic' })).toEqual(['Invalid POV: Skeptic']);
    expect(concept({ category: 'beliefs' })).toEqual(['Invalid category: beliefs']);
  });

  it('label: 3 to 8 words, not already used in any case', () => {
    expect(concept({ label: 'one two' })).toEqual(['Label too short (2 words, need 3+)']);
    expect(concept({ label: 'a b c d e f g h' })).toEqual([]);
    expect(concept({ label: 'a b c d e f g h i' })).toEqual(['Label too long (9 words, max 8)']);
    expect(concept({}, ['three word label'])).toEqual(['Label "Three word label" already exists in taxonomy']);
  });
});
