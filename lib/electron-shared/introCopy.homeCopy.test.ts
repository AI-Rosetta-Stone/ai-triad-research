// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import {
  HOME_INTRO, HOME_HOW_IT_WORKS, HOME_SPECIMEN_LINK, HOME_ASK_YOUR_OWN, INTRO_TITLE, INTRO_QUESTION,
} from './introCopy.js';

// The approved text (t/1190#4, Documentation; PI and Comp-Linguist approved). Typed out here on purpose: the test
// pins the words, so a change to the copy has to change this file too and is seen in review.
describe('Home copy (t/1193): matches the approved text', () => {
  it('the introduction is the approved 60 words', () => {
    expect(HOME_INTRO).toBe(
      'AI Rosetta Stone helps you understand the AI policy debate, not just pick a side. Ask a question and see how ' +
        'three perspectives, Accelerationist, Safetyist and Skeptic, would argue it from positions drawn from published ' +
        'sources. See where they agree, where they truly disagree, and why. The aim is not to hand you a verdict. It is ' +
        'to provoke thinking.',
    );
    expect(HOME_INTRO.split(/\s+/)).toHaveLength(60);
  });

  it('the three steps are Ask, Compare, Explore, with the approved wording (step 3 is the true-today version)', () => {
    expect(HOME_HOW_IT_WORKS).toEqual([
      { title: 'Ask', text: 'Pick a question about AI policy, or write your own.' },
      {
        title: 'Compare',
        text: 'Three perspectives answer, each argued from positions drawn from published AI policy and safety writing. See where they agree, where they truly disagree, and where they talk past each other.',
      },
      { title: 'Explore', text: "Follow a side's main points to the positions it drew on and the source documents recorded for them." },
    ]);
  });

  it('the specimen link text and the call to action are the approved strings', () => {
    expect(HOME_SPECIMEN_LINK).toBe('See how three perspectives argued a similar question');
    expect(HOME_ASK_YOUR_OWN).toBe('Now ask your own question');
  });

  it('never claims more than the data holds: no "every claim", no "quoted"', () => {
    const all = [HOME_INTRO, ...HOME_HOW_IT_WORKS.map((s) => s.text)].join(' ').toLowerCase();
    expect(all).not.toMatch(/every claim|quoted|each claim/);
  });

  it('the existing exports are unchanged', () => {
    expect(INTRO_TITLE).toBe('AI Rosetta Stone');
    expect(INTRO_QUESTION).toBe('Should frontier AI development slow down?');
  });
});
