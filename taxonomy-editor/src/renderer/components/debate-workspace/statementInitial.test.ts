// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1889 §4.5: when an open statement gets the two-line initial.
import { describe, it, expect } from 'vitest';
import { showInitialLetter } from './statementInitial';

const long = (n: number, lead = 'The') => `${lead} ${Array(n - 1).fill('word').join(' ')}.`;
const camp = { type: 'opening', speaker: 'safetyist' };

describe('showInitialLetter (t/1889)', () => {
  it('shows for a camp statement whose first paragraph starts with a letter and has at least 45 words', () => {
    expect(showInitialLetter(camp, long(45))).toBe(true);
    expect(showInitialLetter(camp, `${long(50)}\n\nSecond paragraph.`)).toBe(true);
  });

  it('skips a first paragraph shorter than 45 words, even when the whole statement is long', () => {
    expect(showInitialLetter(camp, long(44))).toBe(false);
    expect(showInitialLetter(camp, `${long(20)}\n\n${long(80)}`)).toBe(false);
  });

  it('skips when the first character is not a letter (quote, digit, bracket, symbol)', () => {
    for (const lead of ['"Quoted"', '3.5', '(Note)', '“Curly”', '$5']) expect(showInitialLetter(camp, long(60, lead))).toBe(false);
  });

  it('accepts a non-Latin letter', () => {
    expect(showInitialLetter(camp, long(60, 'Été'))).toBe(true);
  });

  it('skips a fact check', () => {
    expect(showInitialLetter({ type: 'fact-check', speaker: 'safetyist' }, long(80))).toBe(false);
  });

  it('a Moderator or system line is shown only from 40 words (its first paragraph must also be 45)', () => {
    expect(showInitialLetter({ type: 'moderator', speaker: 'moderator' }, long(46))).toBe(true);
    expect(showInitialLetter({ type: 'moderator', speaker: 'moderator' }, long(30))).toBe(false);
    expect(showInitialLetter({ type: 'system', speaker: 'system' }, long(20))).toBe(false);
  });
});
