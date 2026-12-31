// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3809: each company's warning shows for it and for no other.

import { describe, it, expect } from 'vitest';
import { DEEPSEEK_NOTE, MOONSHOT_NOTE, OWN_GOOGLE_KEY_NOTE, recipientWarnings } from './draftRecipients';

describe('recipientWarnings', () => {
  it.each([
    ['gemini', [OWN_GOOGLE_KEY_NOTE]],
    ['moonshot', [MOONSHOT_NOTE]],
    ['deepseek', [DEEPSEEK_NOTE]],
    ['claude', []],
    ['openai', []],
    ['zai', []],
  ])('%s', (run, notes) => {
    expect(recipientWarnings({ run }, false)).toEqual(notes);
  });

  it('warns about both a runner and a second reader the author kept', () => {
    expect(recipientWarnings({ run: 'moonshot', check: 'gemini' }, true)).toEqual([MOONSHOT_NOTE, OWN_GOOGLE_KEY_NOTE]);
    expect(recipientWarnings({ run: 'moonshot', check: 'gemini' }, false)).toEqual([MOONSHOT_NOTE]);
  });
});
