// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { renderWithTopic } from '../../topic/testing';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';

const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' }];
const problem = (over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id: 'p1', title: 'Terms go unread', quote: 'You are responsible.', what: 'Terms go unread. Staff carry the risk.', raised_by: ['skeptic'], entry_ids: [], fixes: [], ...over });
const part = (problems: DraftProblem[], over: Partial<DraftPart> = {}): DraftPart =>
  ({ id: 'P1', title: 'Use it.', text: 'Use it. You are responsible.', debated_text: 'Use it. You are responsible.', after: '', state: 'done', entry_ids: [], problems, ...over });
const draftOf = (...problems: DraftProblem[]): DraftTest => ({ agenda: ['P1'], parts: [part(problems)] });

const spies = (): ResultsActions => ({ onAnswer: vi.fn(() => true), onAnswerPassage: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() });

function show(draft: DraftTest, actions = spies(), transcript: TranscriptEntry[] = [], start: ResultsView = { name: 'problem', at: 0 }) {
  function Screen() {
    const [view, setView] = useState(start);
    return <DraftResults title="My draft" draft={draft} transcript={transcript} camps={camps} view={view} onView={setView} asking={false} runNote={(_d, _ids, buttons) => buttons} actions={actions} />;
  }
  renderWithTopic(<Screen />);
  return actions;
}
const card = (name: string) => screen.getByRole('listitem', { name });

afterEach(cleanup);

describe('the critic cards (t/3996)', () => {
  const lost = { id: 'x', content: '', metadata: { draft: { part: 'P1', round: 1, camp: 'safetyist', failed: 'x' } } } as unknown as TranscriptEntry;

  it('tells apart raised, agreed when asked and asked but not a problem, in that order', () => {
    show(draftOf(problem({
      stand: { accelerationist: 'none', safetyist: 'condition' },
      why: { skeptic: { must_achieve: 'A named authority answers.' }, safetyist: { must_achieve: 'A person checks it.' } },
    })));
    expect(screen.getAllByRole('listitem').map(li => li.getAttribute('aria-label'))).toEqual(['Skeptic', 'Safetyist', 'Accelerationist']);
    expect(card('Skeptic').querySelector('.dr-mark')?.textContent).toBe('Raised it');
    expect(card('Safetyist').querySelector('.dr-mark')?.textContent).toBe('Agreed when asked');
    expect(card('Safetyist').textContent).toContain('Would accept it with a change');
    expect(card('Safetyist').textContent).toContain('A person checks it.');
    expect(card('Accelerationist').textContent).toBe('AccelerationistAskedNot a problem for it');
  });

  it('never reads a lost answer as not a problem', () => {
    show({ agenda: ['P1'], parts: [part([problem({ why: { safetyist: 'unread' } })], { entry_ids: ['x'] })] }, spies(), [lost]);
    expect([...card('Safetyist').querySelectorAll('.dr-unheard')].map(p => p.textContent)).toEqual([
      'Some of the Safetyist’s answers on this passage could not be used, so it is not known whether it raised this or agrees.',
    ]);
    expect(card('Safetyist').textContent).not.toMatch(/Not a problem|Asked|Raised it/);
    // A run from before critics were asked.
    expect(card('Accelerationist').textContent).toBe('AccelerationistThe Accelerationist did not raise this, and has not been asked about it.');
  });

  it('names each reason’s related idea with its id, a line of the critic’s values, or neither (t/3996#11)', () => {
    show(draftOf(problem({ why: { skeptic: {
      belief: { text: 'Terms go unread.', idea: 'skp-beliefs-999' },
      desire: { text: 'Named owners.', line: 'Somebody must answer for it.' },
      intention: { text: 'Would ask who.' },
      takes_for_granted: 'Staff can refuse.',
    } } })));
    const skeptic = within(card('Skeptic'));
    const idea = skeptic.getByRole('button', { name: 'Open node: skp-beliefs-999 (unknown node)' });
    expect(idea.textContent).toBe('skp-beliefs-999 (unknown node)');
    fireEvent.click(idea);
    expect(screen.getByRole('dialog')).toBeTruthy();
    const values = skeptic.getByRole('button', { name: 'From its values: Skeptic, Wants' });
    expect(values.getAttribute('aria-expanded')).toBe('false');
    expect(card('Skeptic').textContent).not.toContain('Somebody must answer for it.');
    fireEvent.click(values);
    expect(values.getAttribute('aria-expanded')).toBe('true');
    expect(values.textContent).toBe('Hide its values');
    expect(values.getAttribute('aria-label')).toBe('Hide its values: Skeptic, Wants');
    expect(skeptic.getByText('From the Skeptic’s own values: “Somebody must answer for it.”')).toBeTruthy();
    expect(skeptic.getByText('No idea or value was named for this reason.')).toBeTruthy();
    expect(idea.parentElement?.textContent).toBe('Related idea: skp-beliefs-999 (unknown node)');
    expect(card('Skeptic').textContent).not.toMatch(/rests on/i);
    expect(card('Skeptic').className).toContain('dr-of-skeptic');
    expect([...card('Skeptic').querySelectorAll('dt')].map(t => t.textContent)).toEqual(['Believes', 'Wants', 'Would do instead', 'Your draft assumes']);
  });
});

