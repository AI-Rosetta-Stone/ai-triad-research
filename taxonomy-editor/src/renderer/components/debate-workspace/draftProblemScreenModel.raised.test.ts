// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import type { DraftPart, DraftProblem } from '@lib/debate/draftTest/types';
import { repeatedIdea, retestOf } from './draftProblemScreenModel';

// t/3995: a reader that only agreed when asked has reasons, and did not raise the problem.
const why = { must_achieve: 'A named authority answers.', belief: { text: 'Terms go unread.', idea: 'skp-beliefs-1' } };
const problem = (id: string): DraftProblem => ({ id, title: id, quote: 'q', what: 'w', raised_by: ['accelerationist'], entry_ids: [], fixes: [], why: { skeptic: why } });

describe('readers who did not raise a problem', () => {
  it('have no repeated idea claimed from it', () => {
    expect(repeatedIdea([{ number: 1, problem: problem('a') }, { number: 2, problem: problem('b') }])).toBeUndefined();
  });

  it('are not said to have asked anything of it before', () => {
    const before = { text: 'Was.', problems: [problem('a')], result: { positions: { skeptic: 'none' as const }, entry_ids: [] } };
    const part: DraftPart = { id: 'P1', title: 't', text: 'New.', debated_text: 'New.', after: '', state: 'done', entry_ids: [], problems: [], earlier: [before] };
    expect(retestOf(part, ['skeptic'], [])!.readers[0].asked).toEqual([]);
  });
});
