// @vitest-environment jsdom
// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019 (Design and Tech Lead): the problem screen goes in the list's order, and an answer leads to the next one not decided.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftAnswer, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { DraftResults, type ResultsActions, type ResultsView } from './DraftResults';

const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' }];
const problem = (id: string, raised_by: string[], over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: `Title ${id}`, quote: 'You are responsible.', what: 'x', raised_by, entry_ids: [], fixes: [], ...over });
// The screen holds the problems and then the notes: one, many, flagged, plain. The list shows flagged, many, one, plain.
const text = 'Use it. You are responsible.';
const start: DraftTest = {
  agenda: ['P1'],
  parts: [{
    id: 'P1', title: 'Use it.', text, debated_text: text, after: '', state: 'done', entry_ids: [],
    problems: [
      problem('one', ['skeptic']), problem('many', ['accelerationist', 'safetyist', 'skeptic']),
      problem('flagged', ['safetyist'], { from_wording: true, cannot_work: true }), problem('plain', ['safetyist'], { from_wording: true }),
    ],
  }],
};

function Screen({ from = { name: 'overview' } }: { from?: ResultsView }) {
  const [draft, setDraft] = useState(start);
  const [view, setView] = useState<ResultsView>(from);
  const onAnswer = (_part: string, id: string, answer: DraftAnswer | undefined) => {
    setDraft(d => ({ ...d, parts: d.parts.map(p => ({ ...p, problems: p.problems!.map(x => (x.id === id ? { ...x, answer } : x)) })) }));
    return true;
  };
  const actions: ResultsActions = { onAnswer, onAnswerPassage: vi.fn(() => true), onTest: vi.fn(), onEditSection: vi.fn(() => true), onTestRest: vi.fn(), onUndo: vi.fn(() => true), onAskReasons: vi.fn(), onReadDebate: vi.fn(), onShowTable: vi.fn(), onClose: vi.fn() };
  return <DraftResults title="My draft" draft={draft} transcript={[]} camps={camps} view={view} onView={setView} asking={false} runNote={(_d, _i, buttons) => buttons} actions={actions} />;
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const here = (place: string) => expect(screen.getByText(`${place} · Passage 1`)).toBeTruthy();
const PLACES = ['1 of 4 · Wording note 1', '2 of 4 · Problem 1', '3 of 4 · Problem 2', '4 of 4 · Wording note 2'];

afterEach(cleanup);

describe('the order of the problem screens (t/4019)', () => {
  it('steps through them as the list shows them', () => {
    render(<Screen />);
    click('Open the first one');
    PLACES.forEach((place, i) => { here(place); if (i < 3) click(/^Next /); });
    expect(screen.queryByRole('button', { name: /^Next / })).toBeNull();
    for (const place of [...PLACES].reverse().slice(1)) { click(/^Previous /); here(place); }
    expect(screen.queryByRole('button', { name: /^Previous / })).toBeNull();
  });

  it('goes from the first one to the next not decided, and to the last screen only after the last of them', () => {
    render(<Screen />);
    click('Open the first one');
    for (const place of PLACES.slice(1)) {
      expect(screen.getByText(/Both move on to the next one\./)).toBeTruthy();
      click('Keep my wording');
      here(place);
    }
    expect(screen.getByText(/Both take you to the last screen\./)).toBeTruthy();
    click('Not a problem');
    expect(screen.getByRole('heading', { name: 'Where your draft stands' })).toBeTruthy();
  });

  it('goes round to the top from the end of the list, and passes over what is decided', () => {
    // The plain note is last in the list.
    render(<Screen from={{ name: 'problem', at: 3 }} />);
    here(PLACES[3]);
    expect(screen.getByText(/Both move on to the next one\./)).toBeTruthy();
    click('Keep my wording');
    here(PLACES[0]);
    click(/^Next /);
    click('Keep my wording');
    here(PLACES[2]);
    click('Keep my wording');
    here(PLACES[0]);
    expect(screen.getByText(/Both take you to the last screen\./)).toBeTruthy();
  });
});
