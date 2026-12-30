// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3796: the Problems to fix list.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { problemsViewOf, untestedLinesOf, groupedRows } from './draftProblemsModel';
import { ProblemsToFix } from './ProblemsToFix';
import { draftingNotesOf } from './DraftingNotes';

afterEach(cleanup);

const problem = (id: string, over: Partial<DraftProblem> = {}): DraftProblem => ({
  id, title: `Title ${id}`, quote: 'A caseworker reviews every refusal.', what: `What ${id}`, raised_by: ['safetyist', 'skeptic'], entry_ids: ['e1'],
  fixes: [{ id: 'A', text: 'Give authority to overrule', ai_drafted: false, entry_ids: ['e2'], cost: { text: 'slower decisions.', entry_ids: ['e2'] } }], ...over,
});
const part = (id: string, over: Partial<DraftPart> = {}): DraftPart => ({ id, title: id, text: `text ${id}`, after: '\n', state: 'done', entry_ids: [], ...over });
const draft = (parts: DraftPart[], agenda = parts.map(p => p.id)): DraftTest => ({ parts, agenda });
const camp = (id: string) => id[0].toUpperCase() + id.slice(1);

describe('problemsViewOf', () => {
  it('lists finished parts in agenda order, numbered within their part, with set-aside ones apart', () => {
    const d = draft([
      part('P1', { problems: [problem('a')] }),
      part('P2', { problems: [problem('b', { answer: { kind: 'not_a_problem' } }), problem('c')] }),
    ], ['P2', 'P1']);
    const v = problemsViewOf(d);
    expect(v.open.map(e => [e.partNumber, e.problem.id, e.number, e.of])).toEqual([[2, 'c', 2, 2], [1, 'a', 1, 1]]);
    expect(v.setAside.map(e => e.problem.id)).toEqual(['b']);
  });
  it('shows no problems of a part that is still running', () => {
    const v = problemsViewOf(draft([part('P1', { state: 'running', problems: [problem('a')] })]));
    expect(v.open).toEqual([]);
    expect(v.running).toEqual([1]);
  });
  it('counts everything untested in the summary', () => {
    const d = draft([
      part('P1', { problems: [problem('a')] }), part('P2', { state: 'running' }), part('P3', { state: 'not_started' }),
      part('P4', { state: 'stopped' }), part('P5', { state: 'not_started' }), part('P6', { debated_text: 'older' }),
    ], ['P1', 'P2', 'P3', 'P4', 'P6']);
    expect(problemsViewOf(d).summary).toBe('So far: 1 problem in 1 part. 1 part running, 1 part not started, 1 part stopped before the end, 1 part taken off the agenda and not debated, 1 part changed since debated. AI debate; not advice.');
  });
});

