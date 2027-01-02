// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4002: a bill pasted with its file's line breaks is reflowed for display, with the same words marked.

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DraftPart, DraftProblem } from '@lib/debate/draftTest/types';
import { Reflowed } from './DraftReflowed';
import { markedPassage, placedProblems } from './draftMarkModel';
import { placesIn } from './draftJoinedModel';
import { isHardWrapped, itemsOf, joinWrapped } from './draftReflow';

const bill = [
  '    (a) Consumer Disclosures.--',
  '        (1) Image, video, audio, or multimedia ai-generated',
  '    content.--',
  '            (A) In general.--Each generative artificial',
  '        intelligence system that produces such content shall',
  '        include a disclosure that meets the requirements of',
  '        subparagraph (B).',
  '            (B) Disclosure requirements.--A disclosure required',
  '        under subparagraph (A) shall be permanent or unable to',
  '        be easily removed by subsequent users.',
  '        (2) Text ai-generated content.--Each such system shall',
  '    include a clear and conspicuous disclosure.',
].join('\n');

const problem: DraftProblem = { id: 'p1', title: 'Permanence', quote: 'permanent or unable to\n        be easily removed', what: '', raised_by: ['skeptic'], entry_ids: [], fixes: [] };

afterEach(cleanup);

describe('a hard-wrapped passage', () => {
  it('is split only at blank lines and list markers, each at its level', () => {
    expect(isHardWrapped(bill)).toBe(true);
    expect(itemsOf(bill).map(i => i.level)).toEqual([1, 2, 3, 3, 2]);
  });

  it('joins a word broken at its hyphen without a space, and keeps a dash', () => {
    expect(joinWrapped('a critical-\n    impact system of a non-  \n Federal body')).toBe('a critical-impact system of a non-Federal body');
    expect(joinWrapped('as follows--\n  the rest')).toBe('as follows-- the rest');
  });

  it('does not open an item at a marker in mid-sentence', () => {
    expect(itemsOf('(A) It meets the rule of\nsubparagraph\n(B) and the rule after it.')).toHaveLength(1);
  });

  it.each([['h', 'i', 'j'], ['u', 'v', 'w'], ['w', 'x', 'y']])('reads (%s) then (%s) as subsections, not a roman numeral', (before, letter, after) => {
    const text = [`(${before}) Definitions.--In this Act.`, `(${letter}) Reports.--The report shall include the following:`, '(1) The number.', `(${after}) Rules.`].join('\n');
    expect(itemsOf(text).map(i => i.level)).toEqual([1, 1, 2, 1]);
  });

  it('forgets an earlier list\u2019s numbers at the next subsection', () => {
    const text = ['(a) Duties.--', '(A) By--', '(i) sale;', '(iv) gift.', '(u) Loans.', '(v) Returns.'].join('\n');
    expect(itemsOf(text).map(i => i.level)).toEqual([1, 3, 4, 4, 1, 1]);
  });

  it('keeps a roman list that runs through (v) under subsection (u) roman', () => {
    const text = ['(u) Duties.--', '(A) By--', '(iv) sale;', '(v) loan.'].join('\n');
    expect(itemsOf(text).map(i => i.level)).toEqual([1, 3, 4, 4]);
  });

  it('forgets the letter before at a new section', () => {
    expect(itemsOf('(h) Duties.\nSEC. 2. RECORDS.\n(i) of loans.').map(i => i.level)).toEqual([1, 0, 4]);
  });

  it('reads (i) under a subparagraph as a roman numeral, even after subsection (h)', () => {
    const text = ['(h) Duties.--', '(1) A firm shall--', '(A) keep records, including--', '(i) of sales; and', '(ii) of loans.'].join('\n');
    expect(itemsOf(text).map(i => i.level)).toEqual([1, 2, 3, 4, 4]);
    expect(itemsOf('(A) By--\n(iv) sale;\n(v) loan.').map(i => i.level)).toEqual([3, 4, 4]);
  });

  it('takes one very long line as a sign the text was not wrapped', () => {
    expect(isHardWrapped(`${bill}\n\n${'word '.repeat(30)}`)).toBe(false);
  });

  it('leaves text the author wrapped alone', () => {
    expect(isHardWrapped('Section 1. Who may borrow. Every town library may lend seed packets to residents with a library card.\n\nNo one keeps it.')).toBe(false);
    expect(isHardWrapped('Dear council,\nplease read this.\nThank you.')).toBe(false);
  });

  it('shows the marked item and its lead-ins, joined, with the same words marked', () => {
    const places = placesIn(bill, problem);
    const { container } = render(<Reflowed text={bill} around={places} marks={places} />);
    const shown = [...container.querySelectorAll('p')].map(p => p.textContent);
    expect(shown).toEqual([
      '(a) Consumer Disclosures.--',
      '(1) Image, video, audio, or multimedia ai-generated content.--',
      '(B) Disclosure requirements.--A disclosure required under subparagraph (A) shall be permanent or unable to be easily removed by subsequent users.',
    ]);
    expect(container.querySelector('mark')?.textContent).toBe('permanent or unable to be easily removed');
  });

  it('shows every item when asked for the whole passage', () => {
    const places = placesIn(bill, problem);
    const { container } = render(<Reflowed text={bill} around={places} marks={places} whole />);
    expect(container.querySelectorAll('p')).toHaveLength(5);
  });

  it('is marked item by item on the draft, with the card beside its item', () => {
    const part: DraftPart = { id: 'P1', title: 't', text: bill, after: '', state: 'done', entry_ids: [], problems: [problem] };
    const rows = markedPassage(part, placedProblems({ agenda: ['P1'], parts: [part] }));
    expect(rows.map(r => r.cards.length)).toEqual([0, 0, 0, 1, 0]);
    expect(rows[3].level).toBe(3);
    expect(rows.flatMap(r => r.segments).filter(s => s.covering.length).map(s => s.text)).toEqual(['permanent or unable to be easily removed']);
  });
});
