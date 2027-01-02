// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftAnswer, DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { DraftProblemList, type DraftProblemListProps } from './DraftProblemList';
import { earlierWording, excerptOf, paragraphOf, passageName } from './draftListModel';

const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' }];
const problem = (id: string, raised_by: string[], over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: `Title ${id}`, quote: 'You are responsible.', what: 'x', raised_by, entry_ids: [], fixes: [], ...over });
const part = (problems: DraftProblem[], over: Partial<DraftPart> = {}): DraftPart =>
  ({ id: 'P1', title: 'Use it.', text: 'Use it. You are responsible.', debated_text: 'Use it. You are responsible.', after: '', state: 'done', entry_ids: [], problems, ...over });
const draftOf = (...parts: DraftPart[]): DraftTest => ({ agenda: parts.map(p => p.id), parts });
const answered = (id: string, kind: DraftAnswer['kind'] | undefined, over: Partial<DraftProblem> = {}) => problem(id, ['skeptic'], { ...(kind ? { answer: { kind } } : {}), ...over });

function show(draft: DraftTest, transcript: TranscriptEntry[] = [], over: Partial<DraftProblemListProps> = {}) {
  const onOpen = vi.fn();
  const view = render(<DraftProblemList draft={draft} transcript={transcript} camps={camps} notPeople="AI critics."
    onOpen={onOpen} onRetest={vi.fn()} onChanged={vi.fn()} onFinish={vi.fn()} onShowDraft={vi.fn()} onReadDebate={vi.fn()} onShowTable={vi.fn()} onClose={vi.fn()} {...over} />);
  return { ...view, onOpen };
}
const row = (number: number) => screen.getByRole('button', { name: `Open problem ${number}` }).closest('li')!;

afterEach(cleanup);

