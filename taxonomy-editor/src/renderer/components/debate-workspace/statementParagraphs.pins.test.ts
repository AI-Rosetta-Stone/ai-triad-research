// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1889 (Quality p/19#112): pins for the edges of the paragraph fallback: the 90-word threshold, the 3-sentence and 60-word rule, the 6-paragraph cap,
// the one-sentence tail, the back-reference words, every abbreviation, numbered labels and lists, and single newlines.

import { describe, it, expect } from 'vitest';
import { paragraphsForDisplay, splitSentences } from './statementParagraphs';

/** A 7-word sentence that starts with a word that is not a back-reference. */
const seven = (i: number): string => `Point ${i} stands on seven plain words.`;
const sevens = (from: number, n: number): string[] => Array.from({ length: n }, (_, k) => seven(from + k));
const words = (s: string): number => s.trim().split(/\s+/).length;
const paras = (t: string): string[] => paragraphsForDisplay(t).split('\n\n');

describe('the 90-word threshold', () => {
  const twelve = sevens(1, 12).join(' '); // 84 words

  it('leaves a block of exactly 90 words untouched', () => {
    const t = `${twelve} A final short sentence of six.`;
    expect(words(t)).toBe(90);
    expect(paragraphsForDisplay(t)).toBe(t);
  });

  it('splits a block of 91 words', () => {
    const t = `${twelve} A final short sentence of seven words.`;
    expect(words(t)).toBe(91);
    expect(paras(t).length).toBe(2);
  });
});

describe('what makes a paragraph', () => {
  it('needs 3 sentences AND 60 words: a long first sentence plus two short ones is not a paragraph until the third sentence', () => {
    const long = `${Array(89).fill('word').join(' ')} ends.`; // 90 words
    const t = [`Opening ${long}`, 'Then a short one.', 'Another short one.', 'Fourth short one.', 'Fifth short one.', 'Sixth short one.'].join(' ');
    const out = paras(t);
    expect(out.length).toBe(2);
    expect(splitSentences(out[0])!.length).toBe(3);
  });

  it('does not split a text with fewer than 3 sentences, however long', () => {
    const t = `${Array(60).fill('word').join(' ')}. ${Array(60).fill('more').join(' ')}.`;
    expect(paragraphsForDisplay(t)).toBe(t);
  });

  it('does not split when the rule yields a single group (3+ sentences but under 60 words before the last, very long sentence)', () => {
    const t = [...sevens(1, 4), `Closing ${Array(80).fill('word').join(' ')}.`].join(' ');
    expect(words(t)).toBeGreaterThan(90);
    expect(paragraphsForDisplay(t)).toBe(t);
  });

  it('folds paragraphs beyond the sixth into the sixth (seven groups give six paragraphs)', () => {
    const t = sevens(1, 63).join(' '); // seven groups of 9 sentences, 63 words each
    const out = paras(t);
    expect(out.length).toBe(6);
    expect(splitSentences(out[5])!.length).toBe(18);
  });

  it('joins a one-sentence tail to the paragraph before it', () => {
    const para = (n: number): string => Array.from({ length: 3 }, (_, k) => `Claim ${n}-${k} ${Array(20).fill('word').join(' ')}.`).join(' ');
    const t = `${para(1)} ${para(2)} Tail sentence stands alone.`;
    const out = paras(t);
    expect(out.length).toBe(2);
    expect(out[1].endsWith('Tail sentence stands alone.')).toBe(true);
    expect(splitSentences(out[1])!.length).toBe(4);
  });
});

describe('back-reference words keep a paragraph from breaking before them', () => {
  for (const lead of ['That', 'Yes', 'No', 'Fine', 'It', 'But', 'Because']) {
    it(`never starts a paragraph with "${lead}"`, () => {
      const t = [...sevens(1, 9), `${lead} also holds for this one.`, ...sevens(10, 4)].join(' ');
      for (const p of paras(t).slice(1)) expect(p.startsWith(`${lead} `)).toBe(false);
      expect(paras(t).length).toBe(2);
    });
  }
});

describe('sentence guards', () => {
  const abbreviations = ['e.g.', 'i.e.', 'vs.', 'etc.', 'Mr.', 'Mrs.', 'Ms.', 'Dr.', 'St.', 'No.', 'Inc.', 'Corp.', 'Ltd.', 'U.S.', 'U.K.', 'E.U.'];
  for (const a of abbreviations) {
    it(`does not end a sentence at "${a}"`, () => {
      expect(splitSentences(`They met with ${a} Smith about it. Done.`)).toEqual([`They met with ${a} Smith about it.`, 'Done.']);
    });
  }

  it('does not end a sentence after a numbered label (SB 53., Section 5.) but does after an ordinary number', () => {
    expect(splitSentences('It passed SB 53. The statute stays.')).toEqual(['It passed SB 53. The statute stays.']);
    expect(splitSentences('See Section 5. The rest follows.')).toEqual(['See Section 5. The rest follows.']);
    expect(splitSentences('It cost 53. Then more.')).toEqual(['It cost 53.', 'Then more.']);
  });

  it('does not split text with numbered-list or bullet structure', () => {
    expect(splitSentences('1. First thing. Then more.')).toBeNull();
    const t = `${sevens(1, 13).join(' ')}\n1. item\n2. item`;
    expect(paragraphsForDisplay(t)).toBe(t);
  });

  it('still splits text that has single newlines (only a BLANK line means it is already paragraphed), and flattens them', () => {
    const t = sevens(1, 13).join('\n');
    const out = paragraphsForDisplay(t);
    expect(out).toContain('\n\n');
    for (const p of out.split('\n\n')) expect(p).not.toContain('\n');
    expect(out.split('\n\n').length).toBe(2);
  });
});
