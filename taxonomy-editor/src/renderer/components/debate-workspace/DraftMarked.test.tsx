// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4007 (Design t/3998, part 9): the problems marked on the author's draft, and the way there and back.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { DraftMarked } from './DraftMarked';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';

const camps = [{ id: 'skeptic', label: 'Skeptic' }, { id: 'safetyist', label: 'Safetyist' }];
const problem = (id: string, quote: string, over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: `Title ${id}`, quote, what: '', raised_by: ['skeptic'], entry_ids: [], fixes: [], ...over });
const part = (id: string, text: string, problems: DraftProblem[], over: Partial<DraftPart> = {}): DraftPart =>
  ({ id, title: id, text, debated_text: text, after: '', state: 'done', entry_ids: [], problems, ...over });
const none = (id: string, camp: string) => ({ id, content: '', metadata: { draft: { part: 'P2', round: 1, camp, reply: { position: 'none' } } } } as unknown as TranscriptEntry);

const text = 'A library may lend seed to card holders.\n\nA refusal is said at the desk.';
const draft: DraftTest = {
  agenda: ['P1', 'P2', 'P3'],
  parts: [
    part('P1', text, [
      problem('a', 'card holders'),
      problem('b', 'said at the desk', { raised_by: ['skeptic', 'safetyist'], answer: { kind: 'kept' } }),
      problem('c', 'at the desk'),
      problem('gone', 'words no longer here'),
      problem('w', 'may lend', { from_wording: true }),
    ]),
    part('P2', 'Records are kept.', [], { entry_ids: ['n1', 'n2'] }),
    part('P3', 'Fees are low.', [], { state: 'stopped' }),
  ],
};
const transcript = [none('n1', 'skeptic'), none('n2', 'safetyist')];

afterEach(cleanup);

const show = (onOpen = vi.fn()) => ({ onOpen, ...render(<DraftMarked draft={draft} transcript={transcript} camps={camps} onOpen={onOpen} onList={() => {}} onReadDebate={() => {}} />) });
const passage = (n: number) => within(screen.getByRole('region', { name: `Passage ${n}` }));

describe('DraftMarked', () => {
  it('shows every word of the draft, with each problem\u2019s card beside the paragraph its words are in', () => {
    const { container } = show();
    const rows = [...container.querySelector('.dm-passage')!.querySelectorAll('.dm-row')];
    expect(rows.map(r => [...r.querySelectorAll('.dm-text')][0].textContent!.replace(/(note )?\d+(, (note )?\d+)*/g, ''))).toEqual(text.split('\n\n'));
    // Two numbers on the same words read as two numbers, not one (t/4002).
    expect(container.textContent).toMatch(/\d, \d/);
    const titles = rows.map(r => [...r.querySelectorAll('.dm-card strong')].map(e => e.textContent));
    // The problem whose words are gone keeps its card, by the last paragraph.
    expect(titles[0]).toEqual([expect.stringContaining('Title a'), 'Wording note 1. Title w']);
    expect(titles[1].map(t => t!.replace(/^\d+\. /, '')).sort()).toEqual(['Title b', 'Title c', 'Title gone']);
  });

  it('says who raised each and where it stands, and opens it from the card or its words', () => {
    const { onOpen } = show();
    const card = passage(1).getByRole('button', { name: /^\d\. Title b/ });
    expect(card.textContent).toContain('Raised by Skeptic and Safetyist');
    expect(card.textContent).toContain('you kept your wording');
    expect(passage(1).getByRole('button', { name: /Wording note 1\. Title w/ }).textContent).toContain('Found in the wording');
    fireEvent.click(passage(1).getByRole('button', { name: /^Problem \d: Title a\. card holders$/ }));
    expect(onOpen).toHaveBeenCalledWith(1);
  });

  it('opens from the marked words with the keyboard too', () => {
    const { onOpen } = show();
    const words = passage(1).getByRole('button', { name: /^Problem \d: Title a\. card holders$/ });
    expect(words.tabIndex).toBe(0);
    for (const key of ['Enter', ' ', 'a']) fireEvent.keyDown(words, { key });
    expect(onOpen.mock.calls).toEqual([[1], [1]]);
  });

  it('makes both problems on the same words reachable', () => {
    const { onOpen } = show();
    for (const title of ['b', 'c']) fireEvent.click(passage(1).getByRole('button', { name: new RegExp(`^Problem \\d: Title ${title}$`) }));
    expect(new Set(onOpen.mock.calls.map(c => c[0])).size).toBe(2);
  });

  it('says of a passage with no problem only what is known', () => {
    show();
    expect(passage(2).getByText('No critic objected to this passage.')).toBeTruthy();
    expect(passage(3).getByText('The critics have not finished reading this passage.')).toBeTruthy();
    expect(passage(3).queryByText(/objected/)).toBeNull();
  });
});