describe('ProblemsToFix', () => {
  const setup = (d: DraftTest) => {
    const onAnswer = vi.fn();
    render(<ProblemsToFix draft={d} campLabel={camp} actions={{ onAnswer }} />);
    return onAnswer;
  };
  it('adds a fix only after it is chosen and the sentence edited', () => {
    const onAnswer = setup(draft([part('P1', { problems: [problem('a')] })]));
    const add = screen.getByRole('button', { name: 'Add to my draft' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /Give authority/ }));
    expect(add.disabled).toBe(true); // the sentence is still the author's original
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A caseworker with authority reviews every refusal.' } });
    fireEvent.click(add);
    expect(onAnswer).toHaveBeenCalledWith('P1', 'a', { kind: 'changed', fix_id: 'A', text: 'A caseworker with authority reviews every refusal.' });
    expect(screen.getByText(/No debater objected; that is not a test of it\./)).toBeTruthy();
  });
  it('fills the box with the rewritten sentence of the chosen fix, and with the original for your own', () => {
    setup(draft([part('P1', { problems: [problem('a', { fixes: [{ id: 'A', text: 'Fix', revised: 'Rewritten sentence.', ai_drafted: false, entry_ids: ['e2'] }] })] })]));
    const box = () => (screen.getByRole('textbox') as HTMLTextAreaElement).value;
    fireEvent.click(screen.getByRole('radio', { name: /Fix/ }));
    expect(box()).toBe('Rewritten sentence.');
    expect((screen.getByRole('button', { name: 'Add to my draft' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'Write my own' }));
    expect(box()).toBe('A caseworker reviews every refusal.');
  });
  it('says when the sentence could not be saved', () => {
    const onAnswer = setup(draft([part('P1', { problems: [problem('a')] })]));
    onAnswer.mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Not a problem' }));
    expect(screen.getByRole('alert').textContent).toBe('Not saved: that sentence is no longer in your draft.');
  });
  it('starts a fixed part on the reply, marks an AI draft, and saves it', () => {
    const onAnswer = setup(draft([part('P1', { fixed: true, problems: [problem('a', { reply_draft: { text: 'Review is one safeguard.', does_not_answer: 'No set time.', entry_ids: ['e1'] } })] })]));
    expect(screen.getByText('AI draft · edit before use')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save this reply' }));
    expect(onAnswer).toHaveBeenCalledWith('P1', 'a', { kind: 'kept', reply: 'Review is one safeguard.' });
  });
  it('says a saved reply is prepared, never fixed, and can undo it', () => {
    const onAnswer = setup(draft([part('P1', { problems: [problem('a', { answer: { kind: 'kept', reply: 'My reply.' } })] })]));
    expect(screen.getByText('Reply prepared')).toBeTruthy();
    expect(screen.queryByText(/fixed/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onAnswer).toHaveBeenCalledWith('P1', 'a', undefined);
  });
  it('opens one card at a time, and sets aside and brings back', () => {
    const onAnswer = setup(draft([part('P1', { problems: [problem('a'), problem('b'), problem('c', { answer: { kind: 'not_a_problem' } })] })]));
    expect(screen.getAllByRole('button', { name: 'Add to my draft' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Open: Title b' }));
    fireEvent.click(within(screen.getByRole('article', { name: 'Title b' })).getByRole('button', { name: 'Not a problem' }));
    expect(onAnswer).toHaveBeenCalledWith('P1', 'b', { kind: 'not_a_problem' });
    fireEvent.click(screen.getByRole('button', { name: 'Bring back: Title c' }));
    expect(onAnswer).toHaveBeenCalledWith('P1', 'c', undefined);
  });
});

describe('table view (t/3798)', () => {
  const d = (): DraftTest => ({
    ...draft([
      part('P1', { problems: [problem('a'), problem('b', { kind: { text: 'Legal' } })] }),
      part('P2', { state: 'not_started' }), part('P3', { state: 'not_started' }), part('P4', { state: 'running' }),
    ]),
    not_represented: ['caseworkers', 'the vendor'],
  });
  it('leads with who is not represented and what was not debated', () => {
    expect(untestedLinesOf(d())).toEqual({ notRepresented: 'caseworkers, the vendor.', notDebated: 'parts 2 and 3 (not started), part 4 (running).' });
  });
  it('gathers rows by kind, unlabelled last', () => {
    expect(groupedRows(problemsViewOf(d()).open, 'kind').map(e => e.problem.id)).toEqual(['b', 'a']);
  });
  it('leaves out a column nothing has filled, and saves priority, owner and an edited reading', () => {
    const onFields = vi.fn();
    render(<ProblemsToFix draft={d()} campLabel={camp} actions={{ onAnswer: () => {} }} onFields={onFields} />);
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.queryByText(/Who might raise it/)).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Priority: Title a' }), { target: { value: 'High' } });
    expect(onFields).toHaveBeenLastCalledWith('P1', 'a', { priority: 'High' });
    fireEvent.click(screen.getByRole('button', { name: 'Kind: Legal. Change' }));
    const input = screen.getByRole('textbox', { name: 'Kind' });
    fireEvent.change(input, { target: { value: 'Practical' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onFields).toHaveBeenLastCalledWith('P1', 'b', { kind: { text: 'Practical', edited: true } });
  });
  it('a problem title goes to its card', () => {
    render(<ProblemsToFix draft={d()} campLabel={camp} actions={{ onAnswer: () => {} }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    fireEvent.click(screen.getByRole('button', { name: 'Title b' }));
    expect(within(screen.getByRole('article', { name: 'Title b' })).getByText('Your text')).toBeTruthy();
  });
});

describe('drafting notes (D-333)', () => {
  const note = (by: string, quote: string, text: string) => ({ by, quote, note: text, kind: 'unclear' as const, entry_ids: ['e'] });
  const d = draft([part('P1', { problems: [problem('a', { from_wording: true })], notes: [note('safetyist', 'every refusal', 'Which refusals?'), note('skeptic', 'Every  refusal', 'which refusals?'), note('skeptic', 'every refusal', 'By when?')] })]);
  it('lists one entry per passage and each distinct note once', () => {
    expect(draftingNotesOf(d).map(e => [e.partNumber, e.by, e.notes])).toEqual([[1, ['safetyist', 'skeptic'], ['Which refusals?', 'By when?']]]);
  });
  it('is folded, and a problem found in the wording says so', () => {
    render(<ProblemsToFix draft={d} campLabel={camp} actions={{ onAnswer: () => {} }} />);
    expect(screen.getByText('Drafting notes (1)').closest('details')?.open).toBe(false);
    expect(screen.getByText(/Found in the wording/)).toBeTruthy();
  });
});
