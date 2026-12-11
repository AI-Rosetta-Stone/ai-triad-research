// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1889 (Quality p/19#112): the initial letter's guards, each alone: speaker kinds and the 45-word first paragraph, and the data-initial
// attribute for a find query, a structured brief and a concluding entry.
import { describe, it, expect } from 'vitest';
import { showInitialLetter, initialAttr } from './statementInitial';

const text = (n: number): string => `The ${Array(n - 1).fill('word').join(' ')}.`;

describe('showInitialLetter by speaker (t/1889)', () => {
  it('a skeptic gets the initial from 45 words; a system or Moderator line under that does not', () => {
    expect(showInitialLetter({ type: 'statement', speaker: 'skeptic' }, text(45))).toBe(true);
    expect(showInitialLetter({ type: 'system', speaker: 'system' }, text(40))).toBe(false);
    expect(showInitialLetter({ type: 'moderator', speaker: 'moderator' }, text(40))).toBe(false);
    expect(showInitialLetter({ type: 'moderator', speaker: 'moderator' }, text(46))).toBe(true);
  });
});

describe('initialAttr (t/1889)', () => {
  const entry = { type: 'statement', speaker: 'safetyist' };

  it("is 'true' for a plain long statement", () => {
    expect(initialAttr(entry, '', undefined, text(60))).toBe('true');
  });

  it('is absent for a find query, a structured brief and a concluding entry, each alone', () => {
    expect(initialAttr(entry, 'compute', undefined, text(60))).toBeUndefined();
    expect(initialAttr(entry, '', { claim: 'c', points: [] }, text(60))).toBeUndefined();
    expect(initialAttr({ type: 'concluding', speaker: 'safetyist' }, '', undefined, text(60))).toBeUndefined();
  });
});