describe('the one list of problems (t/4005)', () => {
  const groups = draftOf(
    part([problem('a', ['skeptic']), problem('b', ['accelerationist', 'safetyist', 'skeptic']), problem('note', ['safetyist'], { from_wording: true })]),
    part([problem('c', ['accelerationist', 'skeptic']), problem('d', ['safetyist'])], { id: 'P2', title: 'Sec. 2 Appeals', text: 'Sec. 2 Appeals\nYou are responsible.', debated_text: 'Sec. 2 Appeals\nYou are responsible.' }),
  );

  it('groups by how many raised each and numbers in list order, wording notes apart', () => {
    const { onOpen } = show(groups);
    expect(screen.getByRole('heading', { level: 2, name: '4 problems and 1 wording note to look at' })).toBeTruthy();
    expect(screen.getByText('2 of them were raised by more than one critic. Start with those.')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent)).toEqual(['Raised by all three (1)', 'Raised by two (1)', 'Raised by one (2)', 'Found in the wording (1)']);
    expect([...document.querySelectorAll('.dr-list strong')].map(s => s.textContent)).toEqual(['1. Title b', '2. Title c', '3. Title a', '4. Title d', 'Wording note 1. Title note']);
    expect(screen.getByRole('status').textContent).toBe('0 of 5 decided.');
    expect(row(1).textContent).toContain('Raised by all three critics.');
    expect(row(1).textContent).toContain('Passage 1');
    expect(row(2).textContent).toContain('Sec. 2 Appeals');
    expect(row(1).querySelector('mark')?.textContent).toBe('You are responsible.');
    expect(screen.getByText('Noted by Safetyist')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open the first one' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 3' }));
    expect(onOpen.mock.calls).toEqual([[0], [2]]);
  });

  const states = draftOf(
    part([answered('open', undefined), answered('kept', 'kept'), answered('aside', 'not_a_problem'), answered('retested', 'changed'), problem('note', ['skeptic'], { from_wording: true, answer: { kind: 'kept' } })]),
    part([answered('untested', 'changed')], { id: 'P2', text: 'New words.' }),
  );
  const WORDS = ['Not decided', 'Closed: you kept your wording', 'Closed: set aside, not a problem', 'Changed and retested', 'Changed, not tested yet'];

  it('says each of the five states and counts them without the wording notes', () => {
    show(states);
    WORDS.forEach((words, i) => expect(within(row(i + 1)).getByText(words)).toBeTruthy());
    expect(screen.getByRole('status').textContent).toBe('5 of 6 decided: 2 changed, 2 kept, 1 set aside. 1 change not tested yet.');
    expect([1, 2, 3, 4, 5].map(n => row(n).className)).toEqual(['dr-s-open', 'dr-s-kept dr-closed', 'dr-s-aside dr-closed', 'dr-s-retested', 'dr-s-untested']);
    // t/4033: the state leads each row, with a symbol that is not read aloud; a closed row is one line.
    [1, 2, 3, 4, 5].forEach(n => expect(row(n).querySelector('div')?.firstElementChild?.className).toBe('dr-row-state'));
    expect([1, 2, 3, 4, 5].map(n => row(n).querySelector('[aria-hidden]')?.textContent?.trim())).toEqual(['●', '✓', '✓', '✓', '✎']);
    expect([2, 3].map(n => row(n).querySelector('.dr-excerpt, b'))).toEqual([null, null]);
    // A closed wording note is one line too.
    const note = screen.getByRole('button', { name: 'Open wording note 1' }).closest('li')!;
    expect([...note.querySelector('div')!.children].map(c => c.tagName)).toEqual(['SPAN', 'STRONG']);
  });

  it('says the same after the test is saved and loaded again', () => {
    const first = show(states).container.innerHTML;
    cleanup();
    expect(show(JSON.parse(JSON.stringify(states)) as DraftTest).container.innerHTML).toBe(first);
  });

  it('follows the saved answer when a problem is reopened or its passage is tested again', () => {
    show(draftOf(part([answered('a', 'changed')], { text: 'New words.' })));
    expect(within(row(1)).getByText('Changed, not tested yet')).toBeTruthy();
    cleanup();
    show(draftOf(part([answered('a', 'changed')], { text: 'New words.', debated_text: 'New words.' })));
    expect(within(row(1)).getByText('Changed and retested')).toBeTruthy();
    // The old words are not shown as if they were still there.
    expect(row(1).querySelector('.dr-excerpt')?.textContent).toBe('You changed these words. Open it to see the new ones.');
    cleanup();
    show(draftOf(part([answered('a', undefined)])));
    expect(within(row(1)).getByText('Not decided')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('0 of 1 decided.');
  });

  it('counts as left out only what the author left out, and says what is not finished', () => {
    const rest = { state: 'not_started' as const, problems: [] };
    const draft: DraftTest = { agenda: ['P1', 'P2'], parts: [part([problem('a', ['skeptic'])]), part([], { id: 'P2', ...rest }), part([], { id: 'P3', ...rest })] };
    show(draft);
    expect(document.body.textContent).toContain('1 of 3 passages tested, 1 left out, 1 not finished.');
    cleanup();
    show({ ...draft, agenda: ['P1', 'P2', 'P3'] });
    expect(document.body.textContent).toContain('1 of 3 passages tested, 2 not finished.');
    expect(document.body.textContent).not.toContain('left out');
  });

  it('does not show the old quote on a changed row when new words were only added beside it', () => {
    // The passage still holds the quoted words, which is what an insertion leaves.
    show(draftOf(part([answered('a', 'changed')])));
    expect(row(1).querySelector('.dr-excerpt')?.textContent).toBe('You changed these words. Open it to see the new ones.');
    expect(row(1).querySelector('mark')).toBeNull();
  });

  it('says who agreed when asked and how many answers were lost, and only who raised it on an older list', () => {
    show(draftOf(part([problem('a', ['skeptic'], { stand: { accelerationist: 'condition' }, why: { safetyist: 'unread' } }), problem('b', ['skeptic'])])));
    expect(row(1).textContent).toContain('Raised by Skeptic, and Accelerationist agreed. One answer lost.');
    expect(row(2).textContent).not.toContain('agreed');
    expect(row(2).textContent).not.toContain('Agreed');
  });

  it('names the passages every critic read and none objected to', () => {
    const clear = camps.map(c => ({ id: c.id, content: '', metadata: { draft: { part: 'P1', round: 1, camp: c.id, reply: { position: 'none' } } } } as unknown as TranscriptEntry));
    const quiet = part([], { entry_ids: camps.map(c => c.id) });
    const other = part([problem('a', ['skeptic'])], { id: 'P2' });
    show(draftOf(quiet, other), clear);
    expect(screen.getByText(/not how serious it is\. Passage 1 had no objections\./)).toBeTruthy();
    cleanup();
    show(draftOf(quiet, other), clear.slice(0, 2));
    expect(screen.queryByText(/had no objections/)).toBeNull();
    cleanup();
    show(draftOf({ ...quiet, text: 'New words.' }, other), clear);
    expect(screen.queryByText(/had no objections/)).toBeNull();
  });

  it('keeps the quote in the words around it, cut at a word', () => {
    const long = `${'before '.repeat(30)}You are responsible. ${'after '.repeat(30)}`;
    const { before, quote, after } = excerptOf(long, 'You are responsible.');
    expect([before.startsWith('… before'), quote, after.endsWith('after …'), before.length < 100, after.length < 100]).toEqual([true, 'You are responsible.', true, true, true]);
  });

  it('uses the draft’s own label only where the passage opens with one', () => {
    const named = part([], { title: 'Section 4 Appeals', text: 'Section 4 Appeals\nText.' });
    const plain = part([], { id: 'P2', title: 'Inspectors may enter', text: 'Inspectors may enter.' });
    const draft = draftOf(named, plain);
    expect([passageName(draft, named), passageName(draft, plain)]).toEqual(['Section 4 Appeals', 'Passage 2']);
  });

  it('names a changed passage and one with a lost answer as its rows do', () => {
    const text = 'Sec. 2 Appeals\nYou are responsible.';
    const lost = { id: 'lost', content: '', metadata: { draft: { part: 'P2', round: 1, camp: 'skeptic', failed: 'x' } } } as unknown as TranscriptEntry;
    show(draftOf(part([]), part([problem('c', ['safetyist'])], { id: 'P2', title: 'Sec. 2 Appeals', text: text + ' Now.', debated_text: text, entry_ids: ['lost'] })), [lost]);
    expect(screen.getByText(/^Sec\. 2 Appeals has changed since the critics read it\./)).toBeTruthy();
    expect(screen.getByText(/^Sec\. 2 Appeals: some answers could not be used/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test it: Sec. 2 Appeals' })).toBeTruthy();
  });
});

describe('what Design ruled on the list and the passage words (t/4002#7)', () => {
  it('opens a problem from anywhere on its row, once', () => {
    const { onOpen } = show(draftOf(part([problem('a', ['skeptic'])])));
    fireEvent.click(row(1));
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 1' }));
    expect(onOpen.mock.calls).toEqual([[0], [0]]);
  });

  it('only links from the changed-passage line, and sends nothing from the list', () => {
    const onChanged = vi.fn();
    show(draftOf(part([problem('a', ['skeptic'])], { text: 'Rewritten.' })), [], { onChanged });
    fireEvent.click(screen.getByRole('button', { name: 'Test it: Your draft' }));
    expect(onChanged).toHaveBeenCalledWith('P1');
    expect(screen.queryByRole('button', { name: /^Test (this|my|\d)/ })).toBeNull();
  });

  it('cuts the marked words\u2019 paragraph at blank lines only', () => {
    const text = 'One.\n\nFirst line.\nYou are responsible. Kept.\n\nLast.';
    expect(paragraphOf(text, 'You are responsible.')).toEqual({ before: 'First line.\n', quote: 'You are responsible.', after: ' Kept.' });
    expect(paragraphOf(text, 'not there')).toEqual({ before: text, quote: '', after: '' });
  });

  it('shows the wording before the author\u2019s change, and nothing when the words are as read', () => {
    const changed = problem('a', ['skeptic'], { answer: { kind: 'changed' } });
    const now = part([changed], { text: 'Mine.', debated_text: 'Mine.' });
    const draft: DraftTest = { ...draftOf(now), changes: [{ id: 'c1', part_id: 'P1', problem_id: 'a', before: 'Older.', after: 'Mine.' }] as unknown as DraftTest['changes'] };
    expect(earlierWording(draft, now, changed)).toEqual({ text: 'Older.', label: 'It said before:' });
    expect(earlierWording(draftOf(part([changed])), part([changed]), changed)).toBeUndefined();
  });
});