describe('the critics’ table (t/4044)', () => {
  const width = (px: number) => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(px);
  afterEach(() => { vi.restoreAllMocks(); });
  const two = draftOf(problem({
    stand: { accelerationist: 'none', safetyist: 'condition' },
    why: {
      skeptic: { must_achieve: 'A named authority answers.', belief: { text: 'Terms go unread.' }, desire: { text: 'Named owners.', line: 'Somebody must answer for it.' } },
      safetyist: { belief: { text: 'Checks are skipped.', line: 'Check before use.' } },
    },
  }));
  const table = () => screen.getByRole('table', { name: 'The critics’ reasons' });
  const cells = (name: string) => [...(within(table()).getByRole('rowheader', { name }).parentElement?.querySelectorAll('td') ?? [])];

  it('lines the same question up on one row for every critic', () => {
    width(1200);
    show(two);
    expect(screen.queryByRole('listitem', { name: 'Skeptic' })).toBeNull();
    expect(within(table()).getAllByRole('columnheader').map(th => th.querySelector('strong')?.textContent)).toEqual(['Skeptic', 'Safetyist', 'Accelerationist']);
    // A row nobody has anything for is left out.
    expect(within(table()).getAllByRole('rowheader').map(th => th.textContent)).toEqual(['What would satisfy it', 'Believes', 'Wants']);
    expect(cells('Believes').map(td => td.firstChild?.textContent)).toEqual(['Terms go unread.', 'Checks are skipped.']);
    expect(cells('Wants')[1]?.textContent).toBe('Not given');
  });

  it('gives a critic with no reasons one cell down all the rows', () => {
    width(1200);
    show(two);
    const last = cells('What would satisfy it')[2];
    expect(last?.getAttribute('rowspan')).toBe('3');
    expect(last?.textContent).toBe('Not a problem for it');
    // It spans down, so the rows under the first have only the other two.
    expect(cells('What would satisfy it')).toHaveLength(3);
    expect(cells('Believes')).toHaveLength(2);
  });

  it('opens a values line in its own cell only', () => {
    width(1200);
    show(two);
    expect(table().textContent).not.toMatch(/Somebody must answer|Check before use/);
    fireEvent.click(within(table()).getByRole('button', { name: 'From its values: Skeptic, Wants' }));
    expect(cells('Wants')[0]?.textContent).toContain('“Somebody must answer for it.”');
    expect(table().textContent).not.toContain('Check before use.');
  });

  // The text column is capped under the table's width, so the room has to be read from the area that scrolls.
  it('takes its room from the scrolling area, not the text column', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('debate-scroll-content') ? 1200 : 880;
    });
    renderWithTopic(<div className="debate-scroll-content"><DraftResults title="My draft" draft={two} transcript={[]} camps={camps} view={{ name: 'problem', at: 0 }} onView={vi.fn()} asking={false} runNote={(_d, _ids, buttons) => buttons} actions={spies()} /></div>);
    expect(table().parentElement?.style.width).toBe('1100px');
    expect(table().parentElement?.style.marginLeft).toBe('-110px');
  });

  it('keeps the cards when there is not room for a table', () => {
    width(899);
    show(two);
    expect(screen.queryByRole('table')).toBeNull();
    expect(card('Skeptic').textContent).toContain('Terms go unread.');
    expect(card('Skeptic').textContent).not.toContain('Somebody must answer for it.');
  });
});

