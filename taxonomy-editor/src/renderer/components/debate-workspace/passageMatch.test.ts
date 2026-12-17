// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2523: the passage matcher: a match, a near match, no match, a too-short item, the tie rule and the pinned threshold.

import { describe, it, expect } from 'vitest';
import { bestPassage, sentenceSpans, contentWords, MATCH_THRESHOLD } from './passageMatch';

const TEXT = [
  'Mandatory red-teaming is a trap that creates a false sense of security.',
  'Strict liability and market-driven verification outperform centralized check-the-box compliance.',
  'When labs face the full financial consequences of failure, they invest in real safety work.',
  'The regulatory cycle is far slower than model development.',
].join(' ');

describe('contentWords', () => {
  it('lower-cases, drops short words and stopwords', () => {
    expect(contentWords('The Labs invest in REAL safety work, and the end.')).toEqual(['labs', 'invest', 'real', 'safety', 'work', 'end']);
  });
});

describe('sentenceSpans', () => {
  it('splits at sentence ends and line breaks, trimming', () => {
    const t = 'One two three. Four five six!\nSeven eight nine';
    expect(sentenceSpans(t).map(s => t.slice(s.start, s.end))).toEqual(['One two three.', 'Four five six!', 'Seven eight nine']);
  });
});

describe('bestPassage', () => {
  it('finds the sentence an item came from, paraphrased', () => {
    const m = bestPassage(TEXT, 'Strict liability and market verification beat check-the-box compliance');
    expect(m).not.toBeNull();
    expect(TEXT.slice(m!.start, m!.end)).toBe('Strict liability and market-driven verification outperform centralized check-the-box compliance.');
    expect(m!.score).toBeGreaterThanOrEqual(MATCH_THRESHOLD);
  });
  it('picks the tighter window at equal score', () => {
    const m = bestPassage(TEXT, 'labs face financial consequences of failure invest safety work');
    expect(TEXT.slice(m!.start, m!.end)).toBe('When labs face the full financial consequences of failure, they invest in real safety work.');
  });
  it('can span two sentences when the item does', () => {
    const m = bestPassage(TEXT, 'red-teaming creates false security; strict liability outperforms compliance verification');
    expect(m).not.toBeNull();
    expect(TEXT.slice(m!.start, m!.end)).toContain('Mandatory red-teaming');
    expect(TEXT.slice(m!.start, m!.end)).toContain('check-the-box compliance.');
  });
  it('returns null for an item the statement does not contain', () => {
    expect(bestPassage(TEXT, 'Open weights accelerate vulnerability disclosure across developers')).toBeNull();
  });
  it('returns null for an item too short to place', () => {
    expect(bestPassage(TEXT, 'liability')).toBeNull();
    expect(bestPassage(TEXT, 'the and of')).toBeNull();
  });
  it('the threshold is pinned: half of the item words in, a window; just under, none', () => {
    expect(MATCH_THRESHOLD).toBe(0.5);
    const text = 'Alpha bravo charlie delta. Unrelated filler sentence here.';
    expect(bestPassage(text, 'alpha bravo charlie delta echo foxtrot golf hotel')).not.toBeNull(); // 4 of 8
    expect(bestPassage(text, 'alpha bravo charlie echo foxtrot golf hotel india')).toBeNull(); // 3 of 8
  });
  it('empty text gives null', () => { expect(bestPassage('', 'liability verification compliance')).toBeNull(); });
});
