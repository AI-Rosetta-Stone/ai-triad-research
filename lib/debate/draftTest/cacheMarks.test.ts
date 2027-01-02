// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { resolvePoverInfo } from '../soulDocLoader.js';
import { draftTurnPrompt, draftWhyPrompt } from '../prompts/draftTest.js';
import { draftCacheMarks } from './cacheMarks.js';

const base = {
  partId: 'P2', viewpoint: 'You are a critic.', soul: resolvePoverInfo('safetyist').soul,
  grounding: 'Ideas.', draft: 'The first rule.\n\nThe second rule.', part: 'The second rule.',
};
const turn = (kind: 'first' | 'later', earlier: string) => draftTurnPrompt({ ...base, kind, earlier, ...(kind === 'later' ? { list: 'N1. A thing.' } : {}) });
const why = draftWhyPrompt({ ...base, statements: [{ round: 1, text: 'A statement.' }], listed: [{ quote: 'rule', what: 'It is vague.', yours: true }] });
/** What Claude would store: the prompt up to each mark. */
const stored = (prompt: string): string[] => draftCacheMarks(prompt).map(end => prompt.slice(0, end));

describe('where a draft prompt is stored for re-use (t/4017)', () => {
  it("stores a critic's rounds and reasons call up to the same end of the draft", () => {
    const [draft] = stored(turn('first', ''));
    expect(draft.endsWith('=== END THE WHOLE DRAFT (background) ===')).toBe(true);
    expect(stored(turn('later', ''))).toEqual([draft]);
    expect(stored(why)).toEqual([draft]);
  });

  it('stores the earlier parts too, for the rounds that share them', () => {
    const [draft, earlier] = stored(turn('first', 'P1 was discussed.'));
    expect(stored(why)).toEqual([draft]);
    expect(earlier).toContain('P1 was discussed.');
    expect(earlier).not.toContain('PURPOSE: TEST A DRAFT');
    expect(stored(turn('later', 'P1 was discussed.'))).toEqual([draft, earlier]);
  });

  it('leaves no blank piece between two marks, and none after the last', () => {
    for (const prompt of [turn('first', ''), turn('later', 'Earlier.'), why]) {
      const ends = draftCacheMarks(prompt);
      [0, ...ends].forEach((from, i) => expect(prompt.slice(from, ends[i]).trim()).not.toBe(''));
    }
  });

  it('marks nothing in a prompt that does not carry the draft', () => {
    expect(draftCacheMarks('PURPOSE: TEST A DRAFT, FIRST LOOK. A whole draft.')).toEqual([]);
  });
});
