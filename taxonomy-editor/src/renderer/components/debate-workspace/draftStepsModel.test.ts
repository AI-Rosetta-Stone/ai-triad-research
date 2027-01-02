// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3991: which saved calls belong to which card, and what the app's own steps may claim (#9316 review).

import { describe, expect, it } from 'vitest';
import type { DraftPart } from '@lib/debate/draftTest/types';
import type { StoredDraftCall } from '@lib/debate/types/diagnostics';
import { checkStatement, stepCalls, turnCalls } from './draftStepsModel';

const part: DraftPart = { id: 'P1', title: 't', text: 'Words.', after: '', state: 'done', entry_ids: [], problems: [] };
const call = (over: Partial<StoredDraftCall>) =>
  ({ step: 'turn', part_id: 'P1', run: 0, round: 1, camp: 'skeptic', try: 1, model: 'm', started_at: '', ms: 1, prompt: [], ...over }) as StoredDraftCall;

describe('the calls behind a card', () => {
  it('keeps one round\u2019s tries apart from the next', () => {
    const calls = [call({ entry_id: 'r1' }), call({ round: 2, entry_id: 'r2' })];
    expect(turnCalls(calls, part, { id: 'r1', camp: 'skeptic', round: 1 })).toEqual([calls[0]]);
  });

  it('gives a passage only its own calls, from its own run', () => {
    const own = call({ step: 'summary', round: undefined });
    const calls = [own, call({ step: 'summary', part_id: 'P2' }), call({ step: 'summary', run: 7 })];
    expect(stepCalls(calls, 'summary', part)).toEqual([{ camp: 'skeptic', calls: [own] }]);
  });
});

describe('the second check', () => {
  it('never says it removed nothing when it did not finish', () => {
    expect(checkStatement(part)).toBe('The second check did not finish, so the list is unchecked.');
  });
});
