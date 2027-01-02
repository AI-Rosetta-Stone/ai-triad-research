// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest, DraftWhy } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import type { CallCounts } from './callCounts';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';
import { DraftRunNote } from './DraftRunNote';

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

const spies = (): ResultsActions => ({ onAnswer: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() });

const noteFor = (company: string | null, calls: CallCounts) => (_d: DraftTest, _ids: readonly string[], buttons: ReactNode, lead?: string) => (
  <DraftRunNote recipients={{ run: company, check: 'Google Gemini' }} warnings={['Google may read it.']} calls={calls} lead={lead}>{buttons}</DraftRunNote>
);
const readBefore = (button: HTMLElement) => !!(screen.getByText('Google may read it.').compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING);

function show(draft: DraftTest, start: ResultsView = { name: 'problem', at: 0 }, actions = spies()) {
  function Screen() {
    const [view, setView] = useState(start);
    return <DraftResults title="My draft" draft={draft} transcript={transcript} camps={camps} view={view} onView={setView} asking={false} runNote={noteFor('Anthropic', { fewest: 3, most: 14, ceiling: 28 })}
       actions={actions} />;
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
    expect(screen.getByText(/Uses your Anthropic key, and your Google Gemini key to double-check what the readers find\. Usually 3 to 14 AI calls, never more than 28\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save and test this section' }));
    expect(actions.onAnswer).toHaveBeenCalledWith('P1', 'p1', { kind: 'changed', text: 'The City is responsible.' });
    expect(actions.onTest).toHaveBeenCalledWith('P1');
  });

  it('with a ready-made sentence, shows what the change is before the words the button puts in (t/3975)', () => {
    show(draftOf(problem({ fixes: [{ id: 'f0', text: 'Only described.', ai_drafted: true, entry_ids: [] }, { id: 'f1', text: 'Name who is responsible.', revised: 'The City is responsible.', ai_drafted: true, entry_ids: ['t2'] }] })));
    const box = screen.getByText('With it, your words could read:').parentElement!;
    expect([...box.children].map(c => c.textContent)).toEqual(['One possible change, written by AI for the Skeptic', 'Name who is responsible.', 'With it, your words could read:', 'The City is responsible.', 'Use this change']);
  });

  it('shows a change that has no ready-made sentence as a description, with no button to put it in (t/3975)', () => {
    show(draftOf(problem({ fixes: [{ id: 'f1', text: 'Require the review to finish 30 days before first use', ai_drafted: true, entry_ids: ['t2'] }] })));
    const described = screen.getByText('Require the review to finish 30 days before first use');
    expect(described.tagName).toBe('P');
    expect(screen.getByText('This describes a change. The wording is yours to write.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use this change' })).toBeNull();
  });

  it('shows the whole section with the quoted words marked, and closes it again (t/3986)', () => {
    show(draftOf(problem()));
    const link = screen.getByRole('button', { name: 'Show the whole section' });
    expect(link.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(link);
    expect(screen.getByText('Your draft, where it says this')).toBeTruthy();
    expect(screen.queryByText('Your draft says')).toBeNull(); // the label replaces it
    const mark = document.querySelector('mark')!;
    expect(mark.textContent).toBe('You are responsible.');
    expect(mark.parentElement!.textContent).toBe('Use it. You are responsible.');
    fireEvent.click(screen.getByRole('button', { name: 'Hide the section' }));
    expect(document.querySelector('mark')).toBeNull();
    expect(screen.getByText('“You are responsible.”')).toBeTruthy();
    expect(document.querySelector('.draft-words')?.textContent).toBe('“You are responsible.”'); // t/3992: the draft's own words
  });

  it('shows the section without a mark when the quote is not in it, as the readers read it once changed (t/3986)', () => {
    const changed = problem({ quote: 'Not in the section.', answer: { kind: 'changed', text: 'Mine.' } });
    show({ agenda: ['P1', 'P2'], parts: [part([changed], { text: 'Mine.' }), part([], { id: 'P2' })] });
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole section' }));
    expect(screen.getByText('Section 1 as the readers read it')).toBeTruthy();
    expect(screen.getByText('Use it. You are responsible.')).toBeTruthy();
    expect(document.querySelector('mark')).toBeNull();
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

describe('a section tested again (t/3964, r4 and r6)', () => {
  const before = { text: 'Use it. You are responsible.', problems: [problem()], result: { positions: { accelerationist: 'condition' as const, skeptic: 'objection' as const, safetyist: 'none' as const }, entry_ids: [] } };
  const now = (positions: Record<string, string>, problems: DraftProblem[], over: Partial<DraftPart> = {}) => {
    const entries = Object.entries(positions).map(([camp, position]) => turn(`n-${camp}`, camp, position));
    const draft: DraftTest = { agenda: ['P1'], parts: [part(problems, { text: 'New.', debated_text: 'New.', entry_ids: entries.map(e => e.id), earlier: [before], ...over })], changes: [{ id: 'c1', part_id: 'P1', before: before.text, after: 'New.', at: 'x' }] };
    const actions = spies();
    render(<DraftResults title="My draft" draft={draft} transcript={entries} camps={camps} view={{ name: 'retest', partId: 'P1' }} onView={vi.fn()} asking={false} runNote={noteFor(null, { fewest: 3, most: 14, ceiling: 28 })}
       actions={actions} />);
    return actions;
  };

  it('says what each reader answers now, and never that a problem is solved', () => {
    const actions = now({ accelerationist: 'none', skeptic: 'none', safetyist: 'none' }, []);
    expect(screen.getByRole('heading', { name: 'No reader objects to this section now' })).toBeTruthy();
    expect(screen.getAllByText('It had asked that any change meet this:')).toHaveLength(2);
    expect(screen.getByText('Safetyist').parentElement?.textContent).toContain('No objection, as before');
    expect(document.body.textContent).not.toMatch(/solved|resolved|new problem/i);
    fireEvent.click(screen.getByRole('button', { name: 'Undo my change' }));
    expect(actions.onUndo).toHaveBeenCalledWith('c1');
  });

  it('never reads a reader that gave no answer as having no objection', () => {
    now({ accelerationist: 'none', safetyist: 'none' }, []);
    expect(screen.getByRole('heading', { name: 'Not every reader answered' })).toBeTruthy();
    expect(screen.getByText('Skeptic').parentElement?.textContent).toContain('Gave no usable answer');
  });

  it('counts the readers in words, and says when it is all of them (t/3964#31)', () => {
    now({ accelerationist: 'condition', skeptic: 'objection', safetyist: 'objection' }, []);
    expect(screen.getByRole('heading', { name: 'All three readers ask for a change' })).toBeTruthy();
    cleanup();
    now({ accelerationist: 'none', skeptic: 'objection', safetyist: 'objection' }, []);
    expect(screen.getByRole('heading', { name: 'Two readers ask for a change' })).toBeTruthy();
  });

  it('opens the answer for the problem whose button was pressed, not the first on the section', () => {
    const listed = [problem({ raised_by: ['skeptic'] }), problem({ id: 'p2', title: 'Second now', quote: 'Use it.', raised_by: ['accelerationist'] })];
    const draft: DraftTest = { agenda: ['P1'], parts: [part(listed, { text: 'New.', debated_text: 'New.', checked_by: { model: 'm', same_family: false }, earlier: [before] })] };
    function Screen() {
      const [view, setView] = useState<ResultsView>({ name: 'retest', partId: 'P1' });
      return <DraftResults title="My draft" draft={draft} transcript={transcript} camps={camps} view={view} onView={setView} asking={false} runNote={noteFor(null, { fewest: 3, most: 14, ceiling: 28 })} actions={spies()} />;
    }
    render(<Screen />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Write my own answer' })[1]);
    expect(screen.getByText(/^The problem: Second now\./)).toBeTruthy();
  });

  it('shows the full reasons of a reader that still asks for a change', () => {
    now({ accelerationist: 'none', skeptic: 'objection', safetyist: 'none' }, [problem({ raised_by: ['skeptic'], from_wording: undefined })], { checked_by: { model: 'm', same_family: false } });
    expect(screen.getByRole('heading', { name: 'One reader asks for a change' })).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('A named authority answers.')).toBeTruthy();
  });
});

describe('a test not finished, and a draft nobody objected to (t/3964, s05, s06 and s14)', () => {
  const open = (draft: DraftTest, entries: TranscriptEntry[] = transcript) => {
    const actions = spies();
    render(<DraftResults title="My draft" draft={draft} transcript={entries} camps={camps} view={{ name: 'overview' }} onView={vi.fn()} asking={false} runNote={noteFor('Google', { fewest: 6, most: 22, ceiling: 44 })} actions={actions} />);
    return actions;
  };
  const clear = camps.map(c => turn(`t-${c.id}`, c.id, 'none'));
  const quiet = (over: Partial<DraftPart> = {}): DraftTest => ({ agenda: ['P1'], parts: [part([], { entry_ids: clear.map(e => e.id), ...over })] });

  it('says what is unread and tests only the rest', () => {
    const rest: DraftPart = { id: 'P2', title: 'Inspectors', text: 'They may.', after: '', state: 'not_started', entry_ids: [] };
    const actions = open({ agenda: ['P1', 'P2'], parts: [part([problem()]), rest] });
    expect(screen.getByRole('heading', { name: '1 problem so far, with 1 section still unread' })).toBeTruthy();
    expect(screen.getByText('Not read')).toBeTruthy();
    expect(screen.queryByText(/No reader objected|None of the/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test the other section' }));
    expect(actions.onTestRest).toHaveBeenCalled();
  });

  it('lists every problem under its section, numbered as the problem screen numbers them (t/3982)', () => {
    const mine = (section: string, count: number) => Array.from({ length: count }, (_, i) => problem({ id: `${section}-${i}`, title: `${section} problem ${i + 1}` }));
    const three: DraftPart = { id: 'P3', title: 'Penalties', text: 'They pay.', after: '', state: 'not_started', entry_ids: [] };
    const draft: DraftTest = { agenda: ['P1', 'P2', 'P3'], parts: [part(mine('First', 2)), part(mine('Second', 5), { id: 'P2', title: 'Inspectors' }), three] };
    function Screen() {
      const [view, setView] = useState<ResultsView>({ name: 'overview' });
      return <DraftResults title="My draft" draft={draft} transcript={transcript} camps={camps} view={view} onView={setView} asking={false} runNote={noteFor(null, { fewest: 3, most: 14, ceiling: 28 })} actions={spies()} />;
    }
    render(<Screen />);
    expect(screen.getAllByRole('button', { name: /^Open problem / })).toHaveLength(7);
    expect(screen.getByText('5. Second problem 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Open section/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 5' }));
    expect(screen.getByRole('heading', { name: 'Second problem 3' })).toBeTruthy();
    const top = screen.getByText(/Problem 5 of 7/).parentElement!;
    fireEvent.click(within(top).getByRole('button', { name: 'Next problem' }));
    expect(screen.getByRole('heading', { name: 'Second problem 4' })).toBeTruthy();
    fireEvent.click(within(screen.getByText(/Problem 6 of 7/).parentElement!).getByRole('button', { name: 'Previous problem' }));
    expect(screen.getByRole('heading', { name: 'Second problem 3' })).toBeTruthy();
  });

  const lost = (id: string, round: number, section = 'P1') => ({ id, content: '', metadata: { draft: { part: section, round, camp: 'safetyist', failed: 'x' } } } as unknown as TranscriptEntry);
  const stopped: DraftPart = { id: 'P2', title: 'Inspectors', text: 'They may.', debated_text: 'They may.', after: '', state: 'stopped', entry_ids: ['ok'] };
  const ok = { id: 'ok', content: '', metadata: { draft: { part: 'P2', round: 1, camp: 'skeptic', reply: { position: 'none' } } } } as unknown as TranscriptEntry;

  it('says a section stopped because no answer could be used, apart from one the author stopped (t/3982)', () => {
    const draft: DraftTest = { agenda: ['P1', 'P2'], parts: [part([problem()]), stopped] };
    open(draft, [...transcript, ok, lost('gone', 2, 'P2')]);
    expect(screen.getByText('Stopped: the app could not use the readers’ answers')).toBeTruthy();
    cleanup();
    // The failed turn is still on the section: the author stopped it part way through that round.
    open({ ...draft, parts: [draft.parts[0], { ...stopped, entry_ids: ['ok', 'gone'] }] }, [...transcript, ok, lost('gone', 2, 'P2')]);
    expect(screen.getByText('Stopped part way through')).toBeTruthy();
    cleanup();
    // An earlier round failed and a later one answered.
    open(draft, [...transcript, lost('gone', 1, 'P2'), ok]);
    expect(screen.getByText('Stopped part way through')).toBeTruthy();
  });

  it('says a finished section that lost answers may be missing problems, on every screen that calls it read (t/3982)', () => {
    const short = part([problem()], { entry_ids: ['t1', 't2', 'gone'] });
    const entries = [...transcript, lost('gone', 1)];
    open({ agenda: ['P1', 'P2'], parts: [short, stopped] }, [...entries, ok]);
    expect(screen.getByText('Read: 1 problem. Some answers could not be used, so problems may be missing.')).toBeTruthy();
    cleanup();
    render(<DraftResults title="My draft" draft={{ agenda: ['P1'], parts: [short] }} transcript={entries} camps={camps} view={{ name: 'overview' }} onView={vi.fn()} asking={false} runNote={noteFor(null, { fewest: 3, most: 14, ceiling: 28 })} actions={spies()} />);
    expect(screen.getByText('Some answers could not be used, so problems may be missing.')).toBeTruthy();
    cleanup();
    const quietEntries = [...clear, lost('gone', 2)];
    open(quiet({ entry_ids: quietEntries.map(e => e.id) }), quietEntries);
    expect(screen.getByRole('heading', { name: 'None of the three readers objected to your draft' })).toBeTruthy();
    expect(screen.getByText('Some answers could not be used, so problems may be missing.')).toBeTruthy();
  });

  it('counts the changed section in what the button runs, and says it is read again', () => {
    const rest: DraftPart = { id: 'P2', title: 'Inspectors', text: 'They may.', after: '', state: 'not_started', entry_ids: [] };
    open({ agenda: ['P1', 'P2'], parts: [part([problem()], { text: 'Rewritten.' }), rest] });
    expect(screen.getByRole('button', { name: 'Test 2 sections' })).toBeTruthy();
    expect(screen.getByText(/What has been read is kept, except that the section you changed is read again\./)).toBeTruthy();
  });

  it('says no problem was listed when the old list held only wording notes', () => {
    const before = { text: 'Was.', problems: [problem({ from_wording: true })], result: { positions: {}, entry_ids: [] } };
    open({ agenda: ['P1'], parts: [part([], { state: 'stopped', problems: undefined, text: 'New.', earlier: [before] })] });
    const old = screen.getByRole('region', { name: 'Before your change, section 1' });
    expect(old.textContent).toContain('No problem was listed.');
  });

  it('keeps the old result in view while a changed section has no new list', () => {
    const before = { text: 'Use it. You are responsible.', problems: [problem()], result: { positions: {}, entry_ids: [] } };
    open({ agenda: ['P1'], parts: [part([], { state: 'stopped', problems: undefined, text: 'New.', earlier: [before] })] });
    const old = screen.getByRole('region', { name: 'Before your change, section 1' });
    expect(old.textContent).toContain('Each employee carries the terms alone');
    expect(old.textContent).toContain('about the old wording');
  });

  it('says nobody objected only when every reader said so', () => {
    open(quiet(), clear);
    expect(screen.getByRole('heading', { name: 'None of the three readers objected to your draft' })).toBeTruthy();
    cleanup();
    open(quiet({ entry_ids: ['t-accelerationist', 't-safetyist'] }), clear);
    expect(screen.queryByText(/None of the/)).toBeNull();
    expect(screen.getByText(/That is not the same as no objection/)).toBeTruthy();
  });

  it('shows hard sentences as optional, not as objections', () => {
    open(quiet({ notes: [{ by: 'skeptic', quote: 'Use it.', note: 'Use what?', kind: 'unclear', entry_ids: [] }] }), clear);
    expect(screen.getByRole('heading', { name: 'Optional: one sentence was hard to understand. These are not objections.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change this sentence: Use it.' })).toBeTruthy();
  });
});

describe('a section changed since it was read (t/3964#13)', () => {
  const clear = camps.map(c => turn(`t-${c.id}`, c.id, 'none'));
  const open = (draft: DraftTest, entries: TranscriptEntry[], view: ResultsView = { name: 'overview' }, runOff?: string) => {
    const actions = spies();
    render(<DraftResults title="My draft" draft={draft} transcript={entries} camps={camps} view={view} onView={vi.fn()} asking={false} runNote={noteFor(null, { fewest: 3, most: 14, ceiling: 28 })} runOff={runOff} actions={actions} />);
    return actions;
  };

  it('never says nobody objected about words nobody read, and offers to test them', () => {
    const actions = open({ agenda: ['P1'], parts: [part([], { text: 'Rewritten.', entry_ids: clear.map(e => e.id) })] }, clear);
    expect(screen.queryByText(/None of the/)).toBeNull();
    expect(screen.queryByText(/That is not the same/)).toBeNull();
    expect(screen.getByText('Your draft has changed since the readers read it. The results here are about the wording they read.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Test this section' }));
    expect(actions.onTest).toHaveBeenCalledWith('P1');
  });

  it('says it over the list, with one button for each changed section', () => {
    const second = part([], { id: 'P2', title: 'Two', text: 'Changed.', debated_text: 'Was.', entry_ids: [] });
    open({ agenda: ['P1', 'P2'], parts: [part([problem()], { text: 'Rewritten.' }), second] }, transcript);
    expect(screen.getByRole('button', { name: 'Test this section: section 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test this section: section 2' })).toBeTruthy();
  });

  it('says of an earlier problem only what is known of each reader', () => {
    const before = { text: 'Use it. You are responsible.', problems: [problem({ why: { accelerationist: 'unread' } })], result: { positions: {}, entry_ids: [] } };
    open({ agenda: ['P1'], parts: [part([], { text: 'New.', debated_text: 'New.', checked_by: { model: 'm', same_family: false }, earlier: [before], entry_ids: clear.map(e => e.id) })] }, clear, { name: 'retest', partId: 'P1' });
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }));
    expect(screen.getByRole('button', { name: 'Hide' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Accelerationist:').parentElement?.textContent).toContain('Its reasons could not be read.');
    expect(screen.getByText('Skeptic:').parentElement?.textContent).toContain('Its reasons have not been asked for.');
  });

  it('turns asking for reasons off, and says why, when the draft may not run', () => {
    open(draftOf(problem({ why: {} })), transcript, { name: 'problem', at: 0 }, 'Not on this plan.');
    expect(within(screen.getByRole('table')).getByRole('button', { name: 'Ask for its reasons: Skeptic' })).toHaveProperty('disabled', true);
    expect(screen.getByText('Not on this plan.')).toBeTruthy();
  });

  it('puts keeping first on a section the author cannot change', () => {
    open({ agenda: ['P1'], parts: [part([problem()], { fixed: true })] }, transcript, { name: 'problem', at: 0 });
    const keep = screen.getByRole('button', { name: 'Keep mine as it is' });
    const write = screen.getByRole('button', { name: 'Write my own answer' });
    expect(keep.className).toContain('btn-primary');
    expect(write.className).not.toContain('btn-primary');
    expect(keep.compareDocumentPosition(write) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    const box = screen.getByText('The Accelerationist’s reasons on problems 1 and 2 rest on the same idea.').parentElement!;
    expect([...box.querySelectorAll('p')].map(p => p.textContent)).toEqual(['On 1: “Waiting has a cost.”', 'On 2: “Delay is harm.”']);
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 2' }));
    expect(screen.getByRole('heading', { name: 'Checks slow services' })).toBeTruthy();
  });

  it('names every problem that shares the idea and shows the first three sentences', () => {
    const four = [1, 2, 3, 4].map(n => problem({ id: `p${n}`, raised_by: ['accelerationist'], why: idea(`Sentence ${n}.`) }));
    show(draftOf(...four), { name: 'overview' });
    const box = screen.getByText('The Accelerationist’s reasons on problems 1, 2, 3 and 4 rest on the same idea.').parentElement!;
    expect([...box.querySelectorAll('p')].map(p => p.textContent)).toEqual(['On 1: “Sentence 1.”', 'On 2: “Sentence 2.”', 'On 3: “Sentence 3.”']);
  });

  it('has no idea box when no idea repeats', () => {
    show(draftOf(problem()), { name: 'overview' });
    expect(screen.queryByText(/rest on the same idea/)).toBeNull();
  });
});

describe('what Design changed after seeing it built (t/3964#18)', () => {
  const clear = camps.map(c => turn(`t-${c.id}`, c.id, 'none'));
  const open = (draft: DraftTest, view: ResultsView = { name: 'overview' }) => render(
    <DraftResults title="My draft" draft={draft} transcript={transcript} camps={camps} view={view} onView={vi.fn()} asking={false}
      runNote={noteFor('Anthropic Claude', { fewest: 3, most: 14, ceiling: 28 })} actions={spies()} />,
  );

  it('names both companies and gives the warning wherever a run starts', () => {
    open(draftOf(problem()), { name: 'answer', at: 0 });
    expect(screen.getByText(/Uses your Anthropic Claude key, and your Google Gemini key to double-check what the readers find\./)).toBeTruthy();
    expect(screen.getByText('Google may read it.')).toBeTruthy();
  });

  it('puts the warning above every button that sends the draft (t/3964#31)', () => {
    open(draftOf(problem()), { name: 'answer', at: 0 });
    expect(readBefore(screen.getByRole('button', { name: 'Save and test this section' }))).toBe(true);
    cleanup();
    open({ agenda: ['P1'], parts: [part([problem()], { text: 'Rewritten.' })] });
    expect(readBefore(screen.getByRole('button', { name: 'Test this section' }))).toBe(true);
    cleanup();
    open({ agenda: ['P1'], parts: [part([], { state: 'stopped', problems: undefined, entry_ids: [] })] });
    expect(readBefore(screen.getByRole('button', { name: /^Test / }))).toBe(true);
    cleanup();
    open({ agenda: ['P1'], parts: [part([problem({ answer: { kind: 'changed', text: 'Mine.' } })], { text: 'Mine.' })] }, { name: 'problem', at: 0 });
    expect(readBefore(screen.getByRole('button', { name: 'Test this section' }))).toBe(true);
  });

  it('folds several earlier problems into one box, and keeps one main button off the cards (t/3964#31)', () => {
    const earlier = [{ text: 'Was.', problems: [problem({ title: 'First old' }), problem({ id: 'p2', title: 'Second old' })], result: { positions: {}, entry_ids: [] } }];
    const listed = [problem({ raised_by: ['skeptic'] }), problem({ id: 'p2', raised_by: ['accelerationist'] })];
    open({ agenda: ['P1'], parts: [part(listed, { text: 'New.', debated_text: 'New.', checked_by: { model: 'm', same_family: false }, earlier })] }, { name: 'retest', partId: 'P1' });
    expect(screen.getByText('Before your change: 2 problems')).toBeTruthy();
    expect(screen.queryByText('Second old')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }));
    expect(screen.getByText('First old')).toBeTruthy();
    expect(screen.getByText('Second old')).toBeTruthy();
    for (const write of screen.getAllByRole('button', { name: 'Write my own answer' })) expect(write.className).not.toContain('btn-primary');
  });

  it('says in the overview only what is true of the readers', () => {
    open(draftOf(problem({ raised_by: ['skeptic'] })));
    expect(screen.getByText('The Skeptic objects.')).toBeTruthy();
    cleanup();
    open(draftOf(problem({ raised_by: ['accelerationist'] })));
    expect(screen.getByText('The Accelerationist accepts only with a change.')).toBeTruthy();
    cleanup();
    open(draftOf(problem({ raised_by: ['accelerationist', 'skeptic'] })));
    expect(screen.getByText('Accelerationist and Skeptic object, or accept only with a change.')).toBeTruthy();
  });

  it('names the section to finish when it is one the author changed', () => {
    const before = { text: 'Was.', problems: [problem()], result: { positions: {}, entry_ids: [] } };
    open({ agenda: ['P1'], parts: [part([], { state: 'stopped', problems: undefined, text: 'New.', debated_text: 'New.', earlier: [before], entry_ids: clear.map(e => e.id) })] });
    expect(screen.getByRole('button', { name: 'Test section 1' })).toBeTruthy();
    expect(screen.getByText(/have the readers finish section 1\./)).toBeTruthy();
  });

  it('speaks of one reader when a card has one', () => {
    open(draftOf(problem({ raised_by: ['skeptic'], why: { skeptic: why({ belief: undefined }) } })), { name: 'problem', at: 0 });
    expect(within(screen.getByRole('table')).getByText('It stated no belief about this.')).toBeTruthy();
    expect(screen.queryByText(/No reader stated/)).toBeNull();
  });
});

describe('the problem screen says what is unread and who has no column (t/3982)', () => {
  const rest: DraftPart = { id: 'P2', title: 'Inspectors', text: 'They may.', after: '', state: 'not_started', entry_ids: [] };

  it('does not say Finished while a section is unread', () => {
    show({ agenda: ['P1', 'P2'], parts: [part([problem()]), rest] });
    expect(screen.getByText('The test is not finished. 1 of 2 sections was read. · Problem 1 of 1')).toBeTruthy();
    expect(screen.queryByText(/^Finished\./)).toBeNull();
  });

  it('says a reader with no column did not raise it, and nothing of no objection', () => {
    show(draftOf(problem()));
    expect(screen.getByText('The Safetyist did not raise this.')).toBeTruthy();
    expect(screen.queryByText(/no objection/i)).toBeNull();
  });

  it('says so when some of that reader’s answers on the section were lost', () => {
    const lost = { id: 'tx', content: '', metadata: { draft: { part: 'P1', round: 1, camp: 'safetyist', failed: 'x' } } } as unknown as TranscriptEntry;
    const draft: DraftTest = { agenda: ['P1'], parts: [part([problem()], { entry_ids: ['t1', 't2', 'tx'] })] };
    render(<DraftResults title="My draft" draft={draft} transcript={[...transcript, lost]} camps={camps} view={{ name: 'problem', at: 0 }} onView={vi.fn()} asking={false} runNote={noteFor('Google', { fewest: 3, most: 14, ceiling: 28 })} actions={spies()} />);
    expect(screen.getByText('Some of the Safetyist’s answers on this section could not be used, so it may have raised this too.')).toBeTruthy();
    expect(screen.queryByText(/did not raise this/)).toBeNull();
  });
});

describe('what Quality found untested on #9312 (t/3982, t/3986)', () => {
  const lostTurn = (id: string, part: string, camp: string) => ({ id, content: '', metadata: { draft: { part, round: 1, camp, failed: 'x' } } }) as unknown as TranscriptEntry;
  const open = (draft: DraftTest, entries: TranscriptEntry[], view: ResultsView) => render(
    <DraftResults title="My draft" draft={draft} transcript={entries} camps={camps} view={view} onView={vi.fn()} asking={false} runNote={noteFor('Google', { fewest: 3, most: 14, ceiling: 28 })} actions={spies()} />);
  const second = (over: Partial<DraftPart> = {}) => part([problem({ id: 'p2', title: 'Second' })], { id: 'P2', title: 'Other', ...over });

  it('says only the section with a lost turn lost answers, by its number', () => {
    const draft: DraftTest = { agenda: ['P1', 'P2'], parts: [part([problem()]), second({ entry_ids: ['t3'] })] };
    open(draft, [...transcript, lostTurn('t3', 'P2', 'skeptic')], { name: 'overview' });
    expect(screen.getByText('Section 2: some answers could not be used, so problems may be missing.')).toBeTruthy();
    expect(screen.queryByText(/^Section 1:/)).toBeNull();
  });

  it('keeps one reader\u2019s lost turn from speaking for another', () => {
    const draft: DraftTest = { agenda: ['P1'], parts: [part([problem({ raised_by: ['accelerationist'] })], { entry_ids: ['t1', 't3'] })] };
    open(draft, [...transcript, lostTurn('t3', 'P1', 'safetyist')], { name: 'problem', at: 0 });
    expect(screen.getByText(/Some of the Safetyist\u2019s answers/)).toBeTruthy();
    expect(screen.getByText(/The Skeptic did not raise this/)).toBeTruthy();
  });

  it('offers no top Previous on the first problem and no top Next on the last', () => {
    const draft = draftOf(problem(), problem({ id: 'p2', title: 'Second' }));
    const top = () => within(document.querySelector('.dr-where') as HTMLElement);
    open(draft, transcript, { name: 'problem', at: 0 });
    expect(top().queryByRole('button', { name: 'Previous problem' })).toBeNull();
    expect(top().getByRole('button', { name: 'Next problem' })).toBeTruthy();
    cleanup();
    open(draft, transcript, { name: 'problem', at: 1 });
    expect(top().getByRole('button', { name: 'Previous problem' })).toBeTruthy();
    expect(top().queryByRole('button', { name: 'Next problem' })).toBeNull();
  });

  it('heads the old words as the readers read them when the section\u2019s wording changed with no answer', () => {
    open({ agenda: ['P1'], parts: [part([problem()], { text: 'Rewritten.' })] }, transcript, { name: 'problem', at: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole section' }));
    expect(screen.getByText('Your draft as the readers read it')).toBeTruthy();
    expect(screen.queryByText(/where (it|your draft) says this/)).toBeNull();
  });
});

describe('the no-objection screen quotes the draft in the draft\u2019s look (t/3992, #9316 review)', () => {
  it('marks quoted draft words in what a reader said', () => {
    const entries = camps.map(c => ({ ...turn(`t-${c.id}`, c.id, 'none'), content: 'I read \u201cYou are responsible.\u201d and have no objection.' }));
    const draft: DraftTest = { agenda: ['P1'], parts: [part([], { entry_ids: entries.map(e => e.id) })] };
    const { container } = render(<DraftResults title="My draft" draft={draft} transcript={entries} camps={camps} view={{ name: 'overview' }} onView={vi.fn()} asking={false} runNote={noteFor(null, { fewest: 3, most: 14, ceiling: 28 })} actions={spies()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Read what each reader said' }));
    expect(container.querySelectorAll('.draft-words')).toHaveLength(3);
  });
});