describe('the way to the marked draft and back', () => {
  const actions: ResultsActions = { onAnswer: vi.fn(() => true), onAnswerPassage: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() };
  function Screen() {
    const [view, setView] = useState<ResultsView>({ name: 'overview' });
    const done: DraftTest = { agenda: ['P1'], parts: [draft.parts[0]] };
    return <DraftResults title="My draft" draft={done} transcript={[]} camps={camps} view={view} onView={setView} asking={false} runNote={(_d, _i, buttons) => buttons} actions={actions} />;
  }

  it('is one click from the list, and one click back', () => {
    render(<Screen />);
    fireEvent.click(screen.getByRole('button', { name: 'Show them on my draft instead' }));
    expect(screen.getByRole('heading', { name: 'Your draft, with each problem marked' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show them as a list instead' }));
    expect(screen.getByRole('button', { name: 'Show them on my draft instead' })).toBeTruthy();
  });
});

describe('the marked draft\u2019s way to the debate (t/4002#7)', () => {
  it('counts the problems and opens how the critics got there', () => {
    const onReadDebate = vi.fn();
    render(<DraftMarked draft={draft} transcript={transcript} camps={camps} onOpen={() => {}} onList={() => {}} onReadDebate={onReadDebate} />);
    expect(screen.getByText(/^\d+ problems? and \d+ wording notes?\. Marked words are the ones objected to; the problem is beside them\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'How the critics got there' }));
    expect(onReadDebate).toHaveBeenCalled();
  });
});

describe('a passage that was not in the test (t/4013)', () => {
  it('is not folded away when it has a problem', () => {
    const partly: DraftTest = { agenda: ['P1'], parts: [draft.parts[0], part('P2', 'A fee may be asked.', [problem('fee', 'A fee')], { state: 'not_started', entry_ids: ['n1'] })] };
    render(<DraftMarked draft={partly} transcript={[]} camps={camps} onReadDebate={() => {}} onOpen={() => {}} onList={() => {}} />);
    expect(screen.queryByRole('button', { name: /^Show (it|them)$/ })).toBeNull();
    expect(screen.getByText(/Title fee/)).toBeTruthy();
  });

  it('is said to be left out, not unfinished, and folded until asked for', () => {
    const left = (id: string, words: string) => part(id, words, [], { state: 'not_started', debated_text: undefined, problems: undefined });
    const partly: DraftTest = { agenda: ['P1', 'P3'], parts: [draft.parts[0], left('P2', 'A fee may be asked.'), part('P3', 'Fees are low.', []), left('P4', 'Seeds are free.'), left('P5', 'Loans end in May.')] };
    render(<DraftMarked draft={partly} transcript={[]} camps={camps} onReadDebate={() => {}} onOpen={() => {}} onList={() => {}} />);
    expect(screen.getByText('Not tested: Passage 2, was left out.')).toBeTruthy();
    expect(screen.getByText('Not tested: 2 passages left out, Passage 4 to Passage 5.')).toBeTruthy();
    expect(screen.queryByText('A fee may be asked.')).toBeNull();
    const show = screen.getByRole('button', { name: 'Show them' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(show);
    expect(screen.getByRole('button', { name: 'Hide them' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Loans end in May.')).toBeTruthy();
    expect(screen.queryByText('A fee may be asked.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show it' }));
    expect(screen.getByText('A fee may be asked.')).toBeTruthy();
    expect(screen.queryByText('The critics have not finished reading this passage.')).toBeNull();
  });
});
