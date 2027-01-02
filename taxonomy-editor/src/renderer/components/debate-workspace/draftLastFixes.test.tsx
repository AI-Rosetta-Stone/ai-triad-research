// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019 (Tech Lead #6 and #7, Quality-TechLead): where each page opens, words quoted once, a saved test with no key,
// two saves in one hard-wrapped passage, and the recorded-answer line.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftAnswer, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { DebateSession } from '@lib/debate/types';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { renderWithTopic } from '../../topic/testing';
import { passageChange } from './draftChangeModel';
import { mainQuote, quotesOf } from './draftJoinedModel';
import { earlierWording, wrappedAsWritten } from './draftListModel';
import { isHardWrapped } from './draftReflow';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';
import { DraftTestHost } from './DraftTestHost';

const { scrolled, hasKey } = vi.hoisted(() => ({ scrolled: vi.fn(), hasKey: vi.fn(async (_backend: string) => true) }));
vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: scrolled }));
vi.mock('@bridge', async original => {
  const real = await original<{ api: object }>();
  return { ...real, api: { ...real.api, hasApiKey: hasKey, saveDebateSession: vi.fn(async () => {}) } };
});

const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' }];
const problem = (id: string, over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: `Title ${id}`, quote: 'You are responsible.', what: 'x', raised_by: ['skeptic'], entry_ids: [], fixes: [], ...over });
const draftOf = (text: string, problems: DraftProblem[], over: Partial<DraftTest> = {}): DraftTest => ({
  agenda: ['P1'], ai_companies: { run: 'gemini' },
  parts: [{ id: 'P1', title: 'Use it.', text, debated_text: text, after: '', state: 'done', entry_ids: [], checked_by: 'gemini', problems }],
  ...over,
} as DraftTest);
const simple = draftOf('Use it. You are responsible.', [problem('one'), problem('two'), problem('w', { from_wording: true })]);

const spies = (): ResultsActions => ({ onAnswer: vi.fn(() => true), onAnswerPassage: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() });
const results = (draft: DraftTest, view: ResultsView, onView: (v: ResultsView) => void = () => {}, actions = spies()) =>
  <DraftResults title="My draft" draft={draft} transcript={[]} camps={camps} view={view} onView={onView} asking={false} runNote={(_d, _i, buttons) => buttons} actions={actions} />;

