// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1783 (Design docs/ux/glossary-also-add-rejected-warning.md §3): the wording of one match.
import { describe, it, expect } from 'vitest';
import { heading, matchedLine, rejectedDay, rejectedLine } from './rejectedLines';

const m = (over: Record<string, string> = {}) => ({ entityId: 'ent-900', name: 'Smith', surface: 'Smith', matched: 'Smith', reason: 'a bare surname', rejectedAt: '2026-12-09', ...over });

describe('rejected match wording', () => {
  it('writes the day as 9 Dec 2026, never the raw date', () => {
    expect(rejectedDay('2026-12-09')).toBe('9 Dec 2026');
    expect(rejectedDay('2026-01-31')).toBe('31 Jan 2026');
    expect(rejectedDay('')).toBeNull();
    expect(rejectedDay('2026-13-01')).toBeNull();
  });
  it('Rejected {day}: {reason}. with the reason verbatim and one closing full stop', () => {
    expect(rejectedLine(m())).toBe('Rejected 9 Dec 2026: a bare surname.');
    expect(rejectedLine(m({ reason: 'Wrong type!' }))).toBe('Rejected 9 Dec 2026: Wrong type!');
  });
  it('a missing reason and a missing day have their own wording', () => {
    expect(rejectedLine(m({ reason: '' }))).toBe('Rejected 9 Dec 2026: No reason was recorded.');
    expect(rejectedLine(m({ rejectedAt: '' }))).toBe('Rejected (date not recorded): a bare surname.');
  });
  it('the Matched line is omitted on a name hit (even spelled differently, smith vs Smith) and appears, with the alias wording, only for an alias hit', () => {
    expect(matchedLine(m())).toBeNull();
    expect(matchedLine(m({ surface: 'smith' }))).toBeNull();
    expect(matchedLine(m({ surface: 'smith  ' }))).toBeNull();
    expect(matchedLine(m({ name: 'Protocol 7', surface: 'HP-7', matched: 'HP-7' }))).toBe('Matched your term “HP-7” (an alias of Protocol 7).');
  });
  it('the heading counts for several matches', () => {
    expect(heading(1)).toBe('A rejected entity has this name');
    expect(heading(4)).toBe('4 rejected entities match this name');
  });
});