describe('the problem page (t/3996)', () => {
  it('says what can go wrong without repeating the title', () => {
    show(draftOf(problem()));
    expect(screen.getByRole('heading', { name: 'What can go wrong' }).nextElementSibling?.textContent).toBe('Staff carry the risk.');
  });

  it('reopens a closed problem', () => {
    const actions = show(draftOf(problem({ answer: { kind: 'not_a_problem' } })));
    expect(screen.getByText('✓ Closed: set aside, not a problem')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(actions.onAnswer).toHaveBeenCalledWith('P1', 'p1', undefined);
  });

  it('goes to the next problem on keeping or setting aside, and stays when nothing could be saved', () => {
    const two = draftOf(problem(), problem({ id: 'p2', title: 'Second' }));
    const actions = show(two);
    fireEvent.click(screen.getByRole('button', { name: 'Keep my wording' }));
    expect(actions.onAnswer).toHaveBeenLastCalledWith('P1', 'p1', { kind: 'kept' });
    expect(screen.getByRole('heading', { level: 2, name: 'Second' })).toBeTruthy();
    cleanup();
    show(two, { ...spies(), onAnswer: vi.fn(() => false) });
    fireEvent.click(screen.getByRole('button', { name: 'Not a problem' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Terms go unread' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
  });

  it('takes a rewritten passage back by its own record, never by clearing the answer', () => {
    const draft: DraftTest = {
      agenda: ['P1'], parts: [part([problem({ answer: { kind: 'changed' } })], { text: 'Rewritten.' })],
      changes: [{ id: 'c1', part_id: 'P1', problem_id: 'p1', before: 'Use it. You are responsible.', after: 'Rewritten.', at: 'x' }],
    };
    const actions = show(draft);
    fireEvent.click(screen.getByRole('button', { name: 'Undo my change' }));
    expect(actions.onUndo).toHaveBeenCalledWith('c1');
    expect(actions.onAnswer).not.toHaveBeenCalled();
  });

  it('gives a wording note no critic cards and no suggested changes, after the problems', () => {
    const note = problem({ id: 'n1', title: 'Who is you', from_wording: true, raised_by: ['safetyist'] });
    show(draftOf(problem(), note), spies(), [], { name: 'overview' });
    fireEvent.click(screen.getByRole('button', { name: 'Open wording note 1' }));
    expect(screen.getByText('2 of 2 · Wording note 1 · Passage 1')).toBeTruthy();
    expect(screen.getByText('Found in the wording. Noted by Safetyist; the critics did not debate it and were not asked why.')).toBeTruthy();
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Ways to change it' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Previous problem' }));
    expect(screen.getByText('1 of 2 · Problem 1 · Passage 1')).toBeTruthy();
  });
});

describe('a hard-wrapped passage the author has rewritten (t/4002)', () => {
  it('leaves their new words unmarked, and marks what it said before', () => {
    const before = [
      'A library may lend seed packets to any resident who holds a',
      'card, and a librarian may ask for a name and one other way',
      'to reach the borrower before the loan is written down in the',
      'ledger that any resident may read.',
    ].join('\n');
    const after = before.replace('may ask for a name', 'shall not ask for a name');
    const raised = problem({ quote: 'may ask for a name', answer: { kind: 'changed', text: 'shall not ask for a name' } });
    show({ agenda: ['P1'], parts: [part([raised], { text: after, debated_text: before })] });
    const [now, then] = [...document.querySelectorAll('blockquote.dr-reflow')];
    expect(now.textContent).toContain('shall not ask for a name');
    expect(now.querySelector('mark')).toBeNull();
    expect([...now.querySelectorAll('ins')].map(i => i.textContent)).toEqual(['shall not']);
    expect(then.querySelector('mark')?.textContent).toBe('may ask for a name');
  });
});
