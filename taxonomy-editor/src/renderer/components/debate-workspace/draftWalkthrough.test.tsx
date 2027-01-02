// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019: where the first-time reader got lost: what is counted, what a saved change looks like, and where the
// buttons lead.

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { passageChange } from './draftChangeModel';
import { progressLine, startLine } from './draftListModel';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: {} }));

afterEach(cleanup);

const camps = [{ id: 'skeptic', label: 'Skeptic' }];
const problem = (id: string, over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: `Title ${id}`, quote: 'Seed may be lent.', what: '', raised_by: ['skeptic'], entry_ids: [], fixes: [], ...over });
const part = (problems: DraftProblem[], over: Partial<DraftPart> = {}): DraftPart =>
  ({ id: 'P1', title: 'Sec. 1. Lending', text: 'Seed may be lent.', debated_text: 'Seed may be lent.', after: '', state: 'done', entry_ids: [], problems, ...over });

const actions = (): ResultsActions => ({ onAnswer: vi.fn(() => true), onAnswerPassage: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() });

/** Answers are saved into the draft, as the store does. */
function Screen({ start, acts }: { start: DraftTest; acts: ResultsActions }) {
  const [draft, setDraft] = useState(start);
  const [view, setView] = useState<ResultsView>({ name: 'overview' });
  const onAnswer: ResultsActions['onAnswer'] = (partId, problemId, answer) => {
    setDraft(d => ({ ...d, parts: d.parts.map(p => (p.id === partId ? { ...p, problems: p.problems!.map(q => (q.id === problemId ? { ...q, answer } : q)) } : p)) }));
    return true;
  };
  return <DraftResults title="My draft" draft={draft} transcript={[]} camps={camps} view={view} onView={setView} asking={false} runNote={(_d, _i, buttons) => buttons} actions={{ ...acts, onAnswer }} />;
}

const show = (draft: DraftTest) => render(<Screen start={draft} acts={actions()} />);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('what is counted (t/4019, 1 and 2)', () => {
  const rows = (...kinds: (DraftProblem['answer'] | undefined)[]) => kinds.map((answer, i) => ({ part: part([]), problem: problem(`p${i}`, { answer }) }));

  it('says one count of what is decided, leaving out what there is none of', () => {
    expect(progressLine(rows(undefined, undefined))).toBe('0 of 2 decided.');
    expect(progressLine(rows({ kind: 'kept' }, undefined, undefined))).toBe('1 of 3 decided: 1 kept.');
  });

  it('names notes apart from problems in the line that says where to start', () => {
    expect(startLine([], 0, 1)).toBe('1 wording note can’t work as written. Start there.');
    expect(startLine([], 1, 1)).toBe('1 problem and 1 wording note can’t work as written. Start with those.');
  });

  it('gives a wording note a state and counts it in the heading and the line', () => {
    show({ agenda: ['P1'], parts: [part([problem('a'), problem('w', { from_wording: true, answer: { kind: 'kept' } })])] });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('1 problem and 1 wording note to look at');
    expect(screen.getByRole('status').textContent).toBe('1 of 2 decided: 1 kept.');
    const note = screen.getByText('Wording note 1. Title w').closest('li')!;
    expect(within(note).getByText('✓ Closed: you kept your wording')).toBeTruthy();
  });
});

describe('the green button (t/4019, 4)', () => {
  it('opens the first one not decided, and says so once something is', () => {
    show({ agenda: ['P1'], parts: [part([problem('a', { answer: { kind: 'kept' } }), problem('b')])] });
    click('Open the next one');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Title b');
  });

  it('leads to the last screen once everything is decided', () => {
    show({ agenda: ['P1'], parts: [part([problem('a', { answer: { kind: 'kept' } })])] });
    click('See what you decided');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Where your draft stands');
  });

  it('records the choice on the page it lands on, where it can be taken back', () => {
    show({ agenda: ['P1'], parts: [part([problem('a'), problem('b')])] });
    click('Open the first one');
    click('Keep my wording');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Title b');
    expect(screen.getByText('Problem 1: you kept your wording.')).toBeTruthy();
    expect(screen.getByText(/Both take you to the last screen\./)).toBeTruthy();
    click('Undo');
    expect(screen.queryByText(/Problem 1: you kept/)).toBeNull();
    click('Previous problem');
    expect(screen.getByText('Not decided')).toBeTruthy();
  });
});

describe('a saved change (t/4019, 3)', () => {
  const before = 'Seed may be lent.\nLoans last a season.';
  const after = 'Seed may be lent free.\nLoans last a season.';

  it('marks only the new words of the items that changed', () => {
    const { now, was } = passageChange(before, after);
    expect(now.filter(i => i.changed).map(i => i.segments)).toEqual([[{ text: 'Seed may be', added: false }, { text: 'lent free.', added: true }]]);
    expect(was.map(i => i.changed)).toEqual([true, false]);
  });

  it('says where words were only removed', () => {
    const { now } = passageChange(before, 'Seed may be lent.\nLoans last.');
    expect(now.map(i => [i.changed, i.removed])).toEqual([[false, false], [true, false]]);
    expect(passageChange(before, 'Seed may be lent.').now.map(i => [i.segments.length, i.removed])).toEqual([[1, false], [0, true]]);
  });

  it('shows what changed, and the whole passage on request', () => {
    const changed = problem('a', { answer: { kind: 'changed' } });
    show({ agenda: ['P1'], parts: [part([changed], { text: after, debated_text: before })] });
    click('Open problem 1');
    expect(screen.getByRole('heading', { name: 'Your change to Passage 1' })).toBeTruthy();
    const shown = () => document.querySelector('blockquote.dr-reflow')!.textContent;
    expect(shown()).toBe('Seed may be lent free.');
    click('Show the whole passage');
    expect(shown()).toContain('Loans last a season.');
  });
});

describe('how much was tested (t/4019, 8)', () => {
  it('says how many passages were read and left out', () => {
    show({ agenda: ['P1'], parts: [part([problem('a')]), part([], { id: 'P2', state: 'not_started', debated_text: undefined })] });
    expect(document.body.textContent).toContain('1 of 2 passages tested, 1 left out.');
    click('See them on your draft');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Your draft, with each problem marked');
  });
});
