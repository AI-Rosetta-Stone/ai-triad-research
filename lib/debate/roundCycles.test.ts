// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { roundCycles, type RoundEntry } from './roundCycles';

const e = (id: string, type: string, speaker?: string | null): RoundEntry => ({ id, type, speaker });

describe('roundCycles (t/2253)', () => {
  it('is empty without debate entries', () => {
    expect(roundCycles([])).toEqual([]);
    expect(roundCycles([e('o1', 'opening', 'a'), e('s', 'system')])).toEqual([]);
  });

  it('starts a new round when a speaker repeats, anchored at the first entry', () => {
    const t = [e('o', 'opening', 'a'), e('1', 'statement', 'a'), e('2', 'statement', 'b'), e('3', 'statement', 'c'),
      e('4', 'statement', 'b'), e('5', 'statement', 'a'), e('6', 'statement', 'c')];
    expect(roundCycles(t)).toEqual([
      { round: 1, entryId: '1', entryIds: ['1', '2', '3'] },
      { round: 2, entryId: '4', entryIds: ['4', '5', '6'] },
    ]);
  });

  it('ignores non-debate entries between statements (fact-check, system, intervention)', () => {
    const t = [e('1', 'statement', 'a'), e('f', 'fact-check', 'x'), e('2', 'statement', 'b'), e('i', 'intervention', 'a'), e('3', 'statement', 'a')];
    expect(roundCycles(t).map(r => [r.round, r.entryId, r.entryIds])).toEqual([[1, '1', ['1', '2']], [2, '3', ['3']]]);
  });

  it('probing, clarification and question entries neither start nor end a round', () => {
    const t = [e('1', 'statement', 'a'), e('p', 'probing', 'a'), e('c', 'clarification', 'b'), e('q', 'question', 'a'),
      e('2', 'statement', 'b'), e('p2', 'probing', 'b'), e('3', 'statement', 'c')];
    expect(roundCycles(t)).toEqual([{ round: 1, entryId: '1', entryIds: ['1', '2', '3'] }]);
  });

  it('counts cross_respond entries as debate entries', () => {
    const t = [e('1', 'statement', 'a'), e('2', 'cross_respond', 'b'), e('3', 'cross_respond', 'a')];
    expect(roundCycles(t).map(r => r.entryIds)).toEqual([['1', '2'], ['3']]);
  });

  it('restarts the numbering when an opening is followed by debate entries again', () => {
    const t = [e('1', 'statement', 'a'), e('2', 'statement', 'a'), e('o', 'opening', 'a'), e('3', 'statement', 'b')];
    expect(roundCycles(t).map(r => [r.round, r.entryId])).toEqual([[1, '1'], [2, '2'], [1, '3']]);
  });

  it('a speakerless entry starts a round only when none is open, and never adds a speaker', () => {
    const t = [e('1', 'statement', null), e('2', 'statement', null), e('3', 'statement', 'a')];
    expect(roundCycles(t).map(r => [r.round, r.entryId])).toEqual([[1, '1'], [2, '2'], [3, '3']]);
  });
});
