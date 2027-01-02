// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4006 (Design t/3998, part 8): the last screen, and the ways to it.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { DraftFinish } from './DraftFinish';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';

const { copied } = vi.hoisted(() => ({ copied: vi.fn(async (_text: string) => {}) }));
vi.mock('@bridge', async original => {
  const real = await original<{ api: object }>();
  return { ...real, api: { ...real.api, clipboardWriteText: copied } };
});

const camps = [{ id: 'skeptic', label: 'Skeptic' }];
const problem = (id: string, over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: `Problem ${id}`, quote: 'Line two.', what: '', raised_by: ['skeptic'], entry_ids: [], fixes: [], ...over });
const first = 'Line one.\nLine two.';
const parts: DraftPart[] = [
  {
    id: 'P1', title: 'One', text: first, debated_text: first, after: '\n\n\n', state: 'done', entry_ids: [],
    problems: [problem('open'), problem('kept', { answer: { kind: 'kept' } }), problem('aside', { answer: { kind: 'not_a_problem' } }), problem('w', { from_wording: true })],
  },
  {
    id: 'P2', title: 'Two', text: '  Mine now.\n', debated_text: 'Theirs.', after: '', state: 'done', entry_ids: [],
    problems: [problem('changed', { answer: { kind: 'changed' } })],
  },
];
const draft: DraftTest = { agenda: ['P1', 'P2'], parts };

afterEach(cleanup);

describe('DraftFinish', () => {
  const show = (over: Partial<Parameters<typeof DraftFinish>[0]> = {}) =>
    render(<DraftFinish draft={draft} title="My draft" camps={camps} onOpen={() => {}} onBack={() => {}} onChanged={() => {}} {...over} />);

  it('copies the draft with the author\u2019s changes in its own line breaks, and shows that text', async () => {
    const { container } = show();
    const whole = 'Line one.\nLine two.\n\n\n  Mine now.\n';
    expect(container.querySelector('.dr-draft')!.textContent).toBe(whole);
    fireEvent.click(screen.getByRole('button', { name: 'Copy my draft' }));
    expect(await screen.findByText('Your draft is copied.')).toBeTruthy();
    expect(copied).toHaveBeenCalledWith(whole);
  });

  it('counts what the list counts, names what is not closed, and calls nothing solved', () => {
    const open = vi.fn();
    show({ onOpen: open });
    expect(screen.getByText('1 changed, 1 kept, 1 set aside, 2 not decided. 1 change not tested yet.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Still open (3)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Problem kept/ })).toBeNull();
    // A wording note is counted and listed too (t/4019).
    expect(screen.getByRole('button', { name: 'Wording note 1. Problem w' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '4. Problem changed' }));
    expect(open).toHaveBeenCalledWith(3);
    expect(screen.getByText('This test is saved. You can open it again from the Debate list.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/solved|resolved|fixed/i);
    // Long drafts scroll in their own box, which the keyboard can reach (t/4002#7).
    expect(screen.getByRole('region', { name: 'Your draft now' }).getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('button', { name: 'Export document (.docx)' })).toBeTruthy();
  });

  it('names the passages the author changed, each a way to its change (t/4019)', () => {
    const changed = vi.fn();
    show();
    expect(screen.getByText('You have not changed any words.')).toBeTruthy();
    cleanup();
    show({ onChanged: changed, draft: { ...draft, changes: [{ id: 'c1', part_id: 'P2', problem_id: 'changed', before: 'Theirs.', after: '  Mine now.\n', at: 'x' }] } });
    expect(document.body.textContent).toContain('You changed 1 passage: Passage 2.');
    fireEvent.click(screen.getByRole('button', { name: 'Passage 2' }));
    expect(changed).toHaveBeenCalledWith('P2');
  });

  it('says when nothing is left open', () => {
    show({ draft: { agenda: ['P1'], parts: [{ ...parts[0], problems: [problem('kept', { answer: { kind: 'kept' } })] }] } });
    expect(screen.getByText('Nothing is still open.')).toBeTruthy();
  });
});

describe('the ways to the last screen', () => {
  const actions: ResultsActions = { onAnswer: vi.fn(() => true), onAnswerPassage: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() };
  const one: DraftTest = { agenda: ['P1'], parts: [{ ...parts[0], problems: [problem('open'), problem('next')] }] };
  function Screen({ from, draft = one }: { from: ResultsView; draft?: DraftTest }) {
    const [view, setView] = useState<ResultsView>(from);
    return <DraftResults title="My draft" draft={draft} transcript={[]} camps={camps} view={view} onView={setView} asking={false} runNote={(_d, _i, buttons) => buttons} actions={actions} />;
  }
  const finish = { name: 'Finish: see my draft and what is open' };

  it('is reached from the list', () => {
    render(<Screen from={{ name: 'overview' }} />);
    fireEvent.click(screen.getByRole('button', finish));
    expect(screen.getByRole('heading', { name: 'Where your draft stands' })).toBeTruthy();
  });

  it('is reached from the last problem only, by its button or by keeping the wording', () => {
    render(<Screen from={{ name: 'problem', at: 0 }} />);
    expect(screen.queryByRole('button', finish)).toBeNull();
    cleanup();
    render(<Screen from={{ name: 'problem', at: 1 }} />);
    expect(screen.getByRole('button', finish)).toBeTruthy();
    cleanup();
    // Keeping leads here only once nothing else is left to decide.
    render(<Screen from={{ name: 'problem', at: 1 }} draft={{ agenda: ['P1'], parts: [{ ...parts[0], problems: [problem('done', { answer: { kind: 'kept' } }), problem('next')] }] }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep my wording' }));
    expect(screen.getByRole('heading', { name: 'Where your draft stands' })).toBeTruthy();
  });
});
