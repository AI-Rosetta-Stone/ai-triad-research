// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest, DraftWhy } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';

const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' }];
const why = (over: Partial<DraftWhy> = {}): DraftWhy => ({ must_achieve: 'Staff carry no contract risk.', belief: { text: 'Terms go unread.' }, ...over });
const problem = (over: Partial<DraftProblem> = {}): DraftProblem => ({
  id: 'p1', title: 'Each employee carries the terms alone', quote: 'You are responsible.', what: 'x', raised_by: ['accelerationist', 'skeptic'],
  entry_ids: ['t1'], fixes: [{ id: 'f1', text: 'Replace it.', revised: 'The City is responsible.', ai_drafted: true, entry_ids: ['t2'] }],
  why: { accelerationist: why(), skeptic: why({ must_achieve: 'A named authority answers.', belief: undefined }) }, ...over,
});
const part = (problems: DraftProblem[], over: Partial<DraftPart> = {}): DraftPart => ({
  id: 'P1', title: 'Terms', text: 'Use it. You are responsible.', debated_text: 'Use it. You are responsible.', after: '', state: 'done', entry_ids: ['t1', 't2'], problems, ...over,
});
const turn = (id: string, camp: string, position: string): TranscriptEntry => ({ id, content: '', metadata: { draft: { part: 'P1', round: 1, camp, reply: { position } } } } as unknown as TranscriptEntry);
const transcript = [turn('t1', 'accelerationist', 'condition'), turn('t2', 'skeptic', 'objection')];

const spies = (): ResultsActions => ({ onAnswer: vi.fn(() => true), onTest: vi.fn(), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() });

function show(draft: DraftTest, start: ResultsView = { name: 'problem', at: 0 }, actions = spies()) {
  function Screen() {
    const [view, setView] = useState(start);
    return <DraftResults draft={draft} transcript={transcript} camps={camps} view={view} onView={setView} asking={false} company="Anthropic"
      callsFor={() => ({ fewest: 3, most: 14, ceiling: 28 })} actions={actions} />;
  }
  render(<Screen />);
  return actions;
}
const draftOf = (...problems: DraftProblem[]): DraftTest => ({ agenda: ['P1'], parts: [part(problems)] });

afterEach(cleanup);

describe('the problem screen (t/3964, r1)', () => {
  it('names each reader and its verdict over its own reasons', () => {
    show(draftOf(problem()));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /Accelerationist/ }).textContent).toContain('Accepts only with a change');
    expect(within(table).getByRole('columnheader', { name: /Skeptic/ }).textContent).toContain('Objects');
    expect(within(table).getByRole('rowheader', { name: /Any change has to achieve/ })).toBeTruthy();
    expect(within(table).getByText('A named authority answers.')).toBeTruthy();
    expect(within(table).getByText('It stated no belief about this.')).toBeTruthy();
  });

  it('says once, across the row, that no reader filled a slot', () => {
    show(draftOf(problem()));
    const cell = within(screen.getByRole('table')).getByText('No reader stated anything it would do about this.');
    expect(cell.closest('td')?.getAttribute('colspan')).toBe('2');
  });

  it('gives a reader that dropped the problem no verdict, and offers to ask the one never asked', () => {
    const actions = show(draftOf(problem({ why: { accelerationist: 'dropped' } })));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /Accelerationist/ }).textContent).toBe('Accelerationist');
    expect(within(table).getByText("Asked for its reasons, it said it doesn't hold this problem.")).toBeTruthy();
    expect(within(table).queryByText(/^No reader stated/)).toBeNull();
    fireEvent.click(within(table).getByRole('button', { name: 'Ask for its reasons: Skeptic' }));
    expect(actions.onAskReasons).toHaveBeenCalledWith('P1');
  });

  it('keeps the verdict when the reasons could not be read', () => {
    show(draftOf(problem({ why: { accelerationist: why(), skeptic: 'unread' } })));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /Skeptic/ }).textContent).toContain('Objects');
    expect(within(table).getByRole('button', { name: 'Try again: Skeptic' })).toBeTruthy();
  });

  it('keeps the author’s sentence when asked to', () => {
    const actions = show(draftOf(problem()));
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine as it is' }));
    expect(actions.onAnswer).toHaveBeenCalledWith('P1', 'p1', { kind: 'kept' });
  });

  it('opens the editor on the suggested sentence, and saves nothing until told to', () => {
    const actions = show(draftOf(problem()));
    expect(screen.getByText('One possible change, written by AI for the Skeptic')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use this change' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('The City is responsible.');
    expect(actions.onAnswer).not.toHaveBeenCalled();
    expect(screen.getByText(/Uses your Anthropic key\. Usually 3 to 14 AI calls, never more than 28\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save and test this section' }));
    expect(actions.onAnswer).toHaveBeenCalledWith('P1', 'p1', { kind: 'changed', text: 'The City is responsible.' });
    expect(actions.onTest).toHaveBeenCalledWith('P1');
  });

  it('saves without testing, and stays on the editor when nothing could be saved', () => {
    const actions = { ...spies(), onAnswer: vi.fn(() => false) };
    show(draftOf(problem()), { name: 'answer', at: 0 }, actions);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Mine.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save without testing' }));
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    expect(actions.onTest).not.toHaveBeenCalled();
  });
});

describe('the overview (t/3964, r5)', () => {
  const idea = (text: string) => ({ accelerationist: why({ belief: { text, idea: 'acc-1' } }) });
  const two = draftOf(
    problem({ raised_by: ['accelerationist', 'skeptic'], why: { ...idea('Waiting has a cost.'), skeptic: why() } }),
    problem({ id: 'p2', title: 'Checks slow services', raised_by: ['accelerationist'], why: idea('Delay is harm.') }),
  );

  it('lists each problem with who objects, and quotes a repeated idea once', () => {
    show(two, { name: 'overview' });
    expect(screen.getByRole('heading', { name: '2 problems the readers raised' })).toBeTruthy();
    expect(screen.getByText('Skeptic objects · Accelerationist accepts only with a change')).toBeTruthy();
    expect(screen.getByText('One idea is behind problems 1 and 2 for the Accelerationist:').parentElement?.textContent).toContain('“Waiting has a cost.”');
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 2' }));
    expect(screen.getByRole('heading', { name: 'Checks slow services' })).toBeTruthy();
  });

  it('has no idea box when no idea repeats', () => {
    show(draftOf(problem()), { name: 'overview' });
    expect(screen.queryByText(/One idea is behind/)).toBeNull();
  });
});
