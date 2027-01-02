// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3996#8 and t/4005#3: what can't work as written, problems joined from several, wording-only noters and the same point
// in two passages.

import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { renderWithTopic } from '../../topic/testing';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';
import { blocksOf, placesIn, samePointAt } from './draftJoinedModel';

const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' }];
const problem = (over: Partial<DraftProblem> = {}): DraftProblem => ({
  id: 'p1', title: 'Seed may be kept', quote: 'Seed may be lent.', what: 'x', raised_by: ['accelerationist'], entry_ids: [], fixes: [], ...over,
});
const part = (id: string, problems: DraftProblem[], text = 'Seed may be lent.\n\nNo one keeps it. Seed must be returned.'): DraftPart => ({
  id, title: id, text, debated_text: text, after: '', state: 'done', entry_ids: [], problems,
});
const draftOf = (...parts: DraftPart[]): DraftTest => ({ agenda: parts.map(p => p.id), parts });

const spies = (): ResultsActions => ({ onAnswer: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onAnswerPassage: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() });

function show(draft: DraftTest, start: ResultsView = { name: 'overview' }) {
  function Screen() {
    const [view, setView] = useState(start);
    return <DraftResults title="My draft" draft={draft} transcript={[]} camps={camps} view={view} onView={setView} asking={false} runNote={(_d, _ids, buttons) => buttons} actions={spies()} />;
  }
  renderWithTopic(<Screen />);
}
const group = (heading: RegExp) => screen.getByRole('heading', { name: heading }).closest('section')!;

afterEach(cleanup);

describe('the places a joined problem is about', () => {
  const text = 'Seed may be lent.\n\nNo one keeps it. Seed must be returned.';

  it('counts places, not quotes, in draft order', () => {
    const joined = problem({ quote: 'Seed must be returned.', also_quotes: ['Seed may be lent.', 'must be returned', 'not in the draft'] });
    expect(placesIn(text, joined).map(p => text.slice(p.from, p.to))).toEqual(['Seed may be lent.', 'Seed must be returned.']);
  });

  it('puts two places of one paragraph in one block, with both marked', () => {
    const blocks = blocksOf(text, placesIn(text, problem({ quote: 'No one keeps it.', also_quotes: ['Seed must be returned.'] })));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].filter(s => s.marked).map(s => s.text)).toEqual(['No one keeps it.', 'Seed must be returned.']);
    expect(blocks[0].map(s => s.text).join('')).toBe('No one keeps it. Seed must be returned.');
  });

  it('finds the same point from either end, though only the later problem saves it', () => {
    const screens = [{ part: { id: 'P1' }, problem: problem() }, { part: { id: 'P2' }, problem: problem({ id: 'p2', same_point_as: ['p1'] }) }];
    expect(samePointAt(screens, screens[0].problem)).toEqual([1]);
    expect(samePointAt(screens, screens[1].problem)).toEqual([0]);
  });
});

describe("what can't work as written (t/4005)", () => {
  const draft = draftOf(part('P1', [
    problem({ id: 'p1', title: 'Two raise this', raised_by: ['accelerationist', 'skeptic'] }),
    problem({ id: 'p2', title: 'Nobody must act', quote: 'No one keeps it.', cannot_work: true }),
    problem({ id: 'w1', title: 'Lent and returned clash', from_wording: true, cannot_work: true, raised_by: ['skeptic'] }),
  ]));

  it('lists the flagged problems first and once, wording notes among them, and says where to start', () => {
    show(draft);
    const top = group(/^Can’t work as written \(2\)$/);
    expect(within(top).getByText('1. Nobody must act')).toBeTruthy();
    expect(within(top).getByText('Wording note 1. Lent and returned clash')).toBeTruthy();
    expect(within(top).getByText('Noted by Skeptic')).toBeTruthy();
    expect(within(top).getByText(/^An AI check found that this passage/)).toBeTruthy();
    expect(screen.getAllByText('1. Nobody must act')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: /^Found in the wording/ })).toBeNull();
    expect(screen.getByText('1 of them was raised by more than one critic. 1 problem and 1 wording note can’t work as written. Start with those.')).toBeTruthy();
    expect(screen.getByText(/^Below the first group, the order is how many critics raised each one/)).toBeTruthy();
  });

  it('says it on the problem page, and opens the right wording note from the top group', () => {
    show(draft);
    fireEvent.click(screen.getByRole('button', { name: 'Open wording note 1' }));
    expect(screen.getByRole('heading', { name: 'Lent and returned clash' })).toBeTruthy();
    expect(screen.getByText(/^Can’t work as written: an AI check found/)).toBeTruthy();
  });

  it('leaves the group out, and says nothing was checked, when none is flagged', () => {
    show(draftOf(part('P1', [problem()])));
    expect(screen.queryByText(/work as written/)).toBeNull();
    expect(screen.getByText(/^The order is how many critics raised each one/)).toBeTruthy();
  });
});

describe('a joined problem (t/3996#8)', () => {
  const joined = problem({ also_quotes: ['Seed must be returned.'], noted_by: ['safetyist', 'skeptic'], stand: { safetyist: 'objection' } });
  const draft = draftOf(
    part('P1', [joined]),
    part('P2', [problem({ id: 'p2', title: 'Again later', same_point_as: ['p1'] })]),
  );

  it('says in the list how many more places, and who only noted the wording', () => {
    show(draft);
    expect(screen.getByText('and 1 more place')).toBeTruthy();
    expect(screen.getByText('Also noted in the wording: the Safetyist and the Skeptic')).toBeTruthy();
  });

  it('shows every place, and never says a noter did not raise it', () => {
    show(draft, { name: 'problem', at: 0 });
    expect(screen.getByText(/^This problem is about 2 places in /)).toBeTruthy();
    expect([...document.querySelectorAll('.dr-card mark')].map(m => m.textContent)).toEqual(['Seed may be lent.', 'Seed must be returned.']);
    expect(screen.getByRole('listitem', { name: 'Safetyist' }).textContent).toContain('It also noted this in the wording.');
    const skeptic = screen.getByRole('listitem', { name: 'Skeptic' }).textContent;
    expect(skeptic).toContain('The Skeptic noted this in the wording. It was not asked for its reasons.');
    expect(screen.queryByText(/did not raise this/)).toBeNull();
    expect(screen.queryByText('It also noted this in the wording.', { selector: '.dr-critic-unasked p' })).toBeNull();
  });

  it('links the two passages that make the same point, both ways', () => {
    show(draft, { name: 'problem', at: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'problem 2' }));
    expect(screen.getByRole('heading', { name: 'Again later' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'problem 1' }));
    expect(screen.getByRole('heading', { name: 'Seed may be kept' })).toBeTruthy();
  });

  it('marks every quote on the change view', () => {
    show(draft, { name: 'answer', at: 0 });
    expect(screen.getByText('The words objected to').parentElement!.querySelectorAll('blockquote')).toHaveLength(2);
  });
});
