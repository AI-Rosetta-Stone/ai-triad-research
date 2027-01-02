// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The Tech Lead's review of #9318 (items 1, 2, 4 and 7) and what the second capture showed.

import { cleanup, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { renderWithTopic } from '../../topic/testing';
import { DraftResults, NOT_PUT_IN, type ResultsActions, type ResultsView } from './DraftResults';
import { raisedLine } from './draftListModel';
import { markedPassage, placedProblems } from './draftMarkModel';

const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' }];
const problem = (over: Partial<DraftProblem> = {}): DraftProblem => ({
  id: 'p1', title: 'Seed may be kept', quote: 'Seed may be lent.', what: 'x', raised_by: ['accelerationist'], entry_ids: [],
  fixes: [{ id: 'f1', text: 'Say for how long.', revised: 'Seed is lent for a season.', ai_drafted: true, entry_ids: [] }], ...over,
});
const part = (problems: DraftProblem[], over: Partial<DraftPart> = {}): DraftPart => ({
  id: 'P1', title: 'Lending', text: 'Seed may be lent.\n\nNo one keeps it.', debated_text: 'Seed may be lent.\n\nNo one keeps it.', after: '', state: 'done', entry_ids: [], problems, ...over,
});
const draftOf = (...parts: DraftPart[]): DraftTest => ({ agenda: parts.map(p => p.id), parts });
const spies = (): ResultsActions => ({ onAnswer: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onAnswerPassage: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() });

function show(draft: DraftTest, start: ResultsView = { name: 'overview' }, actions: ResultsActions = spies()) {
  function Screen() {
    const [view, setView] = useState(start);
    return <DraftResults title="My draft" draft={draft} transcript={[]} camps={camps} view={view} onView={setView} asking={false} runNote={(_d, _ids, buttons) => buttons} actions={actions} />;
  }
  renderWithTopic(<Screen />);
}
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;

afterEach(cleanup);

describe('"Use this change" in the editor', () => {
  it('puts the change into what the author has typed', () => {
    show(draftOf(part([problem()])), { name: 'answer', at: 0 });
    fireEvent.change(box(), { target: { value: 'Seed may be lent.\n\nNo one keeps it. My own sentence.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this change' }));
    expect(box().value).toBe('Seed is lent for a season.\n\nNo one keeps it. My own sentence.');
    expect(screen.queryByText(NOT_PUT_IN)).toBeNull();
  });

  it('keeps the words and says so when the quoted words are gone, with the suggestion still there', () => {
    show(draftOf(part([problem()])), { name: 'answer', at: 0 });
    fireEvent.change(box(), { target: { value: 'Rewritten entirely.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this change' }));
    expect(box().value).toBe('Rewritten entirely.');
    expect(screen.getByText(NOT_PUT_IN)).toBeTruthy();
    expect(screen.getByText('Seed is lent for a season.')).toBeTruthy();
    // The line is about what was pressed, so it goes once the author types.
    fireEvent.change(box(), { target: { value: 'Rewritten entirely, again.' } });
    expect(screen.queryByText(NOT_PUT_IN)).toBeNull();
  });

  it('says so too when the editor is opened with a change whose words the passage no longer holds', () => {
    show(draftOf(part([problem()], { text: 'Already changed.' })), { name: 'answer', at: 0, start: 'Seed is lent for a season.' });
    expect(box().value).toBe('Already changed.');
    expect(screen.getByText(NOT_PUT_IN)).toBeTruthy();
  });
});

describe('where the list sends the author first', () => {
  it('opens the flagged wording note when it is the only thing flagged', () => {
    show(draftOf(part([problem(), problem({ id: 'w1', title: 'Two sentences clash', from_wording: true, cannot_work: true })])));
    fireEvent.click(screen.getByRole('button', { name: 'Open the first one' }));
    expect(screen.getByRole('heading', { name: 'Two sentences clash' })).toBeTruthy();
  });

  it('counts passages, not problems, for "this passage"', () => {
    show(draftOf(part([problem({ cannot_work: true }), problem({ id: 'p2', title: 'Another', cannot_work: true })])));
    expect(screen.getByText(/^An AI check found that this passage contradicts itself/)).toBeTruthy();
  });
});

describe('an unfinished test (t/3964)', () => {
  it('names the passages as every other screen does', () => {
    const text = 'Section 2. Records\nA library records each loan.';
    show({ agenda: ['P1', 'P2'], parts: [part([problem()]), part([], { id: 'P2', text, debated_text: undefined, state: 'not_started', problems: undefined })] });
    expect(screen.queryByText(/section 2/)).toBeNull();
    expect(screen.queryByText(/Passage 1, Lending/)).toBeNull();
  });
});

describe('who raised it and who agreed, in one sentence (t/4033)', () => {
  const line = (over: Partial<DraftProblem>) => {
    const p = problem(over);
    return raisedLine(part([p]), p, camps, [], id => id[0].toUpperCase() + id.slice(1));
  };
  const skeptic = ['skeptic'];
  const two = ['accelerationist', 'skeptic'];

  it.each<[string, Partial<DraftProblem>, string]>([
    ['two agreed', { raised_by: skeptic, stand: { accelerationist: 'condition', safetyist: 'objection' } }, 'Raised by Skeptic, and Accelerationist and Safetyist agreed.'],
    ['one agreed', { raised_by: skeptic, stand: { accelerationist: 'condition', safetyist: 'none' } }, 'Raised by Skeptic, and Accelerationist agreed.'],
    ['nobody else agreed', { raised_by: ['safetyist'], stand: { accelerationist: 'none', skeptic: 'none' } }, 'Raised by Safetyist, but nobody else agreed.'],
    ['two raised it, the third agreed', { raised_by: two, stand: { safetyist: 'objection' } }, 'Raised by Accelerationist and Skeptic, and Safetyist agreed.'],
    ['two raised it, the third did not', { raised_by: two, stand: { safetyist: 'none' } }, 'Raised by Accelerationist and Skeptic, but Safetyist did not agree.'],
    ['all three raised it', { raised_by: ['accelerationist', 'safetyist', 'skeptic'] }, 'Raised by all three critics.'],
    ['saved before critics were asked', { raised_by: skeptic, stand: undefined, why: undefined }, 'Raised by Skeptic.'],
    ['another critic never heard', { raised_by: skeptic, stand: { safetyist: 'none' }, why: undefined }, 'Raised by Skeptic.'],
    ['an answer lost, the other said no', { raised_by: skeptic, stand: { safetyist: 'none' }, why: { accelerationist: 'unread' } }, 'Raised by Skeptic, but nobody else agreed. One answer lost.'],
    ['both other answers lost', { raised_by: skeptic, stand: {}, why: { accelerationist: 'unread', safetyist: 'unread' } }, 'Raised by Skeptic. Two answers lost.'],
    ['two raised it, the third lost', { raised_by: two, stand: {}, why: { safetyist: 'unread' } }, 'Raised by Accelerationist and Skeptic. One answer lost.'],
  ])('%s', (_case, over, words) => {
    expect(line(over)).toBe(words);
  });

  it('does not say "all" when there are only two critics', () => {
    const p = problem({ raised_by: two });
    expect(raisedLine(part([p]), p, camps.filter(c => two.includes(c.id)), [], id => id[0].toUpperCase() + id.slice(1))).toBe('Raised by Accelerationist and Skeptic.');
  });
});

describe('the marked draft', () => {
  const draft = draftOf(part([
    problem({ also_quotes: ['No one keeps it.'] }),
    problem({ id: 'w1', title: 'A note', from_wording: true, quote: 'lent' }),
  ]));

  it('marks every place of a joined problem, with its card once', () => {
    const paragraphs = markedPassage(draft.parts[0], placedProblems(draft));
    expect(paragraphs.map(p => p.segments.filter(s => s.covering.some(c => c.mark === '1')).length > 0)).toEqual([true, true]);
    expect(paragraphs.flatMap(p => p.cards).filter(c => c.mark === '1')).toHaveLength(1);
  });

  it('counts wording notes apart from problems', () => {
    show(draft, { name: 'draft' });
    expect(screen.getByText(/^1 problem and 1 wording note\. Marked words/)).toBeTruthy();
  });
});

describe('"Undo my change" on a rewritten passage (#9318, Quality)', () => {
  const rewritten = () => {
    const answered = { answer: { kind: 'changed' as const } };
    const draft = draftOf(part([problem(answered), problem({ id: 'p2', title: 'Second problem', quote: 'No one keeps it.', ...answered })], { text: 'Third wording.' }));
    draft.changes = [
      { id: 'c1', part_id: 'P1', problem_id: 'p1', before: 'Seed may be lent.', after: 'Second wording.', at: 'a' },
      { id: 'c2', part_id: 'P1', problem_id: 'p2', before: 'Second wording.', after: 'Third wording.', at: 'b' },
    ];
    return draft;
  };

  it('says the later change has to be undone first, and takes nothing back', () => {
    const actions = spies();
    show(rewritten(), { name: 'problem', at: 0 }, actions);
    fireEvent.click(screen.getByRole('button', { name: 'Undo my change' }));
    expect(screen.getByRole('alert').textContent).toBe('A later change to this passage has to be undone first: the one for problem 2.');
    expect(actions.onUndo).not.toHaveBeenCalled();
    expect(actions.onAnswer).not.toHaveBeenCalled();
  });

  it('is not blocked by a later change to another passage', () => {
    const actions = spies();
    const draft = draftOf(part([problem({ answer: { kind: 'changed' } })], { text: 'Second wording.' }), part([problem({ id: 'p9', title: 'Elsewhere' })], { id: 'P2' }));
    draft.changes = [
      { id: 'c1', part_id: 'P1', problem_id: 'p1', before: 'Seed may be lent.', after: 'Second wording.', at: 'a' },
      { id: 'c2', part_id: 'P2', problem_id: 'p9', before: 'Old.', after: 'New.', at: 'b' },
    ];
    show(draft, { name: 'problem', at: 0 }, actions);
    fireEvent.click(screen.getByRole('button', { name: 'Undo my change' }));
    expect(actions.onUndo).toHaveBeenCalledWith('c1');
  });

  it('takes back the newest change from its own problem', () => {
    const actions = spies();
    show(rewritten(), { name: 'problem', at: 1 }, actions);
    fireEvent.click(screen.getByRole('button', { name: 'Undo my change' }));
    expect(actions.onUndo).toHaveBeenCalledWith('c2');
  });
});

describe('words that run over a paragraph break', () => {
  it('get one card, beside the first paragraph, and the number once after the last piece', () => {
    const draft = draftOf(part([problem({ quote: 'Seed may be lent.\n\nNo one keeps it.' })]));
    const paragraphs = markedPassage(draft.parts[0], placedProblems(draft));
    expect(paragraphs.map(p => p.cards.length)).toEqual([1, 0]);
    expect(paragraphs.map(p => p.segments.reduce((n, s) => n + s.ending.length, 0))).toEqual([0, 1]);
  });
});

describe('"In your draft now"', () => {
  it('shows the new wording unmarked, and keeps the mark under what it said before', () => {
    const draft = draftOf(part([problem({ answer: { kind: 'changed', text: 'Seed is lent for a season.' } })], { text: 'Seed is lent for a season.' }));
    draft.changes = [{ id: 'c1', part_id: 'P1', problem_id: 'p1', before: 'Seed may be lent.', after: 'Seed is lent for a season.', at: 'a' }];
    show(draft, { name: 'problem', at: 0 });
    expect([...document.querySelectorAll('.dr-card mark')].map(m => m.textContent)).toEqual(['Seed may be lent.']);
    expect(document.querySelector('.dr-card ins')).toBeTruthy();
  });
});

describe('the button that finishes what was left (#9318, Tech Lead)', () => {
  const before = { text: 'Was.', problems: [problem()], result: { positions: {}, entry_ids: [] } };
  const left = (id: string) => part([], { id, state: 'stopped', problems: undefined, text: 'New.', debated_text: 'New.', earlier: [before] });

  it.each([[2, 'Test passage 1 and passage 2'], [3, 'Test 3 passages']])('with %i passages left reads "%s"', (n, name) => {
    show(draftOf(...['P1', 'P2', 'P3'].slice(0, n).map(left)));
    expect(screen.getByRole('button', { name })).toBeTruthy();
  });
});

describe('a list row of a hard-wrapped passage (t/4002)', () => {
  it('joins a word broken at its hyphen', () => {
    const text = 'A library may lend to a non-\n    resident card holder.';
    show(draftOf(part([problem({ quote: 'non-\n    resident' })], { text, debated_text: text })), { name: 'overview' });
    expect(document.querySelector('.dr-excerpt mark')?.textContent).toBe('non-resident');
  });
});