function Screen({ draft = simple }: { draft?: DraftTest }) {
  const [view, setView] = useState<ResultsView>({ name: 'overview' });
  return results(draft, view, setView);
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const lastScroll = () => scrolled.mock.calls[scrolled.mock.calls.length - 1] as [HTMLElement, { block: string }];
const topOf = (container: HTMLElement) => [container.firstChild, { block: 'start', behavior: 'auto' }];

beforeEach(() => { hasKey.mockResolvedValue(true); });
afterEach(() => { cleanup(); scrolled.mockClear(); hasKey.mockClear(); useSettingsDialog.getState().close(); });

describe('where a page opens (t/4019)', () => {
  it.each<[string, ResultsView]>([
    ['the problem', { name: 'problem', at: 1 }], ['the editor', { name: 'answer', at: 0 }], ['the marked draft', { name: 'draft' }],
    ['the retest', { name: 'retest', partId: 'P1' }], ['the passage editor', { name: 'section', partId: 'P1' }], ['the last screen', { name: 'finish' }],
  ])('%s opens at its top', (_, view) => {
    const { container } = render(results(simple, view));
    // Last, so the editor's own scroll to its words does not win.
    expect(lastScroll()).toEqual(topOf(container));
  });

  it('opens the next page at its top, and the list again at the row the author left', () => {
    const { container } = render(<Screen />);
    click('Open problem 2');
    expect(lastScroll()).toEqual(topOf(container));
    click(/^‹ All /);
    const [target, how] = lastScroll();
    const row = screen.getByRole('button', { name: 'Open problem 2' });
    expect(target).toBe(row.closest('li'));
    expect(how.block).toBe('center');
    expect(document.activeElement).toBe(row);
  });
});

describe('the same-point link (t/4019#8)', () => {
  it('opens the one it names, when a flagged wording note is first in the list', () => {
    const draft = draftOf('Use it. You are responsible.', [
      problem('one'), problem('two'), problem('w', { from_wording: true, cannot_work: true, same_point_as: ['two'] }),
    ]);
    render(<Screen draft={draft} />);
    // From the note, problem 2 is two places on in the list, and one back among the screens.
    click('Open wording note 1');
    click('problem 2');
    expect(screen.getByRole('heading', { name: 'Title two' })).toBeTruthy();
  });
});

describe('words quoted once (t/4019)', () => {
  const long = 'Each generative artificial intelligence system';
  const joined = problem('p', { quote: 'Each generative artificial', also_quotes: [long] });
  const draft = draftOf(`${long} shall say so.`, [joined]);

  it('leaves out a quote that is part of a longer one', () => {
    expect(quotesOf(joined)).toEqual([long]);
    expect(mainQuote(joined)).toBe(long);
    expect(quotesOf(problem('p', { quote: 'a b', also_quotes: ['a  b', 'c'] }))).toEqual(['a b', 'c']);
  });

  it('marks the longer one on the list card', () => {
    const { container } = render(results(draft, { name: 'overview' }));
    expect(container.querySelector('mark')!.textContent).toBe(long);
  });

  it('selects it in the answer box', () => {
    render(results(draft, { name: 'answer', at: 0 }));
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe(long);
    expect(document.activeElement).toBe(box);
  });
});

describe('a saved test with no key (t/4019)', () => {
  const debate = { id: 'd1', title: 'My draft', active_povers: ['accelerationist', 'safetyist', 'skeptic'], transcript: [] } as unknown as DebateSession;
  const line = /^To test a draft, add a .+ key\./;
  const host = (draft = simple) => renderWithTopic(<DraftTestHost debate={debate} draft={draft} />);
  const toEditor = () => {
    click('Open problem 1');
    click('Change my wording');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New words.' } });
  };

  it('turns testing off and says which key to add', async () => {
    hasKey.mockResolvedValue(false);
    host();
    toEditor();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Test my new wording' })).toHaveProperty('disabled', true));
    expect(document.body.textContent).toMatch(/To test a draft, add a .+ key\./);
    expect(document.body.textContent).not.toMatch(/terms/);
  });

  it('says nothing about a key being used or who receives the draft', async () => {
    host();
    toEditor();
    await act(async () => {});
    const said = /Google Gemini key|AI calls|under its terms/;
    expect(document.body.textContent).toMatch(said);
    cleanup();
    hasKey.mockResolvedValue(false);
    host();
    toEditor();
    await waitFor(() => expect(document.body.textContent).toMatch(/To test a draft, add a/));
    expect(document.body.textContent!.replace(/To test a draft, add a .+? key\./, '')).not.toMatch(said);
  });

  it('reads a key added in Settings when it closes', async () => {
    hasKey.mockResolvedValue(false);
    host();
    toEditor();
    await waitFor(() => expect(document.body.textContent).toMatch(/To test a draft, add a/));
    hasKey.mockResolvedValue(true);
    act(() => useSettingsDialog.getState().open('apiKeys'));
    act(() => useSettingsDialog.getState().close());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Test my new wording' })).toHaveProperty('disabled', false));
    expect(document.body.textContent).not.toMatch(line);
  });

  it('asks nothing of the author’s own Ollama server', async () => {
    hasKey.mockResolvedValue(false);
    host({ ...simple, ai_companies: { run: 'ollama' } });
    toEditor();
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Test my new wording' })).toHaveProperty('disabled', false);
    expect(document.body.textContent).not.toMatch(/add a .+ key/);
    expect(hasKey).not.toHaveBeenCalled();
  });
});

describe('two saves in one hard-wrapped passage (t/4014#8, t/4019#7)', () => {
  const TEXT = [
    'SEC. 2. Duties of a developer of a generative system.',
    '  (a) In general.--Each developer of a generative artificial',
    'intelligence system shall make publicly available a summary of',
    'the data used to train the system, including where it was',
    'gathered and when.',
    '  (b) Appeals.--A person harmed by a decision of the system may',
    'appeal that decision to the developer within thirty days of',
    'learning of it.',
  ].join('\n');
  const LONG = 'gathered, when it was gathered, who gathered it, which licence covers it, and whether the people named in it agreed.';
  const FIRST = TEXT.replace('gathered and when.', LONG);
  const SECOND = FIRST.replace('thirty days', 'sixty days');
  const quote = 'make publicly available a summary';

  const store = () => useDebateStore.getState();
  const draft = () => store().activeDebate!.draft_test!;
  const part = () => draft().parts[0];
  const first = () => part().problems![0];

  beforeEach(() => {
    const session = { id: 'd1', title: 'T', phase: 'clarification', transcript: [], updated_at: 'x', active_povers: [], draft_test: draftOf(TEXT, [problem('p', { quote })]) };
    useDebateStore.setState({ activeDebateId: 'd1', activeDebate: session as unknown as DebateSession, communityReadOnly: false, _saveInFlight: false });
    store().answerDraftWithPassage('P1', 'p', FIRST);
    store().answerDraftWithPassage('P1', 'p', SECOND);
  });

  it('marks both changes in whole items', () => {
    expect(part().text).toBe(SECOND);
    // The long line alone would turn line joining off.
    expect(isHardWrapped(part().text)).toBe(false);
    expect(wrappedAsWritten(draft(), part())).toBe(true);
    const earlier = earlierWording(draft(), part(), first())!;
    expect(earlier.text).toBe(TEXT);
    const changed = passageChange(earlier.text, part().text, true).now.filter(i => i.changed).map(i => i.segments.map(s => s.text).join(' '));
    expect(changed).toHaveLength(2);
    expect(changed[0]).toMatch(/^\(a\) In general\..*generative artificial intelligence system.*people named in it agreed\.$/);
    expect(changed[1]).toMatch(/^\(b\) Appeals\..*sixty days of learning of it\.$/);
  });

  it.each<[string, ResultsView]>([
    ['the problem page', { name: 'problem', at: 0 }], ['the marked draft', { name: 'draft' }], ['the editor’s quote', { name: 'answer', at: 0 }],
  ])('still joins the lines on %s', (_, view) => {
    // The editor's quote is the only thing read there: its box holds the raw text.
    const wrappedQuote = draftOf(TEXT, [problem('p', { quote: 'generative artificial\nintelligence system' })]);
    const shown = view.name === 'answer' ? { ...draft(), parts: [{ ...part(), debated_text: TEXT, problems: wrappedQuote.parts[0].problems }] } : draft();
    const { container } = render(results(shown, view));
    const text = [...container.querySelectorAll(view.name === 'answer' ? 'blockquote' : '.dr-page')].map(e => e.textContent).join('');
    expect(text).toContain('generative artificial intelligence system');
    expect(text).not.toContain('generative artificial\nintelligence');
  });

  it('shows the text before the first change of the newest reading, once it is tested again', () => {
    const tested = { ...part(), debated_text: part().text };
    expect(earlierWording(draft(), tested, first())!.text).toBe(TEXT);
    const again = { ...draft(), changes: [...draft().changes!, { ...draft().changes![1], id: 'c3', before: SECOND, run: 1 }] };
    expect(earlierWording(again, { ...tested, text: 'Now.', debated_text: 'Now.' }, first())!.text).toBe(SECOND);
  });

  it('marks both changes on the page of a second problem answered by a change', () => {
    useDebateStore.setState({ activeDebate: { ...store().activeDebate!, draft_test: draftOf(TEXT, [problem('p', { quote }), problem('q', { quote: 'appeal that decision' })]) } });
    store().answerDraftWithPassage('P1', 'p', FIRST);
    store().answerDraftWithPassage('P1', 'q', SECOND);
    const { container } = render(results(draft(), { name: 'problem', at: 1 }));
    const marked = [...container.querySelectorAll('.dr-problem ins')].map(e => e.textContent).join(' ');
    expect(marked).toContain('people named in it agreed.');
    expect(marked).toContain('sixty');
  });

  it('still joins the lines on the page of another problem that is not answered', () => {
    const other = problem('q', { quote: 'appeal that decision' });
    const shown = { ...draft(), parts: [{ ...part(), problems: [first(), other] }] };
    const { container } = render(results(shown, { name: 'problem', at: 1 }));
    expect(container.textContent).toContain('system may appeal that decision');
    expect(container.textContent).not.toContain('may\nappeal');
  });

  it('takes back only the second with undo', () => {
    expect(store().undoDraftChange(draft().changes![1].id)).toEqual({ undone: true });
    expect(part().text).toBe(FIRST);
  });
});

describe('the recorded answer and the way back (t/4019)', () => {
  const answered = (kind?: DraftAnswer['kind']): DraftTest =>
    draftOf('Use it. You are responsible.', [problem('one', kind ? { answer: { kind } as DraftAnswer } : {}), problem('two')]);
  const decided = { at: 0, kind: 'kept' as const };

  it.each<[string, ResultsView, ResultsView]>([
    ['a problem', { name: 'problem', at: 1, decided }, { name: 'problem', at: 1 }],
    ['the last screen', { name: 'finish', decided }, { name: 'finish' }],
  ])('keeps the author on %s when the line is undone', (_, from, here) => {
    const onView = vi.fn();
    const actions = spies();
    render(results(answered('kept'), from, onView, actions));
    click('Undo');
    expect(actions.onAnswer).toHaveBeenCalledWith('P1', 'one', undefined);
    expect(onView).toHaveBeenCalledWith(here);
  });

  it('drops the line once the answer is undone or replaced', () => {
    for (const kind of [undefined, 'not_a_problem'] as const) {
      render(results(answered(kind), { name: 'finish', decided }));
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      cleanup();
    }
    render(results(answered('kept'), { name: 'finish', decided }));
    expect(screen.getByText('Problem 1: you kept your wording.')).toBeTruthy();
  });

  it('drops the line at the next action on the page', () => {
    const onView = vi.fn();
    render(results(answered('kept'), { name: 'problem', at: 1, decided }, onView));
    click('Keep my wording');
    expect(onView.mock.calls[0]).toEqual([{ name: 'problem', at: 1 }]);
  });

  it('reaches a changed wording note from the last screen', () => {
    const onView = vi.fn();
    const draft = draftOf('Use it. You are responsible.', [problem('one'), problem('w', { from_wording: true, answer: { kind: 'changed' } })],
      { changes: [{ id: 'c1', part_id: 'P1', before: 'Use it.', after: 'Use it. You are responsible.', problem_id: 'w', at: 'x' }] });
    render(results(draft, { name: 'finish' }, onView));
    fireEvent.click(screen.getByText(/You changed 1 passage/).querySelector('button')!);
    expect(onView).toHaveBeenCalledWith({ name: 'problem', at: 1 });
  });
});
